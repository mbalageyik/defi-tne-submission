// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {Vm} from "./utils/Test.sol";
import {DeliveryOracle} from "../contracts/oracle/DeliveryOracle.sol";
import {IDeliveryOracle, DeliveryReport} from "../contracts/interfaces/IDeliveryOracle.sol";
import {ICapacityToken} from "../contracts/interfaces/ICapacityToken.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

contract DeliveryOracleTest is Fixtures {
    bytes32 internal constant REPORT_TYPE = keccak256(
        "DeliveryReport(uint256 seriesId,address seller,uint16 deliveredBps,uint64 spotPrice,uint64 servedDTok,bytes32 evidenceHash)"
    );
    /// @dev secp256k1 group order.
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    address internal attestor2;
    uint256 internal attestor2Key;
    address internal attestor3;
    uint256 internal attestor3Key;
    address internal outsider1;
    uint256 internal outsider1Key;
    address internal outsider2;
    uint256 internal outsider2Key;
    address internal seller;
    address internal seller2;
    address internal submitter;
    uint256 internal seriesId;

    function setUp() public override {
        super.setUp();
        (attestor2, attestor2Key) = makeAddrAndKey("attestor2");
        (attestor3, attestor3Key) = makeAddrAndKey("attestor3");
        (outsider1, outsider1Key) = makeAddrAndKey("outsider1");
        (outsider2, outsider2Key) = makeAddrAndKey("outsider2");
        seller = makeAddr("seller");
        seller2 = makeAddr("seller2");
        submitter = makeAddr("submitter");
        seriesId = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
    }

    // ── Constructor ─────────────────────────────────────────────────────────────────────

    function test_constructor_state() public view {
        assertEq(address(oracle.token()), address(token), "token");
        assertEq(uint256(oracle.threshold()), 1, "threshold");
        address[] memory list = oracle.attestors();
        assertEq(list.length, 1, "one attestor");
        assertEq(list[0], attestor1, "attestor1");
        assertTrue(oracle.isAttestor(attestor1), "isAttestor");
        assertFalse(oracle.isAttestor(outsider1), "outsider");
        assertTrue(oracle.hasRole(oracle.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(oracle.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertEq(oracle.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "role id");
        assertEq(oracle.DELIVERY_REPORT_TYPEHASH(), REPORT_TYPE, "type hash");
        assertEq(oracle.MAX_ATTESTORS(), 255, "max attestors");

        (bytes1 fields, string memory name, string memory version, uint256 chainId, address verifying,,) =
            oracle.eip712Domain();
        assertEq(uint256(uint8(fields)), 0x0f, "domain fields");
        assertEq(name, "TNE Delivery Oracle", "domain name");
        assertEq(version, "1", "domain version");
        assertEq(chainId, block.chainid, "chain id");
        assertEq(verifying, address(oracle), "verifying contract");
    }

    function test_constructor_emitsAttestorsAndThreshold() public {
        address[] memory list = new address[](2);
        list[0] = attestor1;
        list[1] = attestor2;
        vm.expectEmit(true, false, false, true);
        emit IDeliveryOracle.AttestorUpdated(attestor1, true);
        vm.expectEmit(true, false, false, true);
        emit IDeliveryOracle.AttestorUpdated(attestor2, true);
        vm.expectEmit(false, false, false, true);
        emit IDeliveryOracle.ThresholdUpdated(2);
        DeliveryOracle o = new DeliveryOracle(admin, ICapacityToken(address(token)), list, 2);
        assertEq(uint256(o.threshold()), 2, "threshold");
        assertEq(o.attestors().length, 2, "attestors");
    }

    function test_constructor_reverts() public {
        address[] memory one = new address[](1);
        one[0] = attestor1;
        ICapacityToken t = ICapacityToken(address(token));

        vm.expectRevert(DeliveryOracle.ZeroAddress.selector);
        new DeliveryOracle(address(0), t, one, 1);
        vm.expectRevert(DeliveryOracle.ZeroAddress.selector);
        new DeliveryOracle(admin, ICapacityToken(address(0)), one, 1);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(0)));
        new DeliveryOracle(admin, t, one, 0);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(2)));
        new DeliveryOracle(admin, t, one, 2);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(1)));
        new DeliveryOracle(admin, t, new address[](0), 1);

        address[] memory zero = new address[](1);
        vm.expectRevert(DeliveryOracle.ZeroAddress.selector);
        new DeliveryOracle(admin, t, zero, 1);

        address[] memory dup = new address[](2);
        dup[0] = attestor1;
        dup[1] = attestor1;
        vm.expectRevert(abi.encodeWithSelector(DeliveryOracle.DuplicateAttestor.selector, attestor1));
        new DeliveryOracle(admin, t, dup, 1);
    }

    // ── Digest ──────────────────────────────────────────────────────────────────────────

    function test_reportDigest_matchesEip712() public view {
        DeliveryReport memory r = DeliveryReport({
            seriesId: seriesId,
            seller: seller,
            deliveredBps: 8_200,
            spotPrice: 2_450_000,
            servedDTok: 491_400,
            evidenceHash: keccak256("evidence-bundle")
        });
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("TNE Delivery Oracle"),
                keccak256("1"),
                block.chainid,
                address(oracle)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(REPORT_TYPE, r.seriesId, r.seller, r.deliveredBps, r.spotPrice, r.servedDTok, r.evidenceHash)
        );
        assertEq(oracle.domainSeparator(), domain, "domain separator");
        assertEq(oracle.reportDigest(r), keccak256(abi.encodePacked("\x19\x01", domain, structHash)), "digest");
    }

    function testFuzz_reportDigest_bindsEveryField(uint8 field, uint256 delta) public view {
        delta = bound(delta, 1, type(uint16).max);
        DeliveryReport memory a = _buildReport(seriesId, seller, 9_000, 2_450_000);
        a.servedDTok = 540_000;
        DeliveryReport memory b = _buildReport(seriesId, seller, 9_000, 2_450_000);
        b.servedDTok = 540_000;
        field = field % 6;
        if (field == 0) b.seriesId += delta;
        else if (field == 1) b.seller = address(uint160(b.seller) ^ uint160(delta));
        else if (field == 2) b.deliveredBps = uint16(uint256(b.deliveredBps) ^ delta);
        else if (field == 3) b.spotPrice += uint64(delta);
        else if (field == 4) b.servedDTok += uint64(delta);
        else b.evidenceHash = bytes32(uint256(b.evidenceHash) ^ delta);
        assertTrue(oracle.reportDigest(a) != oracle.reportDigest(b), "any field change changes the digest");
    }

    // ── submitReport ────────────────────────────────────────────────────────────────────

    function test_submitReport_storesAndEmits() public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 8_200, 2_450_000);
        r.servedDTok = 491_400;
        bytes[] memory sigs = _signReport(r);

        vm.expectEmit(true, true, false, true, address(oracle));
        emit IDeliveryOracle.ReportFinalized(seriesId, seller, 8_200, 2_450_000, 491_400, r.evidenceHash, 1);
        vm.prank(submitter); // permissionless
        oracle.submitReport(r, sigs);

        (bool exists, DeliveryReport memory stored) = oracle.getReport(seriesId, seller);
        assertTrue(exists, "exists");
        assertEq(stored.seriesId, seriesId, "series");
        assertEq(stored.seller, seller, "seller");
        assertEq(uint256(stored.deliveredBps), 8_200, "bps");
        assertEq(uint256(stored.spotPrice), 2_450_000, "spot");
        assertEq(uint256(stored.servedDTok), 491_400, "served");
        assertEq(stored.evidenceHash, r.evidenceHash, "evidence");
    }

    function test_getReport_absent() public view {
        (bool exists, DeliveryReport memory r) = oracle.getReport(seriesId, seller);
        assertFalse(exists, "absent");
        assertEq(r.seriesId, 0, "zero report");
        assertEq(r.seller, address(0), "zero seller");
    }

    function test_submitReport_boundaryBps() public {
        _warpToEnd(seriesId);
        _submitReport(_buildReport(seriesId, seller, 0, 2_450_000));
        _submitReport(_buildReport(seriesId, seller2, 10_000, 2_450_000));
        (, DeliveryReport memory zero) = oracle.getReport(seriesId, seller);
        (, DeliveryReport memory full) = oracle.getReport(seriesId, seller2);
        assertEq(uint256(zero.deliveredBps), 0, "total failure");
        assertEq(uint256(full.deliveredBps), 10_000, "full delivery");
    }

    function test_submitReport_revertsBeforeWindowEnd() public {
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes[] memory sigs = _signReport(r);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.WindowNotEnded.selector, seriesId));
        oracle.submitReport(r, sigs);

        _warpToStart(seriesId);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.WindowNotEnded.selector, seriesId));
        oracle.submitReport(r, sigs);

        vm.warp(_series(seriesId).end - 1);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.WindowNotEnded.selector, seriesId));
        oracle.submitReport(r, sigs);

        vm.warp(_series(seriesId).end); // end is exclusive: reports open at `end`
        oracle.submitReport(r, sigs);
        (bool exists,) = oracle.getReport(seriesId, seller);
        assertTrue(exists, "accepted at end");
    }

    function test_submitReport_revertsForUnknownSeries() public {
        DeliveryReport memory r = _buildReport(99, seller, 10_000, 2_450_000);
        bytes[] memory sigs = _signReport(r);
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, 99));
        oracle.submitReport(r, sigs);
    }

    function test_submitReport_revertsWhenReportExists() public {
        _warpToEnd(seriesId);
        _submitReport(_buildReport(seriesId, seller, 10_000, 2_450_000));
        DeliveryReport memory second = _buildReport(seriesId, seller, 1_000, 2_450_000);
        bytes[] memory sigs = _signReport(second);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.ReportExists.selector, seriesId, seller));
        oracle.submitReport(second, sigs);
        (, DeliveryReport memory stored) = oracle.getReport(seriesId, seller);
        assertEq(uint256(stored.deliveredBps), 10_000, "first report is final");
    }

    function test_submitReport_revertsOnInvalidBps() public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_001, 2_450_000);
        bytes[] memory sigs = _signReport(r);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidBps.selector, uint16(10_001)));
        oracle.submitReport(r, sigs);
    }

    function testFuzz_submitReport_bps(uint16 bps) public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, bps, 2_450_000);
        bytes[] memory sigs = _signReport(r);
        if (bps > 10_000) vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidBps.selector, bps));
        oracle.submitReport(r, sigs);
        (bool exists,) = oracle.getReport(seriesId, seller);
        assertEq(exists, bps <= 10_000, "stored iff bps <= 10,000");
    }

    function test_submitReport_reportsAreIndependentPerSeller() public {
        _warpToEnd(seriesId);
        _submitReport(_buildReport(seriesId, seller, 10_000, 2_450_000));
        _submitReport(_buildReport(seriesId, seller2, 4_000, 2_450_000));
        (bool e1, DeliveryReport memory r1) = oracle.getReport(seriesId, seller);
        (bool e2, DeliveryReport memory r2) = oracle.getReport(seriesId, seller2);
        assertTrue(e1 && e2, "both stored");
        assertEq(uint256(r1.deliveredBps), 10_000, "seller 1");
        assertEq(uint256(r2.deliveredBps), 4_000, "seller 2");
    }

    // ── Signature rules ─────────────────────────────────────────────────────────────────

    function test_submitReport_rejectsEmptySignatureSet() public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 0, 1));
        oracle.submitReport(r, new bytes[](0));
    }

    function test_submitReport_rejectsNonAttestorSignatures() public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes[] memory sigs = _signReportWith(r, _keys(outsider1Key, outsider2Key));
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 0, 1));
        oracle.submitReport(r, sigs);
    }

    function test_submitReport_rejectsSignatureOverAnotherReport() public {
        _warpToEnd(seriesId);
        DeliveryReport memory signed = _buildReport(seriesId, seller, 10_000, 2_450_000);
        DeliveryReport memory submitted = _buildReport(seriesId, seller, 4_000, 2_450_000);
        bytes[] memory sigs = _signReport(signed);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 0, 1));
        oracle.submitReport(submitted, sigs);
    }

    function test_submitReport_rejectsSignatureForAnotherOracle() public {
        address[] memory list = new address[](1);
        list[0] = attestor1;
        DeliveryOracle other = new DeliveryOracle(admin, ICapacityToken(address(token)), list, 1);
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = signDigest(attestor1Key, other.reportDigest(r)); // domain-bound to `other`
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 0, 1));
        oracle.submitReport(r, sigs);
        other.submitReport(r, sigs);
        (bool exists,) = other.getReport(seriesId, seller);
        assertTrue(exists, "valid on its own domain");
    }

    function test_submitReport_ignoresMalformedSignatures() public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes32 digest = oracle.reportDigest(r);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(attestor1Key, digest);

        bytes[] memory bad = new bytes[](3);
        bad[0] = abi.encodePacked(rr, s); // 64 bytes (EIP-2098 short form is not accepted)
        bad[1] = abi.encodePacked(rr, bytes32(SECP256K1_N - uint256(s)), v == 27 ? uint8(28) : uint8(27)); // high-s twin
        bad[2] = abi.encodePacked(rr, s, uint8(29)); // invalid v
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 0, 1));
        oracle.submitReport(r, bad);

        bytes[] memory mixed = new bytes[](2);
        mixed[0] = bad[0];
        mixed[1] = abi.encodePacked(rr, s, v);
        vm.expectEmit(true, true, false, true, address(oracle));
        emit IDeliveryOracle.ReportFinalized(seriesId, seller, 10_000, 2_450_000, 0, r.evidenceHash, 1);
        oracle.submitReport(r, mixed);
    }

    function test_submitReport_rejectsDuplicateSigner() public {
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes[] memory one = _signReport(r);
        bytes[] memory twice = new bytes[](2);
        twice[0] = one[0];
        twice[1] = one[0];
        vm.expectRevert(IDeliveryOracle.SignaturesNotSorted.selector);
        oracle.submitReport(r, twice);

        // a duplicate never counts twice toward a threshold of 2
        _activate(attestor2);
        vm.prank(admin);
        oracle.setThreshold(2);
        vm.expectRevert(IDeliveryOracle.SignaturesNotSorted.selector);
        oracle.submitReport(r, twice);
    }

    function test_submitReport_rejectsUnsortedSigners() public {
        _activate(attestor2);
        vm.prank(admin);
        oracle.setThreshold(2);
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes[] memory sorted = _signReportWith(r, _keys(attestor1Key, attestor2Key));
        bytes[] memory reversed = new bytes[](2);
        reversed[0] = sorted[1];
        reversed[1] = sorted[0];
        vm.expectRevert(IDeliveryOracle.SignaturesNotSorted.selector);
        oracle.submitReport(r, reversed);
        oracle.submitReport(r, sorted);
    }

    function test_submitReport_mOfN() public {
        _activate(attestor2);
        _activate(attestor3);
        vm.prank(admin);
        oracle.setThreshold(2);
        _warpToEnd(seriesId);

        // 1 attestor + 1 outsider: one valid signature, two required
        DeliveryReport memory r = _buildReport(seriesId, seller, 7_500, 2_450_000);
        bytes[] memory oneValid = _signReportWith(r, _keys(attestor2Key, outsider1Key));
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 1, 2));
        oracle.submitReport(r, oneValid);

        // any two attestors
        bytes[] memory twoValid = _signReportWith(r, _keys(attestor3Key, attestor1Key));
        vm.expectEmit(true, true, false, true, address(oracle));
        emit IDeliveryOracle.ReportFinalized(seriesId, seller, 7_500, 2_450_000, 0, r.evidenceHash, 2);
        oracle.submitReport(r, twoValid);

        // all three: signer count is reported
        DeliveryReport memory r2 = _buildReport(seriesId, seller2, 10_000, 2_450_000);
        uint256[] memory all = new uint256[](3);
        all[0] = attestor1Key;
        all[1] = attestor2Key;
        all[2] = attestor3Key;
        bytes[] memory threeValid = _signReportWith(r2, all);
        vm.expectEmit(true, true, false, true, address(oracle));
        emit IDeliveryOracle.ReportFinalized(seriesId, seller2, 10_000, 2_450_000, 0, r2.evidenceHash, 3);
        oracle.submitReport(r2, threeValid);
    }

    function test_submitReport_deactivatedAttestorDoesNotCount() public {
        _activate(attestor2);
        vm.prank(admin);
        oracle.setAttestor(attestor1, false);
        _warpToEnd(seriesId);
        DeliveryReport memory r = _buildReport(seriesId, seller, 10_000, 2_450_000);
        bytes[] memory removedSigner = _signReportWith(r, _keys(attestor1Key));
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, 0, 1));
        oracle.submitReport(r, removedSigner);
        oracle.submitReport(r, _signReportWith(r, _keys(attestor2Key)));
    }

    /// @notice Model-based check of the signature rule: a set is accepted iff its well-formed signers
    ///         are strictly ascending and at least `threshold` of them are active attestors. Rejected:
    ///         duplicates and unsorted sets (SignaturesNotSorted), and sets with too few attestor
    ///         signatures, including non-attestor-only sets (NotEnoughSignatures).
    function testFuzz_signatureSetRule(uint256 seed, uint8 thresholdSeed) public {
        _activate(attestor2);
        _activate(attestor3);
        uint8 t = uint8(bound(thresholdSeed, 1, 3));
        vm.prank(admin);
        oracle.setThreshold(t);
        _warpToEnd(seriesId);

        uint256[5] memory pool = [attestor1Key, attestor2Key, attestor3Key, outsider1Key, outsider2Key];
        DeliveryReport memory r = _buildReport(seriesId, seller, uint16(bound(seed, 0, 10_000)), 2_450_000);
        bytes32 digest = oracle.reportDigest(r);

        uint256[] memory picks;
        if (seed & 1 == 1) {
            // a random subset in canonical (sorted, distinct) order
            uint256 mask = (seed >> 1) & 31;
            uint256 n;
            for (uint256 i = 0; i < 5; ++i) if (mask & (1 << i) != 0) ++n;
            picks = new uint256[](n);
            n = 0;
            for (uint256 i = 0; i < 5; ++i) if (mask & (1 << i) != 0) picks[n++] = pool[i];
            picks = _sortKeysBySigner(picks);
        } else {
            // a random sequence: may repeat keys and break the order
            uint256 len = (seed >> 1) % 7;
            picks = new uint256[](len);
            for (uint256 i = 0; i < len; ++i) picks[i] = pool[(seed >> (8 + 8 * i)) % 5];
        }

        bytes[] memory sigs = new bytes[](picks.length);
        bool sorted = true;
        uint256 valid;
        address last;
        for (uint256 i = 0; i < picks.length; ++i) {
            sigs[i] = signDigest(picks[i], digest);
            address signer = vm.addr(picks[i]);
            if (signer <= last) sorted = false;
            last = signer;
            if (signer == attestor1 || signer == attestor2 || signer == attestor3) ++valid;
        }

        bool accepted = sorted && valid >= t;
        if (!sorted) {
            vm.expectRevert(IDeliveryOracle.SignaturesNotSorted.selector);
        } else if (valid < t) {
            vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.NotEnoughSignatures.selector, valid, uint256(t)));
        } else {
            vm.expectEmit(true, true, false, true, address(oracle));
            emit IDeliveryOracle.ReportFinalized(
                seriesId, seller, r.deliveredBps, r.spotPrice, 0, r.evidenceHash, uint8(valid)
            );
        }
        oracle.submitReport(r, sigs);
        (bool exists,) = oracle.getReport(seriesId, seller);
        assertEq(exists, accepted, "stored iff accepted");
    }

    // ── setAttestor ─────────────────────────────────────────────────────────────────────

    function test_setAttestor_addAndRemove() public {
        vm.expectEmit(true, false, false, true, address(oracle));
        emit IDeliveryOracle.AttestorUpdated(attestor2, true);
        vm.prank(admin);
        oracle.setAttestor(attestor2, true);
        _activate(attestor3);
        assertTrue(oracle.isAttestor(attestor2), "added");
        assertEq(oracle.attestors().length, 3, "three");

        // remove from the middle: swap-and-pop keeps the set consistent
        vm.expectEmit(true, false, false, true, address(oracle));
        emit IDeliveryOracle.AttestorUpdated(attestor2, false);
        vm.prank(admin);
        oracle.setAttestor(attestor2, false);
        address[] memory list = oracle.attestors();
        assertEq(list.length, 2, "two left");
        assertTrue(_contains(list, attestor1) && _contains(list, attestor3), "remaining set");
        assertFalse(oracle.isAttestor(attestor2), "removed");

        // the moved entry can still be removed and re-added
        vm.prank(admin);
        oracle.setAttestor(attestor3, false);
        _activate(attestor3);
        assertTrue(oracle.isAttestor(attestor3), "re-added");
        assertEq(oracle.attestors().length, 2, "two");
    }

    function test_setAttestor_isIdempotent() public {
        vm.recordLogs();
        vm.startPrank(admin);
        oracle.setAttestor(attestor1, true); // already active
        oracle.setAttestor(outsider1, false); // already inactive
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 0, "no events for no-ops");
        assertEq(oracle.attestors().length, 1, "unchanged");
    }

    function test_setAttestor_revertsWhenRemovalBreaksThreshold() public {
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(1)));
        vm.prank(admin);
        oracle.setAttestor(attestor1, false);

        _activate(attestor2);
        vm.prank(admin);
        oracle.setThreshold(2);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(2)));
        vm.prank(admin);
        oracle.setAttestor(attestor2, false);

        vm.startPrank(admin);
        oracle.setThreshold(1);
        oracle.setAttestor(attestor2, false);
        vm.stopPrank();
        assertFalse(oracle.isAttestor(attestor2), "removed after lowering threshold");
    }

    function test_setAttestor_revertsOnZeroAddress() public {
        vm.expectRevert(DeliveryOracle.ZeroAddress.selector);
        vm.prank(admin);
        oracle.setAttestor(address(0), true);
    }

    function test_setAttestor_revertsForNonGovernor() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, attestor1, Roles.GOVERNOR_ROLE)
        );
        vm.prank(attestor1);
        oracle.setAttestor(attestor2, true);
    }

    function test_setAttestor_capsCommitteeSize() public {
        vm.startPrank(admin);
        for (uint256 i = 1; i < 255; ++i) {
            oracle.setAttestor(address(uint160(0x10000 + i)), true);
        }
        assertEq(oracle.attestors().length, 255, "full committee");
        vm.expectRevert(DeliveryOracle.TooManyAttestors.selector);
        oracle.setAttestor(attestor2, true);
        oracle.setThreshold(255);
        vm.stopPrank();
        assertEq(uint256(oracle.threshold()), 255, "uint8 threshold covers the full committee");
    }

    // ── setThreshold ────────────────────────────────────────────────────────────────────

    function test_setThreshold_updatesAndEmits() public {
        _activate(attestor2);
        _activate(attestor3);
        vm.expectEmit(false, false, false, true, address(oracle));
        emit IDeliveryOracle.ThresholdUpdated(3);
        vm.prank(admin);
        oracle.setThreshold(3);
        assertEq(uint256(oracle.threshold()), 3);
    }

    function test_setThreshold_revertsOutOfRange() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(0)));
        oracle.setThreshold(0);
        vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, uint8(2)));
        oracle.setThreshold(2);
        vm.stopPrank();
    }

    function test_setThreshold_revertsForNonGovernor() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, submitter, Roles.GOVERNOR_ROLE)
        );
        vm.prank(submitter);
        oracle.setThreshold(1);
    }

    function testFuzz_setThreshold_range(uint8 t, uint8 extra) public {
        extra = uint8(bound(extra, 0, 6));
        vm.startPrank(admin);
        for (uint256 i = 0; i < extra; ++i) {
            oracle.setAttestor(address(uint160(0x20000 + i)), true);
        }
        uint256 count = 1 + uint256(extra);
        if (t == 0 || t > count) vm.expectRevert(abi.encodeWithSelector(IDeliveryOracle.InvalidThreshold.selector, t));
        oracle.setThreshold(t);
        vm.stopPrank();
        assertEq(uint256(oracle.threshold()), (t == 0 || t > count) ? 1 : t, "threshold");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    function _activate(address attestor) internal {
        vm.prank(admin);
        oracle.setAttestor(attestor, true);
    }

    function _keys(uint256 a) internal pure returns (uint256[] memory k) {
        k = new uint256[](1);
        k[0] = a;
    }

    function _keys(uint256 a, uint256 b) internal pure returns (uint256[] memory k) {
        k = new uint256[](2);
        k[0] = a;
        k[1] = b;
    }

    function _contains(address[] memory list, address who) internal pure returns (bool) {
        for (uint256 i = 0; i < list.length; ++i) {
            if (list[i] == who) return true;
        }
        return false;
    }
}
