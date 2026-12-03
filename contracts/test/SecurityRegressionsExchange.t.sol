// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ExchangeTestBase, BlocklistUSDC} from "./CapacityExchange.t.sol";
import {CapacityExchange} from "../contracts/exchange/CapacityExchange.sol";
import {ICapacityExchange, ExchangeParams, Position, Source} from "../contracts/interfaces/ICapacityExchange.sol";
import {ProviderKind} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";

/// @notice Regression tests for the security review of CapacityExchange (findings 1, 2, 4, 5, 6, 7, 8, 15 and
///         the exchange half of 20). Each test states the property the fix restores; the same properties run
///         against the reviewed code failed (scratchpad run, see the fix report).
contract SecurityRegressionsExchangeTest is ExchangeTestBase {
    bytes32 internal keyG4;
    bytes32 internal keyG2;
    address internal mallory; // a qualified Local G4 provider
    address internal wallet; // mallory's second wallet, an unregistered buyer

    function setUp() public override {
        super.setUp();
        keyG4 = DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0);
        keyG2 = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        mallory = localG4;
        wallet = makeAddr("mallory's second wallet");
        _setReference(keyG4, P062); // the G4 market: $0.62 / M dTok
    }

    /// @dev Collateral the exchange requires for a primary fill of `lots` of `seriesId` at `price` (default
    ///      exposure at the key's reference price, the fix's third collateral term).
    function _exposure(uint256 seriesId, uint64 price, uint64 lots) internal view returns (uint256) {
        ExchangeParams memory p = _params();
        uint256 ref = exchange.referencePrice(_series(seriesId).indexKey);
        (,, uint256 ip) = DGT.imbalance(0, price, ref, p.adderAlphaBps, p.adderFloor);
        uint256 dTok = uint256(lots) * _series(seriesId).lotDTok;
        return (dTok * (ip + 1) + 999_999) / 1_000_000;
    }

    /// @dev Mallory sells `lots` of `seriesId` at `price` to its own wallet, topping its collateral up to
    ///      exactly what the exchange requires; nothing is delivered and the report prices the shortfall at
    ///      `spot`. Returns what the pair paid in during the call (deposit + purchase) and what it got out
    ///      (redemption); the collateral left with the exchange is counted by the caller.
    function _selfDealDefault(uint256 seriesId, uint64 price, uint64 lots, uint64 spot)
        internal
        returns (uint256 paidIn, uint256 paidOut)
    {
        uint256 collateral = _exposure(seriesId, price, lots);
        uint256 byRate = DGT.bps(_notional(seriesId, price, lots), 2_000);
        if (byRate > collateral) collateral = byRate;
        if (collateral < 25 * USD) collateral = 25 * USD;
        uint256 before = _deposited(mallory);
        if (before < collateral) {
            _depositCollateral(mallory, collateral - before);
            paidIn = collateral - before;
        }
        uint256 askId = _placeAsk(mallory, seriesId, price, lots);
        paidIn += _buy(wallet, askId, lots);
        _warpToEnd(seriesId);
        _report(seriesId, mallory, 0, spot);
        _settle(seriesId, mallory);
        vm.prank(wallet);
        paidOut = exchange.redeem(seriesId, lots);
    }

    // ── Findings 1 and 15: a self-dealt default must not draw on the Assurance Fund ──────────────────────

    function test_F1_tickPricedAskIsRefusedAgainstTheReference() public {
        _depositCollateral(mallory, 25 * USD);
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.PriceBelowReference.selector, uint64(1_000), P062));
        vm.prank(mallory);
        exchange.placeAsk(hG4, 1_000, 60_000, Source.Primary);
        // the lowest accepted price is 70% of the reference
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.PriceBelowReference.selector, uint64(433_000), P062));
        vm.prank(mallory);
        exchange.placeAsk(hG4, 433_000, 1, Source.Primary);
        _placeAsk(mallory, hG4, 434_000, 1);
    }

    function test_F1_noReferencePriceNoPrimaryTrade() public {
        _setReference(keyG4, 0);
        _depositCollateral(mallory, 25 * USD);
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.NoReferencePrice.selector, keyG4));
        vm.prank(mallory);
        exchange.placeAsk(hG4, P062, 1, Source.Primary);
        // a resale ask or a bid needs no reference
        uint256 bidId = _placeBid(buyer1, hG4, P062, 1);
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.NoReferencePrice.selector, keyG4));
        vm.prank(mallory);
        exchange.sell(bidId, 1, Source.Primary);
    }

    /// @dev The reviewer's PoC (60,000 lots at the $0.001 tick on the $25 Local minimum, d = 0): even where
    ///      the tick is the reference, the fill needs the default exposure as collateral ($9,000.036), so the
    ///      pair cannot open the claim on $25, and once fully collateralised the default costs the pair its fee.
    function test_F1_tickPriceSelfDeal_needsTheWholeImbalanceAsCollateral() public {
        _fundVault(lp, 50_000 * USD);
        uint256 fund0 = vault.totalAssets();
        _setReference(keyG4, 1_000);
        _depositCollateral(mallory, 25 * USD);
        uint256 askId = _placeAsk(mallory, hG4, 1_000, 60_000); // the 20% rate on $36 is under the $25 minimum
        (,, uint256 total) = exchange.quoteBuy(askId, 60_000);
        _fund(wallet, total);
        vm.startPrank(wallet);
        usdc.approve(address(exchange), total);
        // 36,000,000,000 dTok × ($0.25 floor + $0.000001) = $9,000.036
        vm.expectRevert(
            abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 25 * USD, 9_000_036_000)
        );
        exchange.buy(askId, 60_000, total);
        vm.stopPrank();
        vm.prank(mallory);
        exchange.cancel(askId);

        (uint256 paidIn, uint256 paidOut) = _selfDealDefault(hG4, 1_000, 60_000, 1_000);
        uint256 spent = 25 * USD + paidIn;
        uint256 kept = paidOut + _deposited(mallory);
        assertEq(_position(hG4, mallory).vaultCovered, 0, "the fund pays nothing");
        assertLe(kept, spent, "the pair gets back less than it spent");
        assertEq(spent - kept, 2_160_000, "the pair loses the 6% buyer fee on $36");
        assertGe(vault.totalAssets(), fund0, "fund never below its value before the attack");
    }

    /// @dev Same pair at the fair G4 price ($0.62 = spot, 20,000 lots): profitable before the fix (+$1,065.60).
    function test_F1_fairPriceSelfDealIsNotProfitable() public {
        _fundVault(lp, 50_000 * USD);
        uint256 fund0 = vault.totalAssets();
        (uint256 spent, uint256 paidOut) = _selfDealDefault(hG4, P062, 20_000, P062);
        uint256 kept = paidOut + _deposited(mallory);
        assertEq(_position(hG4, mallory).vaultCovered, 0, "the fund pays nothing");
        assertLe(kept, spent, "the pair loses its fee");
        assertEq(spent - kept, DGT.bps(_notional(hG4, P062, 20_000), 600), "exactly the 6% buyer fee");
        assertGe(vault.totalAssets(), fund0, "fund never below its value before the attack");
    }

    /// @dev The reviewer's eight consecutive hourly claims, now at the lowest price the band accepts (70% of
    ///      the reference) with the spot reported at the reference: the fund ends where it started (plus levies).
    function test_F1_repeatedClaimsDoNotDrainTheFund() public {
        _fundVault(lp, 50_000 * USD);
        uint256 fund0 = vault.totalAssets();
        uint256 spent;
        uint256 kept;
        for (uint256 k = 0; k < 8; ++k) {
            uint256 sid = k == 0 ? hG4 : _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour());
            (uint256 paidIn, uint256 paidOut) = _selfDealDefault(sid, 434_000, 6_000, P062);
            spent += paidIn;
            kept += paidOut;
            assertEq(_position(sid, mallory).vaultCovered, 0, "no cover on any claim");
        }
        kept += _deposited(mallory);
        assertLe(kept, spent, "the pair loses on every claim");
        assertGe(vault.totalAssets(), fund0, "fund never below its value before the attack");
    }

    /// @dev The skeptic's variant: one deposit backing several positions opened before any of them settles.
    ///      Every fill adds its exposure, so the second fill on the same deposit is refused.
    function test_F1_parallelClaimsNeedCollateralForEachPosition() public {
        uint256 s2 = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour() + 1 hours);
        uint256 need = _exposure(hG4, P062, 15_000);
        _depositCollateral(mallory, need);
        uint256 a1 = _placeAsk(mallory, hG4, P062, 15_000);
        _buy(wallet, a1, 15_000);
        assertEq(exchange.exposureOf(mallory), need, "exposure of the first position");
        uint256 a2 = _placeAsk(mallory, s2, P062, 15_000); // the 20% rate still fits the deposit
        (,, uint256 total) = exchange.quoteBuy(a2, 15_000);
        _fund(wallet, total);
        vm.startPrank(wallet);
        usdc.approve(address(exchange), total);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, need, 2 * need));
        exchange.buy(a2, 15_000, total);
        vm.stopPrank();
    }

    /// @dev F15's numbers: 15,000 lots at the tick on $25 would draw $7,500 of cover; refused at the reference.
    function test_F15_selfDealAtTheTickIsRefused() public {
        _depositCollateral(mallory, 25 * USD);
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.PriceBelowReference.selector, uint64(1_000), P062));
        vm.prank(mallory);
        exchange.placeAsk(hG4, 1_000, 15_000, Source.Primary);
    }

    /// @dev Any price the band accepts, any size and any delivered share: with the spot at the reference, a
    ///      self-dealt position never draws cover and the pair never gets back more than it spent.
    function testFuzz_F1_selfDealtDefaultNeverDrawsCover(uint256 priceSeed, uint256 lotsSeed, uint256 dSeed) public {
        _fundVault(lp, 50_000 * USD);
        uint256 fund0 = vault.totalAssets();
        uint64 price = uint64(bound(priceSeed, 434, 2_000)) * 1_000; // $0.434 .. $2.00
        uint64 lots = uint64(bound(lotsSeed, 1, 50_000));
        uint16 d = uint16(bound(dSeed, 0, 10_000));
        uint256 collateral = _exposure(hG4, price, lots);
        uint256 byRate = DGT.bps(_notional(hG4, price, lots), 2_000);
        if (byRate > collateral) collateral = byRate;
        if (collateral < 25 * USD) collateral = 25 * USD;
        _depositCollateral(mallory, collateral);
        uint256 spent = collateral + _buy(wallet, _placeAsk(mallory, hG4, price, lots), lots);
        _warpToEnd(hG4);
        _report(hG4, mallory, d, P062);
        _settle(hG4, mallory);
        vm.prank(wallet);
        uint256 got = exchange.redeem(hG4, lots);
        uint256 kept = got + _deposited(mallory) + _bal(mallory);
        assertEq(_position(hG4, mallory).vaultCovered, 0, "no cover at spot == reference");
        assertLe(kept, spent, "never profitable");
        assertGe(vault.totalAssets(), fund0, "fund untouched");
    }

    // ── Finding 2: cheap units of a series cannot take other buyers' refunds ─────────────────────────────

    function test_F2_cheapPrimaryUnitsAreRefused() public {
        address m2 = _newProvider("mallory G2", ProviderKind.Local, DGT.G2, DGT.EUW, DGT.D2);
        _setReference(keyG2, P245);
        _depositCollateral(m2, 100 * USD);
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.PriceBelowReference.selector, uint64(5_000), P245));
        vm.prank(m2);
        exchange.placeAsk(h, 5_000, 9_900, Source.Primary);
        // the skeptic's variant: the wallet rests a tick bid and the provider sells into it as primary
        uint256 bidId = _placeBid(wallet, h, 5_000, 9_900);
        vm.expectRevert(abi.encodeWithSelector(CapacityExchange.PriceBelowReference.selector, uint64(5_000), P245));
        vm.prank(m2);
        exchange.sell(bidId, 9_900, Source.Primary);
    }

    /// @dev Variant A at the lowest price the band accepts: mallory sells 100 lots at $2.45 to an honest
    ///      buyer and 9,900 lots at $1.715 to its own wallet, then delivers nothing. The collateral for the
    ///      default exposure funds the (spot − VWAP) imbalance that the cheap units bring, so the honest buyer
    ///      still redeems its notional plus its imbalance, and the pair loses money.
    function test_F2_honestBuyerOfADefaultingSellerIsMadeWhole() public {
        address m2 = _newProvider("mallory G2", ProviderKind.Local, DGT.G2, DGT.EUW, DGT.D2);
        _setReference(keyG2, P245);
        uint256 need = _exposure(h, P245, 100) + _exposure(h, 1_715_000, 9_900);
        _depositCollateral(m2, need);
        uint256 honestAsk = _placeAsk(m2, h, P245, 100);
        uint256 victimPaid = _buy(buyer1, honestAsk, 100);
        uint256 spent = need + _buy(wallet, _placeAsk(m2, h, 1_715_000, 9_900), 9_900);
        _warpToEnd(h);
        _report(h, m2, 0, P245);
        _settle(h, m2);
        assertEq(_position(h, m2).vaultCovered, 0, "collateral paid the imbalance");
        uint256 victimGot = _redeem(buyer1, h, 100);
        assertEq(victimGot, 169_050_000, "notional $147 + imbalance 60,000,000 dTok x $0.3675");
        assertGe(victimGot, victimPaid - DGT.bps(147 * USD, 600), "victim recovers at least its notional");
        vm.prank(wallet);
        uint256 kept = exchange.redeem(h, 9_900);
        kept += _deposited(m2);
        assertLe(kept, spent, "the pair loses money");
    }

    // ── Finding 4: collateral covering a reported failure cannot leave before settlement ──────────────────

    function test_F4_withdrawingAfterAFailureReportLeavesTheImbalanceBehind() public {
        _fundVault(lp, 50_000 * USD);
        _depositCollateral(localG4, 1_000 * USD);
        _trade(localG4, hG4, P062, 500, buyer1); // $186 notional
        _warpToEnd(hG4);
        _report(hG4, localG4, 0, P062); // imbalance 300,000,000 dTok × $0.25 = $75
        (uint256 dep, uint256 req,) = exchange.collateralOf(localG4);
        assertEq(req, 75_000_300, "required includes the default exposure, not only 20% of $186");
        vm.prank(localG4);
        exchange.withdrawCollateral(dep - req);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, req, req + 1));
        vm.prank(localG4);
        exchange.withdrawCollateral(1);
        _settle(hG4, localG4);
        assertEq(_position(hG4, localG4).collateralSlashed, 75_000_000, "the seller pays the whole imbalance");
        assertEq(_position(hG4, localG4).vaultCovered, 0, "the fund pays nothing");
    }

    // ── Finding 5: a fill re-tests the maker's collateral ─────────────────────────────────────────────────

    function test_F5_buyIsRefusedWhileTheMakerIsUnderCollateralised() public {
        _setReference(keyG4, 600_000);
        uint256 b = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour() + 2 hours);
        _depositCollateral(localG4, 70 * USD);
        _trade(localG4, hG4, P062, 200, buyer1); // exposure 120,000,000 dTok × $0.250001 = $30.00012
        uint256 askB = _placeAsk(localG4, b, P062, 500);
        _warpToEnd(hG4);
        _report(hG4, localG4, 0, 650_000);
        _settle(hG4, localG4); // slashes 120,000,000 × $0.28 = $33.60
        (uint256 dep,,) = exchange.collateralOf(localG4);
        assertEq(dep, 36_400_000, "$70 - $33.60");
        (,, uint256 total) = exchange.quoteBuy(askB, 500);
        _fund(buyer2, total);
        vm.startPrank(buyer2);
        usdc.approve(address(exchange), total);
        // 500 lots: 300,000,000 dTok × $0.250001 = $75.0003 > $36.40
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, dep, 75_000_300));
        exchange.buy(askB, 500, total);
        vm.stopPrank();
        _depositCollateral(localG4, 75_000_300 - dep);
        vm.prank(buyer2);
        exchange.buy(askB, 500, total);
        assertEq(uint256(_position(b, localG4).lots), 500, "filled once collateralised");
    }

    // ── Finding 6: governance parameters are bounded ──────────────────────────────────────────────────────

    function test_F6_adderFloorMinimumCollateralAndGraceAreBounded() public {
        ExchangeParams memory base = _params();
        ExchangeParams memory p = base;
        p.adderFloor = type(uint64).max;
        vm.expectRevert(ICapacityExchange.InvalidParams.selector);
        vm.prank(admin);
        exchange.setParams(p);
        p = base;
        p.minCollateralDataCenter = type(uint128).max;
        vm.expectRevert(ICapacityExchange.InvalidParams.selector);
        vm.prank(admin);
        exchange.setParams(p);
        p = base;
        p.reportGrace = 0;
        vm.expectRevert(ICapacityExchange.InvalidParams.selector);
        vm.prank(admin);
        exchange.setParams(p);
        assertEq(uint256(exchange.MAX_ADDER_FLOOR()), 10_000_000, "$10 / M dTok");
        assertEq(uint256(exchange.MIN_REPORT_GRACE()), 1 hours, "an hour for the attestors");
    }

    // ── Finding 8: the resting orders of a series can be read in pages ────────────────────────────────────

    function test_F8_activeOrderIdsInPages() public {
        uint256[] memory bids = new uint256[](5);
        for (uint256 i = 0; i < 5; ++i) {
            bids[i] = _placeBid(buyer1, hG4, 1_000, 1);
        }
        vm.prank(buyer1);
        exchange.cancel(bids[1]);
        assertEq(exchange.activeOrderCount(hG4), 4, "count");
        uint256[] memory seen = new uint256[](4);
        uint256 n;
        for (uint256 offset = 0; offset < 6; offset += 2) {
            uint256[] memory page = exchange.activeOrderIdsPage(hG4, offset, 2);
            assertLe(page.length, 2, "page size");
            for (uint256 j = 0; j < page.length; ++j) {
                for (uint256 k = 0; k < n; ++k) {
                    assertTrue(seen[k] != page[j], "no duplicates");
                }
                assertTrue(page[j] != bids[1], "cancelled order not listed");
                seen[n++] = page[j];
            }
        }
        assertEq(n, 4, "pages cover every resting order");
        assertEq(exchange.activeOrderIdsPage(hG4, 4, 2).length, 0, "empty past the end");
        assertEq(exchange.activeOrderIdsPage(hG4, 1, type(uint256).max).length, 3, "an unbounded limit is clamped");
        assertEq(exchange.activeOrderIdsPage(hG4, type(uint256).max, 10).length, 0, "any offset is safe");
    }

    /// @dev With 600 resting dust bids a page of 20 ids stays cheap; the full list costs over ten times more.
    function test_F8_aPageIsCheapWhateverTheBookSize() public {
        for (uint256 i = 0; i < 600; ++i) {
            _placeBid(buyer1, hG4, 1_000, 1);
        }
        uint256 g = gasleft();
        uint256[] memory page = exchange.activeOrderIdsPage(hG4, 580, 20);
        uint256 pageGas = g - gasleft();
        g = gasleft();
        uint256[] memory all = exchange.activeOrderIds(hG4);
        uint256 allGas = g - gasleft();
        assertEq(page.length, 20, "last page");
        assertEq(page[19], all[599], "same order as the full list");
        assertLe(pageGas, 60_000, "a page of 20 ids");
        assertGt(allGas, 10 * pageGas, "the full list grows with the book");
    }

    // ── Finding 20 (exchange half): no redemption beyond the lots the series sold ─────────────────────────

    function test_F20_unitsMintedOutsideATradeCannotDrawOnThePool() public {
        _depositCollateral(dcG2, 5_000 * USD);
        _trade(dcG2, h, P245, 10, buyer1);
        _warpToEnd(h);
        _report(h, dcG2, 0, P245);
        _settle(h, dcG2);
        vm.startPrank(admin);
        token.grantRole(Roles.MINTER_ROLE, admin);
        token.mint(admin, h, 1_000);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientRemaining.selector, 1_000, 10));
        exchange.redeem(h, 1_000);
        vm.stopPrank();
        uint256 pool = _book(h).buyerPool;
        assertEq(_redeem(buyer1, h, 10), pool, "the real holder still redeems the whole pool");
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientRemaining.selector, 1, 0));
        vm.prank(admin);
        exchange.redeem(h, 1);
    }
}

