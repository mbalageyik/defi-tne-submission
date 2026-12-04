// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ExchangeTestBase} from "./CapacityExchange.t.sol";
import {AssuranceVault} from "../contracts/vault/AssuranceVault.sol";
import {IAssuranceVault} from "../contracts/interfaces/IAssuranceVault.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

/// @notice Regression tests for the security review of the Assurance Fund (findings 3, 18, 21 and the vault
///         half of 20): an LP cannot leave between a final deficient report and the settlement that draws the
///         claim, nor sandwich the settlement to shrink the cover cap; nobody can cancel another LP's exit;
///         the absolute cap is bounded.
contract SecurityRegressionsVaultTest is ExchangeTestBase {
    bytes32 internal keyG2;
    address internal bigLp;

    function setUp() public override {
        super.setUp();
        keyG2 = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        bigLp = makeAddr("big LP");
        _setReference(keyG2, P245);
        _depositCollateral(dcG2, 5_000 * USD);
    }

    /// @dev dcG2 sells 10,000 lots at $2.45 ($14,700) to buyer1 and delivers nothing; the report prices the
    ///      shortfall at $3.00, so the imbalance (6e9 dTok × ($0.55 + $0.45) = $6,000) exceeds the $5,000
    ///      collateral and the fund is asked for $1,000.
    function _failedSale() internal {
        _trade(dcG2, h, P245, 10_000, buyer1);
        _warpToEnd(h);
        _report(h, dcG2, 0, 3_000_000);
    }

    function _redeemAll(address owner) internal returns (uint256) {
        uint256 shares = vault.balanceOf(owner);
        vm.prank(owner);
        return vault.redeem(shares, owner, owner);
    }

    // ── Finding 3: one-shot cover cannot be shrunk by an LP sandwich ───────────────────────────────────

    function test_F3_lpCannotRedeemSettleAndRedepositAtomically() public {
        _fundVault(bigLp, 45_000 * USD);
        _fundVault(lp, 5_000 * USD);
        _failedSale(); // $1,000 asked: within the 15% cap of $50,000, above the $750 cap without the big LP

        uint256 snap = vm.snapshotState();
        _settle(h, dcG2);
        uint256 fairCover = _position(h, dcG2).vaultCovered;
        vm.revertToState(snap);
        assertGt(fairCover, 0, "the claim draws on the fund");

        uint256 shares = vault.balanceOf(bigLp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxRedeem.selector, bigLp, shares, 0));
        vm.prank(bigLp);
        vault.redeem(shares, bigLp, bigLp);
        _settle(h, dcG2);
        assertEq(_position(h, dcG2).vaultCovered, fairCover, "buyers get the cover of the whole fund");
    }

    /// @dev The skeptic's non-atomic variant: the LP asks to leave as soon as the report is final and a
    ///      keeper settles a minute later. The exit opens only after the cooldown, so the LP bears its share.
    function test_F3_requestAfterTheReportStillBearsTheClaim() public {
        _fundVault(bigLp, 45_000 * USD);
        _fundVault(lp, 5_000 * USD);
        _failedSale();
        vm.prank(bigLp);
        vault.requestExit();
        vm.warp(block.timestamp + 60);
        vm.prank(stranger);
        exchange.settleSeller(h, dcG2);
        assertEq(_position(h, dcG2).vaultCovered, 1_000 * USD, "cover drawn while the big LP waits");
        vm.warp(block.timestamp + vault.exitCooldown());
        uint256 out = _redeemAll(bigLp);
        uint256 levies = vault.totalLevies();
        // 90% of (fund + levies − cover), to rounding
        assertApproxEqAbs(out, (50_000 * USD + levies - 1_000 * USD) * 9 / 10, 2, "the big LP paid 90% of the claim");
    }

    // ── Finding 18: no exit between a final deficient report and settlement ───────────────────────────

    function test_F18_fastLpCannotEscapeAKnownClaim() public {
        address lpA = makeAddr("LP A");
        address lpB = makeAddr("LP B");
        _fundVault(lpA, 25_000 * USD);
        _fundVault(lpB, 25_000 * USD);
        _failedSale(); // ReportFinalized is public before anyone settles
        uint256 sharesA = vault.balanceOf(lpA);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxRedeem.selector, lpA, sharesA, 0));
        vm.prank(lpA);
        vault.redeem(sharesA, lpA, lpA);
        vm.prank(lpA);
        vault.requestExit();
        (uint64 opensAt,) = vault.exitWindowOf(lpA);
        vm.warp(opensAt - 1);
        assertEq(vault.maxRedeem(lpA), 0, "still closed one second before the window");
        _settle(h, dcG2);
        vm.warp(opensAt);
        uint256 outA = _redeemAll(lpA);
        vm.prank(lpB);
        vault.requestExit();
        vm.warp(block.timestamp + vault.exitCooldown());
        uint256 outB = _redeemAll(lpB);
        assertApproxEqAbs(outA, outB, 1, "both LPs bore the claim equally");
        assertLt(outA, 25_000 * USD, "the claim was shared");
    }

    /// @dev A window lets out the shares its request covers; shares received later, even by an address
    ///      that requested while empty, wait for a request of their own (C21 replaced cancel-on-arrival).
    function test_F18_windowClosesAndReceivedSharesWaitForANewRequest() public {
        address lpA = makeAddr("LP A");
        address lpC = makeAddr("LP C, a pre-cooled address");
        _fundVault(lpA, 1_000 * USD);
        vm.prank(lpC);
        vault.requestExit();
        vm.prank(lpA);
        vault.requestExit();
        vm.warp(block.timestamp + vault.exitCooldown());
        uint256 shares = vault.balanceOf(lpA);
        assertEq(vault.exitSharesOf(lpA), shares, "the request covers the balance it was made with");
        assertEq(vault.maxRedeem(lpA), shares, "window open");
        // shares sent to an address whose window is open are not covered by its request
        uint256 half = shares / 2;
        vm.prank(lpA);
        assertTrue(vault.transfer(lpC, half), "transfer");
        assertEq(vault.exitSharesOf(lpC), 0, "the receiver's request covers none of them");
        assertEq(vault.maxRedeem(lpC), 0, "so they cannot leave in its window");
        assertEq(vault.maxWithdraw(lpC), 0, "nor can their value");
        assertEq(vault.exitSharesOf(lpA), shares - half, "the sender's request covers what it kept");
        // a deposit adds shares the window does not cover
        _fundVault(lpA, 1 * USD);
        assertEq(vault.maxRedeem(lpA), shares - half, "fresh shares wait");
        // a window that is not used closes
        vm.prank(lpA);
        vault.requestExit();
        assertEq(vault.exitSharesOf(lpA), vault.balanceOf(lpA), "a new request covers every share");
        (, uint64 closesAt) = vault.exitWindowOf(lpA);
        vm.warp(closesAt);
        assertEq(vault.maxWithdraw(lpA), 0, "closed again after the window");
        assertEq(vault.maxRedeem(lpA), 0, "for shares too");
    }

    function test_F18_exitParamsAreBounded() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(AssuranceVault.InvalidExitParams.selector, uint64(0), uint64(1 days)));
        vault.setExitParams(0, 1 days);
        vm.expectRevert(
            abi.encodeWithSelector(AssuranceVault.InvalidExitParams.selector, uint64(1 days), uint64(31 days))
        );
        vault.setExitParams(1 days, 31 days);
        vault.setExitParams(3 days + 1 hours, 2 days); // mainnet: longer than the 3 d report grace
        vm.stopPrank();
        assertEq(uint256(vault.exitCooldown()), 3 days + 1 hours, "cooldown");
    }

    // ── Finding 21: nobody can cancel another LP's exit ──────────────────────────────────────────────

    /// @dev The review's proof of concept: a griefer holding a dust deposit (1 base unit mints about a
    ///      million shares) sends an LP one share during its cooldown, another inside its window, and deposits
    ///      for it. The LP's request stays as it was made and every share it held then can leave; the shares
    ///      it was sent wait for a request of their own.
    function test_F21_sharesSentToAnLpNeverCancelItsExit() public {
        address victim = makeAddr("victim LP");
        address griefer = makeAddr("griefer");
        _fundVault(victim, 10_000 * USD);
        _fundVault(griefer, 2);
        uint256 shares = vault.balanceOf(victim);
        vm.prank(victim);
        vault.requestExit();
        (uint64 opensAt, uint64 closesAt) = vault.exitWindowOf(victim);

        vm.prank(griefer);
        assertTrue(vault.transfer(victim, 1), "one share during the cooldown");
        vm.warp(opensAt);
        assertEq(vault.maxRedeem(victim), shares, "the window opens for the shares held at the request");
        vm.prank(griefer);
        assertTrue(vault.transfer(victim, 1), "one share inside the window");
        _fund(griefer, 1);
        vm.startPrank(griefer);
        usdc.approve(address(vault), 1);
        vault.deposit(1, victim); // a deposit made out to the victim
        vm.stopPrank();

        (uint64 opensNow, uint64 closesNow) = vault.exitWindowOf(victim);
        assertEq(uint256(opensNow), opensAt, "the window still opens when it was requested to");
        assertEq(uint256(closesNow), closesAt, "and closes when it was requested to");
        assertEq(vault.exitSharesOf(victim), shares, "the request still covers the shares it was made with");
        assertEq(vault.maxRedeem(victim), shares, "every share held at the request can leave");
        assertEq(vault.maxWithdraw(victim), vault.previewRedeem(shares), "and so can their value");
        uint256 received = vault.balanceOf(victim) - shares;
        assertGt(received, 2, "the victim was sent shares");
        vm.prank(victim);
        uint256 out = vault.redeem(shares, victim, victim);
        assertApproxEqAbs(out, 10_000 * USD, 1, "the LP left with its deposit");
        assertEq(vault.balanceOf(victim), received, "the shares it was sent stayed behind");
        assertEq(vault.maxRedeem(victim), 0, "and wait for a request of their own");
    }

    /// @dev What keeps C18 closed now that arrivals leave a request alone: a request covers the shares the
    ///      account held when it was made, less every share that has left since. Shares that arrive later
    ///      (a deposit, a transfer, shares sent away and back) are not covered, and an address that requested
    ///      while empty covers nothing.
    function test_F21_aRequestCoversOnlyTheSharesHeldWhenItWasMade() public {
        address lpA = makeAddr("LP A");
        address lpB = makeAddr("LP B");
        address lpC = makeAddr("LP C, a pre-cooled address");
        _fundVault(lpA, 1_000 * USD);
        _fundVault(lpB, 1_000 * USD);
        vm.prank(lpC);
        vault.requestExit();
        vm.prank(lpA);
        vault.requestExit();
        uint256 requested = vault.balanceOf(lpA);
        uint256 away = requested / 4;

        vm.prank(lpA);
        assertTrue(vault.transfer(lpB, away), "a quarter sent away");
        vm.prank(lpB);
        assertTrue(vault.transfer(lpA, away), "and back");
        _fundVault(lpA, 500 * USD);
        uint256 lpBShares = vault.balanceOf(lpB);
        vm.prank(lpB);
        assertTrue(vault.transfer(lpC, lpBShares), "LP B moves its shares to the pre-cooled address");
        vm.warp(block.timestamp + vault.exitCooldown());

        assertEq(vault.maxRedeem(lpA), requested - away, "only the shares that never left since the request");
        assertEq(vault.maxRedeem(lpC), 0, "a pre-cooled address cannot open a window for shares it receives");
        assertEq(vault.maxWithdraw(lpC), 0, "nor withdraw their value");
        vm.prank(lpA);
        vault.redeem(requested - away, lpA, lpA);
        assertEq(vault.maxRedeem(lpA), 0, "a window lets out at most what its request covered");
        assertGt(vault.balanceOf(lpA), 0, "the later shares wait for a new request");
        vm.prank(lpA);
        vault.requestExit();
        vm.warp(block.timestamp + vault.exitCooldown());
        assertEq(vault.maxRedeem(lpA), vault.balanceOf(lpA), "a new request covers them after a full cooldown");
    }

    /// @dev Random deposits, transfers in and out, redemptions and time around one LP: nobody's action
    ///      moves its window, and inside the window exactly the shares it held at the request, less those
    ///      that have left since, can leave.
    function testFuzz_F21_aWindowLetsOutTheRequestedSharesLessThoseThatLeft(uint256 seed) public {
        address me = makeAddr("LP");
        address other = makeAddr("other LP");
        _fundVault(me, 1_000 * USD);
        _fundVault(other, 1_000 * USD);
        vm.prank(me);
        vault.requestExit();
        uint256 heldAtRequest = vault.balanceOf(me);
        (uint64 opensAt, uint64 closesAt) = vault.exitWindowOf(me);
        uint256 gone; // shares that left `me` since the request
        for (uint256 i = 0; i < 16; ++i) {
            gone += _randomStep(me, other, uint256(keccak256(abi.encode(seed, i))));
            (uint64 o, uint64 c) = vault.exitWindowOf(me);
            assertEq(uint256(o), opensAt, "window opening unchanged");
            assertEq(uint256(c), closesAt, "window closing unchanged");
            bool open = block.timestamp >= opensAt && block.timestamp < closesAt;
            uint256 covered = heldAtRequest > gone ? heldAtRequest - gone : 0;
            assertEq(vault.maxRedeem(me), open ? covered : 0, "the requested shares less those that left");
            assertLe(vault.maxRedeem(me), vault.balanceOf(me), "never more than held");
        }
    }

    /// @dev One random action around `me`; `gone` is the number of shares that left `me`.
    function _randomStep(address me, address other, uint256 r) internal returns (uint256 gone) {
        uint256 op = r % 5;
        uint256 x = r >> 8;
        if (op == 0) {
            _fundVault(me, bound(x, 1, 100 * USD));
        } else if (op == 1) {
            uint256 amount = bound(x, 0, vault.balanceOf(other));
            vm.prank(other);
            assertTrue(vault.transfer(me, amount), "sent to me");
        } else if (op == 2) {
            gone = bound(x, 0, vault.balanceOf(me));
            vm.prank(me);
            assertTrue(vault.transfer(other, gone), "sent away");
        } else if (op == 3) {
            uint256 most = vault.maxRedeem(me);
            if (most == 0) return 0;
            gone = bound(x, 1, most);
            vm.prank(me);
            vault.redeem(gone, me, me);
        } else {
            vm.warp(block.timestamp + bound(x, 0, 1 days));
        }
    }

    // ── Finding 20 (vault half): the absolute cap is bounded ──────────────────────────────────────────

    function test_F20_capAbsoluteIsBounded() public {
        vm.expectRevert(IAssuranceVault.InvalidCaps.selector);
        vm.prank(admin);
        vault.setCaps(type(uint256).max, 1_500);
    }
}
