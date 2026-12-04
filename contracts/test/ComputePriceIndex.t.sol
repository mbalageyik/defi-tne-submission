// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {ComputePriceIndex} from "../contracts/index/ComputePriceIndex.sol";
import {IComputePriceIndex, IndexFlags, IndexPoint} from "../contracts/interfaces/IComputePriceIndex.sol";
import {IProviderRegistry, ProviderKind} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

contract ComputePriceIndexTest is Fixtures {
    uint16 internal constant THIN_FLAGS = IndexFlags.LOW_N | IndexFlags.LOW_PAIRS | IndexFlags.PAIR_CONCENTRATION
        | IndexFlags.CONTRIBUTOR_CONCENTRATION | IndexFlags.BUYER_CONCENTRATION;
    /// @dev One H lot of dTok: a realistic print volume.
    uint128 internal constant LOT = 600_000;
    uint64 internal constant PRICE = 2_450_000; // $2.45 / M dTok

    bytes32 internal key;
    bytes32 internal key2;
    address internal recorder;
    address internal stranger;
    address[6] internal buyers;
    address[6] internal sellers;
    uint64 internal p0;

    // fuzz bookkeeping for the immutability property
    mapping(bytes32 key => mapping(uint64 period => IndexPoint)) internal _seen;

    function setUp() public override {
        super.setUp();
        key = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        key2 = DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0);
        recorder = makeAddr("recorder");
        stranger = makeAddr("stranger");
        for (uint256 i = 0; i < 6; ++i) {
            buyers[i] = makeAddr(string.concat("buyer", vm.toString(i)));
            sellers[i] = makeAddr(string.concat("seller", vm.toString(i)));
        }
        vm.prank(admin);
        index.grantRole(Roles.RECORDER_ROLE, recorder);
        p0 = uint64(block.timestamp / INDEX_PERIOD);
    }

    // ── Constructor ─────────────────────────────────────────────────────────────────────

    function test_constructor_state() public view {
        assertEq(address(index.registry()), address(registry), "registry");
        assertEq(uint256(index.periodLength()), INDEX_PERIOD, "period length");
        assertEq(uint256(index.currentPeriod()), T0 / INDEX_PERIOD, "current period");
        assertTrue(index.hasRole(index.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(index.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertEq(index.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "governor id");
        assertEq(index.RECORDER_ROLE(), Roles.RECORDER_ROLE, "recorder id");
        assertEq(uint256(index.MIN_TRANSACTIONS()), 5, "n");
        assertEq(uint256(index.MIN_PAIRS()), 3, "pairs");
        assertEq(index.MAX_PAIR_SHARE_BPS(), 4_000, "pair share");
        assertEq(index.MAX_SELLER_SHARE_BPS(), 3_000, "seller share");
        assertEq(index.MAX_BUYER_SHARE_BPS(), 2_000, "buyer share");
        assertEq(index.OUTLIER_BAND_BPS(), 3_000, "outlier band");
        assertEq(index.RELATED(), bytes32("RELATED"), "reason");
        assertEq(index.keys().length, 0, "no keys");
        assertTrue(index.supportsInterface(type(IAccessControl).interfaceId), "erc165");
    }

    function test_constructor_reverts() public {
        vm.expectRevert(ComputePriceIndex.ZeroAddress.selector);
        new ComputePriceIndex(address(0), registry, INDEX_PERIOD);
        vm.expectRevert(ComputePriceIndex.ZeroAddress.selector);
        new ComputePriceIndex(admin, IProviderRegistry(address(0)), INDEX_PERIOD);
        vm.expectRevert(ComputePriceIndex.InvalidPeriodLength.selector);
        new ComputePriceIndex(admin, registry, 0);
    }

    function test_currentPeriod_followsTheClock() public {
        assertEq(uint256(index.currentPeriod()), p0, "T0");
        vm.warp(T0 + INDEX_PERIOD - 1);
        assertEq(uint256(index.currentPeriod()), p0, "last second of p0");
        vm.warp(T0 + INDEX_PERIOD);
        assertEq(uint256(index.currentPeriod()), p0 + 1, "p0 + 1");
        ComputePriceIndex daily = new ComputePriceIndex(admin, registry, 1 days);
        assertEq(uint256(daily.currentPeriod()), (T0 + INDEX_PERIOD) / 1 days, "daily periods");
    }

    // ── recordPrint ─────────────────────────────────────────────────────────────────────

    function test_recordPrint_aggregatesAndEmits() public {
        vm.expectEmit(true, false, false, true, address(index));
        emit ComputePriceIndex.KeyAdded(key, p0);
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.PrintRecorded(key, p0, PRICE, LOT, buyers[0], sellers[0], recorder);
        _print(key, PRICE, LOT, buyers[0], sellers[0]);

        (uint32 n, uint32 pairs, uint128 volume, uint64 vwap, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(n), 1, "n");
        assertEq(uint256(pairs), 1, "pairs");
        assertEq(uint256(volume), LOT, "volume");
        assertEq(uint256(vwap), PRICE, "vwap");
        assertEq(uint256(flags), THIN_FLAGS, "one print fails every test");
        (uint64 lastPrice, uint64 lastTime) = index.lastPrint(key);
        assertEq(uint256(lastPrice), PRICE, "last price");
        assertEq(uint256(lastTime), block.timestamp, "last time");
        bytes32[] memory ks = index.keys();
        assertEq(ks.length, 1, "one key");
        assertEq(ks[0], key, "key");
        ComputePriceIndex.KeyInfo memory info = index.keyInfo(key);
        assertTrue(info.known, "known");
        assertEq(uint256(info.firstPeriod), p0, "first period");
        assertEq(uint256(info.nextPeriod), p0, "next period");
    }

    function test_recordPrint_vwapIsVolumeWeightedAndFloored() public {
        _print(key, 2_000_000, 100, buyers[0], sellers[0]);
        _print(key, 3_000_000, 300, buyers[1], sellers[1]);
        (,,, uint64 vwap,) = index.periodStats(key, p0);
        assertEq(uint256(vwap), 2_750_000, "(2.0 x 100 + 3.0 x 300) / 400");
        _print(key, 1, 1, buyers[2], sellers[2]);
        (,, uint128 volume, uint64 vwap2,) = index.periodStats(key, p0);
        assertEq(uint256(volume), 401, "volume");
        assertEq(uint256(vwap2), (uint256(1_100_000_000) + 1) / 401, "floored");
    }

    function test_recordPrint_countsDistinctOrderedEntityPairs() public {
        _print(key, PRICE, LOT, buyers[0], sellers[0]);
        _print(key, PRICE, LOT, buyers[0], sellers[0]); // same pair
        _print(key, PRICE, LOT, buyers[0], sellers[1]); // new seller
        _print(key, PRICE, LOT, buyers[1], sellers[0]); // new buyer
        (uint32 n, uint32 pairs,,,) = index.periodStats(key, p0);
        assertEq(uint256(n), 4, "n");
        assertEq(uint256(pairs), 3, "three pairs");
        _print(key, PRICE, LOT, sellers[0], buyers[0]); // reversed roles: a different (buyer, seller) pair
        (, pairs,,,) = index.periodStats(key, p0);
        assertEq(uint256(pairs), 4, "pairs are ordered (buyer, seller)");
    }

    function test_recordPrint_relatedPrintsAreExcluded() public {
        address walletA = makeAddr("operator-wallet-a");
        address walletB = makeAddr("operator-wallet-b");
        bytes32 entity = keccak256("one operator");
        _registerAndQualifyWithEntity(walletA, entity, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        _registerAndQualifyWithEntity(walletB, entity, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);

        vm.expectEmit(true, false, false, true, address(index));
        emit ComputePriceIndex.KeyAdded(key, p0);
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.PrintExcluded(key, p0, PRICE, walletA, walletB, "RELATED");
        _print(key, PRICE, LOT, walletA, walletB);
        // the same address on both sides is related too
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.PrintExcluded(key, p0, PRICE + 5_000, buyers[0], buyers[0], "RELATED");
        _print(key, PRICE + 5_000, LOT, buyers[0], buyers[0]);

        (uint32 n, uint32 pairs, uint128 volume, uint64 vwap, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(n) + pairs + volume + vwap, 0, "nothing aggregated");
        assertEq(uint256(flags), IndexFlags.NO_TRADES, "no arm's-length prints");
        (uint64 lastPrice, uint64 lastTime) = index.lastPrint(key);
        assertEq(uint256(lastPrice) + lastTime, 0, "related prints are not the last print");
        assertTrue(index.keyInfo(key).known, "but the key is known");

        // an unrelated print from one of the wallets counts
        _print(key, PRICE, LOT, buyers[0], walletA);
        (n,,,,) = index.periodStats(key, p0);
        assertEq(uint256(n), 1, "arm's length");
    }

    function test_recordPrint_concentrationIsMeasuredPerEntity() public {
        // Five equal prints from five buyers. Sellers 3 and 4 are two wallets of one operator: by address no
        // seller exceeds 20%, by entity that operator holds 40% > 30%.
        address walletA = makeAddr("operator-wallet-a");
        address walletB = makeAddr("operator-wallet-b");
        bytes32 entity = keccak256("one operator");
        _registerAndQualifyWithEntity(walletA, entity, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        _registerAndQualifyWithEntity(walletB, entity, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        _print(key, PRICE, LOT, buyers[0], sellers[0]);
        _print(key, PRICE, LOT, buyers[1], sellers[1]);
        _print(key, PRICE, LOT, buyers[2], sellers[2]);
        _print(key, PRICE, LOT, buyers[3], walletA);
        _print(key, PRICE, LOT, buyers[4], walletB);
        (uint32 n, uint32 pairs,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(n), 5, "n");
        assertEq(uint256(pairs), 5, "five distinct (buyer, seller-entity) pairs");
        assertEq(uint256(flags), IndexFlags.CONTRIBUTOR_CONCENTRATION, "one seller entity at 40%");
    }

    function test_recordPrint_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.RECORDER_ROLE));
        vm.prank(stranger);
        index.recordPrint(key, PRICE, LOT, buyers[0], sellers[0]);

        vm.startPrank(recorder);
        vm.expectRevert(IComputePriceIndex.ZeroPrice.selector);
        index.recordPrint(key, 0, LOT, buyers[0], sellers[0]);
        vm.expectRevert(ComputePriceIndex.ZeroVolume.selector);
        index.recordPrint(key, PRICE, 0, buyers[0], sellers[0]);
        vm.expectRevert(ComputePriceIndex.ZeroAddress.selector);
        index.recordPrint(key, PRICE, LOT, address(0), sellers[0]);
        vm.expectRevert(ComputePriceIndex.ZeroAddress.selector);
        index.recordPrint(key, PRICE, LOT, buyers[0], address(0));
        vm.stopPrank();
        assertFalse(index.keyInfo(key).known, "rejected prints leave no trace");
    }

    function test_recordPrint_landsInTheCurrentPeriod() public {
        _print(key, PRICE, LOT, buyers[0], sellers[0]);
        vm.warp(T0 + INDEX_PERIOD - 1);
        _print(key, PRICE, LOT, buyers[1], sellers[1]);
        vm.warp(T0 + INDEX_PERIOD);
        _print(key, PRICE, LOT, buyers[2], sellers[2]);
        (uint32 n0,,,,) = index.periodStats(key, p0);
        (uint32 n1,,,,) = index.periodStats(key, p0 + 1);
        assertEq(uint256(n0), 2, "p0");
        assertEq(uint256(n1), 1, "p1");
        assertEq(uint256(index.keyInfo(key).firstPeriod), p0, "first period unchanged");
    }

    function test_recordPrint_keysAreIndependent() public {
        _fivePrints(key, PRICE);
        _print(key2, 620_000, LOT, buyers[0], sellers[0]);
        (uint32 n,,,,) = index.periodStats(key, p0);
        (uint32 n2,,, uint64 vwap2,) = index.periodStats(key2, p0);
        assertEq(uint256(n), 5, "key");
        assertEq(uint256(n2), 1, "key2");
        assertEq(uint256(vwap2), 620_000, "key2 vwap");
        assertEq(index.keys().length, 2, "two keys in order");
        assertEq(index.keys()[1], key2, "key2 second");
    }

    // ── Sufficiency flags ───────────────────────────────────────────────────────────────

    function test_flags_fiveEqualArmsLengthPrintsAreSufficient() public {
        _fivePrints(key, PRICE);
        (uint32 n, uint32 pairs, uint128 volume, uint64 vwap, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(n), 5, "n");
        assertEq(uint256(pairs), 5, "pairs");
        assertEq(uint256(volume), 5 * uint256(LOT), "volume");
        assertEq(uint256(vwap), PRICE, "vwap");
        assertEq(uint256(flags), IndexFlags.SUFFICIENT, "sufficient");
    }

    function test_flags_twoPairsFailPairTests() public {
        // (b0,s0) x3 and (b1,s1) x2, equal volumes: n = 5 but 2 pairs, 60% pair / seller / buyer.
        for (uint256 i = 0; i < 3; ++i) {
            _print(key, PRICE, LOT, buyers[0], sellers[0]);
        }
        for (uint256 i = 0; i < 2; ++i) {
            _print(key, PRICE, LOT, buyers[1], sellers[1]);
        }
        (,,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(
            uint256(flags),
            IndexFlags.LOW_PAIRS | IndexFlags.PAIR_CONCENTRATION | IndexFlags.CONTRIBUTOR_CONCENTRATION
                | IndexFlags.BUYER_CONCENTRATION,
            "n passes, pair tests fail"
        );
    }

    function test_flags_lowNAlone() public {
        // Four prints can never pass the 20% buyer test, so LOW_N always comes with buyer concentration;
        // with 4 distinct buyers and sellers nothing else fails.
        for (uint256 i = 0; i < 4; ++i) {
            _print(key, PRICE, LOT, buyers[i], sellers[i]);
        }
        (,,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(flags), IndexFlags.LOW_N | IndexFlags.BUYER_CONCENTRATION, "n = 4");
    }

    function test_flags_buyerShareBoundaryIsInclusive() public {
        // five buyers at exactly 20% each: passes
        for (uint256 i = 0; i < 5; ++i) {
            _print(key, PRICE, 200, buyers[i], sellers[i]);
        }
        (,,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(flags), IndexFlags.SUFFICIENT, "20% exactly passes");
        // next period: 201 / 1000 fails
        vm.warp(T0 + INDEX_PERIOD);
        _print(key, PRICE, 201, buyers[0], sellers[0]);
        _print(key, PRICE, 199, buyers[1], sellers[1]);
        for (uint256 i = 2; i < 5; ++i) {
            _print(key, PRICE, 200, buyers[i], sellers[i]);
        }
        (,,,, flags) = index.periodStats(key, p0 + 1);
        assertEq(uint256(flags), IndexFlags.BUYER_CONCENTRATION, "20.1% fails");
    }

    function test_flags_sellerShareBoundaryIsInclusive() public {
        // seller 0 sells exactly 300 / 1000 across three buyers; every buyer stays at 20%
        _print(key, PRICE, 200, buyers[0], sellers[0]);
        _print(key, PRICE, 100, buyers[1], sellers[0]);
        _print(key, PRICE, 100, buyers[1], sellers[1]);
        _print(key, PRICE, 200, buyers[2], sellers[2]);
        _print(key, PRICE, 200, buyers[3], sellers[3]);
        _print(key, PRICE, 200, buyers[4], sellers[4]);
        (,,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(flags), IndexFlags.SUFFICIENT, "30% exactly passes");
        vm.warp(T0 + INDEX_PERIOD);
        _print(key, PRICE, 200, buyers[0], sellers[0]);
        _print(key, PRICE, 101, buyers[1], sellers[0]);
        _print(key, PRICE, 99, buyers[1], sellers[1]);
        _print(key, PRICE, 200, buyers[2], sellers[2]);
        _print(key, PRICE, 200, buyers[3], sellers[3]);
        _print(key, PRICE, 200, buyers[4], sellers[4]);
        (,,,, flags) = index.periodStats(key, p0 + 1);
        assertEq(uint256(flags), IndexFlags.CONTRIBUTOR_CONCENTRATION, "30.1% fails");
    }

    function test_flags_pairShareBoundaryIsInclusive() public {
        // A pair share above 20% already fails the buyer test, so the pair test is checked on its own bit.
        _print(key, PRICE, 400, buyers[0], sellers[0]);
        _print(key, PRICE, 200, buyers[1], sellers[1]);
        _print(key, PRICE, 200, buyers[2], sellers[2]);
        _print(key, PRICE, 100, buyers[3], sellers[3]);
        _print(key, PRICE, 100, buyers[4], sellers[4]);
        (,,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(flags & IndexFlags.PAIR_CONCENTRATION), 0, "40% exactly passes the pair test");
        assertTrue(flags & IndexFlags.BUYER_CONCENTRATION != 0, "buyer test fails");
        vm.warp(T0 + INDEX_PERIOD);
        _print(key, PRICE, 401, buyers[0], sellers[0]);
        _print(key, PRICE, 199, buyers[1], sellers[1]);
        _print(key, PRICE, 200, buyers[2], sellers[2]);
        _print(key, PRICE, 100, buyers[3], sellers[3]);
        _print(key, PRICE, 100, buyers[4], sellers[4]);
        (,,,, flags) = index.periodStats(key, p0 + 1);
        assertTrue(flags & IndexFlags.PAIR_CONCENTRATION != 0, "40.1% fails the pair test");
    }

    function test_flags_pairCountBoundary() public {
        _print(key, PRICE, LOT, buyers[0], sellers[0]);
        _print(key, PRICE, LOT, buyers[1], sellers[1]);
        (,,,, uint16 flags) = index.periodStats(key, p0);
        assertTrue(flags & IndexFlags.LOW_PAIRS != 0, "2 pairs fail");
        _print(key, PRICE, LOT, buyers[2], sellers[2]);
        (,,,, flags) = index.periodStats(key, p0);
        assertEq(uint256(flags & IndexFlags.LOW_PAIRS), 0, "3 pairs pass");
    }

    /// @dev Reference model of one period, built with plain loops (test side only).
    struct Model {
        uint256[6][5] pairVolume; // [seller entity][buyer]
        uint256[5] sellerVolume;
        uint256[6] buyerVolume;
        uint256 n;
        uint256 pairs;
        uint256 volume;
        uint256 notional;
    }

    /// @notice VWAP and every flag against a reference model built with plain loops, including related prints
    ///         and two seller wallets that belong to one registered entity.
    function testFuzz_vwapAndFlags_matchReferenceModel(uint256 seed, uint8 countSeed) public {
        address[6] memory sellerSlots = _sellerSlotsWithSharedEntity();
        Model memory m;
        uint256 count = bound(countSeed, 0, 14);
        for (uint256 i = 0; i < count; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 b = r % 6;
            uint256 slot = (r >> 8) % 6;
            uint64 price = uint64(bound(r >> 16, 1, 50_000_000));
            uint128 vol = uint128(bound(r >> 96, 1, 10 * uint256(LOT)));
            if ((r >> 200) % 6 == 0) {
                // related: one operator's wallet buying from its other wallet, or one account on both sides
                if ((r >> 210) % 2 == 0) _print(key, price, vol, sellerSlots[5], sellerSlots[4]);
                else _print(key, price, vol, buyers[b], buyers[b]);
                continue;
            }
            _print(key, price, vol, buyers[b], sellerSlots[slot]);
            _modelAdd(m, b, slot == 5 ? 4 : slot, price, vol); // slots 4 and 5 are one seller entity
        }
        uint16 expected = _modelFlags(m);
        uint256 expectedVwap = m.volume == 0 ? 0 : m.notional / m.volume;

        (uint32 n, uint32 pairs, uint128 volume, uint64 vwap, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(n), m.n, "n");
        assertEq(uint256(pairs), m.pairs, "pairs");
        assertEq(uint256(volume), m.volume, "volume");
        assertEq(uint256(vwap), expectedVwap, "vwap");
        assertEq(uint256(flags), expected, "flags");

        // publishing gives the same numbers
        if (count == 0) _label(key, "DGT.G2.EUW.D2"); // make the key known
        vm.warp(T0 + INDEX_PERIOD);
        IndexPoint memory p = index.publish(key, p0);
        assertEq(uint256(p.flags), expected, "published flags");
        assertEq(uint256(p.vwap), expectedVwap, "published vwap");
        assertEq(uint256(p.value), expected == IndexFlags.SUFFICIENT ? expectedVwap : 0, "value: vwap or nothing");
    }

    function _sellerSlotsWithSharedEntity() internal returns (address[6] memory slots) {
        address walletA = makeAddr("operator-wallet-a");
        address walletB = makeAddr("operator-wallet-b");
        bytes32 entity = keccak256("one operator");
        _registerAndQualifyWithEntity(walletA, entity, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        _registerAndQualifyWithEntity(walletB, entity, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        slots = [sellers[0], sellers[1], sellers[2], sellers[3], walletA, walletB];
    }

    function _modelAdd(Model memory m, uint256 b, uint256 sellerEntity, uint64 price, uint128 vol) internal pure {
        if (m.pairVolume[sellerEntity][b] == 0) ++m.pairs;
        m.pairVolume[sellerEntity][b] += vol;
        m.sellerVolume[sellerEntity] += vol;
        m.buyerVolume[b] += vol;
        ++m.n;
        m.volume += vol;
        m.notional += uint256(price) * vol;
    }

    /// @dev Flags of a period with no official value yet (so no carry and no outlier test).
    function _modelFlags(Model memory m) internal pure returns (uint16 flags) {
        if (m.n == 0) return IndexFlags.NO_TRADES;
        uint256 maxPair;
        uint256 maxSeller;
        uint256 maxBuyer;
        for (uint256 s = 0; s < 5; ++s) {
            if (m.sellerVolume[s] > maxSeller) maxSeller = m.sellerVolume[s];
            for (uint256 b = 0; b < 6; ++b) {
                if (m.pairVolume[s][b] > maxPair) maxPair = m.pairVolume[s][b];
            }
        }
        for (uint256 b = 0; b < 6; ++b) {
            if (m.buyerVolume[b] > maxBuyer) maxBuyer = m.buyerVolume[b];
        }
        if (m.n < 5) flags |= IndexFlags.LOW_N;
        if (m.pairs < 3) flags |= IndexFlags.LOW_PAIRS;
        if (maxPair * 100 > m.volume * 40) flags |= IndexFlags.PAIR_CONCENTRATION;
        if (maxSeller * 100 > m.volume * 30) flags |= IndexFlags.CONTRIBUTOR_CONCENTRATION;
        if (maxBuyer * 100 > m.volume * 20) flags |= IndexFlags.BUYER_CONCENTRATION;
        if (flags == 0) flags = IndexFlags.SUFFICIENT;
    }

    function testFuzz_vwapStaysWithinPriceRange(uint64[5] memory prices, uint128[5] memory volumes) public {
        uint64 lo = type(uint64).max;
        uint64 hi;
        for (uint256 i = 0; i < 5; ++i) {
            uint64 price = uint64(bound(prices[i], 1, type(uint64).max));
            uint128 vol = uint128(bound(volumes[i], 1, type(uint128).max / 8));
            if (price < lo) lo = price;
            if (price > hi) hi = price;
            _print(key, price, vol, buyers[i], sellers[i]);
        }
        (,,, uint64 vwap,) = index.periodStats(key, p0);
        assertGe(vwap, lo, "vwap >= min price");
        assertLe(vwap, hi, "vwap <= max price");
    }

    // ── publish: first point, carry, zero prints ────────────────────────────────────────

    function test_publish_firstSufficientPointIsOfficial() public {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.PointPublished(key, p0, PRICE, PRICE, 5, 5, IndexFlags.SUFFICIENT, 5 * LOT);
        vm.prank(stranger); // permissionless
        IndexPoint memory p = index.publish(key, p0);
        _assertPoint(p, p0, PRICE, PRICE, 5, 5, IndexFlags.SUFFICIENT, 5 * LOT);
        assertEq(uint256(p.publishedAt), block.timestamp, "published at");
        _assertSamePoint(index.latest(key), p, "latest");
        _assertSamePoint(index.pointAt(key, p0), p, "pointAt");
        ComputePriceIndex.KeyInfo memory info = index.keyInfo(key);
        assertEq(uint256(info.officialValue), PRICE, "official");
        assertEq(uint256(info.officialPeriod), p0, "official period");
        assertEq(uint256(info.nextPeriod), p0 + 1, "next");
        assertEq(uint256(info.publishedCount), 1, "count");
        uint64[] memory periods = index.publishedPeriods(key);
        assertEq(periods.length, 1, "one period");
        assertEq(uint256(periods[0]), p0, "p0");
    }

    function test_publish_zeroPrintsWithoutOfficialValue() public {
        _label(key, "DGT.G2.EUW.D2");
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0);
        _assertPoint(p, p0, 0, 0, 0, 0, IndexFlags.NO_TRADES, 0);
        assertGt(p.publishedAt, 0, "published");
    }

    function test_publish_zeroPrintsCarryTheOfficialValue() public {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0 + 1);
        _assertPoint(p, p0 + 1, PRICE, 0, 0, 0, IndexFlags.NO_TRADES | IndexFlags.CARRIED, 0);
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0, "official unchanged");
    }

    function test_publish_thinPeriodCarriesTheOfficialValue() public {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0);
        _twoPrints(key, 2_500_000);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0 + 1);
        _assertPoint(p, p0 + 1, PRICE, 2_500_000, 2, 2, THIN_FLAGS | IndexFlags.CARRIED, 2 * LOT);
        assertEq(uint256(index.keyInfo(key).officialValue), PRICE, "official unchanged");
    }

    function test_publish_thinPeriodWithoutOfficialValuePublishesZero() public {
        _twoPrints(key, 2_500_000);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0);
        _assertPoint(p, p0, 0, 2_500_000, 2, 2, THIN_FLAGS, 2 * LOT);
        // then the first sufficient point becomes official without an outlier test, however far it is
        _fivePrints(key, 9_000_000);
        _warpToNextPeriod();
        p = index.publish(key, p0 + 1);
        _assertPoint(p, p0 + 1, 9_000_000, 9_000_000, 5, 5, IndexFlags.SUFFICIENT, 5 * LOT);
    }

    function test_publish_sufficientWithinBandBecomesOfficial() public {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0);
        _fivePrints(key, 2_600_000);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0 + 1);
        _assertPoint(p, p0 + 1, 2_600_000, 2_600_000, 5, 5, IndexFlags.SUFFICIENT, 5 * LOT);
        assertEq(uint256(index.keyInfo(key).officialValue), 2_600_000, "new official");
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0 + 1, "new official period");
    }

    // ── publish: outlier hold and release ───────────────────────────────────────────────

    function test_publish_outlierIsHeld() public {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0);
        uint64 jump = PRICE * 135 / 100; // +35%
        _fivePrints(key, jump);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0 + 1);
        _assertPoint(p, p0 + 1, PRICE, jump, 5, 5, IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, 5 * LOT);
        assertEq(uint256(index.keyInfo(key).officialValue), PRICE, "official unchanged");
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0, "official period unchanged");
        _assertSamePoint(index.latest(key), p, "latest is the held point");
    }

    function test_publish_outlierBandBoundaries() public {
        uint64 official = 1_000_000;
        _fivePrints(key, official);
        _warpToNextPeriod();
        index.publish(key, p0);
        // +30% exactly: inside the band
        _fivePrints(key, 1_300_000);
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 1).flags), IndexFlags.SUFFICIENT, "+30% passes");
        // official is now 1.3; −30% exactly = 0.91 passes
        _fivePrints(key, 910_000);
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 2).flags), IndexFlags.SUFFICIENT, "-30% passes");
        // official 0.91; +30% + 1 = 1,183,001 is held
        _fivePrints(key, 1_183_001);
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 3).flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "+30% + 1");
        // −30% − 1 = 636,999 is held
        _fivePrints(key, 636_999);
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 4).flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "-30% - 1");
    }

    function testFuzz_publish_outlierBand(uint64 official, uint64 vwap) public {
        official = uint64(bound(official, 1, 1e15));
        vwap = uint64(bound(vwap, 1, 1e15));
        _fivePrints(key, official);
        _warpToNextPeriod();
        index.publish(key, p0);
        _fivePrints(key, vwap);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0 + 1);
        uint256 diff = vwap > official ? vwap - official : official - vwap;
        bool outlier = diff * 100 > uint256(official) * 30;
        assertEq(uint256(p.vwap), vwap, "vwap");
        if (outlier) {
            assertEq(uint256(p.flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "held");
            assertEq(uint256(p.value), official, "carried");
            assertEq(uint256(index.keyInfo(key).officialValue), official, "official kept");
        } else {
            assertEq(uint256(p.flags), IndexFlags.SUFFICIENT, "sufficient");
            assertEq(uint256(p.value), vwap, "vwap");
            assertEq(uint256(index.keyInfo(key).officialValue), vwap, "official moved");
        }
    }

    function test_releaseHold_makesTheVwapOfficial() public {
        uint64 jump = PRICE * 135 / 100;
        _officialThenHold(jump);
        IndexPoint memory before = index.pointAt(key, p0 + 1);
        vm.warp(block.timestamp + 600);
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.HoldReleased(key, p0 + 1, jump);
        vm.prank(admin);
        index.releaseHold(key, p0 + 1);

        IndexPoint memory p = index.pointAt(key, p0 + 1);
        _assertPoint(p, p0 + 1, jump, jump, 5, 5, IndexFlags.SUFFICIENT | IndexFlags.RELEASED, 5 * LOT);
        assertEq(uint256(p.publishedAt), block.timestamp, "publishedAt = release time");
        assertGt(p.publishedAt, before.publishedAt, "moved forward");
        _assertSamePoint(index.latest(key), p, "latest shows the released form");
        assertEq(uint256(index.keyInfo(key).officialValue), jump, "official");
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0 + 1, "official period");
        (,,,, uint16 statsFlags) = index.periodStats(key, p0 + 1);
        assertEq(uint256(statsFlags), IndexFlags.SUFFICIENT | IndexFlags.RELEASED, "stats show current flags");

        // the next period is tested against the released value
        _fivePrints(key, jump + 10_000);
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 2).flags), IndexFlags.SUFFICIENT, "within band of the release");
    }

    function test_releaseHold_reverts() public {
        _officialThenHold(PRICE * 2);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE));
        vm.prank(stranger);
        index.releaseHold(key, p0 + 1);

        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.NotHeld.selector, key, p0));
        index.releaseHold(key, p0); // sufficient point
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.NotHeld.selector, key, p0 + 2));
        index.releaseHold(key, p0 + 2); // unpublished
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.NotHeld.selector, key2, p0 + 1));
        index.releaseHold(key2, p0 + 1); // unknown key
        // in the second of its publication the released version would carry the same publishedAt
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.ReleaseTooSoon.selector, key, p0 + 1));
        index.releaseHold(key, p0 + 1);
        vm.warp(block.timestamp + 1);
        index.releaseHold(key, p0 + 1);
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.NotHeld.selector, key, p0 + 1));
        index.releaseHold(key, p0 + 1); // already released
        vm.stopPrank();
    }

    function test_carryAfterHold_usesThePreHoldOfficialValue() public {
        uint64 jump = PRICE * 140 / 100;
        _officialThenHold(jump); // p0 official PRICE, p0+1 held at jump
        // thin period: carries PRICE, not the held VWAP
        _twoPrints(key, jump);
        _warpToNextPeriod();
        IndexPoint memory carried = index.publish(key, p0 + 2);
        assertEq(uint256(carried.value), PRICE, "carries the official value from before the hold");
        assertEq(uint256(carried.flags), THIN_FLAGS | IndexFlags.CARRIED, "carried flags");
        // empty period: same
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 3).value), PRICE, "empty period carries it too");
        // a second sufficient period near the held level is tested against PRICE and held as well
        _fivePrints(key, jump - 50_000);
        _warpToNextPeriod();
        IndexPoint memory held2 = index.publish(key, p0 + 4);
        assertEq(uint256(held2.flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "still an outlier vs PRICE");

        // releasing the first hold makes it official (no later official exists) without touching later points
        vm.prank(admin);
        index.releaseHold(key, p0 + 1);
        assertEq(uint256(index.keyInfo(key).officialValue), jump, "released value is official");
        _assertSamePoint(index.pointAt(key, p0 + 2), carried, "carried point untouched");
        _assertSamePoint(index.pointAt(key, p0 + 4), held2, "later hold untouched");
        // the next published point carries the released value
        _warpToNextPeriod();
        IndexPoint memory afterRelease = index.publish(key, p0 + 5);
        assertEq(uint256(afterRelease.value), jump, "carry after release");
        assertEq(uint256(afterRelease.flags), IndexFlags.NO_TRADES | IndexFlags.CARRIED, "flags");

        // releasing the later hold moves the official value to it (later period)
        vm.prank(admin);
        index.releaseHold(key, p0 + 4);
        assertEq(uint256(index.keyInfo(key).officialValue), jump - 50_000, "later release is official");
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0 + 4, "official period");
    }

    function test_releaseHold_olderHoldNeverOverridesANewerOfficialValue() public {
        _officialThenHold(PRICE * 2); // p0 official, p0+1 held
        _fivePrints(key, PRICE + 100_000); // p0+2 sufficient within band of PRICE
        _warpToNextPeriod();
        index.publish(key, p0 + 2);
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0 + 2, "newer official");
        vm.prank(admin);
        index.releaseHold(key, p0 + 1);
        assertEq(uint256(index.pointAt(key, p0 + 1).value), PRICE * 2, "point released");
        assertEq(uint256(index.keyInfo(key).officialValue), PRICE + 100_000, "newer official kept");
        assertEq(uint256(index.keyInfo(key).officialPeriod), p0 + 2, "official period kept");
        assertEq(uint256(index.latest(key).period), p0 + 2, "latest is still the newest period");
    }

    function test_releaseHold_orderOfReleasesDoesNotMatter() public {
        // two holds, p0+1 and p0+2: whichever is released first, the later period ends up official
        _officialThenHold(PRICE * 2);
        _fivePrints(key, PRICE * 3);
        _warpToNextPeriod();
        assertEq(uint256(index.publish(key, p0 + 2).flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "2nd hold");
        vm.warp(block.timestamp + 1); // a release needs a newer second than the publication
        uint256 snapshot = vm.snapshotState();

        vm.startPrank(admin);
        index.releaseHold(key, p0 + 2);
        index.releaseHold(key, p0 + 1);
        vm.stopPrank();
        ComputePriceIndex.KeyInfo memory laterFirst = index.keyInfo(key);
        bytes32 pointsLaterFirst = keccak256(abi.encode(index.pointAt(key, p0 + 1), index.pointAt(key, p0 + 2)));

        assertTrue(vm.revertToState(snapshot), "snapshot restored");
        assertEq(uint256(index.keyInfo(key).officialValue), PRICE, "restored");
        vm.startPrank(admin);
        index.releaseHold(key, p0 + 1);
        assertEq(uint256(index.keyInfo(key).officialValue), PRICE * 2, "earlier release is official for now");
        index.releaseHold(key, p0 + 2);
        vm.stopPrank();

        assertEq(uint256(laterFirst.officialValue), PRICE * 3, "later period official");
        assertEq(uint256(laterFirst.officialPeriod), p0 + 2, "later period");
        assertEq(keccak256(abi.encode(index.keyInfo(key))), keccak256(abi.encode(laterFirst)), "same official state");
        assertEq(
            keccak256(abi.encode(index.pointAt(key, p0 + 1), index.pointAt(key, p0 + 2))),
            pointsLaterFirst,
            "same points"
        );
    }

    // ── publish: sequence ───────────────────────────────────────────────────────────────

    function test_publish_sequenceRules() public {
        bytes32 unknown = keccak256("unknown");
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.UnknownKey.selector, unknown));
        index.publish(unknown, p0);

        _fivePrints(key, PRICE);
        // the running period cannot be published
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.PeriodNotEnded.selector, p0));
        index.publish(key, p0);

        vm.warp(T0 + 3 * INDEX_PERIOD); // p0, p0+1, p0+2 have ended
        // before the key's first period
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.PeriodOutOfSequence.selector, key, p0 - 1, p0));
        index.publish(key, p0 - 1);
        // skipping ahead is refused: p0 has prints and must come first
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.PeriodOutOfSequence.selector, key, p0 + 1, p0));
        index.publish(key, p0 + 1);

        index.publish(key, p0);
        index.publish(key, p0 + 1);
        // republishing, and publishing an older period after a newer one, both revert
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.AlreadyPublished.selector, key, p0 + 1));
        index.publish(key, p0 + 1);
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.AlreadyPublished.selector, key, p0));
        index.publish(key, p0);
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.PeriodOutOfSequence.selector, key, p0 + 5, p0 + 2));
        index.publish(key, p0 + 5); // future and out of sequence
        index.publish(key, p0 + 2);
        vm.expectRevert(abi.encodeWithSelector(IComputePriceIndex.PeriodNotEnded.selector, p0 + 3));
        index.publish(key, p0 + 3); // next in sequence but still running

        uint64[] memory periods = index.publishedPeriods(key);
        assertEq(periods.length, 3, "three points");
        for (uint256 i = 0; i < periods.length; ++i) {
            assertEq(uint256(periods[i]), p0 + i, "contiguous, ascending");
        }
    }

    function test_publish_aPeriodWithPrintsCannotBeSkipped() public {
        _label(key, "DGT.G2.EUW.D2");
        vm.warp(T0 + INDEX_PERIOD); // p0 empty
        _fivePrints(key, PRICE); // prints in p0+1
        vm.warp(T0 + 3 * INDEX_PERIOD);
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.PeriodOutOfSequence.selector, key, p0 + 2, p0));
        index.publish(key, p0 + 2);
        assertEq(_publishPending(key), 3, "keeper publishes p0, p0+1, p0+2");
        assertEq(uint256(index.pointAt(key, p0 + 1).value), PRICE, "the printed period got its point");
        assertEq(uint256(index.pointAt(key, p0 + 2).flags), IndexFlags.NO_TRADES | IndexFlags.CARRIED, "then carry");
        assertEq(uint256(index.keyInfo(key).nextPeriod), p0 + 3, "caught up");
    }

    function test_publish_keyFirstPeriodIsWhenItBecameKnown() public {
        vm.warp(T0 + 5 * INDEX_PERIOD + 17);
        _label(key, "DGT.G2.EUW.D2");
        assertEq(uint256(index.keyInfo(key).firstPeriod), p0 + 5, "label period");
        vm.warp(T0 + 6 * INDEX_PERIOD);
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.PeriodOutOfSequence.selector, key, p0, p0 + 5));
        index.publish(key, p0);
        index.publish(key, p0 + 5);
    }

    /// @notice publish() and recordPrint() cost the same after 5 or 60 prints in the period: no loop over prints.
    function test_publishAndRecordPrint_costIsIndependentOfPrintCount() public {
        uint256 snapshot = vm.snapshotState();
        _fivePrints(key, PRICE);
        uint256 printFew = _recordPrintGas(key);
        _warpToNextPeriod();
        uint256 publishFew = _publishGas(key, p0);

        assertTrue(vm.revertToState(snapshot), "restored");
        for (uint256 i = 0; i < 12; ++i) {
            _fivePrints(key, PRICE);
        }
        uint256 printMany = _recordPrintGas(key);
        _warpToNextPeriod();
        uint256 publishMany = _publishGas(key, p0);

        (uint32 n,,,,) = index.periodStats(key, p0);
        assertEq(uint256(n), 61, "61 prints aggregated");
        assertApproxEqAbs(printMany, printFew, 50, "O(1) recordPrint");
        assertApproxEqAbs(publishMany, publishFew, 50, "O(1) publish");
    }

    function _recordPrintGas(bytes32 k) internal returns (uint256 used) {
        ComputePriceIndex idx = index;
        address b = buyers[0];
        address s = sellers[0];
        vm.prank(recorder);
        uint256 g = gasleft();
        idx.recordPrint(k, PRICE, LOT, b, s);
        used = g - gasleft();
    }

    function _publishGas(bytes32 k, uint64 period) internal returns (uint256 used) {
        ComputePriceIndex idx = index;
        uint256 g = gasleft();
        idx.publish(k, period);
        used = g - gasleft();
    }

    // ── Immutability ────────────────────────────────────────────────────────────────────

    function test_publishedPointNeverChangesExceptThroughRelease() public {
        _officialThenHold(PRICE * 2); // p0, p0+1
        IndexPoint memory a = index.pointAt(key, p0);
        IndexPoint memory held = index.pointAt(key, p0 + 1);
        // lots of later activity: prints, publishes, labels, another key, a role change
        _fivePrints(key, PRICE);
        _label(key, "DGT.G2.EUW.D2");
        _fivePrints(key2, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0 + 2);
        _publishPending(key2);
        vm.prank(admin);
        index.grantRole(Roles.RECORDER_ROLE, stranger);
        _assertSamePoint(index.pointAt(key, p0), a, "p0 untouched");
        _assertSamePoint(index.pointAt(key, p0 + 1), held, "held point untouched");
        // release changes exactly value, flags and publishedAt of that point
        vm.warp(block.timestamp + 1);
        vm.prank(admin);
        index.releaseHold(key, p0 + 1);
        IndexPoint memory released = index.pointAt(key, p0 + 1);
        assertEq(uint256(released.period), held.period, "period");
        assertEq(uint256(released.vwap), held.vwap, "vwap");
        assertEq(uint256(released.n), held.n, "n");
        assertEq(uint256(released.pairs), held.pairs, "pairs");
        assertEq(uint256(released.volume), held.volume, "volume");
        assertEq(uint256(released.value), held.vwap, "value");
        assertEq(uint256(released.flags), IndexFlags.SUFFICIENT | IndexFlags.RELEASED, "flags");
        assertEq(uint256(released.publishedAt), block.timestamp, "publishedAt");
        _assertSamePoint(index.pointAt(key, p0), a, "p0 still untouched");
    }

    /// @notice Random prints, publications, labels and releases: after every step each published point equals
    ///         its first observed form, except a point released in that very step (value, flags, publishedAt).
    /// @dev A sequence the fuzzer found that releases a hold in the second it was published.
    function test_publishedPointsAreImmutable_releaseInThePublicationSecond() public {
        testFuzz_publishedPointsAreImmutable(3056);
    }

    function testFuzz_publishedPointsAreImmutable(uint256 seed) public {
        bytes32[2] memory ks = [key, key2];
        uint64[2] memory checkedUpTo; // exclusive end of the periods already recorded in _seen
        for (uint256 step = 0; step < 24; ++step) {
            uint256 r = uint256(keccak256(abi.encode(seed, step)));
            uint256 k = r % 2;
            uint256 op = (r >> 8) % 5;
            bool released;
            uint64 releasedPeriod;
            if (op == 0) {
                _fivePrints(ks[k], uint64(bound(r >> 16, 1_000_000, 4_000_000)));
            } else if (op == 1) {
                _print(ks[k], uint64(bound(r >> 16, 1, 9_000_000)), LOT, buyers[(r >> 80) % 6], sellers[(r >> 88) % 6]);
            } else if (op == 2) {
                vm.warp(block.timestamp + bound(r >> 16, 1, 3 * INDEX_PERIOD));
                _publishPending(ks[k]);
            } else if (op == 3) {
                _label(ks[k], (r >> 16) % 2 == 0 ? "A" : "B");
            } else {
                ComputePriceIndex.KeyInfo memory info = index.keyInfo(ks[k]);
                if (info.publishedCount != 0) {
                    uint64 p = info.firstPeriod + uint64((r >> 16) % info.publishedCount);
                    IndexPoint memory held = index.pointAt(ks[k], p);
                    if (held.flags & IndexFlags.OUTLIER_HOLD != 0) {
                        // a release in the second of publication reverts ReleaseTooSoon (security review C19)
                        if (block.timestamp <= held.publishedAt) vm.warp(uint256(held.publishedAt) + 1);
                        vm.prank(admin);
                        index.releaseHold(ks[k], p);
                        (released, releasedPeriod) = (true, p);
                    }
                }
            }
            for (uint256 j = 0; j < 2; ++j) {
                ComputePriceIndex.KeyInfo memory info = index.keyInfo(ks[j]);
                if (info.publishedCount == 0) continue;
                if (checkedUpTo[j] == 0) checkedUpTo[j] = info.firstPeriod;
                for (uint64 p = info.firstPeriod; p < checkedUpTo[j]; ++p) {
                    IndexPoint memory current = index.pointAt(ks[j], p);
                    IndexPoint memory was = _seen[ks[j]][p];
                    if (released && j == k && p == releasedPeriod) {
                        assertEq(uint256(current.value), was.vwap, "released value");
                        assertEq(uint256(current.flags), IndexFlags.SUFFICIENT | IndexFlags.RELEASED, "released flags");
                        assertEq(uint256(current.publishedAt), block.timestamp, "released at");
                        _seen[ks[j]][p] = current;
                        current.value = was.value;
                        current.flags = was.flags;
                        current.publishedAt = was.publishedAt;
                        _assertSamePoint(current, was, "a release changes nothing else");
                    } else {
                        _assertSamePoint(current, was, "published point unchanged");
                    }
                }
                uint64 next = info.firstPeriod + info.publishedCount;
                for (uint64 p = checkedUpTo[j]; p < next; ++p) {
                    _seen[ks[j]][p] = index.pointAt(ks[j], p);
                }
                checkedUpTo[j] = next;
            }
        }
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    function test_views_unknownKeyAndUnpublishedPeriod() public {
        IndexPoint memory p = index.latest(key);
        _assertPoint(p, 0, 0, 0, 0, 0, 0, 0);
        assertEq(uint256(p.publishedAt), 0, "nothing");
        p = index.pointAt(key, p0);
        assertEq(uint256(p.publishedAt) + p.value, 0, "nothing at p0");
        assertEq(index.publishedPeriods(key).length, 0, "no periods");
        ComputePriceIndex.KeyInfo memory info = index.keyInfo(key);
        assertFalse(info.known, "unknown");
        assertEq(uint256(info.nextPeriod) + info.firstPeriod + info.publishedCount, 0, "zeros");
        (uint32 n,,,, uint16 flags) = index.periodStats(key, p0);
        assertEq(uint256(n), 0, "n");
        assertEq(uint256(flags), IndexFlags.NO_TRADES, "would publish NO_TRADES");
        assertEq(index.label(key), "", "no label");
        assertEq(_publishPending(key), 0, "nothing to publish for an unknown key");
    }

    function test_periodStats_provisionalFlagsUseTheCurrentOfficialValue() public {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0);
        // current period, still running
        _twoPrints(key, PRICE);
        (,,,, uint16 flags) = index.periodStats(key, p0 + 1);
        assertEq(uint256(flags), THIN_FLAGS | IndexFlags.CARRIED, "thin so far");
        _fivePrints(key, PRICE * 2);
        (,,,, flags) = index.periodStats(key, p0 + 1);
        // 7 prints, buyers 0 and 1 at 2/7 each: only the buyer test fails, so no outlier test runs
        assertEq(uint256(flags), IndexFlags.BUYER_CONCENTRATION | IndexFlags.CARRIED, "insufficient, carried");
        // a clean period two hours later shows the provisional hold
        vm.warp(T0 + 2 * INDEX_PERIOD);
        _fivePrints(key, PRICE * 2);
        (,,,, flags) = index.periodStats(key, p0 + 2);
        assertEq(uint256(flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "would be held");
        // published periods report their stored flags
        (,,,, flags) = index.periodStats(key, p0);
        assertEq(uint256(flags), IndexFlags.SUFFICIENT, "stored");
    }

    // ── Labels ──────────────────────────────────────────────────────────────────────────

    function test_setLabel_registersAndRelabels() public {
        vm.expectEmit(true, false, false, true, address(index));
        emit ComputePriceIndex.KeyAdded(key, p0);
        vm.expectEmit(true, false, false, true, address(index));
        emit IComputePriceIndex.KeyLabelled(key, "DGT.G2.EUW.D2");
        _label(key, "DGT.G2.EUW.D2");
        assertEq(index.label(key), "DGT.G2.EUW.D2", "label");
        assertEq(index.keys().length, 1, "known");
        assertTrue(index.keyInfo(key).known, "known");

        // relabel by a recorder; the key is not added twice and its first period does not move
        vm.warp(T0 + 2 * INDEX_PERIOD);
        vm.prank(recorder);
        index.setLabel(key, "DGT.G2.EUW.D2 (hourly)");
        assertEq(index.label(key), "DGT.G2.EUW.D2 (hourly)", "relabelled");
        assertEq(index.keys().length, 1, "still one key");
        assertEq(uint256(index.keyInfo(key).firstPeriod), p0, "first period kept");

        // a print on a labelled key keeps the label
        _print(key, PRICE, LOT, buyers[0], sellers[0]);
        assertEq(index.label(key), "DGT.G2.EUW.D2 (hourly)", "label kept");
    }

    function test_setLabel_bounds() public {
        string memory max = "0123456789012345678901234567890123456789012345678901234567890123"; // 64 bytes
        _label(key, max);
        assertEq(index.label(key), max, "64 bytes");
        vm.startPrank(admin);
        vm.expectRevert(ComputePriceIndex.InvalidLabel.selector);
        index.setLabel(key, "");
        vm.expectRevert(ComputePriceIndex.InvalidLabel.selector);
        index.setLabel(key, string.concat(max, "4"));
        vm.stopPrank();
    }

    function test_setLabel_needsGovernorOrRecorder() public {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE));
        vm.prank(stranger);
        index.setLabel(key, "x");
        assertFalse(index.keyInfo(key).known, "not registered");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    function _print(bytes32 k, uint64 price, uint128 volume, address buyer, address seller) internal {
        vm.prank(recorder);
        index.recordPrint(k, price, volume, buyer, seller);
    }

    /// @dev Five equal prints between five distinct buyers and sellers: sufficient, VWAP = price.
    function _fivePrints(bytes32 k, uint64 price) internal {
        for (uint256 i = 0; i < 5; ++i) {
            _print(k, price, LOT, buyers[i], sellers[i]);
        }
    }

    /// @dev Two equal prints: fails every sufficiency test (THIN_FLAGS).
    function _twoPrints(bytes32 k, uint64 price) internal {
        _print(k, price, LOT, buyers[0], sellers[0]);
        _print(k, price, LOT, buyers[1], sellers[1]);
    }

    function _label(bytes32 k, string memory text) internal {
        vm.prank(admin);
        index.setLabel(k, text);
    }

    /// @dev p0 official at PRICE; p0+1 sufficient at `heldVwap` (must be an outlier) and held.
    function _officialThenHold(uint64 heldVwap) internal {
        _fivePrints(key, PRICE);
        _warpToNextPeriod();
        index.publish(key, p0);
        _fivePrints(key, heldVwap);
        _warpToNextPeriod();
        IndexPoint memory p = index.publish(key, p0 + 1);
        assertEq(uint256(p.flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "held");
    }

    function _assertPoint(
        IndexPoint memory p,
        uint64 period,
        uint64 value,
        uint64 vwap,
        uint32 n,
        uint32 pairs,
        uint16 flags,
        uint128 volume
    ) internal pure {
        assertEq(uint256(p.period), period, "point.period");
        assertEq(uint256(p.value), value, "point.value");
        assertEq(uint256(p.vwap), vwap, "point.vwap");
        assertEq(uint256(p.n), n, "point.n");
        assertEq(uint256(p.pairs), pairs, "point.pairs");
        assertEq(uint256(p.flags), flags, "point.flags");
        assertEq(uint256(p.volume), volume, "point.volume");
    }

    function _assertSamePoint(IndexPoint memory a, IndexPoint memory b, string memory what) internal pure {
        assertEq(keccak256(abi.encode(a)), keccak256(abi.encode(b)), what);
    }
}
