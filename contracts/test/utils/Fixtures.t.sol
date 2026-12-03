// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./Fixtures.sol";
import {Provider, ProviderKind, ProviderStatus, VerificationTrack} from "../../contracts/interfaces/IProviderRegistry.sol";
import {DeliveryReport} from "../../contracts/interfaces/IDeliveryOracle.sol";
import {Series} from "../../contracts/interfaces/ICapacityToken.sol";
import {DGT} from "../../contracts/libraries/DGT.sol";
import {Roles} from "../../contracts/libraries/Roles.sol";

/// @notice Pins the fixture wiring and helpers that other suites build on.
contract FixturesTest is Fixtures {
    function test_setUp_wiring() public view {
        assertEq(block.timestamp, T0, "clock at T0");
        assertTrue(usdc.hasRole(Roles.MINTER_ROLE, admin), "admin mints tUSDC");
        assertTrue(registry.hasRole(Roles.ATTESTOR_ROLE, attestor1), "registry attestor");
        assertTrue(token.hasRole(Roles.LISTER_ROLE, admin), "admin lists");
        assertEq(address(oracle.token()), address(token), "oracle reads the token");
        assertEq(uint256(oracle.threshold()), 1, "threshold 1");
        assertEq(oracle.attestors().length, 1, "one attestor");
        assertTrue(oracle.isAttestor(attestor1), "attestor1 signs reports");
        assertEq(vault.asset(), address(usdc), "vault over tUSDC");
        // exchange-only roles stay unassigned until a suite deploys the exchange
        assertFalse(token.hasRole(Roles.MINTER_ROLE, admin), "no minter");
        assertFalse(vault.hasRole(Roles.LEVY_ROLE, admin), "no levy payer");
        assertFalse(vault.hasRole(Roles.COVER_ROLE, admin), "no cover drawer");
    }

    function test_registerAndQualify() public {
        address p = makeAddr("provider");
        _registerAndQualify(p, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        Provider memory info = registry.getProvider(p);
        assertEq(uint256(info.status), uint256(ProviderStatus.Qualified), "qualified");
        assertEq(uint256(info.kind), uint256(ProviderKind.DataCenter), "kind");
        assertEq(uint256(info.grade), DGT.G2, "grade");
        assertEq(uint256(info.dataClass), DGT.D2, "class");
        assertEq(uint256(info.track), uint256(VerificationTrack.Attested), "track");
        assertEq(info.entityId, _defaultEntityId(p), "default entity");
        assertEq(info.modelDigest, _defaultModelDigest(p), "default digest");
        assertEq(info.metadataURI, PROVIDER_METADATA_URI, "metadata");
        assertTrue(registry.isEligible(p, DGT.G2, DGT.EUW, DGT.D2), "eligible");
    }

    function test_registerAndQualifyWithEntity_sharesEntity() public {
        address a = makeAddr("operator-wallet-a");
        address b = makeAddr("operator-wallet-b");
        bytes32 entity = keccak256("one operator");
        _registerAndQualifyWithEntity(a, entity, ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        _registerAndQualifyWithEntity(b, entity, ProviderKind.Local, DGT.G3, DGT.EUW, DGT.D1);
        assertEq(registry.entityOf(a), entity, "a");
        assertEq(registry.entityOf(b), entity, "b");
        assertTrue(_defaultEntityId(a) != _defaultEntityId(b), "defaults differ per provider");
    }

    function test_createSeries_canonicalWindowEnds() public {
        uint64 start = _nextHour();
        uint8[5] memory windows = [DGT.W_H, DGT.W_D, DGT.W_W, DGT.W_M, DGT.W_Q];
        uint64[5] memory lengths = [uint64(1 hours), 1 days, 7 days, 30 days, 91 days];
        for (uint256 i = 0; i < windows.length; ++i) {
            uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, windows[i], start);
            Series memory s = _series(id);
            assertEq(uint256(s.start), start, "start");
            assertEq(uint256(s.end), start + lengths[i], "end");
            assertEq(uint256(_windowEnd(windows[i], start)), start + lengths[i], "helper");
        }
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidWindow.selector, uint8(9)));
        vm.prank(admin);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, 9, start, _windowEnd(9, start));
    }

    function test_nextHour_isAlignedAndStrictlyAfterNow() public {
        assertEq(uint256(_nextHour()), T0 + 1 hours, "on the hour: next hour");
        vm.warp(T0 + 1);
        assertEq(uint256(_nextHour()), T0 + 1 hours, "inside the hour");
        vm.warp(T0 + 1 hours - 1);
        assertEq(uint256(_nextHour()), T0 + 1 hours, "last second");
    }

    function test_warpHelpers() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_D, _nextHour());
        _warpToStart(id);
        assertEq(block.timestamp, _series(id).start, "start");
        _warpToEnd(id);
        assertEq(block.timestamp, _series(id).end, "end");
    }

    function test_fund() public {
        address who = makeAddr("who");
        _fund(who, 123 * USD);
        assertEq(usdc.balanceOf(who), 123e6, "funded");
    }

    function test_reportHelpers() public {
        address seller = makeAddr("seller");
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        DeliveryReport memory r = _buildReport(id, seller, 9_000, 2_450_000);
        assertEq(r.evidenceHash, keccak256(abi.encode("tne.test.evidence", id, seller)), "evidence");
        bytes[] memory sigs = _signReport(r);
        assertEq(sigs.length, 1, "one signature per attestor key");
        _warpToEnd(id);
        _submitReport(r);
        (bool exists, DeliveryReport memory stored) = oracle.getReport(id, seller);
        assertTrue(exists, "submitted");
        assertEq(uint256(stored.deliveredBps), 9_000, "bps");
    }

    function test_sortKeysBySigner() public pure {
        uint256[] memory keys = new uint256[](4);
        keys[0] = 0xA11CE;
        keys[1] = 0xB0B;
        keys[2] = 0xCA401;
        keys[3] = 0xD00D;
        uint256[] memory sorted = _sortKeysBySigner(keys);
        assertEq(sorted.length, 4, "length");
        for (uint256 i = 1; i < sorted.length; ++i) {
            assertTrue(vm.addr(sorted[i - 1]) < vm.addr(sorted[i]), "ascending signers");
        }
        assertEq(keys[0], 0xA11CE, "input untouched");
    }
}

/// @notice The extension pattern for M-of-N suites: add attestor keys and raise the threshold.
contract FixturesCommitteeTest is Fixtures {
    uint256 internal attestor2Key;
    uint256 internal attestor3Key;

    function _setUpAccounts() internal override {
        super._setUpAccounts();
        (, attestor2Key) = makeAddrAndKey("attestor2");
        (, attestor3Key) = makeAddrAndKey("attestor3");
        attestorKeys.push(attestor2Key);
        attestorKeys.push(attestor3Key);
    }

    function _oracleThreshold() internal pure override returns (uint8) {
        return 2;
    }

    function test_committeeOfThree_thresholdTwo() public {
        assertEq(oracle.attestors().length, 3, "three attestors");
        assertEq(uint256(oracle.threshold()), 2, "2-of-3");
        assertTrue(oracle.isAttestor(vm.addr(attestor2Key)), "attestor2");
        assertTrue(oracle.isAttestor(vm.addr(attestor3Key)), "attestor3");

        address seller = makeAddr("seller");
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        DeliveryReport memory r = _buildReport(id, seller, 10_000, 2_450_000);
        _warpToEnd(id);
        _submitReport(r); // all three keys, sorted by signer
        (bool exists,) = oracle.getReport(id, seller);
        assertTrue(exists, "finalized by the committee");
    }
}
