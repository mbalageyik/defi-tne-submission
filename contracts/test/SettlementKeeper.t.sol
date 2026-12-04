// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ExchangeFixtures} from "./utils/Fixtures.sol";
import {SettlementKeeper} from "../contracts/keeper/SettlementKeeper.sol";
import {
    ICapacityExchange,
    ExchangeParams,
    Position,
    SeriesBook
} from "../contracts/interfaces/ICapacityExchange.sol";
import {ICapacityToken} from "../contracts/interfaces/ICapacityToken.sol";
import {ProviderKind} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";

/// @notice SettlementKeeper: checkUpkeep lists exactly the (series, seller) pairs settleSeller accepts,
///         performUpkeep settles them one by one without letting a failing pair block the others.
contract SettlementKeeperTest is ExchangeFixtures {
    uint64 internal constant PRICE = 620_000; // $0.62 / M dTok on the G4 tick
    uint64 internal constant LOTS = 10; // 10 H lots = 6,000,000 dTok, $3.72 notional

    address internal sellerA; // Local · EUW · G4 · D0
    address internal sellerB;
    address internal sellerC;
    address internal buyer;
    address internal stranger;

    /// @dev Three consecutive G4.EUW.D0.H series starting at T0 + 1 h, + 2 h and + 3 h.
    uint256 internal s1;
    uint256 internal s2;
    uint256 internal s3;

    function setUp() public override {
        super.setUp();
        sellerA = _newProvider("Lisbon Homelab", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        sellerB = _newProvider("Ostrava GPU Co-op", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        sellerC = _newProvider("Porto Rack", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        buyer = makeAddr("Atlas Robotics");
        stranger = makeAddr("stranger");
        uint64 start = _nextHour();
        s1 = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, start);
        s2 = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, start + 1 hours);
        s3 = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, start + 2 hours);
        _depositCollateral(sellerA, 100 * USD);
        _depositCollateral(sellerB, 100 * USD);
        _depositCollateral(sellerC, 100 * USD);
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    /// @dev `seller` sells LOTS of `seriesId` at PRICE to `buyer`.
    function _trade(address seller, uint256 seriesId) internal {
        _buy(buyer, _placeAsk(seller, seriesId, PRICE, LOTS), LOTS);
    }

    function _check(uint256 fromSeriesId, uint256 toSeriesId, uint256 maxItems)
        internal
        view
        returns (bool needed, uint256[] memory ids, address[] memory sellers)
    {
        bytes memory performData;
        (needed, performData) = keeper.checkUpkeep(abi.encode(fromSeriesId, toSeriesId, maxItems));
        (ids, sellers) = abi.decode(performData, (uint256[], address[]));
        assertEq(ids.length, sellers.length, "pairs");
        assertEq(needed, ids.length != 0, "upkeepNeeded iff something is listed");
    }

    function _assertPair(uint256[] memory ids, address[] memory sellers, uint256 i, uint256 id, address seller)
        internal
        pure
    {
        assertEq(ids[i], id, "series of pair");
        assertEq(sellers[i], seller, "seller of pair");
    }

    function _pairs(uint256 id0, address seller0, uint256 id1, address seller1, uint256 id2, address seller2)
        internal
        pure
        returns (bytes memory)
    {
        uint256[] memory ids = new uint256[](3);
        address[] memory sellers = new address[](3);
        (ids[0], ids[1], ids[2]) = (id0, id1, id2);
        (sellers[0], sellers[1], sellers[2]) = (seller0, seller1, seller2);
        return abi.encode(ids, sellers);
    }

    // ── Construction ────────────────────────────────────────────────────────────────────

    function test_constructor_wiring() public view {
        assertEq(address(keeper.exchange()), address(exchange), "exchange");
        assertEq(address(keeper.token()), address(token), "token");
        assertEq(address(keeper.oracle()), address(oracle), "oracle read from the exchange");
        assertEq(keeper.DEFAULT_MAX_ITEMS(), 50, "default limit");
    }

    function test_constructor_revertsOnZeroAddresses() public {
        vm.expectRevert(SettlementKeeper.ZeroAddress.selector);
        new SettlementKeeper(ICapacityExchange(address(0)), token);
        vm.expectRevert(SettlementKeeper.ZeroAddress.selector);
        new SettlementKeeper(exchange, ICapacityToken(address(0)));
    }

    // ── checkUpkeep ─────────────────────────────────────────────────────────────────────

    function test_checkUpkeep_nothingDue() public {
        (bool needed,,) = _check(0, 0, 0);
        assertFalse(needed, "series without sellers");

        _trade(sellerA, s1);
        uint256 end = _series(s1).end;
        vm.warp(end - 1);
        (needed,,) = _check(0, 0, 0);
        assertFalse(needed, "window still running");
        vm.warp(end);
        (needed,,) = _check(0, 0, 0);
        assertFalse(needed, "no report and grace running");
        vm.warp(end + 1 hours - 1);
        (needed,,) = _check(0, 0, 0);
        assertFalse(needed, "last second of grace");
    }

    function test_checkUpkeep_reportedSellersAreDueBeforeGrace() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        _warpToEnd(s1);
        _report(s1, sellerB, 9_000, PRICE);
        (bool needed, uint256[] memory ids, address[] memory sellers) = _check(0, 0, 0);
        assertTrue(needed, "a report is in");
        assertEq(ids.length, 1, "only the reported seller");
        _assertPair(ids, sellers, 0, s1, sellerB);
        // the listed pair is exactly what the exchange accepts
        exchange.settleSeller(s1, sellerB);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.ReportPending.selector, s1, sellerA, _series(s1).end + 1 hours));
        exchange.settleSeller(s1, sellerA);
    }

    function test_checkUpkeep_everySellerIsDueAfterGrace() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        vm.warp(_series(s1).end + 1 hours);
        (bool needed, uint256[] memory ids, address[] memory sellers) = _check(0, 0, 0);
        assertTrue(needed, "grace over");
        assertEq(ids.length, 2, "both sellers");
        _assertPair(ids, sellers, 0, s1, sellerA); // order of first fill
        _assertPair(ids, sellers, 1, s1, sellerB);
    }

    function test_checkUpkeep_graceFollowsTheExchangeParameters() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.reportGrace = 3 days; // the mainnet value
        vm.prank(admin);
        exchange.setParams(p);
        _trade(sellerA, s1);
        uint256 end = _series(s1).end;
        vm.warp(end + 3 days - 1);
        (bool needed,,) = _check(0, 0, 0);
        assertFalse(needed, "grace still running");
        vm.warp(end + 3 days);
        (needed,,) = _check(0, 0, 0);
        assertTrue(needed, "grace over");
    }

    function test_checkUpkeep_rangeAndLimit() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        _trade(sellerA, s2);
        _trade(sellerC, s2);
        _trade(sellerB, s3);
        vm.warp(_series(s3).end + 1 hours); // every pair due

        (, uint256[] memory ids, address[] memory sellers) = _check(0, 0, 0);
        assertEq(ids.length, 5, "everything, in series then fill order");
        _assertPair(ids, sellers, 0, s1, sellerA);
        _assertPair(ids, sellers, 1, s1, sellerB);
        _assertPair(ids, sellers, 2, s2, sellerA);
        _assertPair(ids, sellers, 3, s2, sellerC);
        _assertPair(ids, sellers, 4, s3, sellerB);

        (, ids, sellers) = _check(s2, s2, 0);
        assertEq(ids.length, 2, "one series");
        _assertPair(ids, sellers, 0, s2, sellerA);
        _assertPair(ids, sellers, 1, s2, sellerC);

        (, ids,) = _check(s2, 0, 0);
        assertEq(ids.length, 3, "to 0 reads as the last series");
        (, ids,) = _check(0, 99, 0);
        assertEq(ids.length, 5, "past the last series reads as the last");

        (, ids, sellers) = _check(0, 0, 3);
        assertEq(ids.length, 3, "maxItems");
        _assertPair(ids, sellers, 2, s2, sellerA);
        (, ids,) = _check(0, 0, 1);
        assertEq(ids.length, 1, "maxItems 1");

        (bool needed,,) = _check(s3, s2, 0);
        assertFalse(needed, "empty range");
        (needed,,) = _check(4, 0, 0);
        assertFalse(needed, "range past the last series");

        (uint256[] memory direct, address[] memory directSellers) = keeper.settleable(s1, s3, 2);
        assertEq(direct.length, 2, "settleable is the same scan");
        _assertPair(direct, directSellers, 1, s1, sellerB);
    }

    function test_checkUpkeep_defaultLimitIsFifty() public {
        // 60 sellers in one series, all due after grace: one check lists 50
        address[] memory many = new address[](60);
        for (uint256 i = 0; i < many.length; ++i) {
            many[i] = _newProvider(string.concat("homelab-", vm.toString(i)), ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
            _depositCollateral(many[i], 25 * USD);
            _buy(buyer, _placeAsk(many[i], s1, PRICE, 1), 1);
        }
        vm.warp(_series(s1).end + 1 hours);
        (, uint256[] memory ids, address[] memory sellers) = _check(0, 0, 0);
        assertEq(ids.length, 50, "DEFAULT_MAX_ITEMS");
        _assertPair(ids, sellers, 49, s1, many[49]);
        keeper.performUpkeep(abi.encode(ids, sellers));
        (, ids, sellers) = _check(0, 0, 0);
        assertEq(ids.length, 10, "the rest on the next round");
        _assertPair(ids, sellers, 0, s1, many[50]);
        keeper.performUpkeep(abi.encode(ids, sellers));
        assertTrue(exchange.seriesBook(s1).finalized, "finalized after two rounds");
    }

    function test_checkUpkeep_skipsSettledSellersAndSeries() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        _trade(sellerC, s2);
        vm.warp(_series(s2).end + 1 hours);
        exchange.settleSeller(s1, sellerA);
        (, uint256[] memory ids, address[] memory sellers) = _check(0, 0, 0);
        assertEq(ids.length, 2, "settled seller skipped");
        _assertPair(ids, sellers, 0, s1, sellerB);
        _assertPair(ids, sellers, 1, s2, sellerC);
        exchange.settleSeller(s1, sellerB);
        assertTrue(exchange.seriesBook(s1).finalized, "s1 finalized");
        (, ids, sellers) = _check(0, 0, 0);
        assertEq(ids.length, 1, "finalized series skipped");
        _assertPair(ids, sellers, 0, s2, sellerC);
    }

    // ── performUpkeep ───────────────────────────────────────────────────────────────────

    function test_performUpkeep_settlesEveryListedPair() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        _warpToEnd(s1);
        _report(s1, sellerA, 10_000, PRICE);
        _report(s1, sellerB, 5_000, 700_000);
        (bool needed, bytes memory performData) = keeper.checkUpkeep(abi.encode(0, 0, 0));
        assertTrue(needed, "both reported");

        // sellerB: refund $1.86; IP = ($0.70 − $0.62) + $0.25 floor = $0.33 on 3,000,000 dTok = $0.99
        vm.expectEmit(true, false, false, true, address(exchange));
        emit ICapacityExchange.SeriesFinalized(s1, 2_850_000, 20);
        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(2, 0);
        vm.prank(stranger); // anyone may perform
        keeper.performUpkeep(performData);

        assertTrue(exchange.positionOf(s1, sellerA).settled, "A settled");
        assertTrue(exchange.positionOf(s1, sellerB).settled, "B settled");
        (needed,) = keeper.checkUpkeep(abi.encode(0, 0, 0));
        assertFalse(needed, "nothing left");
        assertEq(usdc.balanceOf(address(keeper)), 0, "the keeper holds no funds");
    }

    function test_performUpkeep_skipsPairsSettledSinceTheCheck() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        vm.warp(_series(s1).end + 1 hours);
        (, bytes memory performData) = keeper.checkUpkeep(abi.encode(0, 0, 0));
        exchange.settleSeller(s1, sellerA); // someone else got there first

        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(1, 0);
        keeper.performUpkeep(performData);

        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(0, 0);
        keeper.performUpkeep(performData); // replaying is a no-op
    }

    function test_performUpkeep_failuresDoNotBlockTheOthers() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        uint256 end = _series(s1).end;
        vm.warp(end);
        _report(s1, sellerB, 10_000, PRICE);

        bytes memory performData = _pairs(s1, sellerA, s1, stranger, s1, sellerB);
        vm.expectEmit(true, true, false, true, address(keeper));
        emit SettlementKeeper.SettlementFailed(
            s1, sellerA, abi.encodeWithSelector(ICapacityExchange.ReportPending.selector, s1, sellerA, end + 1 hours)
        );
        vm.expectEmit(true, true, false, true, address(keeper));
        emit SettlementKeeper.SettlementFailed(
            s1, stranger, abi.encodeWithSelector(ICapacityExchange.NoPosition.selector, s1, stranger)
        );
        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(1, 2);
        keeper.performUpkeep(performData);

        assertTrue(exchange.positionOf(s1, sellerB).settled, "the due pair settled");
        assertFalse(exchange.positionOf(s1, sellerA).settled, "the early pair waits");
    }

    function test_performUpkeep_unknownSeriesFails() public {
        bytes memory performData = _pairs(999, sellerA, 0, sellerA, s1, sellerA);
        vm.expectEmit(true, true, false, true, address(keeper));
        emit SettlementKeeper.SettlementFailed(
            999, sellerA, abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, 999)
        );
        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(0, 3);
        keeper.performUpkeep(performData);
    }

    function test_performUpkeep_badPerformData() public {
        vm.expectRevert(abi.encodeWithSelector(SettlementKeeper.LengthMismatch.selector, 2, 1));
        keeper.performUpkeep(abi.encode(new uint256[](2), new address[](1)));
        vm.expectRevert();
        keeper.performUpkeep(hex"1234");

        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(0, 0);
        keeper.performUpkeep(abi.encode(new uint256[](0), new address[](0)));
    }

    function test_checkUpkeep_badCheckData() public {
        vm.expectRevert();
        keeper.checkUpkeep(hex"00");
    }

    // ── End to end ──────────────────────────────────────────────────────────────────────

    function test_endToEnd_checkPerformRedeem() public {
        _trade(sellerA, s1);
        _trade(sellerB, s1);
        _trade(sellerC, s2);
        vm.warp(_series(s2).end);
        _report(s1, sellerA, 10_000, PRICE);
        _report(s1, sellerB, 5_000, 700_000);
        // sellerC (s2) never reports

        (bool needed, bytes memory performData) = keeper.checkUpkeep(abi.encode(0, 0, 0));
        assertTrue(needed, "s1 reported");
        keeper.performUpkeep(performData);
        assertTrue(exchange.seriesBook(s1).finalized, "s1 finalized");
        assertFalse(exchange.seriesBook(s2).finalized, "s2 waits for its report or the grace");
        (needed,) = keeper.checkUpkeep(abi.encode(0, 0, 0));
        assertFalse(needed, "nothing due until the grace ends");

        vm.warp(_series(s2).end + 1 hours);
        (needed, performData) = keeper.checkUpkeep(abi.encode(0, 0, 0));
        assertTrue(needed, "grace over");
        keeper.performUpkeep(performData);
        Position memory pc = exchange.positionOf(s2, sellerC);
        assertTrue(pc.defaulted, "settled by grace expiry");
        assertEq(uint256(pc.sellerPayout), 3_720_000 - 111_600, "full delivery less the seller fee");
        SeriesBook memory b2 = exchange.seriesBook(s2);
        assertTrue(b2.finalized, "s2 finalized");
        assertEq(uint256(b2.buyerPool), 0, "nothing owed to s2 holders");

        // the buyer started each trade funded with exactly its cost: everything it holds now is redemption
        vm.startPrank(buyer);
        uint256 paid1 = exchange.redeem(s1, 20);
        uint256 paid2 = exchange.redeem(s2, 10);
        vm.stopPrank();
        assertEq(paid1, 2_850_000, "s1 pool: sellerB's refund + imbalance");
        assertEq(paid2, 0, "s2 delivered in full");
        assertEq(usdc.balanceOf(buyer), 2_850_000, "received");
        assertEq(token.totalSupply(s1) + token.totalSupply(s2), 0, "every unit burned");
    }

    /// @dev Soundness and completeness of the scan: every listed pair settles, and after performing,
    ///      no unsettled pair of the scanned range can be settled.
    function testFuzz_listedPairsSettle_unlistedPairsDoNot(uint256 seed) public {
        address[3] memory sellers3 = [sellerA, sellerB, sellerC];
        uint256[3] memory series3 = [s1, s2, s3];
        for (uint256 s = 0; s < 3; ++s) {
            for (uint256 k = 0; k < 3; ++k) {
                if ((seed >> (s * 3 + k)) & 1 == 1) _trade(sellers3[k], series3[s]);
            }
        }
        vm.warp(bound(seed >> 16, _series(s1).end - 1, _series(s3).end + 2 hours));
        for (uint256 s = 0; s < 3; ++s) {
            if (block.timestamp < _series(series3[s]).end) continue;
            for (uint256 k = 0; k < 3; ++k) {
                if ((seed >> (64 + s * 3 + k)) & 1 == 1) {
                    _report(series3[s], sellers3[k], uint16(bound(seed >> (96 + 8 * (s * 3 + k)), 0, 10_000)), PRICE);
                }
            }
        }

        (, uint256[] memory ids, address[] memory sellers) = _check(0, 0, 0);
        vm.expectEmit(false, false, false, true, address(keeper));
        emit SettlementKeeper.UpkeepPerformed(ids.length, 0);
        keeper.performUpkeep(abi.encode(ids, sellers));

        for (uint256 s = 0; s < 3; ++s) {
            for (uint256 k = 0; k < 3; ++k) {
                if (exchange.positionOf(series3[s], sellers3[k]).settled) continue;
                (bool ok,) =
                    address(exchange).call(abi.encodeCall(ICapacityExchange.settleSeller, (series3[s], sellers3[k])));
                assertFalse(ok, "a settleable pair was not listed");
            }
        }
    }
}
