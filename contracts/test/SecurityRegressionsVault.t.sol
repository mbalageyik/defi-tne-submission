// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ExchangeTestBase} from "./CapacityExchange.t.sol";
import {AssuranceVault} from "../contracts/vault/AssuranceVault.sol";
import {IAssuranceVault} from "../contracts/interfaces/IAssuranceVault.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

/// @notice Regression tests for the security review of the Assurance Fund (findings 3, 18 and the vault half
///         of 20): an LP cannot leave between a final deficient report and the settlement that draws the
///         claim, nor sandwich the settlement to shrink the cover cap; the absolute cap is bounded.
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

    function test_F18_windowClosesAndReceivedSharesRestartTheCooldown() public {
        address lpA = makeAddr("LP A");
        address lpC = makeAddr("LP C, a pre-cooled address");
        _fundVault(lpA, 1_000 * USD);
        vm.prank(lpC);
        vault.requestExit();
        vm.prank(lpA);
        vault.requestExit();
        vm.warp(block.timestamp + vault.exitCooldown());
        assertGt(vault.maxRedeem(lpA), 0, "window open");
        // shares sent to an address whose window is open cancel that window
        uint256 half = vault.balanceOf(lpA) / 2;
        vm.expectEmit(true, false, false, false, address(vault));
        emit AssuranceVault.ExitCancelled(lpC);
        vm.prank(lpA);
        assertTrue(vault.transfer(lpC, half), "transfer");
        assertEq(vault.maxRedeem(lpC), 0, "the receiver waits a full cooldown again");
        (uint64 opensAt, uint64 closesAt) = vault.exitWindowOf(lpC);
        assertEq(uint256(opensAt) + closesAt, 0, "request cleared");
        // a deposit cancels the depositor's own window too
        _fundVault(lpA, 1 * USD);
        assertEq(vault.maxRedeem(lpA), 0, "fresh shares wait");
        // a window that is not used closes
        vm.prank(lpA);
        vault.requestExit();
        (, closesAt) = vault.exitWindowOf(lpA);
        vm.warp(closesAt);
        assertEq(vault.maxWithdraw(lpA), 0, "closed again after the window");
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

    // ── Finding 20 (vault half): the absolute cap is bounded ──────────────────────────────────────────

    function test_F20_capAbsoluteIsBounded() public {
        vm.expectRevert(IAssuranceVault.InvalidCaps.selector);
        vm.prank(admin);
        vault.setCaps(type(uint256).max, 1_500);
    }
}
