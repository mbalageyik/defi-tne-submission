// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IcmFixtures} from "./Icm.t.sol";
import {IndexBroadcaster} from "../contracts/icm/IndexBroadcaster.sol";
import {IndexMirror} from "../contracts/icm/IndexMirror.sol";
import {ComputePriceIndex} from "../contracts/index/ComputePriceIndex.sol";
import {ProviderRegistry} from "../contracts/registry/ProviderRegistry.sol";
import {IndexFlags, IndexPoint} from "../contracts/interfaces/IComputePriceIndex.sol";
import {ProviderKind, VerificationTrack} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";

/// @notice Regression tests for the security review of the index and the registry (findings 16, 17, 19).
contract SecurityRegressionsIndexTest is IcmFixtures {
    uint64 internal constant PRICE = 620_000; // G4 $0.62 / M dTok
    uint128 internal constant LOT = 600_000; // one H lot

    bytes32 internal key;
    address internal recorder;
    address[5] internal buyers;
    address[4] internal sellers;
    IndexBroadcaster internal broadcaster;
    IndexMirror internal mirror;

    function setUp() public override {
        super.setUp();
        key = DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0);
        recorder = makeAddr("recorder");
        for (uint256 i = 0; i < 5; ++i) buyers[i] = makeAddr(string.concat("buyer", vm.toString(i)));
        for (uint256 i = 0; i < 4; ++i) sellers[i] = makeAddr(string.concat("seller", vm.toString(i)));
        vm.startPrank(admin);
        index.grantRole(Roles.RECORDER_ROLE, recorder);
        broadcaster = new IndexBroadcaster(admin, l1Messenger, index, bytes32(0), address(0));
        mirror = new IndexMirror(admin, address(cMessenger), L1_ID, address(broadcaster));
        broadcaster.setDestination(CCHAIN_ID, address(mirror));
        vm.stopPrank();
    }

    function _print(address b, address s, uint64 price) internal {
        vm.prank(recorder);
        index.recordPrint(key, price, LOT, b, s);
    }

    /// @dev 10 one-lot prints: sellers 3/3/2/2 (30/30/20/20%), buyers 2 each (20%): SUFFICIENT.
    function _sufficientPeriod(uint64 price) internal {
        uint8[10] memory s = [0, 0, 0, 1, 1, 1, 2, 2, 3, 3];
        for (uint256 i = 0; i < 10; ++i) {
            _print(buyers[i % 5], sellers[s[i]], price);
        }
    }

    function _closePeriod() internal returns (IndexPoint memory) {
        _warpToNextPeriod();
        _publishPending(key);
        return index.latest(key);
    }

    function _flagsNow() internal view returns (uint16 flags) {
        (,,,, flags) = index.periodStats(key, index.currentPeriod());
    }

    // ── Finding 16: the official value cannot be walked past the drift band ───────────────────────────────

    function test_F16_aWalkOf29PercentPerPeriodIsHeld() public {
        _sufficientPeriod(PRICE);
        assertEq(_closePeriod().value, PRICE, "honest official value");
        uint64 official = PRICE;
        IndexPoint memory p;
        uint256 steps;
        for (; steps < 12; ++steps) {
            uint64 target = uint64((uint256(official) * 12_900 / 10_000) / 1_000 * 1_000); // +29%, on the tick
            _sufficientPeriod(target);
            p = _closePeriod();
            if (p.flags & IndexFlags.OUTLIER_HOLD != 0) break;
            official = p.value;
        }
        assertEq(steps, 1, "the second step is held (+66% from the drift reference)");
        assertEq(uint256(p.flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "held");
        assertLe(uint256(index.keyInfo(key).officialValue), uint256(PRICE) * 15 / 10, "official within +50%");
    }

    function test_F16_slowWalkIsHeldOnceTheCumulativeDriftPassesTheBand() public {
        _sufficientPeriod(PRICE);
        _closePeriod();
        uint64 official = PRICE;
        uint64 heldAt;
        for (uint256 i = 0; i < 10 && heldAt == 0; ++i) {
            uint64 target = uint64((uint256(official) * 11_000 / 10_000) / 1_000 * 1_000); // +10% per period
            _sufficientPeriod(target);
            IndexPoint memory p = _closePeriod();
            if (p.flags & IndexFlags.OUTLIER_HOLD != 0) heldAt = target;
            else official = p.value;
        }
        assertGt(heldAt, uint256(PRICE) * 15 / 10, "held only past +50%");
        assertLe(official, uint256(PRICE) * 15 / 10, "the official value never passed +50%");
    }

    function test_F16_releaseConfirmsANewLevelAndTheReferenceMovesOn() public {
        _sufficientPeriod(PRICE);
        _closePeriod();
        _sufficientPeriod(PRICE * 13 / 10 / 1_000 * 1_000); // +30%: inside both bands
        _closePeriod();
        uint64 jump = index.currentPeriod();
        _sufficientPeriod(PRICE * 2); // +54% vs the official value: held
        IndexPoint memory held = _closePeriod();
        assertEq(uint256(held.flags), IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED, "held");
        vm.warp(block.timestamp + 1);
        vm.prank(admin);
        index.releaseHold(key, jump);
        assertEq(uint256(index.driftAnchorPeriod(key)), jump, "the release anchors the drift test");
        _sufficientPeriod(PRICE * 2 + 10_000); // next to the released level: not a drift
        assertEq(uint256(_closePeriod().flags), IndexFlags.SUFFICIENT, "follows the confirmed level");
        // the confirmed level stays SUFFICIENT through the whole lookback that follows the release
        for (uint256 i = 0; i < 24; ++i) {
            _sufficientPeriod(PRICE * 2);
            assertEq(uint256(_closePeriod().flags), IndexFlags.SUFFICIENT, "steady");
        }
    }

    // ── Finding 17: entities are confirmed by an attestor and address entities are reserved ───────────────

    function test_F17_anAddressEntityCannotBeClaimed() public {
        address attacker = makeAddr("attacker");
        bytes32 claimed = bytes32(uint256(uint160(buyers[0])));
        vm.expectRevert(abi.encodeWithSelector(ProviderRegistry.ReservedEntity.selector, claimed));
        vm.prank(attacker);
        registry.register(ProviderKind.Local, DGT.EUW, claimed, bytes32(0), "");
    }

    function test_F17_anUnqualifiedRegistrantKeepsItsOwnEntity() public {
        address victim = makeAddr("victim seller");
        bytes32 victimEntity = keccak256("victim operator");
        _registerAndQualifyWithEntity(victim, victimEntity, ProviderKind.DataCenter, DGT.G4, DGT.EUW, DGT.D0);
        address attacker = makeAddr("attacker");
        vm.prank(attacker);
        registry.register(ProviderKind.Local, DGT.EUW, victimEntity, bytes32(0), "");
        assertEq(registry.entityOf(attacker), bytes32(uint256(uint160(attacker))), "own address entity");
        assertTrue(registry.entityOf(attacker) != registry.entityOf(victim), "not merged with the victim");

        // the reviewer's griefing PoC: one lot bought under a claimed entity no longer trips the buyer test
        _sufficientPeriod(PRICE);
        _print(attacker, sellers[3], PRICE);
        assertEq(uint256(_flagsNow()), IndexFlags.SUFFICIENT, "still sufficient");
    }

    function test_F17_attestorLinkedWalletsCountAsOneSeller() public {
        address walletA = makeAddr("operator wallet A");
        address walletB = makeAddr("operator wallet B");
        _registerAndQualifyWithEntity(walletA, keccak256("entity A"), ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        _registerAndQualifyWithEntity(walletB, keccak256("entity B"), ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        sellers[0] = walletA;
        sellers[1] = walletB;
        _sufficientPeriod(PRICE);
        assertEq(uint256(_flagsNow()), IndexFlags.SUFFICIENT, "split entities pass the 30% seller test");
        // the attestor finds both wallets belong to one operator and links them
        vm.prank(attestor1);
        registry.confirmEntity(walletB, keccak256("entity A"));
        assertEq(registry.entityOf(walletB), registry.entityOf(walletA), "linked");
        _warpToNextPeriod();
        _sufficientPeriod(PRICE);
        assertEq(uint256(_flagsNow()), IndexFlags.CONTRIBUTOR_CONCENTRATION, "one seller entity at 60%");
        vm.expectRevert();
        vm.prank(walletA);
        registry.confirmEntity(walletA, keccak256("self-confirmed"));
    }

    // ── Finding 19: a release always reaches the mirror ───────────────────────────────────────────────────

    function test_F19_releaseInTheBroadcastSecondIsRefusedAndOneSecondLaterPropagates() public {
        _sufficientPeriod(PRICE);
        _closePeriod();
        _relay(l1Messenger, cMessenger, broadcaster.broadcast(key));
        uint64 jump = index.currentPeriod();
        _sufficientPeriod(PRICE * 14 / 10 / 1_000 * 1_000); // +40%: held
        _closePeriod();
        _relay(l1Messenger, cMessenger, broadcaster.broadcast(key)); // the keeper broadcasts at once
        vm.expectRevert(abi.encodeWithSelector(ComputePriceIndex.ReleaseTooSoon.selector, key, jump));
        vm.prank(admin);
        index.releaseHold(key, jump);
        vm.warp(block.timestamp + 1);
        vm.prank(admin);
        index.releaseHold(key, jump);
        _relay(l1Messenger, cMessenger, broadcaster.broadcastPeriod(key, jump));
        assertEq(
            uint256(mirror.pointAt(key, jump).flags), IndexFlags.SUFFICIENT | IndexFlags.RELEASED, "released on C-Chain"
        );
    }
}
