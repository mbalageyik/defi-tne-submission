// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {ProviderRegistry} from "../contracts/registry/ProviderRegistry.sol";
import {
    IProviderRegistry,
    Provider,
    ProviderKind,
    ProviderStatus,
    VerificationTrack
} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

contract ProviderRegistryTest is Fixtures {
    bytes32 internal constant ENTITY = keccak256("entity:halden-compute");
    bytes32 internal constant DIGEST = keccak256("weights:open-model-70b-q8");
    bytes32 internal constant DIGEST_2 = keccak256("weights:open-model-70b-fp16");
    bytes32 internal constant TEE = keccak256("tee-quote:1");
    bytes32 internal constant REASON = "SPEED_FLOOR";
    string internal constant URI = "ipfs://halden-compute";
    string internal constant URI_2 = "ipfs://halden-compute-v2";

    address internal alice;
    address internal bob;
    address internal stranger;

    function setUp() public override {
        super.setUp();
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        stranger = makeAddr("stranger");
    }

    // ── Constructor and roles ───────────────────────────────────────────────────────────

    function test_constructor_grantsAdminAndGovernor() public view {
        assertTrue(registry.hasRole(registry.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(registry.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertTrue(registry.hasRole(Roles.ATTESTOR_ROLE, attestor1), "attestor wired by fixture");
        assertEq(registry.ATTESTOR_ROLE(), Roles.ATTESTOR_ROLE, "attestor role id");
        assertEq(registry.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "governor role id");
        assertEq(registry.providerCount(), 0, "empty");
    }

    function test_constructor_revertsOnZeroAdmin() public {
        vm.expectRevert(ProviderRegistry.ZeroAddress.selector);
        new ProviderRegistry(address(0));
    }

    // ── register ────────────────────────────────────────────────────────────────────────

    function test_register_storesProviderAndEmits() public {
        vm.expectEmit(true, true, false, true, address(registry));
        emit IProviderRegistry.ProviderRegistered(alice, ProviderKind.DataCenter, DGT.EUW, ENTITY, DIGEST, URI);
        vm.prank(alice);
        registry.register(ProviderKind.DataCenter, DGT.EUW, ENTITY, DIGEST, URI);

        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.kind), uint256(ProviderKind.DataCenter), "kind");
        assertEq(uint256(p.status), uint256(ProviderStatus.Provisional), "status");
        assertEq(uint256(p.track), uint256(VerificationTrack.Attested), "track default");
        assertEq(uint256(p.grade), 0, "not graded yet");
        assertEq(uint256(p.region), DGT.EUW, "region");
        assertEq(uint256(p.dataClass), 0, "data class");
        assertEq(uint256(p.registeredAt), T0, "registeredAt");
        assertEq(uint256(p.updatedAt), T0, "updatedAt");
        assertEq(p.entityId, ENTITY, "entity");
        assertEq(p.modelDigest, DIGEST, "digest");
        assertEq(p.teeQuoteHash, bytes32(0), "tee");
        assertEq(p.metadataURI, URI, "uri");
        // the declared entity counts once an attestor confirms it (qualification does)
        assertEq(registry.entityOf(alice), bytes32(uint256(uint160(alice))), "own address entity until qualified");
        assertFalse(registry.entityConfirmed(alice), "not confirmed yet");
        assertFalse(registry.isEligible(alice, DGT.G4, DGT.EUW, DGT.D0), "provisional is not eligible");
        vm.prank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST, bytes32(0));
        assertEq(registry.entityOf(alice), ENTITY, "entityOf once qualified");
    }

    function test_register_enumeratesInRegistrationOrder() public {
        vm.prank(bob);
        registry.register(ProviderKind.Local, DGT.USE, ENTITY, DIGEST, URI);
        vm.prank(alice);
        registry.register(ProviderKind.DataCenter, DGT.TRC, keccak256("other"), DIGEST, URI);
        assertEq(registry.providerCount(), 2, "count");
        assertEq(registry.providerAt(0), bob, "first");
        assertEq(registry.providerAt(1), alice, "second");
    }

    function test_register_walletsOfOneOperatorShareEntity() public {
        vm.prank(alice);
        registry.register(ProviderKind.DataCenter, DGT.EUW, ENTITY, DIGEST, URI);
        vm.prank(bob);
        registry.register(ProviderKind.DataCenter, DGT.USE, ENTITY, DIGEST, URI);
        assertTrue(registry.entityOf(alice) != registry.entityOf(bob), "unconfirmed: each its own entity");
        vm.startPrank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST, bytes32(0));
        registry.qualify(bob, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST, bytes32(0));
        vm.stopPrank();
        assertEq(registry.entityOf(alice), registry.entityOf(bob), "same operator entity");
    }

    function test_register_revertsWhenAlreadyRegistered() public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.AlreadyRegistered.selector, alice));
        vm.prank(alice);
        registry.register(ProviderKind.DataCenter, DGT.USE, ENTITY, DIGEST, URI);

        // still registered once suspended: no fresh identity by re-registering
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.AlreadyRegistered.selector, alice));
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        assertEq(registry.providerCount(), 1, "count");
    }

    function test_register_revertsOnInvalidRegion() public {
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidRegion.selector, uint8(3)));
        vm.prank(alice);
        registry.register(ProviderKind.Local, 3, ENTITY, DIGEST, URI);
    }

    function test_register_revertsOnEmptyEntity() public {
        vm.expectRevert(IProviderRegistry.EmptyEntity.selector);
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, bytes32(0), DIGEST, URI);
    }

    function testFuzz_register_region(uint8 region, bool dataCenter) public {
        ProviderKind kind = dataCenter ? ProviderKind.DataCenter : ProviderKind.Local;
        if (region >= DGT.REGION_COUNT) {
            vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidRegion.selector, region));
        }
        vm.prank(alice);
        registry.register(kind, region, ENTITY, DIGEST, URI);
        if (region < DGT.REGION_COUNT) {
            Provider memory p = registry.getProvider(alice);
            assertEq(uint256(p.region), region, "region");
            assertEq(uint256(p.kind), uint256(kind), "kind");
            assertEq(registry.providerCount(), 1, "count");
        } else {
            assertEq(registry.providerCount(), 0, "nothing stored");
        }
    }

    // ── updateMetadata ──────────────────────────────────────────────────────────────────

    function test_updateMetadata_revertsWhenNotRegistered() public {
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.NotRegistered.selector, alice));
        vm.prank(alice);
        registry.updateMetadata(DIGEST, URI);
    }

    function test_updateMetadata_sameDigestKeepsQualification() public {
        _qualified(alice, DGT.G2);
        vm.warp(T0 + 100);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderMetadataUpdated(alice, DIGEST, URI_2, false);
        vm.prank(alice);
        registry.updateMetadata(DIGEST, URI_2);

        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.status), uint256(ProviderStatus.Qualified), "still qualified");
        assertEq(p.metadataURI, URI_2, "uri");
        assertEq(uint256(p.updatedAt), T0 + 100, "updatedAt");
        assertTrue(registry.isEligible(alice, DGT.G2, DGT.EUW, DGT.D2), "eligible");
    }

    function test_updateMetadata_newDigestDropsQualifiedToProvisional() public {
        _qualified(alice, DGT.G2);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderMetadataUpdated(alice, DIGEST_2, URI_2, true);
        vm.prank(alice);
        registry.updateMetadata(DIGEST_2, URI_2);

        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.status), uint256(ProviderStatus.Provisional), "requalification required");
        assertEq(p.modelDigest, DIGEST_2, "digest");
        assertFalse(registry.isEligible(alice, DGT.G4, DGT.EUW, DGT.D0), "not eligible until requalified");

        vm.prank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST_2, TEE);
        assertTrue(registry.isEligible(alice, DGT.G2, DGT.EUW, DGT.D2), "eligible again");
    }

    function test_updateMetadata_newDigestDropsDerankedToProvisional() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.derank(alice, DGT.G3, REASON);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderMetadataUpdated(alice, DIGEST_2, URI, true);
        vm.prank(alice);
        registry.updateMetadata(DIGEST_2, URI);
        assertEq(uint256(registry.getProvider(alice).status), uint256(ProviderStatus.Provisional));
    }

    function test_updateMetadata_provisionalStaysProvisional() public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderMetadataUpdated(alice, DIGEST_2, URI_2, false);
        vm.prank(alice);
        registry.updateMetadata(DIGEST_2, URI_2);
        assertEq(uint256(registry.getProvider(alice).status), uint256(ProviderStatus.Provisional));
    }

    function test_updateMetadata_suspendedStaysSuspended() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderMetadataUpdated(alice, DIGEST_2, URI_2, false);
        vm.prank(alice);
        registry.updateMetadata(DIGEST_2, URI_2);
        assertEq(uint256(registry.getProvider(alice).status), uint256(ProviderStatus.Suspended), "cannot escape");
    }

    // ── qualify ─────────────────────────────────────────────────────────────────────────

    function test_qualify_setsFieldsAndEmits() public {
        vm.prank(alice);
        registry.register(ProviderKind.DataCenter, DGT.EUW, ENTITY, DIGEST, URI);
        vm.warp(T0 + 3600);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderQualified(alice, DGT.G2, DGT.D3, VerificationTrack.Surveilled, DIGEST_2, TEE);
        vm.prank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D3, VerificationTrack.Surveilled, DIGEST_2, TEE);

        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.status), uint256(ProviderStatus.Qualified), "status");
        assertEq(uint256(p.grade), DGT.G2, "grade");
        assertEq(uint256(p.dataClass), DGT.D3, "class");
        assertEq(uint256(p.track), uint256(VerificationTrack.Surveilled), "track");
        assertEq(p.modelDigest, DIGEST_2, "verified digest recorded");
        assertEq(p.teeQuoteHash, TEE, "tee");
        assertEq(uint256(p.registeredAt), T0, "registeredAt unchanged");
        assertEq(uint256(p.updatedAt), T0 + 3600, "updatedAt");
    }

    function test_qualify_revertsForNonAttestor() public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, admin, Roles.ATTESTOR_ROLE)
        );
        vm.prank(admin);
        registry.qualify(alice, DGT.G3, DGT.D1, VerificationTrack.Attested, DIGEST, 0);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, Roles.ATTESTOR_ROLE)
        );
        vm.prank(alice);
        registry.qualify(alice, DGT.G1, DGT.D3, VerificationTrack.Attested, DIGEST, 0);
    }

    function test_qualify_revertsWhenNotRegistered() public {
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.NotRegistered.selector, alice));
        vm.prank(attestor1);
        registry.qualify(alice, DGT.G3, DGT.D1, VerificationTrack.Attested, DIGEST, 0);
    }

    function test_qualify_revertsWhenSuspended() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Suspended));
        vm.prank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST, 0);
    }

    function test_qualify_revertsOnInvalidGradeOrClass() public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        vm.startPrank(attestor1);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, uint8(0)));
        registry.qualify(alice, 0, DGT.D1, VerificationTrack.Attested, DIGEST, 0);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, uint8(5)));
        registry.qualify(alice, 5, DGT.D1, VerificationTrack.Attested, DIGEST, 0);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidDataClass.selector, uint8(4)));
        registry.qualify(alice, DGT.G1, 4, VerificationTrack.Attested, DIGEST, 0);
        vm.stopPrank();
    }

    function test_qualify_restoresGradeOfDerankedProvider() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.derank(alice, DGT.G4, REASON);
        vm.prank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST, 0);
        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.status), uint256(ProviderStatus.Qualified), "status");
        assertEq(uint256(p.grade), DGT.G2, "grade restored");
    }

    function testFuzz_qualify_validatesInputs(uint8 grade, uint8 dataClass) public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.USE, ENTITY, DIGEST, URI);
        bool validGrade = grade >= DGT.G1 && grade <= DGT.G4;
        bool validClass = dataClass <= DGT.D3;
        if (!validGrade) {
            vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, grade));
        } else if (!validClass) {
            vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidDataClass.selector, dataClass));
        }
        vm.prank(attestor1);
        registry.qualify(alice, grade, dataClass, VerificationTrack.Attested, DIGEST, 0);
        Provider memory p = registry.getProvider(alice);
        if (validGrade && validClass) {
            assertEq(uint256(p.status), uint256(ProviderStatus.Qualified), "qualified");
            assertEq(uint256(p.grade), grade, "grade");
            assertEq(uint256(p.dataClass), dataClass, "class");
        } else {
            assertEq(uint256(p.status), uint256(ProviderStatus.Provisional), "unchanged");
        }
    }

    // ── derank ──────────────────────────────────────────────────────────────────────────

    function test_derank_lowersGradeAndEmits() public {
        _qualified(alice, DGT.G1);
        vm.warp(T0 + 60);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderDeranked(alice, DGT.G1, DGT.G2, REASON);
        vm.prank(attestor1);
        registry.derank(alice, DGT.G2, REASON);

        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.status), uint256(ProviderStatus.Deranked), "status");
        assertEq(uint256(p.grade), DGT.G2, "grade");
        assertEq(uint256(p.updatedAt), T0 + 60, "updatedAt");
        assertFalse(registry.isEligible(alice, DGT.G1, DGT.EUW, DGT.D2), "no longer G1");
        assertTrue(registry.isEligible(alice, DGT.G2, DGT.EUW, DGT.D2), "still eligible at the lower grade");
        assertTrue(registry.isEligible(alice, DGT.G4, DGT.EUW, DGT.D0), "and below");
    }

    function test_derank_fromDerankedAgain() public {
        _qualified(alice, DGT.G1);
        vm.startPrank(attestor1);
        registry.derank(alice, DGT.G2, REASON);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderDeranked(alice, DGT.G2, DGT.G4, REASON);
        registry.derank(alice, DGT.G4, REASON);
        vm.stopPrank();
        assertEq(uint256(registry.getProvider(alice).grade), DGT.G4);
    }

    function test_derank_revertsForNonAttestor() public {
        _qualified(alice, DGT.G1);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.ATTESTOR_ROLE)
        );
        vm.prank(stranger);
        registry.derank(alice, DGT.G2, REASON);
    }

    function test_derank_revertsWhenNotRegistered() public {
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.NotRegistered.selector, alice));
        vm.prank(attestor1);
        registry.derank(alice, DGT.G2, REASON);
    }

    function test_derank_revertsWhenProvisionalOrSuspended() public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Provisional));
        vm.prank(attestor1);
        registry.derank(alice, DGT.G2, REASON);

        _qualified(bob, DGT.G1);
        vm.prank(attestor1);
        registry.suspend(bob, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Suspended));
        vm.prank(attestor1);
        registry.derank(bob, DGT.G2, REASON);
    }

    function test_derank_revertsWhenNotLower() public {
        _qualified(alice, DGT.G2);
        vm.startPrank(attestor1);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, DGT.G2));
        registry.derank(alice, DGT.G2, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, DGT.G1));
        registry.derank(alice, DGT.G1, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, uint8(5)));
        registry.derank(alice, 5, REASON);
        vm.stopPrank();
    }

    function testFuzz_derank_onlyToALowerValidGrade(uint8 fromGrade, uint8 toGrade) public {
        fromGrade = uint8(bound(fromGrade, DGT.G1, DGT.G4));
        _qualified(alice, fromGrade);
        bool ok = toGrade > fromGrade && toGrade <= DGT.G4;
        if (!ok) vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidGrade.selector, toGrade));
        vm.prank(attestor1);
        registry.derank(alice, toGrade, REASON);
        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.grade), ok ? toGrade : fromGrade, "grade");
        assertEq(uint256(p.status), uint256(ok ? ProviderStatus.Deranked : ProviderStatus.Qualified), "status");
    }

    // ── suspend ─────────────────────────────────────────────────────────────────────────

    function test_suspend_fromEveryActiveStatus() public {
        address carol = makeAddr("carol");
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI); // Provisional
        _qualified(bob, DGT.G2); // Qualified
        _qualified(carol, DGT.G1);
        vm.prank(attestor1);
        registry.derank(carol, DGT.G3, REASON); // Deranked

        address[3] memory who = [alice, bob, carol];
        for (uint256 i = 0; i < who.length; ++i) {
            vm.expectEmit(true, false, false, true, address(registry));
            emit IProviderRegistry.ProviderSuspended(who[i], REASON);
            vm.prank(attestor1);
            registry.suspend(who[i], REASON);
            assertEq(uint256(registry.getProvider(who[i]).status), uint256(ProviderStatus.Suspended), "suspended");
            assertFalse(registry.isEligible(who[i], DGT.G4, DGT.EUW, DGT.D0), "no new selling");
        }
    }

    function test_suspend_revertsWhenAlreadySuspended() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Suspended));
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
    }

    function test_suspend_revertsForNonAttestor() public {
        _qualified(alice, DGT.G2);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, admin, Roles.ATTESTOR_ROLE)
        );
        vm.prank(admin);
        registry.suspend(alice, REASON);
    }

    function test_suspend_revertsWhenNotRegistered() public {
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.NotRegistered.selector, alice));
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
    }

    // ── reinstate ───────────────────────────────────────────────────────────────────────

    function test_reinstate_returnsToProvisional() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        vm.expectEmit(true, false, false, true, address(registry));
        emit IProviderRegistry.ProviderReinstated(alice);
        vm.prank(admin);
        registry.reinstate(alice);

        assertEq(uint256(registry.getProvider(alice).status), uint256(ProviderStatus.Provisional), "provisional");
        assertFalse(registry.isEligible(alice, DGT.G2, DGT.EUW, DGT.D2), "must requalify before selling");
        vm.prank(attestor1);
        registry.qualify(alice, DGT.G2, DGT.D2, VerificationTrack.Attested, DIGEST, 0);
        assertTrue(registry.isEligible(alice, DGT.G2, DGT.EUW, DGT.D2), "eligible after requalification");
    }

    function test_reinstate_revertsWhenNotSuspended() public {
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Provisional));
        vm.prank(admin);
        registry.reinstate(alice);

        _qualified(bob, DGT.G2);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Qualified));
        vm.prank(admin);
        registry.reinstate(bob);

        vm.prank(attestor1);
        registry.derank(bob, DGT.G3, REASON);
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.InvalidStatus.selector, ProviderStatus.Deranked));
        vm.prank(admin);
        registry.reinstate(bob);
    }

    function test_reinstate_revertsForNonGovernor() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, attestor1, Roles.GOVERNOR_ROLE)
        );
        vm.prank(attestor1);
        registry.reinstate(alice);
    }

    function test_reinstate_revertsWhenNotRegistered() public {
        vm.expectRevert(abi.encodeWithSelector(IProviderRegistry.NotRegistered.selector, alice));
        vm.prank(admin);
        registry.reinstate(alice);
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    function test_getProvider_unregisteredIsEmpty() public view {
        Provider memory p = registry.getProvider(alice);
        assertEq(uint256(p.status), uint256(ProviderStatus.None), "none");
        assertEq(p.entityId, bytes32(0), "entity");
        assertEq(uint256(p.registeredAt), 0, "registeredAt");
        assertEq(bytes(p.metadataURI).length, 0, "uri");
    }

    function test_providerAt_revertsOutOfBounds() public {
        vm.expectRevert(abi.encodeWithSelector(ProviderRegistry.ProviderIndexOutOfBounds.selector, 0, 0));
        registry.providerAt(0);
        vm.prank(alice);
        registry.register(ProviderKind.Local, DGT.EUW, ENTITY, DIGEST, URI);
        assertEq(registry.providerAt(0), alice);
        vm.expectRevert(abi.encodeWithSelector(ProviderRegistry.ProviderIndexOutOfBounds.selector, 1, 1));
        registry.providerAt(1);
    }

    function testFuzz_entityOf_unregisteredIsAddress(address account) public view {
        assertEq(registry.entityOf(account), bytes32(uint256(uint160(account))));
    }

    function test_entityOf_staysAfterSuspension() public {
        _qualified(alice, DGT.G2);
        vm.prank(attestor1);
        registry.suspend(alice, REASON);
        assertEq(registry.entityOf(alice), _defaultEntityId(alice), "entity is identity, not eligibility");
    }

    /// @notice Every query (grade 0..5 × region 0..3 × class 0..4) against a G2 · EUW · D2 provider in
    ///         each of the five statuses.
    function test_isEligible_exhaustiveQueries() public {
        for (uint8 status = 0; status <= 4; ++status) {
            address p = makeAddr(string.concat("provider-", vm.toString(uint256(status))));
            (bool active, uint8 grade) = _driveTo(p, status, DGT.G2, DGT.EUW, DGT.D2);
            for (uint8 qg = 0; qg <= 5; ++qg) {
                for (uint8 qr = 0; qr <= 3; ++qr) {
                    for (uint8 qc = 0; qc <= 4; ++qc) {
                        bool expected = active && qg <= DGT.G4 && grade <= qg && qr == DGT.EUW && qc <= DGT.D2;
                        assertEq(registry.isEligible(p, qg, qr, qc), expected, "truth table");
                    }
                }
            }
        }
    }

    /// @notice Eligibility truth table over status × provider grade / region / class × query terms.
    function testFuzz_isEligible_truthTable(
        uint8 status,
        uint8 pGrade,
        uint8 pRegion,
        uint8 pClass,
        uint8 qGrade,
        uint8 qRegion,
        uint8 qClass
    ) public {
        status = uint8(bound(status, 0, 4));
        pGrade = uint8(bound(pGrade, DGT.G1, DGT.G4));
        pRegion = uint8(bound(pRegion, 0, DGT.REGION_COUNT - 1));
        pClass = uint8(bound(pClass, DGT.D0, DGT.D3));
        address p = makeAddr("fuzz-provider");
        (bool active, uint8 grade) = _driveTo(p, status, pGrade, pRegion, pClass);

        bool expected = active && qGrade <= DGT.G4 && grade <= qGrade && qRegion == pRegion && qClass <= pClass;
        assertEq(registry.isEligible(p, qGrade, qRegion, qClass), expected, "eligibility");
        // no unilateral region substitution, never above the qualified grade or data class
        if (qRegion != pRegion || qGrade < grade || qClass > pClass) {
            assertFalse(registry.isEligible(p, qGrade, qRegion, qClass), "never cross-region or upward");
        }
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    function _qualified(address provider, uint8 grade) internal {
        vm.prank(provider);
        registry.register(ProviderKind.DataCenter, DGT.EUW, _defaultEntityId(provider), DIGEST, URI);
        vm.prank(attestor1);
        registry.qualify(provider, grade, DGT.D2, VerificationTrack.Attested, DIGEST, 0);
    }

    /// @dev status: 0 None, 1 Provisional, 2 Qualified, 3 Deranked, 4 Suspended. Outputs whether the
    ///      provider ends in an eligible status, and its effective grade.
    function _driveTo(address p, uint8 status, uint8 grade, uint8 region, uint8 dataClass)
        internal
        returns (bool active, uint8 effectiveGrade)
    {
        effectiveGrade = grade;
        if (status == 0) return (false, grade);
        vm.prank(p);
        registry.register(ProviderKind.Local, region, _defaultEntityId(p), DIGEST, URI);
        if (status == 1) return (false, grade);
        if (status == 3) {
            effectiveGrade = grade < DGT.G2 ? DGT.G2 : grade;
            vm.prank(attestor1);
            registry.qualify(p, effectiveGrade - 1, dataClass, VerificationTrack.Attested, DIGEST, 0);
            vm.prank(attestor1);
            registry.derank(p, effectiveGrade, REASON);
            assertEq(uint256(registry.getProvider(p).status), uint256(ProviderStatus.Deranked), "deranked");
            return (true, effectiveGrade);
        }
        vm.prank(attestor1);
        registry.qualify(p, grade, dataClass, VerificationTrack.Attested, DIGEST, 0);
        if (status == 2) return (true, grade);
        vm.prank(attestor1);
        registry.suspend(p, REASON);
        return (false, grade);
    }
}
