// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {IndexFeed} from "../contracts/index/IndexFeed.sol";
import {IIndexSource, IndexFlags, IndexPoint} from "../contracts/interfaces/IComputePriceIndex.sol";
import {AggregatorV3Interface} from "../contracts/interfaces/external/AggregatorV3Interface.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";

/// @dev Stands in for IndexMirror (or any other IIndexSource): serves whatever points it is given.
contract MockIndexSource is IIndexSource {
    mapping(bytes32 key => mapping(uint64 period => IndexPoint)) private _points;
    mapping(bytes32 key => IndexPoint) private _latest;

    function setLatest(bytes32 key, IndexPoint memory p) external {
        _latest[key] = p;
    }

    function setPointAt(bytes32 key, uint64 period, IndexPoint memory p) external {
        _points[key][period] = p;
    }

    function latest(bytes32 key) external view returns (IndexPoint memory) {
        return _latest[key];
    }

    function pointAt(bytes32 key, uint64 period) external view returns (IndexPoint memory) {
        return _points[key][period];
    }
}

contract IndexFeedTest is Fixtures {
    string internal constant DESCRIPTION = "DGT.G2.EUW.D2 / tUSDC per M dTok";
    uint64 internal constant PRICE = 2_450_000;
    uint128 internal constant LOT = 600_000;

    bytes32 internal key;
    IndexFeed internal feed;
    address internal recorder;
    address[5] internal buyers;
    address[5] internal sellers;
    uint64 internal p0;

    function setUp() public override {
        super.setUp();
        key = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        feed = new IndexFeed(index, key, DESCRIPTION);
        recorder = makeAddr("recorder");
        for (uint256 i = 0; i < 5; ++i) {
            buyers[i] = makeAddr(string.concat("buyer", vm.toString(i)));
            sellers[i] = makeAddr(string.concat("seller", vm.toString(i)));
        }
        vm.prank(admin);
        index.grantRole(Roles.RECORDER_ROLE, recorder);
        p0 = index.currentPeriod();
    }

    // ── Metadata ────────────────────────────────────────────────────────────────────────

    function test_metadata() public view {
        assertEq(uint256(feed.decimals()), 6, "decimals");
        assertEq(uint256(feed.DECIMALS()), 6, "DECIMALS");
        assertEq(feed.description(), DESCRIPTION, "description");
        assertEq(feed.version(), 1, "version");
        assertEq(feed.VERSION(), 1, "VERSION");
        assertEq(address(feed.source()), address(index), "source");
        assertEq(feed.key(), key, "key");
    }

    function test_constructor_revertsOnZeroSource() public {
        vm.expectRevert(IndexFeed.ZeroAddress.selector);
        new IndexFeed(IIndexSource(address(0)), key, DESCRIPTION);
    }

    function test_isAnAggregatorV3() public view {
        AggregatorV3Interface agg = AggregatorV3Interface(address(feed));
        assertEq(uint256(agg.decimals()), 6, "through the interface");
    }

    // ── latestRoundData ─────────────────────────────────────────────────────────────────

    function test_latestRoundData_noDataBeforeAnyPoint() public {
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.latestRoundData();
    }

    function test_latestRoundData_noDataWhileNoOfficialValueExists() public {
        // first point thin: published, value 0
        _print(PRICE, buyers[0], sellers[0]);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0);
        assertEq(uint256(p.value), 0, "no official value yet");
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.latestRoundData();
        // next point empty: NO_TRADES, still value 0
        _warpToNextPeriod();
        index.publish(key, p0 + 1);
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.latestRoundData();
    }

    function test_latestRoundData_officialPoint() public {
        IndexPoint memory p = _publishOfficial(PRICE);
        (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound) =
            feed.latestRoundData();
        assertEq(uint256(roundId), p0, "roundId = period");
        assertEq(answer, int256(uint256(PRICE)), "answer = value");
        assertEq(startedAt, p.publishedAt, "startedAt");
        assertEq(updatedAt, p.publishedAt, "updatedAt");
        assertEq(uint256(answeredInRound), p0, "answeredInRound = roundId");
    }

    function test_latestRoundData_carriedPointServesTheOfficialValue() public {
        _publishOfficial(PRICE);
        _warpToNextPeriod();
        IndexPoint memory carried = index.publish(key, p0 + 1); // no prints
        assertEq(uint256(carried.flags), IndexFlags.NO_TRADES | IndexFlags.CARRIED, "carried");
        (uint80 roundId, int256 answer,, uint256 updatedAt, uint80 answeredInRound) = feed.latestRoundData();
        assertEq(uint256(roundId), p0 + 1, "newest round");
        assertEq(answer, int256(uint256(PRICE)), "official value");
        assertEq(updatedAt, carried.publishedAt, "updated at the carry");
        assertEq(uint256(answeredInRound), p0 + 1, "answeredInRound");
    }

    function test_latestRoundData_heldThenReleased() public {
        _publishOfficial(PRICE);
        uint64 jump = PRICE * 2;
        _fivePrints(jump);
        _warpToNextPeriod();
        IndexPoint memory held = index.publish(key, p0 + 1);
        assertEq(uint256(held.flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "held");
        (, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        assertEq(answer, int256(uint256(PRICE)), "held: the official value");
        assertEq(updatedAt, held.publishedAt, "held publishedAt");

        vm.warp(block.timestamp + 900);
        vm.prank(admin);
        index.releaseHold(key, p0 + 1);
        uint80 roundId;
        (roundId, answer,, updatedAt,) = feed.latestRoundData();
        assertEq(uint256(roundId), p0 + 1, "same round");
        assertEq(answer, int256(uint256(jump)), "released: the VWAP");
        assertEq(updatedAt, block.timestamp, "updatedAt = release time");
        (, int256 roundAnswer,, uint256 roundUpdatedAt,) = feed.getRoundData(p0 + 1);
        assertEq(roundAnswer, answer, "getRoundData agrees");
        assertEq(roundUpdatedAt, updatedAt, "getRoundData updatedAt");
    }

    // ── getRoundData ────────────────────────────────────────────────────────────────────

    function test_getRoundData_publishedRounds() public {
        IndexPoint memory first = _publishOfficial(PRICE);
        _fivePrints(PRICE + 50_000);
        _warpToNextPeriod();
        IndexPoint memory second = index.publish(key, p0 + 1);

        (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound) =
            feed.getRoundData(p0);
        assertEq(uint256(roundId), p0, "round p0");
        assertEq(answer, int256(uint256(PRICE)), "p0 answer");
        assertEq(startedAt, first.publishedAt, "p0 startedAt");
        assertEq(updatedAt, first.publishedAt, "p0 updatedAt");
        assertEq(uint256(answeredInRound), p0, "p0 answeredInRound");

        (roundId, answer,, updatedAt,) = feed.getRoundData(p0 + 1);
        assertEq(uint256(roundId), p0 + 1, "round p0+1");
        assertEq(answer, int256(uint256(PRICE + 50_000)), "p0+1 answer");
        assertEq(updatedAt, second.publishedAt, "p0+1 updatedAt");
    }

    function test_getRoundData_noData() public {
        _publishOfficial(PRICE);
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(p0 + 1); // not published
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(p0 - 1); // before the key existed
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(0);
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(uint80(type(uint64).max) + 1); // not a period
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(type(uint80).max);
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(uint80(uint256(p0)) + (uint80(1) << 64)); // would alias p0 if truncated
    }

    function test_getRoundData_noDataForAPublishedPointWithoutValue() public {
        _label("DGT.G2.EUW.D2");
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0);
        assertEq(uint256(p.flags), IndexFlags.NO_TRADES, "published, no value");
        vm.expectRevert(IndexFeed.NoData.selector);
        feed.getRoundData(p0);
    }

    function test_feedsOfDifferentKeysAreIndependent() public {
        bytes32 key2 = DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0);
        IndexFeed feed2 = new IndexFeed(index, key2, "DGT.G4.EUW.D0");
        _publishOfficial(PRICE);
        feed.latestRoundData();
        vm.expectRevert(IndexFeed.NoData.selector);
        feed2.latestRoundData();
    }

    // ── Over any IIndexSource (IndexMirror on C-Chain) ──────────────────────────────────

    function test_overAMirrorLikeSource() public {
        MockIndexSource mirror = new MockIndexSource();
        IndexFeed mirrored = new IndexFeed(mirror, key, DESCRIPTION);
        IndexPoint memory p = _point(498_960, 2_450_000, 1_796_256_000);
        mirror.setLatest(key, p);
        mirror.setPointAt(key, p.period, p);
        (uint80 roundId, int256 answer,, uint256 updatedAt,) = mirrored.latestRoundData();
        assertEq(uint256(roundId), 498_960, "round");
        assertEq(answer, 2_450_000, "answer");
        assertEq(updatedAt, 1_796_256_000, "updatedAt");
        (roundId,,,,) = mirrored.getRoundData(498_960);
        assertEq(uint256(roundId), 498_960, "historic round");
    }

    function test_getRoundData_rejectsAPointOfAnotherPeriod() public {
        MockIndexSource mirror = new MockIndexSource();
        IndexFeed mirrored = new IndexFeed(mirror, key, DESCRIPTION);
        mirror.setPointAt(key, 7, _point(8, 2_450_000, 1)); // a faulty source answering for period 8
        vm.expectRevert(IndexFeed.NoData.selector);
        mirrored.getRoundData(7);
    }

    function testFuzz_roundTrip(uint64 period, uint64 value, uint64 publishedAt) public {
        value = uint64(bound(value, 1, type(uint64).max));
        MockIndexSource mirror = new MockIndexSource();
        IndexFeed mirrored = new IndexFeed(mirror, key, DESCRIPTION);
        IndexPoint memory p = _point(period, value, publishedAt);
        mirror.setLatest(key, p);
        mirror.setPointAt(key, period, p);
        (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound) =
            mirrored.getRoundData(period);
        assertEq(uint256(roundId), period, "round");
        assertEq(answer, int256(uint256(value)), "answer is the value, positive");
        assertGt(uint256(answer), 0, "positive");
        assertEq(startedAt, publishedAt, "startedAt");
        assertEq(updatedAt, publishedAt, "updatedAt");
        assertEq(uint256(answeredInRound), period, "answeredInRound");
        (uint80 latestRound, int256 latestAnswer,,,) = mirrored.latestRoundData();
        assertEq(uint256(latestRound), period, "latest round");
        assertEq(latestAnswer, answer, "latest answer");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    function _print(uint64 price, address buyer, address seller) internal {
        vm.prank(recorder);
        index.recordPrint(key, price, LOT, buyer, seller);
    }

    function _fivePrints(uint64 price) internal {
        for (uint256 i = 0; i < 5; ++i) {
            _print(price, buyers[i], sellers[i]);
        }
    }

    function _label(string memory text) internal {
        vm.prank(admin);
        index.setLabel(key, text);
    }

    function _publishOfficial(uint64 price) internal returns (IndexPoint memory p) {
        _fivePrints(price);
        _warpToNextPeriod();
        p = index.publish(key, p0);
        assertEq(uint256(p.flags), IndexFlags.SUFFICIENT, "official");
    }

    function _point(uint64 period, uint64 value, uint64 publishedAt) internal pure returns (IndexPoint memory p) {
        p.period = period;
        p.value = value;
        p.vwap = value;
        p.publishedAt = publishedAt;
        p.n = 5;
        p.pairs = 5;
        p.flags = IndexFlags.SUFFICIENT;
        p.volume = 3_000_000;
    }
}