/// @notice Finding 7: a settlement token that refuses the treasury stops neither trading nor settlement.
contract SecurityRegressionsTreasuryTest is ExchangeTestBase {
    function _deployUsdc() internal override {
        vm.prank(admin);
        usdc = new BlocklistUSDC();
    }

    function test_F7_blockedTreasuryAccruesAndIsSweptLater() public {
        _depositCollateral(dcG2, 5_000 * USD);
        BlocklistUSDC(address(usdc)).setBlocked(treasury, true);
        // primary buy: $14.70 notional, fee $0.882 of which levy $0.0588 → $0.8232 accrued
        uint256 askId = _placeAsk(dcG2, h, P245, 10);
        (,, uint256 total) = exchange.quoteBuy(askId, 10);
        _fund(buyer1, total);
        vm.prank(buyer1);
        usdc.approve(address(exchange), total);
        vm.expectEmit(false, false, false, true, address(exchange));
        emit CapacityExchange.TreasuryFeeAccrued(823_200);
        vm.prank(buyer1);
        exchange.buy(askId, 10, total);
        _warpToEnd(h);
        _report(h, dcG2, 10_000, P245);
        _settle(h, dcG2); // seller fee $0.441 of which levy $0.0588 → $0.3822 accrued
        assertTrue(_book(h).finalized, "settled while the treasury is blocked");
        assertEq(exchange.treasuryAccrued(), 823_200 + 382_200, "fees held for the treasury");
        uint256[] memory ids = new uint256[](1);
        ids[0] = h;
        address[] memory sellers = new address[](1);
        sellers[0] = dcG2;
        assertEq(_bal(address(exchange)), _accounted(ids, sellers) + exchange.treasuryAccrued(), "books balance");

        vm.expectRevert(abi.encodeWithSelector(BlocklistUSDC.Blocked.selector, treasury));
        exchange.sweepTreasury();
        address newTreasury = makeAddr("new treasury");
        vm.prank(admin);
        exchange.setTreasury(newTreasury);
        vm.expectEmit(true, false, false, true, address(exchange));
        emit CapacityExchange.TreasuryFeesSwept(newTreasury, 1_205_400);
        vm.prank(stranger);
        exchange.sweepTreasury();
        assertEq(_bal(newTreasury), 1_205_400, "swept to the current treasury");
        assertEq(exchange.treasuryAccrued(), 0, "nothing left");
        vm.expectRevert(ICapacityExchange.ZeroAmount.selector);
        exchange.sweepTreasury();
    }
}
