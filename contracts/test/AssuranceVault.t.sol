// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {Vm} from "./utils/Test.sol";
import {AssuranceVault} from "../contracts/vault/AssuranceVault.sol";
import {IAssuranceVault} from "../contracts/interfaces/IAssuranceVault.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @dev 6-decimal token that calls back into an armed target on its next balance update, like an
///      ERC-777 hook. Used to prove every token-moving vault path is reentrancy-guarded.
contract HookToken is ERC20 {
    address public hookTarget;
    bytes public hookData;
    bool public armed;

    constructor() ERC20("Hook USD", "hUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(address target, bytes calldata data) external {
        hookTarget = target;
        hookData = data;
        armed = true;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (armed) {
            armed = false;
            (bool ok, bytes memory ret) = hookTarget.call(hookData);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
        super._update(from, to, value);
    }
}

contract AssuranceVaultTest is Fixtures {
    bytes32 internal constant SRC_PRIMARY = "PRIMARY_BUYER_FEE";
    bytes32 internal constant CLAIM = keccak256(abi.encode(uint256(7), address(0xBEEF)));

    address internal levySource; // stands in for CapacityExchange (LEVY_ROLE)
    address internal coverer; // stands in for CapacityExchange (COVER_ROLE)
    address internal claimant; // where cover is paid
    address internal lp1;
    address internal lp2;
    address internal stranger;

    function setUp() public override {
        super.setUp();
        levySource = makeAddr("levySource");
        coverer = makeAddr("coverer");
        claimant = makeAddr("claimant");
        lp1 = makeAddr("lp1");
        lp2 = makeAddr("lp2");
        stranger = makeAddr("stranger");
        vm.startPrank(admin);
        vault.grantRole(Roles.LEVY_ROLE, levySource);
        vault.grantRole(Roles.COVER_ROLE, coverer);
        vm.stopPrank();
        vm.prank(levySource);
        usdc.approve(address(vault), type(uint256).max);
    }

    // ── Constructor ─────────────────────────────────────────────────────────────────────

    function test_constructor_metadataAndDefaults() public view {
        assertEq(vault.name(), "T&E Delivery Assurance Fund", "name");
        assertEq(vault.symbol(), "tneDAF", "symbol");
        assertEq(uint256(vault.decimals()), 12, "6 asset decimals + offset 6");
        assertEq(vault.asset(), address(usdc), "asset");
        assertEq(vault.capAbsolute(), 250_000e6, "default absolute cap");
        assertEq(uint256(vault.capBps()), 1_500, "default relative cap");
        assertEq(vault.DEFAULT_CAP_ABSOLUTE(), 250_000e6, "constant");
        assertEq(uint256(vault.DEFAULT_CAP_BPS()), 1_500, "constant bps");
        assertEq(uint256(vault.MAX_CAP_BPS()), 5_000, "max bps");
        assertEq(vault.totalLevies(), 0, "levies");
        assertEq(vault.totalCovered(), 0, "covered");
        assertEq(vault.totalAssets(), 0, "assets");
        assertEq(vault.coverCap(), 0, "empty fund caps cover at 0");
        assertTrue(vault.hasRole(vault.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(vault.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertEq(vault.LEVY_ROLE(), Roles.LEVY_ROLE, "levy id");
        assertEq(vault.COVER_ROLE(), Roles.COVER_ROLE, "cover id");
        assertEq(vault.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "governor id");
    }

    function test_constructor_emitsCaps() public {
        vm.expectEmit(false, false, false, true);
        emit IAssuranceVault.CapsUpdated(250_000e6, 1_500);
        new AssuranceVault(admin, usdc);
    }

    function test_constructor_reverts() public {
        vm.expectRevert(AssuranceVault.ZeroAddress.selector);
        new AssuranceVault(address(0), usdc);
        vm.expectRevert(AssuranceVault.ZeroAddress.selector);
        new AssuranceVault(admin, IERC20(address(0)));
    }

    // ── depositLevy ─────────────────────────────────────────────────────────────────────

    function test_depositLevy_pullsAndBooks() public {
        _fund(levySource, 1_000e6);
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.LevyReceived(levySource, 400e6, SRC_PRIMARY);
        vm.prank(levySource);
        vault.depositLevy(400e6, SRC_PRIMARY);

        assertEq(usdc.balanceOf(address(vault)), 400e6, "vault balance");
        assertEq(usdc.balanceOf(levySource), 600e6, "pulled from caller");
        assertEq(vault.totalLevies(), 400e6, "booked");
        assertEq(vault.totalAssets(), 400e6, "assets");
        assertEq(vault.totalSupply(), 0, "levies mint no shares");

        vm.prank(levySource);
        vault.depositLevy(100e6, "RESALE");
        assertEq(vault.totalLevies(), 500e6, "accumulates");
    }

    function test_depositLevy_zeroIsNoop() public {
        vm.recordLogs();
        vm.prank(levySource);
        vault.depositLevy(0, SRC_PRIMARY);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 0, "no events");
        assertEq(vault.totalLevies(), 0, "nothing booked");
    }

    function test_depositLevy_revertsForNonLevyRole() public {
        _fund(stranger, 10e6);
        vm.prank(stranger);
        usdc.approve(address(vault), 10e6);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.LEVY_ROLE)
        );
        vm.prank(stranger);
        vault.depositLevy(10e6, SRC_PRIMARY);
    }

    function test_depositLevy_revertsWithoutFundsOrAllowance() public {
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, levySource, 0, 5e6)
        );
        vm.prank(levySource);
        vault.depositLevy(5e6, SRC_PRIMARY);

        vm.prank(admin);
        vault.grantRole(Roles.LEVY_ROLE, stranger);
        _fund(stranger, 5e6);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(vault), 0, 5e6)
        );
        vm.prank(stranger);
        vault.depositLevy(5e6, SRC_PRIMARY);
    }

    function test_depositLevy_accruesToLiquidityProviders() public {
        _deposit(lp1, 10_000e6);
        uint256 before = vault.previewRedeem(vault.balanceOf(lp1));
        _levy(500e6);
        uint256 afterLevy = vault.previewRedeem(vault.balanceOf(lp1));
        assertGt(afterLevy, before, "share price rose");
        // the LP owns all but the virtual 1e6 shares: it captures the levy minus rounding dust
        assertApproxEqAbs(afterLevy, 10_500e6, 1, "LP is credited the levy");
    }

    // ── cover ───────────────────────────────────────────────────────────────────────────

    function test_cover_paysRequestedWithinCap() public {
        _deposit(lp1, 1_000_000e6); // cap = min(250k, 15% × 1M = 150k) = 150k
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.Covered(CLAIM, claimant, 10_000e6, 10_000e6);
        vm.prank(coverer);
        uint256 paid = vault.cover(CLAIM, claimant, 10_000e6);

        assertEq(paid, 10_000e6, "paid in full");
        assertEq(usdc.balanceOf(claimant), 10_000e6, "claimant");
        assertEq(usdc.balanceOf(address(vault)), 990_000e6, "vault");
        assertEq(vault.totalCovered(), 10_000e6, "booked");
        (bool processed, uint256 amount) = vault.claimOf(CLAIM);
        assertTrue(processed, "claim processed");
        assertEq(amount, 10_000e6, "claim amount");
    }

    function test_cover_cappedByRelativeCap() public {
        _deposit(lp1, 1_000_000e6);
        assertEq(vault.coverCap(), 150_000e6, "15% of the fund");
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.Covered(CLAIM, claimant, 400_000e6, 150_000e6);
        vm.prank(coverer);
        uint256 paid = vault.cover(CLAIM, claimant, 400_000e6);
        assertEq(paid, 150_000e6, "relative cap binds");
    }

    function test_cover_cappedByAbsoluteCap() public {
        _deposit(lp1, 10_000_000e6); // 15% = 1.5M > 250k
        assertEq(vault.coverCap(), 250_000e6, "absolute cap binds");
        vm.prank(coverer);
        uint256 paid = vault.cover(CLAIM, claimant, 2_000_000e6);
        assertEq(paid, 250_000e6, "paid at the absolute cap");
    }

    function test_cover_emptyFundPaysZeroAndClosesClaim() public {
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.Covered(CLAIM, claimant, 1_000e6, 0);
        vm.prank(coverer);
        uint256 paid = vault.cover(CLAIM, claimant, 1_000e6);
        assertEq(paid, 0, "nothing to pay");
        assertEq(vault.totalCovered(), 0, "nothing booked");
        (bool processed, uint256 amount) = vault.claimOf(CLAIM);
        assertTrue(processed, "claim closed");
        assertEq(amount, 0, "at zero");

        _deposit(lp1, 1_000_000e6);
        vm.expectRevert(abi.encodeWithSelector(AssuranceVault.ClaimAlreadyCovered.selector, CLAIM));
        vm.prank(coverer);
        vault.cover(CLAIM, claimant, 1_000e6);
    }

    function test_cover_revertsOnRepeatClaim() public {
        _deposit(lp1, 1_000_000e6);
        vm.prank(coverer);
        vault.cover(CLAIM, claimant, 1e6);
        vm.expectRevert(abi.encodeWithSelector(AssuranceVault.ClaimAlreadyCovered.selector, CLAIM));
        vm.prank(coverer);
        vault.cover(CLAIM, claimant, 1e6);

        // other claims are unaffected
        vm.prank(coverer);
        assertEq(vault.cover(keccak256("other-claim"), claimant, 1e6), 1e6, "independent claim");
        assertEq(vault.totalCovered(), 2e6, "booked twice");
    }

    function test_cover_revertsOnZeroRecipient() public {
        _deposit(lp1, 1_000e6);
        vm.expectRevert(AssuranceVault.ZeroAddress.selector);
        vm.prank(coverer);
        vault.cover(CLAIM, address(0), 1e6);
    }

    function test_cover_revertsForNonCoverRole() public {
        _deposit(lp1, 1_000e6);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, levySource, Roles.COVER_ROLE)
        );
        vm.prank(levySource);
        vault.cover(CLAIM, claimant, 1e6);
    }

    function test_cover_lowersSharePrice() public {
        _deposit(lp1, 100_000e6);
        uint256 before = vault.previewRedeem(vault.balanceOf(lp1));
        vm.prank(coverer);
        uint256 paid = vault.cover(CLAIM, claimant, 5_000e6);
        uint256 afterCover = vault.previewRedeem(vault.balanceOf(lp1));
        assertLt(afterCover, before, "LPs bear cover");
        assertApproxEqAbs(before - afterCover, paid, 1, "by the amount paid");
    }

    // ── caps ────────────────────────────────────────────────────────────────────────────

    function test_setCaps_updatesAndEmits() public {
        _deposit(lp1, 1_000_000e6);
        vm.expectEmit(false, false, false, true, address(vault));
        emit IAssuranceVault.CapsUpdated(100_000e6, 5_000);
        vm.prank(admin);
        vault.setCaps(100_000e6, 5_000);
        assertEq(vault.capAbsolute(), 100_000e6, "abs");
        assertEq(uint256(vault.capBps()), 5_000, "bps");
        assertEq(vault.coverCap(), 100_000e6, "min(100k, 500k)");

        uint256 maxAbs = vault.MAX_CAP_ABSOLUTE();
        vm.prank(admin);
        vault.setCaps(maxAbs, 0); // relative cap 0 switches cover off
        assertEq(vault.coverCap(), 0, "cover off");
        vm.prank(coverer);
        assertEq(vault.cover(CLAIM, claimant, 1e6), 0, "pays nothing");
    }

    function test_setCaps_revertsAboveMaxBps() public {
        vm.expectRevert(IAssuranceVault.InvalidCaps.selector);
        vm.prank(admin);
        vault.setCaps(250_000e6, 5_001);
    }

    function test_setCaps_revertsAboveMaxAbsolute() public {
        uint256 max = vault.MAX_CAP_ABSOLUTE();
        vm.expectRevert(IAssuranceVault.InvalidCaps.selector);
        vm.prank(admin);
        vault.setCaps(max + 1, 1_500);
        vm.prank(admin);
        vault.setCaps(max, 1_500);
        assertEq(vault.capAbsolute(), max, "the bound itself is accepted");
    }

    function test_setCaps_revertsForNonGovernor() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, coverer, Roles.GOVERNOR_ROLE)
        );
        vm.prank(coverer);
        vault.setCaps(1, 1);
    }

    function testFuzz_coverCap_formula(uint256 assets, uint256 capAbs, uint16 capBps) public {
        assets = bound(assets, 0, 1e18);
        capAbs = bound(capAbs, 0, vault.MAX_CAP_ABSOLUTE());
        capBps = uint16(bound(capBps, 0, 5_000));
        vm.prank(admin);
        vault.setCaps(capAbs, capBps);
        if (assets > 0) _deposit(lp1, assets);
        uint256 rel = assets * capBps / 10_000;
        assertEq(vault.coverCap(), capAbs < rel ? capAbs : rel, "min(capAbsolute, capBps x totalAssets / 1e4)");
    }

    // ── ERC-4626 flows ──────────────────────────────────────────────────────────────────

    function test_depositAndRedeem_events() public {
        _fund(lp1, 1_000e6);
        vm.prank(lp1);
        usdc.approve(address(vault), 1_000e6);
        uint256 expectedShares = vault.previewDeposit(1_000e6);
        assertEq(expectedShares, 1_000e6 * 1e6, "first deposit: 1e6 shares per base unit");
        vm.expectEmit(true, true, false, true, address(vault));
        emit IERC4626.Deposit(lp1, lp1, 1_000e6, expectedShares);
        vm.prank(lp1);
        uint256 shares = vault.deposit(1_000e6, lp1);
        assertEq(shares, expectedShares, "shares");

        _openExit(lp1);
        vm.expectEmit(true, true, true, true, address(vault));
        emit IERC4626.Withdraw(lp1, lp2, lp1, 1_000e6, shares);
        vm.prank(lp1);
        uint256 assets = vault.redeem(shares, lp2, lp1);
        assertEq(assets, 1_000e6, "sole LP redeems in full");
        assertEq(usdc.balanceOf(lp2), assets, "receiver paid");
        assertEq(vault.balanceOf(lp1), 0, "shares burned");
    }

    function test_mintAndWithdraw() public {
        _fund(lp1, 5_000e6);
        vm.prank(lp1);
        usdc.approve(address(vault), type(uint256).max);
        vm.prank(lp1);
        uint256 paidIn = vault.mint(2_000e12, lp1);
        assertEq(paidIn, 2_000e6, "mint 2,000 shares-units costs $2,000");
        assertEq(vault.maxWithdraw(lp1), 0, "nothing withdrawable before an exit window");
        _openExit(lp1);
        uint256 maxOut = vault.maxWithdraw(lp1);
        assertGt(maxOut, 0, "withdrawable inside the window");
        vm.prank(lp1);
        uint256 burned = vault.withdraw(maxOut, lp1, lp1);
        assertLe(burned, 2_000e12, "never burns more than held");
        assertLe(maxOut, paidIn, "never withdraws more than paid in");
        assertEq(usdc.balanceOf(lp1), 3_000e6 + maxOut, "balance");
    }

    function test_redeemOnBehalfNeedsAllowance() public {
        uint256 shares = _deposit(lp1, 100e6);
        _openExit(lp1); // the owner's window governs, whoever calls
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, stranger, 0, shares)
        );
        vm.prank(stranger);
        vault.redeem(shares, stranger, lp1);

        vm.prank(lp1);
        vault.approve(stranger, shares);
        vm.prank(stranger);
        vault.redeem(shares, lp1, lp1);
        assertEq(vault.balanceOf(lp1), 0, "redeemed by approved operator to the owner");
    }

    function test_deposit_revertsWhenNoSharesWouldBeMinted() public {
        _fund(lp1, 1e6);
        vm.prank(lp1);
        usdc.approve(address(vault), 1e6);
        vm.expectRevert(AssuranceVault.ZeroShares.selector);
        vm.prank(lp1);
        vault.deposit(0, lp1);

        // a fund holding levies but no LP shares prices a share above dust
        _levy(10_000_000e6);
        assertEq(vault.previewDeposit(1), 0, "1 base unit buys no share");
        vm.expectRevert(AssuranceVault.ZeroShares.selector);
        vm.prank(lp1);
        vault.deposit(1, lp1);
        assertEq(usdc.balanceOf(lp1), 1e6, "nothing taken");
    }

    /// @notice First-depositor inflation attack: donating to the vault to skew the share price costs
    ///         the attacker far more than the victim loses.
    function test_inflationAttackIsUnprofitable() public {
        address attacker = makeAddr("attacker");
        _fund(attacker, 10_000e6 + 1);
        vm.startPrank(attacker);
        usdc.approve(address(vault), 1);
        vault.deposit(1, attacker);
        assertTrue(usdc.transfer(address(vault), 10_000e6), "donation");
        vm.stopPrank();

        uint256 victimShares = _deposit(lp1, 1_000e6);
        assertGt(victimShares, 0, "victim still gets shares");
        uint256 victimValue = vault.previewRedeem(victimShares);
        assertGe(victimValue, 1_000e6 - 1_000e6 / 100_000, "victim loses < 0.001%");
        uint256 attackerValue = vault.previewRedeem(vault.balanceOf(attacker));
        assertLt(attackerValue, 10_000e6 + 1, "attacker loses money");
    }

    function test_supportsInterface() public view {
        assertTrue(vault.supportsInterface(type(IAssuranceVault).interfaceId), "IAssuranceVault");
        assertTrue(vault.supportsInterface(type(IAccessControl).interfaceId), "AccessControl");
        assertTrue(vault.supportsInterface(0x01ffc9a7), "ERC-165");
        assertFalse(vault.supportsInterface(0xffffffff), "invalid");
    }

    // ── Reentrancy ──────────────────────────────────────────────────────────────────────

    function test_reentrancy_everyTokenPathIsGuarded() public {
        HookToken hook = new HookToken();
        AssuranceVault v = new AssuranceVault(admin, IERC20(address(hook)));
        // the hook token itself holds every role, so only the reentrancy guard can stop it
        vm.startPrank(admin);
        v.grantRole(Roles.LEVY_ROLE, address(hook));
        v.grantRole(Roles.COVER_ROLE, address(hook));
        v.grantRole(Roles.LEVY_ROLE, levySource);
        v.grantRole(Roles.COVER_ROLE, coverer);
        vm.stopPrank();
        hook.mint(lp1, 1_000_000e6);
        hook.mint(levySource, 1_000_000e6);
        hook.mint(address(hook), 1_000_000e6);
        vm.prank(address(hook));
        hook.approve(address(v), type(uint256).max);
        vm.prank(lp1);
        hook.approve(address(v), type(uint256).max);
        vm.prank(levySource);
        hook.approve(address(v), type(uint256).max);

        // deposit → transferFrom hook → cover
        hook.arm(address(v), abi.encodeCall(IAssuranceVault.cover, (CLAIM, address(hook), 1)));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(lp1);
        v.deposit(100e6, lp1);

        // control: the same deposit with the hook disarmed succeeds
        hook.arm(address(v), abi.encodeCall(IERC4626.totalAssets, ()));
        vm.prank(lp1);
        uint256 shares = v.deposit(100e6, lp1);
        assertGt(shares, 0, "control deposit");
        vm.prank(lp1);
        v.requestExit();
        vm.warp(block.timestamp + v.exitCooldown());

        // depositLevy → transferFrom hook → deposit
        hook.arm(address(v), abi.encodeCall(IERC4626.deposit, (1e6, address(hook))));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(levySource);
        v.depositLevy(1e6, SRC_PRIMARY);

        // redeem → transfer hook → depositLevy
        hook.arm(address(v), abi.encodeCall(IAssuranceVault.depositLevy, (1e6, SRC_PRIMARY)));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(lp1);
        v.redeem(shares / 2, lp1, lp1);

        // cover → transfer hook → withdraw
        hook.arm(address(v), abi.encodeCall(IERC4626.withdraw, (0, address(hook), address(hook))));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(coverer);
        v.cover(CLAIM, claimant, 1e6);
    }

    // ── Fuzz: properties ────────────────────────────────────────────────────────────────

    /// @notice A levy never lowers the share price, never changes the share supply, and adds exactly
    ///         its amount to the fund.
    function testFuzz_levyNeverDecreasesSharePrice(uint256 lpAmount, uint256 coverAmount, uint256 levy) public {
        lpAmount = bound(lpAmount, 0, 1e15);
        if (lpAmount > 0) _deposit(lp1, lpAmount);
        coverAmount = bound(coverAmount, 0, lpAmount);
        if (coverAmount > 0) {
            vm.prank(coverer);
            vault.cover(CLAIM, claimant, coverAmount);
        }
        levy = bound(levy, 0, 1e15);

        uint256 priceBefore = _sharePriceWad();
        uint256 unitBefore = vault.convertToAssets(1e12);
        uint256 lpBefore = vault.previewRedeem(vault.balanceOf(lp1));
        uint256 assetsBefore = vault.totalAssets();
        uint256 supplyBefore = vault.totalSupply();

        _levy(levy);

        assertGe(_sharePriceWad(), priceBefore, "share price never falls on a levy");
        assertGe(vault.convertToAssets(1e12), unitBefore, "convertToAssets never falls");
        assertGe(vault.previewRedeem(vault.balanceOf(lp1)), lpBefore, "LP position never falls");
        assertEq(vault.totalAssets(), assetsBefore + levy, "assets += levy");
        assertEq(vault.totalSupply(), supplyBefore, "no shares minted");
        assertEq(vault.totalLevies(), levy, "levies booked");
    }

    /// @notice Cover pays exactly min(requested, coverCap, balance): never more than the cap, the
    ///         balance or the request.
    function testFuzz_coverNeverExceedsCapOrBalance(
        uint256 fundSize,
        uint256 donation,
        uint256 requested,
        uint256 capAbs,
        uint16 capBps
    ) public {
        fundSize = bound(fundSize, 0, 1e16);
        donation = bound(donation, 0, 1e16);
        capAbs = bound(capAbs, 0, vault.MAX_CAP_ABSOLUTE());
        capBps = uint16(bound(capBps, 0, 5_000));
        vm.prank(admin);
        vault.setCaps(capAbs, capBps);
        if (fundSize > 0) _deposit(lp1, fundSize);
        if (donation > 0) _fund(address(vault), donation);

        uint256 cap = vault.coverCap();
        uint256 balance = usdc.balanceOf(address(vault));
        vm.prank(coverer);
        uint256 paid = vault.cover(CLAIM, claimant, requested);

        uint256 expected = requested < cap ? requested : cap;
        if (balance < expected) expected = balance;
        assertEq(paid, expected, "paid == min(requested, cap, balance)");
        assertLe(paid, cap, "never above the cap");
        assertLe(paid, balance, "never above the balance");
        assertLe(paid, requested, "never above the request");
        assertLe(paid, capAbs, "never above the absolute cap");
        assertLe(paid, balance * capBps / 10_000, "never above the relative cap");
        assertEq(usdc.balanceOf(claimant), paid, "claimant received paid");
        assertEq(usdc.balanceOf(address(vault)), balance - paid, "vault paid out exactly paid");
        assertEq(vault.totalCovered(), paid, "booked");
    }

    /// @notice Depositing then redeeming every share never pays out more than was deposited, and the
    ///         round trip never takes value from existing LPs.
    function testFuzz_depositRedeemRoundTripNeverCreatesValue(
        uint256 existing,
        uint256 levy,
        uint256 coverAmount,
        uint256 amount
    ) public {
        existing = bound(existing, 0, 1e15);
        if (existing > 0) _deposit(lp1, existing);
        _levy(bound(levy, 0, 1e15));
        coverAmount = bound(coverAmount, 0, vault.totalAssets());
        if (coverAmount > 0) {
            vm.prank(coverer);
            vault.cover(CLAIM, claimant, coverAmount);
        }
        amount = bound(amount, 1, 1e15);
        if (vault.previewDeposit(amount) == 0) {
            _fund(lp2, amount);
            vm.prank(lp2);
            usdc.approve(address(vault), amount);
            vm.expectRevert(AssuranceVault.ZeroShares.selector);
            vm.prank(lp2);
            vault.deposit(amount, lp2);
            return;
        }

        uint256 lp1Before = vault.previewRedeem(vault.balanceOf(lp1));
        uint256 shares = _deposit(lp2, amount);
        _openExit(lp2);
        vm.prank(lp2);
        uint256 out = vault.redeem(shares, lp2, lp2);

        assertLe(out, amount, "round trip never creates value");
        assertGe(vault.previewRedeem(vault.balanceOf(lp1)), lp1Before, "existing LP not diluted");
    }

    /// @notice Minting shares then withdrawing the maximum never pays out more than was paid in.
    function testFuzz_mintWithdrawRoundTripNeverCreatesValue(uint256 existing, uint256 levy, uint256 shares)
        public
    {
        existing = bound(existing, 0, 1e15);
        if (existing > 0) _deposit(lp1, existing);
        _levy(bound(levy, 0, 1e15));
        shares = bound(shares, 1, 1e27);

        uint256 cost = vault.previewMint(shares);
        _fund(lp2, cost);
        vm.startPrank(lp2);
        usdc.approve(address(vault), cost);
        uint256 paidIn = vault.mint(shares, lp2);
        vault.requestExit();
        vm.warp(block.timestamp + vault.exitCooldown());
        uint256 maxOut = vault.maxWithdraw(lp2);
        vault.withdraw(maxOut, lp2, lp2);
        vm.stopPrank();

        assertEq(paidIn, cost, "preview matches");
        assertLe(maxOut, paidIn, "never withdraws more than paid in");
        assertEq(usdc.balanceOf(lp2), maxOut, "received");
    }

    /// @notice Random deposits, levies, cover and redemptions: the fund can always pay every LP what
    ///         its shares are worth, and the books balance.
    function testFuzz_solvencyAndBookkeeping(uint256 seed) public {
        address[3] memory lps = [lp1, lp2, stranger];
        uint256 deposited;
        uint256 withdrawn;
        uint256 levies;
        uint256 covered;
        for (uint256 i = 0; i < 10; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            address who = lps[r % 3];
            uint256 op = (r >> 8) % 4;
            uint256 amount = bound(r >> 16, 1, 1e13);
            if (op == 0) {
                if (vault.previewDeposit(amount) == 0) continue; // dust: rejected with ZeroShares
                _deposit(who, amount);
                deposited += amount;
            } else if (op == 1) {
                _levy(amount);
                levies += amount;
            } else if (op == 2) {
                vm.prank(coverer);
                covered += vault.cover(keccak256(abi.encode("claim", i)), claimant, amount);
            } else {
                uint256 bal = vault.balanceOf(who);
                if (bal == 0) continue;
                _openExit(who);
                vm.prank(who);
                withdrawn += vault.redeem(bal % 2 == 0 ? bal : bal / 2 + 1, who, who);
            }
        }
        uint256 owed;
        for (uint256 i = 0; i < lps.length; ++i) {
            owed += vault.previewRedeem(vault.balanceOf(lps[i]));
        }
        assertLe(owed, vault.totalAssets(), "LP claims never exceed the fund");
        assertEq(vault.totalAssets(), deposited + levies - covered - withdrawn, "books balance");
        assertEq(vault.totalLevies(), levies, "levies");
        assertEq(vault.totalCovered(), covered, "covered");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    function _deposit(address lp, uint256 amount) internal returns (uint256 shares) {
        _fund(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        shares = vault.deposit(amount, lp);
        vm.stopPrank();
    }

    /// @dev Requests an exit for `lp` and waits out the cooldown (withdrawals are two-step).
    function _openExit(address lp) internal {
        vm.prank(lp);
        vault.requestExit();
        vm.warp(block.timestamp + vault.exitCooldown());
    }

    function _levy(uint256 amount) internal {
        if (amount > 0) _fund(levySource, amount);
        vm.prank(levySource);
        vault.depositLevy(amount, SRC_PRIMARY);
    }

    /// @dev Exact share price including the virtual offset, 1e18-scaled: (assets + 1) / (supply + 1e6).
    function _sharePriceWad() internal view returns (uint256) {
        return (vault.totalAssets() + 1) * 1e18 / (vault.totalSupply() + 1e6);
    }
}
