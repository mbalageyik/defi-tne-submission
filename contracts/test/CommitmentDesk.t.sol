// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {Vm} from "./utils/Test.sol";
import {CommitmentDesk} from "../contracts/desk/CommitmentDesk.sol";
import {ICommitmentDesk, SaleMode, Slice, SliceState} from "../contracts/interfaces/ICommitmentDesk.sol";
import {IComputePriceIndex, IndexFlags, IndexPoint} from "../contracts/interfaces/IComputePriceIndex.sol";
import {ProviderKind} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Metadata} from "@openzeppelin/contracts/token/ERC721/extensions/IERC721Metadata.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC20Errors, IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @dev A contract consent authority (e.g. a provider's multisig): approves a digest signed by `signer` (ERC-1271).
contract MockContractAuthority is IERC1271 {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        if (err == ECDSA.RecoverError.NoError && recovered == signer) return IERC1271.isValidSignature.selector;
        return 0xffffffff;
    }
}

contract CommitmentDeskTest is Fixtures {
    // Fixture slice: $100,000 of face value, $20,000 still billed by the provider after assignment, and a
    // best alternative of $9,000 for the seller.
    uint128 internal constant FACE = 100_000e6;
    uint128 internal constant BILLING = 20_000e6;
    uint128 internal constant BEST_ALT = 9_000e6;
    /// @dev 0.5 per 1.000000 of face value.
    uint128 internal constant ASK = 50_000e6;
    uint64 internal constant ASK_PER_FACE = 500_000;
    uint128 internal constant BOND = 250e6;
    uint64 internal constant WINDOW = 14 days;
    uint64 internal constant TERM = 60 days;
    // Corridors of the fixture slice (closed form).
    uint128 internal constant DESK_FLOOR = 10_000e6; // 9,000e6 × 1e4 / 9,000
    uint128 internal constant DESK_CEILING = 80_000e6; // (100,000e6 − 20,000e6) × 1e4 / 10,000 (also RFQ)
    uint128 internal constant RFQ_FLOOR = 9_782_608_695; // 9,000e6 × 1e4 / 9,200 (also Posted)
    uint128 internal constant POSTED_CEILING = 78_431_372_549; // 80,000e6 × 1e4 / 10,200

    bytes32 internal constant LETTER = keccak256("tne.test.consent-letter");
    bytes32 internal constant EXECUTION = keccak256("tne.test.execution");
    bytes32 internal constant REASON = "DOCS_INCOMPLETE";
    bytes32 internal constant OTHER_INSTRUMENT = keccak256("PTU.OTHER");
    uint256 internal constant UNKNOWN_ID = 999;
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    /// @dev Every slice action that needs an existing slice: the transition matrix and the random walk.
    enum Action {
        Attest,
        ClearKyb,
        PrecheckConsent,
        List,
        Match,
        RequestConsent,
        SubmitConsent,
        ConfirmExecution,
        Settle,
        Reject,
        Withdraw,
        Expire,
        FailExecution,
        WithdrawAfterMatch
    }

    uint256 internal constant ACTION_COUNT = 14;

    address internal seller;
    address internal buyer;
    address internal relayer;
    address internal stranger;
    uint64 internal transferBy;
    bytes32 internal sliceKey;
    /// @dev Sale mode {_act} lists in.
    SaleMode internal listMode;

    function setUp() public override {
        super.setUp();
        seller = makeAddr("seller");
        buyer = makeAddr("buyer");
        relayer = makeAddr("relayer");
        stranger = makeAddr("stranger");
        transferBy = uint64(block.timestamp) + TERM;
        sliceKey = DGT.sliceIndexKey(INSTRUMENT_PTU);
    }

    // ── Construction and configuration ──────────────────────────────────────────────────

    function test_constructor_state() public view {
        assertEq(address(desk.usdc()), address(usdc), "usdc");
        assertEq(address(desk.index()), address(index), "index");
        assertEq(desk.treasury(), treasury, "treasury");
        assertEq(uint256(desk.listingBond()), BOND, "default bond");
        assertEq(uint256(desk.executionWindow()), WINDOW, "default window");
        assertEq(desk.sliceCount(), 0, "no slices");
        assertFalse(desk.paused(), "not paused");
        assertTrue(desk.hasRole(desk.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(desk.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertEq(desk.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "governor id");
        assertEq(desk.ATTESTOR_ROLE(), Roles.ATTESTOR_ROLE, "attestor id");
        assertEq(desk.KYB_ROLE(), Roles.KYB_ROLE, "kyb id");
        assertEq(desk.OPERATOR_ROLE(), Roles.OPERATOR_ROLE, "operator id");
        assertEq(desk.PAUSER_ROLE(), Roles.PAUSER_ROLE, "pauser id");
        assertEq(
            desk.CONSENT_TYPEHASH(),
            keccak256("Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)"),
            "consent type"
        );
        assertEq(desk.EXECUTION_TYPEHASH(), keccak256("Execution(uint256 sliceId,bytes32 executionHash)"), "execution type");
        assertEq(desk.STOLEN_INVENTORY_FLOOR_BPS(), 4_000, "stolen-inventory floor");
        assertEq(desk.name(), "T&E Commitment Slice", "name");
        assertEq(desk.symbol(), "TNE-SLICE", "symbol");
    }

    function test_constructor_revertsOnZeroAddresses() public {
        vm.expectRevert(CommitmentDesk.ZeroAddress.selector);
        new CommitmentDesk(address(0), usdc, index, treasury);
        vm.expectRevert(CommitmentDesk.ZeroAddress.selector);
        new CommitmentDesk(admin, IERC20(address(0)), index, treasury);
        vm.expectRevert(CommitmentDesk.ZeroAddress.selector);
        new CommitmentDesk(admin, usdc, IComputePriceIndex(address(0)), treasury);
        vm.expectRevert(CommitmentDesk.ZeroAddress.selector);
        new CommitmentDesk(admin, usdc, index, address(0));
    }

    function test_constructor_emitsItsParameters() public {
        vm.expectEmit(true, true, true, true);
        emit ICommitmentDesk.DeskParamsUpdated(BOND, WINDOW);
        vm.expectEmit(true, true, true, true);
        emit CommitmentDesk.TreasuryUpdated(treasury);
        new CommitmentDesk(admin, usdc, index, treasury);
    }

    function test_fixtureWiring() public view {
        assertTrue(index.hasRole(Roles.RECORDER_ROLE, address(desk)), "desk records prints");
        assertTrue(desk.hasRole(Roles.ATTESTOR_ROLE, attestor1), "attestor");
        assertTrue(desk.hasRole(Roles.KYB_ROLE, admin), "kyb");
        assertTrue(desk.hasRole(Roles.OPERATOR_ROLE, admin), "operator");
        assertTrue(desk.hasRole(Roles.PAUSER_ROLE, admin), "pauser");
        assertEq(desk.consentAuthority(INSTRUMENT_PTU), consentAuthority, "consent authority");
    }

    function test_feesFor_perMode() public view {
        (uint16 sellerBps, uint16 buyerBps) = desk.feesFor(SaleMode.Desk);
        assertEq(uint256(sellerBps), 1_000, "desk seller fee");
        assertEq(uint256(buyerBps), 0, "desk buyer fee");
        (sellerBps, buyerBps) = desk.feesFor(SaleMode.RFQ);
        assertEq(uint256(sellerBps), 800, "rfq seller fee");
        assertEq(uint256(buyerBps), 0, "rfq buyer fee");
        (sellerBps, buyerBps) = desk.feesFor(SaleMode.Posted);
        assertEq(uint256(sellerBps), 800, "posted seller fee");
        assertEq(uint256(buyerBps), 200, "posted buyer fee");
    }

    // ── Main path ───────────────────────────────────────────────────────────────────────

    function test_mainPath_everyTransitionWithItsEventsAndMoney() public {
        uint256 id = 1;
        bytes32 docs = _docsHash(id);

        // Intake (seller): the title NFT is minted to the seller.
        vm.expectEmit(true, true, true, true, address(desk));
        emit IERC721.Transfer(address(0), seller, id);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceIntake(id, seller, INSTRUMENT_PTU, DGT.EUW, SLICE_TERMS_URI);
        _expectTransition(id, SliceState.None, SliceState.Intake, seller, bytes32(0));
        vm.prank(seller);
        desk.intake(INSTRUMENT_PTU, DGT.EUW, SLICE_TERMS_URI);

        // Attested (attestor): the note is the documents hash.
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceAttested(id, docs, FACE, BILLING, BEST_ALT);
        _expectTransition(id, SliceState.Intake, SliceState.Attested, attestor1, docs);
        vm.prank(attestor1);
        desk.attest(id, docs, FACE, BILLING, BEST_ALT);

        // KybCleared (KYB desk): the seller is cleared.
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.KybUpdated(seller, true);
        _expectTransition(id, SliceState.Attested, SliceState.KybCleared, admin, bytes32(0));
        vm.prank(admin);
        desk.clearKyb(id);

        // ConsentPrecheck (operator).
        _expectTransition(id, SliceState.KybCleared, SliceState.ConsentPrecheck, admin, bytes32(0));
        vm.prank(admin);
        desk.precheckConsent(id);

        // Listed (seller): the listing bond is pulled.
        _fundBond();
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceListed(id, ASK, SaleMode.Desk, DESK_FLOOR, DESK_CEILING, transferBy);
        _expectTransition(id, SliceState.ConsentPrecheck, SliceState.Listed, seller, bytes32(0));
        vm.expectEmit(true, true, true, true, address(usdc));
        emit IERC20.Transfer(seller, address(desk), BOND);
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);

        // Matched (buyer): the escrow is pulled at once.
        _fundEscrow(buyer, id);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceMatched(id, buyer, ASK);
        _expectTransition(id, SliceState.Listed, SliceState.Matched, buyer, bytes32(0));
        vm.expectEmit(true, true, true, true, address(usdc));
        emit IERC20.Transfer(buyer, address(desk), ASK);
        vm.prank(buyer);
        desk.matchSlice(id);
        assertEq(usdc.balanceOf(address(desk)), uint256(ASK) + BOND, "escrow and bond held");

        // ConsentRequested (operator): the note is the consent letter hash.
        _expectTransition(id, SliceState.Matched, SliceState.ConsentRequested, admin, LETTER);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);

        // Consented (anyone relays the authority's decision): the note is the consent digest.
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 consentDigest = desk.consentDigest(id, true, deadline);
        bytes memory consentSig = signDigest(consentAuthorityKey, consentDigest);
        _expectTransition(id, SliceState.ConsentRequested, SliceState.Consented, relayer, consentDigest);
        vm.prank(relayer);
        desk.submitConsent(id, true, deadline, consentSig);

        // Executed (anyone relays the authority's confirmation): the note is the execution hash.
        bytes memory executionSig = _signExecution(id, EXECUTION);
        _expectTransition(id, SliceState.Consented, SliceState.Executed, relayer, EXECUTION);
        vm.prank(relayer);
        desk.confirmExecution(id, EXECUTION, executionSig);

        // Settled → Printed in one call.
        _expectFixtureSettlement(id);
        vm.prank(relayer);
        desk.settle(id);

        _assertFixtureSettled(id);
    }

    function test_getSlice_recordsTheWholeLifecycle() public {
        uint256 id = _sliceAt(SliceState.Listed);
        vm.warp(T0 + 1 hours);
        _matchSliceAs(buyer, id);
        vm.warp(T0 + 2 hours);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
        vm.warp(T0 + 3 hours);
        _consent(id, true);
        vm.warp(T0 + 4 hours);
        _execute(id);
        vm.warp(T0 + 5 hours);
        desk.settle(id);

        Slice memory s = desk.getSlice(id);
        assertEq(s.seller, seller, "seller");
        assertEq(s.buyer, buyer, "buyer");
        assertEq(uint256(s.state), uint256(SliceState.Printed), "state");
        assertEq(uint256(s.mode), uint256(SaleMode.Desk), "mode");
        assertEq(uint256(s.region), DGT.EUW, "region");
        assertEq(uint256(s.transferBy), transferBy, "transferBy");
        assertEq(uint256(s.matchedAt), T0 + 1 hours, "matchedAt");
        assertEq(uint256(s.consentedAt), T0 + 3 hours, "consentedAt");
        assertEq(uint256(s.updatedAt), T0 + 5 hours, "updatedAt");
        assertEq(s.instrument, INSTRUMENT_PTU, "instrument");
        assertEq(uint256(s.faceValue), FACE, "face");
        assertEq(uint256(s.providerBilling), BILLING, "billing");
        assertEq(uint256(s.bestAlternative), BEST_ALT, "best alternative");
        assertEq(uint256(s.askPrice), ASK, "ask");
        assertEq(uint256(s.escrowed), 0, "escrow paid out");
        assertEq(uint256(s.bond), 0, "bond paid out");
        assertEq(s.docsHash, _docsHash(id), "docs");
        assertEq(s.consentLetterHash, LETTER, "letter");
        assertEq(s.executionHash, EXECUTION, "execution");
        assertEq(s.termsURI, SLICE_TERMS_URI, "terms");
        assertEq(uint256(desk.executionDeadline(id)), T0 + 3 hours + WINDOW, "execution deadline");
    }

    // ── Intake, attestation, KYB, consent precheck ──────────────────────────────────────

    function test_intake_opensASliceAndMintsItsTitle() public {
        uint256 id = _intake();
        assertEq(id, 1, "ids start at 1");
        assertEq(desk.sliceCount(), 1, "count");
        Slice memory s = desk.getSlice(id);
        assertEq(s.seller, seller, "seller");
        assertEq(uint256(s.state), uint256(SliceState.Intake), "state");
        assertEq(uint256(s.region), DGT.EUW, "region");
        assertEq(s.instrument, INSTRUMENT_PTU, "instrument");
        assertEq(s.termsURI, SLICE_TERMS_URI, "terms");
        assertEq(uint256(s.updatedAt), T0, "updatedAt");
        assertEq(desk.ownerOf(id), seller, "title minted to the seller");
        assertEq(desk.balanceOf(seller), 1, "one title");
        assertEq(desk.tokenURI(id), SLICE_TERMS_URI, "token URI = public terms");

        // anyone may open a slice, for any instrument and hub; ids increment
        vm.prank(stranger);
        assertEq(desk.intake(OTHER_INSTRUMENT, DGT.TRC, "ipfs://other"), 2, "second id");
        assertEq(desk.sliceCount(), 2, "count");
    }

    function test_intake_reverts() public {
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        vm.prank(seller);
        desk.intake(bytes32(0), DGT.EUW, SLICE_TERMS_URI);
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidRegion.selector, uint8(3)));
        vm.prank(seller);
        desk.intake(INSTRUMENT_PTU, 3, SLICE_TERMS_URI);
        assertEq(desk.sliceCount(), 0, "nothing opened");
    }

    function test_attest_recordsTheAttestedValues() public {
        uint256 id = _intake();
        bytes32 docs = _docsHash(id);
        vm.warp(T0 + 1 hours);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceAttested(id, docs, FACE, BILLING, BEST_ALT);
        _expectTransition(id, SliceState.Intake, SliceState.Attested, attestor1, docs);
        vm.prank(attestor1);
        desk.attest(id, docs, FACE, BILLING, BEST_ALT);

        Slice memory s = desk.getSlice(id);
        assertEq(s.docsHash, docs, "docs");
        assertEq(uint256(s.faceValue), FACE, "face");
        assertEq(uint256(s.providerBilling), BILLING, "billing");
        assertEq(uint256(s.bestAlternative), BEST_ALT, "best alternative");
        assertEq(uint256(s.updatedAt), T0 + 1 hours, "updatedAt");
    }

    function test_attest_reverts() public {
        uint256 id = _intake();
        bytes32 docs = _docsHash(id);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, admin, Roles.ATTESTOR_ROLE)
        );
        vm.prank(admin);
        desk.attest(id, docs, FACE, BILLING, BEST_ALT);

        vm.startPrank(attestor1);
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        desk.attest(id, docs, 0, BILLING, BEST_ALT);
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        desk.attest(id, bytes32(0), FACE, BILLING, BEST_ALT);
        // providerBilling and bestAlternative may be zero
        desk.attest(id, docs, FACE, 0, 0);
        vm.stopPrank();
        _assertState(id, SliceState.Attested);
    }

    function test_clearKyb_clearsTheSeller() public {
        uint256 id = _sliceAt(SliceState.Attested);
        assertFalse(desk.kybCleared(seller), "not yet cleared");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, attestor1, Roles.KYB_ROLE)
        );
        vm.prank(attestor1);
        desk.clearKyb(id);

        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.KybUpdated(seller, true);
        _expectTransition(id, SliceState.Attested, SliceState.KybCleared, admin, bytes32(0));
        vm.prank(admin);
        desk.clearKyb(id);
        assertTrue(desk.kybCleared(seller), "seller cleared");
    }

    function test_precheckConsent_requiresAConsentAuthority() public {
        vm.prank(seller);
        uint256 id = desk.intake(OTHER_INSTRUMENT, DGT.EUW, SLICE_TERMS_URI);
        vm.prank(attestor1);
        desk.attest(id, _docsHash(id), FACE, BILLING, BEST_ALT);
        vm.prank(admin);
        desk.clearKyb(id);

        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, attestor1, Roles.OPERATOR_ROLE)
        );
        vm.prank(attestor1);
        desk.precheckConsent(id);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, OTHER_INSTRUMENT));
        vm.prank(admin);
        desk.precheckConsent(id);

        vm.prank(admin);
        desk.setConsentAuthority(OTHER_INSTRUMENT, consentAuthority);
        _expectTransition(id, SliceState.KybCleared, SliceState.ConsentPrecheck, admin, bytes32(0));
        vm.prank(admin);
        desk.precheckConsent(id);
    }

    // ── Listing: checks, corridor, stolen-inventory floor, bond ─────────────────────────

    function test_list_recordsTheTermsAndPullsTheBond() public {
        uint256 id = _newSlice();
        _fundBond();
        vm.warp(T0 + 1 hours);
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.RFQ, transferBy);

        Slice memory s = desk.getSlice(id);
        assertEq(uint256(s.state), uint256(SliceState.Listed), "listed");
        assertEq(uint256(s.askPrice), ASK, "ask");
        assertEq(uint256(s.mode), uint256(SaleMode.RFQ), "mode");
        assertEq(uint256(s.transferBy), transferBy, "transferBy");
        assertEq(uint256(s.bond), BOND, "bond");
        assertEq(uint256(s.updatedAt), T0 + 1 hours, "updatedAt");
        assertEq(usdc.balanceOf(seller), 0, "bond pulled from the seller");
        assertEq(usdc.balanceOf(address(desk)), BOND, "bond held by the desk");
    }

    function test_list_checksInOrder() public {
        uint256 id = _newSlice();
        _fundBond();
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.NotSeller.selector, id));
        vm.prank(stranger);
        desk.list(id, ASK, SaleMode.Desk, transferBy);

        vm.startPrank(seller);
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        desk.list(id, 0, SaleMode.Desk, transferBy);
        // transferBy must be strictly in the future
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.list(id, ASK, SaleMode.Desk, uint64(block.timestamp));
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.list(id, ASK, SaleMode.Desk, 0);
        // 99,999 base units on $100,000 of face: price-per-face truncates to 0
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        desk.list(id, 99_999, SaleMode.Desk, transferBy);
        // from price-per-face 1 on, the corridor decides
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.AskOutsideCorridor.selector, uint128(100_000), DESK_FLOOR, DESK_CEILING)
        );
        desk.list(id, 100_000, SaleMode.Desk, transferBy);
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.AskOutsideCorridor.selector, DESK_FLOOR - 1, DESK_FLOOR, DESK_CEILING)
        );
        desk.list(id, DESK_FLOOR - 1, SaleMode.Desk, transferBy);
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.AskOutsideCorridor.selector, DESK_CEILING + 1, DESK_FLOOR, DESK_CEILING)
        );
        desk.list(id, DESK_CEILING + 1, SaleMode.Desk, transferBy);
        // one second ahead is enough
        desk.list(id, ASK, SaleMode.Desk, uint64(block.timestamp) + 1);
        vm.stopPrank();
        _assertState(id, SliceState.Listed);
    }

    function test_list_requiresTheSellerToStayKybCleared() public {
        uint256 id = _newSlice();
        _fundBond();
        vm.prank(admin);
        desk.setKyb(seller, false);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.KybRequired.selector, seller));
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);

        vm.prank(admin);
        desk.setKyb(seller, true);
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);
        _assertState(id, SliceState.Listed);
    }

    function test_list_requiresTheConsentAuthority() public {
        uint256 id = _newSlice();
        _fundBond();
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, address(0));
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);
    }

    function test_list_needsTheBondApproval() public {
        uint256 id = _newSlice();
        _fund(seller, BOND);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(desk), 0, uint256(BOND))
        );
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);
        _assertState(id, SliceState.ConsentPrecheck);
    }

    function test_list_zeroBondPullsNothing() public {
        vm.prank(admin);
        desk.setDeskParams(0, WINDOW);
        uint256 id = _newSlice();
        vm.recordLogs();
        vm.prank(seller); // no balance and no approval needed
        desk.list(id, ASK, SaleMode.Desk, transferBy);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(usdc), IERC20.Transfer.selector), 0, "no transfer");
        assertEq(uint256(desk.getSlice(id).bond), 0, "no bond");

        _matchSliceAs(buyer, id);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
        _consent(id, true);
        _execute(id);
        vm.recordLogs();
        desk.settle(id);
        logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(desk), ICommitmentDesk.BondReleased.selector), 0, "no bond to release");
        assertEq(usdc.balanceOf(seller), 45_000e6, "proceeds only");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
    }

    function test_listingBond_isFixedAtListing() public {
        uint256 id = _sliceAt(SliceState.Listed);
        vm.prank(admin);
        desk.setDeskParams(1_000e6, WINDOW);
        assertEq(uint256(desk.getSlice(id).bond), BOND, "bond snapshot");
        _advance(id, SliceState.Printed);
        assertEq(usdc.balanceOf(seller), 45_000e6 + uint256(BOND), "the bond pulled is the bond paid back");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
    }

    function test_corridor_closedFormPerMode() public {
        uint256 id = _newSlice();
        _assertCorridor(id, SaleMode.Desk, DESK_FLOOR, DESK_CEILING, false);
        _assertCorridor(id, SaleMode.RFQ, RFQ_FLOOR, DESK_CEILING, false);
        _assertCorridor(id, SaleMode.Posted, RFQ_FLOOR, POSTED_CEILING, false);
    }

    function test_corridor_isZeroBeforeAttestation() public {
        uint256 id = _intake();
        _assertCorridor(id, SaleMode.Desk, 0, 0, false);
        _assertCorridor(UNKNOWN_ID, SaleMode.Posted, 0, 0, false);
    }

    function test_corridor_boundsAreInclusivePerMode() public {
        _assertListable(SaleMode.Desk, DESK_FLOOR);
        _assertListable(SaleMode.Desk, DESK_CEILING);
        _assertListable(SaleMode.RFQ, RFQ_FLOOR);
        _assertListable(SaleMode.RFQ, DESK_CEILING);
        _assertListable(SaleMode.Posted, RFQ_FLOOR);
        _assertListable(SaleMode.Posted, POSTED_CEILING);
        _assertNotListable(SaleMode.RFQ, RFQ_FLOOR - 1, RFQ_FLOOR, DESK_CEILING);
        _assertNotListable(SaleMode.Posted, POSTED_CEILING + 1, RFQ_FLOOR, POSTED_CEILING);
        // the RFQ floor is below the Desk floor (8% fee instead of 10%)
        _assertNotListable(SaleMode.Desk, RFQ_FLOOR, DESK_FLOOR, DESK_CEILING);
    }

    function test_list_emptyCorridorWhenTheBestAlternativeIsTooHigh() public {
        // floor = 80,000e6 × 1e4 / 9,000 = 88,888,888,888 > ceiling = 80,000e6
        uint256 id = _prepareSlice(seller, FACE, BILLING, 80_000e6);
        _assertCorridor(id, SaleMode.Desk, 88_888_888_888, DESK_CEILING, true);
        _assertCorridor(id, SaleMode.RFQ, 86_956_521_739, DESK_CEILING, true);
        _fundBond();
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.EmptyCorridor.selector, uint128(88_888_888_888), DESK_CEILING)
        );
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);
    }

    function test_corridor_billingAtOrAboveFaceLeavesNoRoom() public {
        // billing == face: ceiling 0 below a positive floor
        uint256 id = _prepareSlice(seller, FACE, FACE, BEST_ALT);
        _assertCorridor(id, SaleMode.Desk, DESK_FLOOR, 0, true);
        _fundBond();
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.EmptyCorridor.selector, DESK_FLOOR, uint128(0)));
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);

        // billing above face, no best alternative: [0, 0] is not empty, but no positive ask fits
        uint256 id2 = _prepareSlice(seller, FACE, FACE + 1, 0);
        _assertCorridor(id2, SaleMode.Posted, 0, 0, false);
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.AskOutsideCorridor.selector, ASK, uint128(0), uint128(0))
        );
        vm.prank(seller);
        desk.list(id2, ASK, SaleMode.Posted, transferBy);
    }

    function testFuzz_corridor_matchesTheClosedForm(uint128 face, uint128 billing, uint128 bestAlt, uint8 modeSeed)
        public
    {
        face = uint128(bound(face, 1, type(uint128).max));
        SaleMode mode = SaleMode(modeSeed % 3);
        uint256 id = _prepareSlice(seller, face, billing, bestAlt);
        (uint256 expectedFloor, uint256 expectedCeiling) = _closedFormCorridor(face, billing, bestAlt, mode);
        _assertCorridor(id, mode, uint128(expectedFloor), uint128(expectedCeiling), expectedFloor > expectedCeiling);
        _assertCorridorProperties(id, mode, face, billing, bestAlt);
    }

    function testFuzz_list_acceptsExactlyTheCorridor(uint256 askSeed, uint8 modeSeed) public {
        SaleMode mode = SaleMode(modeSeed % 3);
        uint128 ask = uint128(bound(askSeed, 100_000, 2 * uint256(FACE))); // price-per-face ≥ 1
        uint256 id = _newSlice();
        (uint128 floor, uint128 ceiling,) = desk.corridor(id, mode);
        _fundBond();
        bool inside = ask >= floor && ask <= ceiling;
        if (!inside) {
            vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.AskOutsideCorridor.selector, ask, floor, ceiling));
        }
        vm.prank(seller);
        desk.list(id, ask, mode, transferBy);
        _assertState(id, inside ? SliceState.Listed : SliceState.ConsentPrecheck);
    }

    function test_list_stolenInventoryFloorIsFortyPercentOfTheOfficialValue() public {
        _publishOfficialSliceValue(1_250_000); // 40% of 1.25 per face = 0.5 per face = ASK
        uint256 id = _newSlice();
        _fundBond();
        // 49,999.99 on $100,000 of face → 0.4999999 per face, truncated to 499,999: below 40%
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.BelowStolenInventoryFloor.selector, uint256(499_999), uint256(1_250_000))
        );
        vm.prank(seller);
        desk.list(id, ASK - 10_000, SaleMode.Desk, transferBy);
        // the floor is checked before the corridor
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.BelowStolenInventoryFloor.selector, uint256(10), uint256(1_250_000))
        );
        vm.prank(seller);
        desk.list(id, 1e6, SaleMode.Desk, transferBy);
        // exactly 40% is accepted
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, transferBy);
        _assertState(id, SliceState.Listed);
    }

    function test_list_stolenInventoryFloorFollowsTheCarriedOfficialValue() public {
        _publishOfficialSliceValue(1_250_000);
        _warpToNextPeriod();
        _publishPending(sliceKey); // an empty period carries the official value
        IndexPoint memory p = index.latest(sliceKey);
        assertEq(uint256(p.flags), IndexFlags.NO_TRADES | IndexFlags.CARRIED, "carried point");
        assertEq(uint256(p.value), 1_250_000, "carried value");

        uint256 id = _newSlice();
        _fundBond();
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.BelowStolenInventoryFloor.selector, uint256(499_999), uint256(1_250_000))
        );
        vm.prank(seller);
        desk.list(id, ASK - 10_000, SaleMode.Desk, transferBy);
    }

    function test_list_noStolenInventoryFloorWithoutAnOfficialValue() public {
        // one print makes a thin period: published with value 0, so there is no reference yet
        address recorder = makeAddr("sliceRecorder");
        vm.prank(admin);
        index.grantRole(Roles.RECORDER_ROLE, recorder);
        vm.prank(recorder);
        index.recordPrint(sliceKey, 1_250_000, FACE, stranger, relayer);
        _warpToNextPeriod();
        _publishPending(sliceKey);
        assertEq(uint256(index.latest(sliceKey).value), 0, "no official value");

        // the corridor floor (0.1 per face, 8% of the thin print) lists
        uint256 id = _listedAt(SaleMode.Desk, DESK_FLOOR);
        _assertState(id, SliceState.Listed);
    }

    function test_settlementPrints_setTheSliceIndexThatGatesListings() public {
        // five settlements between distinct, unrelated sellers and buyers in one index period
        for (uint256 i = 0; i < 5; ++i) {
            address s = makeAddr(string.concat("deskSeller", vm.toString(i)));
            address b = makeAddr(string.concat("deskBuyer", vm.toString(i)));
            uint256 id = _prepareSlice(s, FACE, BILLING, BEST_ALT);
            _listSlice(id, ASK, SaleMode.Desk, transferBy);
            _matchSliceAs(b, id);
            _advance(id, SliceState.Printed);
        }
        _warpToNextPeriod();
        assertEq(_publishPending(sliceKey), 1, "one period published");
        IndexPoint memory p = index.latest(sliceKey);
        assertEq(uint256(p.flags), IndexFlags.SUFFICIENT, "sufficient");
        assertEq(uint256(p.value), ASK_PER_FACE, "official value = price per face");
        assertEq(uint256(p.n), 5, "n");
        assertEq(uint256(p.pairs), 5, "pairs");
        assertEq(uint256(p.volume), 5 * uint256(FACE), "volume = face values");

        // the official 0.5 per face now refuses asks below 0.2 per face
        uint256 next = _newSlice();
        _fundBond();
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.BelowStolenInventoryFloor.selector, uint256(199_999), uint256(500_000))
        );
        vm.prank(seller);
        desk.list(next, 19_999_990_000, SaleMode.Desk, transferBy);
        vm.prank(seller);
        desk.list(next, 20_000e6, SaleMode.Desk, transferBy);
        _assertState(next, SliceState.Listed);
    }

    // ── Match, consent request ──────────────────────────────────────────────────────────

    function test_matchSlice_escrowsTheAskPlusTheBuyerFee() public {
        uint256 id = _listedAt(SaleMode.Posted, ASK);
        uint256 escrow = _fundEscrow(buyer, id);
        assertEq(escrow, 51_000e6, "ask + 2%");
        vm.warp(T0 + 1 hours);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceMatched(id, buyer, 51_000e6);
        _expectTransition(id, SliceState.Listed, SliceState.Matched, buyer, bytes32(0));
        vm.expectEmit(true, true, true, true, address(usdc));
        emit IERC20.Transfer(buyer, address(desk), 51_000e6);
        vm.prank(buyer);
        desk.matchSlice(id);

        Slice memory s = desk.getSlice(id);
        assertEq(s.buyer, buyer, "buyer");
        assertEq(uint256(s.escrowed), 51_000e6, "escrowed");
        assertEq(uint256(s.matchedAt), T0 + 1 hours, "matchedAt");
        assertEq(usdc.balanceOf(buyer), 0, "escrow pulled");
        assertEq(usdc.balanceOf(address(desk)), 51_000e6 + uint256(BOND), "escrow and bond held");
    }

    function test_matchSlice_reverts() public {
        uint256 id = _sliceAt(SliceState.Listed);
        vm.expectRevert(ICommitmentDesk.SellerCannotBuy.selector);
        vm.prank(seller);
        desk.matchSlice(id);

        _fund(buyer, ASK);
        vm.prank(buyer);
        usdc.approve(address(desk), ASK - 1);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.KybRequired.selector, buyer));
        vm.prank(buyer);
        desk.matchSlice(id);

        vm.prank(admin);
        desk.setKyb(buyer, true);
        vm.expectRevert(
            abi.encodeWithSelector(
                IERC20Errors.ERC20InsufficientAllowance.selector, address(desk), uint256(ASK) - 1, uint256(ASK)
            )
        );
        vm.prank(buyer);
        desk.matchSlice(id);

        vm.prank(buyer);
        usdc.approve(address(desk), ASK);
        vm.warp(transferBy + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        vm.prank(buyer);
        desk.matchSlice(id);
        vm.warp(transferBy); // inclusive
        vm.prank(buyer);
        desk.matchSlice(id);
        _assertState(id, SliceState.Matched);
    }

    function test_matchSlice_buyerKybCanBeRevoked() public {
        uint256 id = _sliceAt(SliceState.Listed);
        _fundEscrow(buyer, id);
        vm.prank(admin);
        desk.setKyb(buyer, false);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.KybRequired.selector, buyer));
        vm.prank(buyer);
        desk.matchSlice(id);
    }

    function test_requestConsent_recordsTheLetter() public {
        uint256 id = _sliceAt(SliceState.Matched);
        _expectTransition(id, SliceState.Matched, SliceState.ConsentRequested, admin, LETTER);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
        assertEq(desk.getSlice(id).consentLetterHash, LETTER, "letter");
    }

    function test_requestConsent_reverts() public {
        uint256 id = _sliceAt(SliceState.Matched);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, attestor1, Roles.OPERATOR_ROLE)
        );
        vm.prank(attestor1);
        desk.requestConsent(id, LETTER);
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        vm.prank(admin);
        desk.requestConsent(id, bytes32(0));

        vm.warp(transferBy + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
        vm.warp(transferBy); // inclusive
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
        _assertState(id, SliceState.ConsentRequested);
    }

    // ── Consent ─────────────────────────────────────────────────────────────────────────

    function test_submitConsent_approvalFixesTheExecutionDeadline() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        vm.warp(T0 + 2 hours);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 digest = desk.consentDigest(id, true, deadline);
        bytes memory signature = signDigest(consentAuthorityKey, digest);
        _expectTransition(id, SliceState.ConsentRequested, SliceState.Consented, relayer, digest);
        vm.prank(relayer);
        desk.submitConsent(id, true, deadline, signature);

        assertEq(uint256(desk.getSlice(id).consentedAt), T0 + 2 hours, "consentedAt");
        assertEq(uint256(desk.executionDeadline(id)), T0 + 2 hours + WINDOW, "consentedAt + window");
        assertEq(usdc.balanceOf(address(desk)), uint256(ASK) + BOND, "nothing moves at consent");
    }

    function test_submitConsent_refusalRefundsTheBuyerAndReleasesTheBond() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 digest = desk.consentDigest(id, false, deadline);
        bytes memory signature = signDigest(consentAuthorityKey, digest);
        _expectTransition(id, SliceState.ConsentRequested, SliceState.Refused, relayer, digest);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.Refunded(id, buyer, ASK);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.BondReleased(id, seller, BOND);
        vm.prank(relayer);
        desk.submitConsent(id, false, deadline, signature);

        _assertState(id, SliceState.Refused);
        _assertHoldsNothing(id);
        assertEq(uint256(desk.getSlice(id).consentedAt), 0, "never consented");
        assertEq(uint256(desk.executionDeadline(id)), 0, "no execution deadline");
        assertEq(usdc.balanceOf(buyer), ASK, "buyer refunded in full");
        assertEq(usdc.balanceOf(seller), BOND, "bond back to the seller");
        assertEq(usdc.balanceOf(treasury), 0, "no fee");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        assertEq(desk.ownerOf(id), seller, "title stays with the seller");
    }

    function test_submitConsent_deadlineIsInclusive() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 hours;
        bytes memory signature = _signConsent(id, true, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.submitConsent(id, true, deadline, signature);
        vm.warp(deadline);
        desk.submitConsent(id, true, deadline, signature);
        _assertState(id, SliceState.Consented);
    }

    function test_submitConsent_closesAtTransferByWhateverTheSignedDeadline() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = transferBy + 30 days;
        bytes memory signature = _signConsent(id, true, deadline);
        vm.warp(transferBy + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.submitConsent(id, true, deadline, signature);
        vm.warp(transferBy);
        desk.submitConsent(id, true, deadline, signature);
        assertEq(uint256(desk.executionDeadline(id)), transferBy, "window cut short by transferBy");
    }

    function test_submitConsent_rejectsAReplay() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory signature = _signConsent(id, true, deadline);
        vm.prank(relayer);
        desk.submitConsent(id, true, deadline, signature);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, id, SliceState.Consented));
        vm.prank(relayer);
        desk.submitConsent(id, true, deadline, signature);
    }

    function test_submitConsent_isBoundToTheSlice() public {
        uint256 a = _sliceAt(SliceState.ConsentRequested);
        uint256 b = _sliceAt(SliceState.ConsentRequested); // same seller, buyer and instrument
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory forA = _signConsent(a, true, deadline);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(b, true, deadline, forA);
        desk.submitConsent(a, true, deadline, forA);
        _assertState(a, SliceState.Consented);
        _assertState(b, SliceState.ConsentRequested);
    }

    function test_submitConsent_bindsTheMatchedBuyer() public {
        // a decision signed before the match (buyer = 0) does not cover the buyer who matched
        uint256 id = _sliceAt(SliceState.Listed);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory beforeMatch = _signConsent(id, true, deadline);
        _matchSliceAs(buyer, id);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, true, deadline, beforeMatch);
    }

    function test_submitConsent_rejectsAWrongSigner() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 digest = desk.consentDigest(id, true, deadline);
        (, uint256 impostorKey) = makeAddrAndKey("impostor");
        bytes memory byImpostor = signDigest(impostorKey, digest);
        bytes memory byAttestor = signDigest(attestor1Key, digest);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, true, deadline, byImpostor);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, true, deadline, byAttestor);
        _assertState(id, SliceState.ConsentRequested);
    }

    function test_submitConsent_rejectsATamperedDecisionOrDeadline() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory refusal = _signConsent(id, false, deadline);
        bytes memory approval = _signConsent(id, true, deadline);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, true, deadline, refusal); // a refusal relayed as an approval
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, false, deadline, approval); // an approval relayed as a refusal
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, true, deadline + 1, approval); // a later deadline than signed
        _assertState(id, SliceState.ConsentRequested);
    }

    function test_submitConsent_rejectsSignaturesForAnotherDomain() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 structHash = _consentStructHash(id, true, deadline);
        bytes32[4] memory digests = [
            _typedDigest(structHash, "TNE Commitment Desk", "1", block.chainid, address(0xBEEF)), // another desk
            _typedDigest(structHash, "TNE Commitment Desk", "1", block.chainid + 1, address(desk)), // another chain
            _typedDigest(structHash, "TNE Commitment Desk", "2", block.chainid, address(desk)), // another version
            _typedDigest(structHash, "TNE Desk", "1", block.chainid, address(desk)) // another name
        ];
        for (uint256 i = 0; i < digests.length; ++i) {
            bytes memory signature = signDigest(consentAuthorityKey, digests[i]);
            vm.expectRevert(ICommitmentDesk.BadSignature.selector);
            desk.submitConsent(id, true, deadline, signature);
        }
        bytes memory valid = signDigest(
            consentAuthorityKey, _typedDigest(structHash, "TNE Commitment Desk", "1", block.chainid, address(desk))
        );
        desk.submitConsent(id, true, deadline, valid);
        _assertState(id, SliceState.Consented);
    }

    function test_submitConsent_rejectsMalformedSignatures() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(consentAuthorityKey, desk.consentDigest(id, true, deadline));
        bytes[5] memory malformed = [
            bytes(""),
            abi.encodePacked(r, s), // 64 bytes: compact signatures are not accepted
            abi.encodePacked(r, s, v, uint8(0)), // 66 bytes
            abi.encodePacked(r, s, uint8(0)), // invalid v
            abi.encodePacked(r, bytes32(SECP256K1_N - uint256(s)), v == 27 ? uint8(28) : uint8(27)) // high-s twin
        ];
        for (uint256 i = 0; i < malformed.length; ++i) {
            vm.expectRevert(ICommitmentDesk.BadSignature.selector);
            desk.submitConsent(id, true, deadline, malformed[i]);
        }
        desk.submitConsent(id, true, deadline, abi.encodePacked(r, s, v));
        _assertState(id, SliceState.Consented);
    }

    /// @dev Security review finding 11: a rotation applies to slices listed after it. A slice in flight can
    ///      be signed neither by the new key (the governor cannot approve it) nor any more by the old one; it
    ///      can be expired at once, refunding the buyer.
    function test_submitConsent_aRotationBlocksSlicesListedUnderTheOldAuthority() public {
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        assertEq(desk.sliceAuthority(id), consentAuthority, "recorded at listing");
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory byOld = _signConsent(id, true, deadline);
        (address newAuthority, uint256 newKey) = makeAddrAndKey("newAuthority");
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.ConsentAuthorityUpdated(INSTRUMENT_PTU, newAuthority);
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, newAuthority);
        assertEq(desk.consentAuthority(INSTRUMENT_PTU), newAuthority, "rotated");

        bytes memory byNew = signDigest(newKey, desk.consentDigest(id, true, deadline));
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.submitConsent(id, true, deadline, byNew);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.submitConsent(id, true, deadline, byOld);
        desk.expire(id); // before transferBy: the slice can never be consented
        _assertState(id, SliceState.Expired);
        assertEq(usdc.balanceOf(buyer), ASK, "buyer refunded");
    }

    function test_submitConsent_slicesListedAfterARotationFollowTheNewAuthority() public {
        (address newAuthority, uint256 newKey) = makeAddrAndKey("newAuthority");
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, newAuthority);
        uint256 id = _sliceAt(SliceState.ConsentRequested);
        assertEq(desk.sliceAuthority(id), newAuthority, "recorded at listing");
        uint64 deadline = uint64(block.timestamp) + 1 days;
        desk.submitConsent(id, true, deadline, signDigest(newKey, desk.consentDigest(id, true, deadline)));
        _assertState(id, SliceState.Consented);
    }

    function test_removedAuthority_blocksConsentAndExecutionButNotTheExits() public {
        uint256 requested = _sliceAt(SliceState.ConsentRequested);
        uint256 consented = _sliceAt(SliceState.Consented);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory consentSig = _signConsent(requested, true, deadline);
        bytes memory executionSig = _signExecution(consented, EXECUTION);
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, address(0));

        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.submitConsent(requested, true, deadline, consentSig);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.confirmExecution(consented, EXECUTION, executionSig);

        vm.warp(transferBy + 1);
        desk.expire(requested);
        desk.expire(consented);
        assertEq(usdc.balanceOf(buyer), 2 * uint256(ASK), "both buyers refunded");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
    }

    function test_contractAuthority_signsThroughErc1271() public {
        (address walletSigner, uint256 walletKey) = makeAddrAndKey("walletSigner");
        MockContractAuthority wallet = new MockContractAuthority(walletSigner);
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, address(wallet));

        uint256 id = _sliceAt(SliceState.ConsentRequested);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 digest = desk.consentDigest(id, true, deadline);
        bytes memory byFormerEoa = signDigest(consentAuthorityKey, digest);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.submitConsent(id, true, deadline, byFormerEoa);
        desk.submitConsent(id, true, deadline, signDigest(walletKey, digest));
        _assertState(id, SliceState.Consented);

        bytes memory confirmation = signDigest(walletKey, desk.executionDigest(id, EXECUTION));
        desk.confirmExecution(id, EXECUTION, confirmation);
        _assertState(id, SliceState.Executed);
    }

    function test_domainSeparator_isTheDeskDomain() public view {
        bytes32 domain = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, keccak256("TNE Commitment Desk"), keccak256("1"), block.chainid, address(desk)
            )
        );
        assertEq(desk.domainSeparator(), domain, "domain separator");
        (, string memory name, string memory version, uint256 chainId, address verifyingContract,,) = desk.eip712Domain();
        assertEq(name, "TNE Commitment Desk", "name");
        assertEq(version, "1", "version");
        assertEq(chainId, block.chainid, "chain");
        assertEq(verifyingContract, address(desk), "verifying contract");
    }

    function test_digests_matchTheEip712Encoding() public {
        uint256 id = _sliceAt(SliceState.Matched);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes32 domain = desk.domainSeparator();
        bytes32 consentStruct = keccak256(
            abi.encode(
                keccak256("Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)"),
                id,
                seller,
                buyer,
                true,
                deadline
            )
        );
        assertEq(
            desk.consentDigest(id, true, deadline),
            keccak256(abi.encodePacked("\x19\x01", domain, consentStruct)),
            "consent digest"
        );
        bytes32 executionStruct =
            keccak256(abi.encode(keccak256("Execution(uint256 sliceId,bytes32 executionHash)"), id, EXECUTION));
        assertEq(
            desk.executionDigest(id, EXECUTION),
            keccak256(abi.encodePacked("\x19\x01", domain, executionStruct)),
            "execution digest"
        );
    }

    // ── Execution, settlement ───────────────────────────────────────────────────────────

    function test_confirmExecution_recordsTheExecutionHash() public {
        uint256 id = _sliceAt(SliceState.Consented);
        bytes memory signature = _signExecution(id, EXECUTION);
        _expectTransition(id, SliceState.Consented, SliceState.Executed, relayer, EXECUTION);
        vm.prank(relayer);
        desk.confirmExecution(id, EXECUTION, signature);
        assertEq(desk.getSlice(id).executionHash, EXECUTION, "execution hash");
        assertEq(usdc.balanceOf(address(desk)), uint256(ASK) + BOND, "nothing moves before settlement");
    }

    function test_confirmExecution_deadlineIsInclusive() public {
        uint256 id = _sliceAt(SliceState.Consented);
        uint64 executionDeadline = desk.executionDeadline(id);
        bytes memory signature = _signExecution(id, EXECUTION);
        vm.warp(executionDeadline + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.confirmExecution(id, EXECUTION, signature);
        vm.warp(executionDeadline);
        desk.confirmExecution(id, EXECUTION, signature);
        _assertState(id, SliceState.Executed);
    }

    function test_confirmExecution_rejectsBadConfirmations() public {
        uint256 id = _sliceAt(SliceState.Consented);
        uint256 other = _sliceAt(SliceState.Consented);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory forZero = _signExecution(id, bytes32(0));
        bytes memory forOtherHash = _signExecution(id, keccak256("tne.test.other-execution"));
        bytes memory forOtherSlice = _signExecution(other, EXECUTION);
        bytes memory byAttestor = signDigest(attestor1Key, desk.executionDigest(id, EXECUTION));
        bytes memory consentNotExecution = _signConsent(id, true, deadline);

        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        desk.confirmExecution(id, bytes32(0), forZero);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.confirmExecution(id, EXECUTION, forOtherHash);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.confirmExecution(id, EXECUTION, forOtherSlice);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.confirmExecution(id, EXECUTION, byAttestor);
        vm.expectRevert(ICommitmentDesk.BadSignature.selector);
        desk.confirmExecution(id, EXECUTION, consentNotExecution);

        bytes memory valid = _signExecution(id, EXECUTION);
        desk.confirmExecution(id, EXECUTION, valid);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, id, SliceState.Executed));
        desk.confirmExecution(id, EXECUTION, valid); // replay
    }

    function test_settle_deskModeChargesTheSellerTenPercent() public {
        _assertSettlement(SaleMode.Desk, ASK, 5_000e6, 0);
    }

    function test_settle_rfqModeChargesTheSellerEightPercent() public {
        _assertSettlement(SaleMode.RFQ, ASK, 4_000e6, 0);
    }

    function test_settle_postedModeChargesEightPercentPlusTwoPercent() public {
        _assertSettlement(SaleMode.Posted, ASK, 4_000e6, 1_000e6);
    }

    function test_settle_feesRoundDown() public {
        // 33,333.333333 in Posted mode: 8% = 2,666.66666664 → 2,666.666666; 2% = 666.66666666 → 666.666666
        _assertSettlement(SaleMode.Posted, 33_333_333_333, 2_666_666_666, 666_666_666);
    }

    function testFuzz_settle_feesAndPrintFollowTheAsk(uint256 askSeed, uint8 modeSeed) public {
        SaleMode mode = SaleMode(modeSeed % 3);
        uint128 ask = _askIn(mode, askSeed);
        uint256 id = _listedAt(mode, ask);
        uint256 escrow = _matchSliceAs(buyer, id);
        _advance(id, SliceState.Printed);

        (uint16 sellerFeeBps, uint16 buyerFeeBps) = desk.feesFor(mode);
        assertEq(escrow, uint256(ask) + DGT.bps(ask, buyerFeeBps), "escrow = ask + buyer fee");
        assertLe(escrow, uint256(FACE - BILLING), "the buyer never pays more than the room left");
        assertEq(usdc.balanceOf(seller), uint256(ask) - DGT.bps(ask, sellerFeeBps) + BOND, "seller");
        assertEq(usdc.balanceOf(treasury), DGT.bps(ask, sellerFeeBps) + DGT.bps(ask, buyerFeeBps), "treasury");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        (uint64 price,) = index.lastPrint(sliceKey);
        assertEq(uint256(price), uint256(ask) * 1e6 / FACE, "print = ask per face");
    }

    function test_settle_waitsUntilTheDeskMayRecordPrints() public {
        uint256 id = _sliceAt(SliceState.Executed);
        vm.prank(admin);
        index.revokeRole(Roles.RECORDER_ROLE, address(desk));
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, address(desk), Roles.RECORDER_ROLE
            )
        );
        desk.settle(id);
        _assertState(id, SliceState.Executed);
        assertEq(usdc.balanceOf(address(desk)), uint256(ASK) + BOND, "funds intact");

        vm.prank(admin);
        index.grantRole(Roles.RECORDER_ROLE, address(desk));
        desk.settle(id);
        _assertState(id, SliceState.Printed);
    }

    function test_settle_printBetweenRelatedPartiesIsExcluded() public {
        bytes32 group = keccak256("tne.test.group");
        _registerAndQualifyWithEntity(seller, group, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        _registerAndQualifyWithEntity(buyer, group, ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        uint256 id = _sliceAt(SliceState.Executed);
        vm.expectEmit(true, true, true, true, address(index));
        emit IComputePriceIndex.PrintExcluded(
            sliceKey, uint64(block.timestamp / INDEX_PERIOD), ASK_PER_FACE, buyer, seller, bytes32("RELATED")
        );
        desk.settle(id);

        _assertState(id, SliceState.Printed);
        assertEq(usdc.balanceOf(seller), 45_000e6 + uint256(BOND), "settlement unaffected");
        (uint32 n,,,,) = index.periodStats(sliceKey, index.currentPeriod());
        assertEq(uint256(n), 0, "nothing aggregated");
        (uint64 price,) = index.lastPrint(sliceKey);
        assertEq(uint256(price), 0, "no arm's-length print");
    }

    // ── Exits ───────────────────────────────────────────────────────────────────────────

    function test_reject_fromEveryPreListingStateByAttestorOrOperator() public {
        SliceState[4] memory sources =
            [SliceState.Intake, SliceState.Attested, SliceState.KybCleared, SliceState.ConsentPrecheck];
        address[2] memory actors = [attestor1, admin]; // ATTESTOR_ROLE only, OPERATOR_ROLE (not attestor)
        assertFalse(desk.hasRole(Roles.ATTESTOR_ROLE, admin), "admin is not an attestor");
        assertFalse(desk.hasRole(Roles.OPERATOR_ROLE, attestor1), "attestor is not an operator");
        for (uint256 i = 0; i < sources.length; ++i) {
            for (uint256 j = 0; j < actors.length; ++j) {
                uint256 id = _sliceAt(sources[i]);
                _expectTransition(id, sources[i], SliceState.Rejected, actors[j], REASON);
                vm.prank(actors[j]);
                desk.reject(id, REASON);
                _assertState(id, SliceState.Rejected);
                assertEq(desk.ownerOf(id), seller, "the title stays with the seller as the record");
            }
        }
        assertEq(usdc.balanceOf(address(desk)), 0, "nothing was held, nothing moves");
    }

    function test_reject_needsAttestorOrOperator() public {
        uint256 id = _sliceAt(SliceState.Intake);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, seller, Roles.OPERATOR_ROLE)
        );
        vm.prank(seller);
        desk.reject(id, REASON);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.OPERATOR_ROLE)
        );
        vm.prank(stranger);
        desk.reject(id, REASON);
        _assertState(id, SliceState.Intake);
    }

    function test_withdraw_fromListed_bondGoesBackToTheSeller() public {
        uint256 id = _sliceAt(SliceState.Listed);
        vm.recordLogs();
        _expectTransition(id, SliceState.Listed, SliceState.Withdrawn, seller, bytes32(0));
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.BondReleased(id, seller, BOND);
        vm.prank(seller);
        desk.withdraw(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(desk), ICommitmentDesk.Refunded.selector), 0, "no escrow to refund");

        _assertState(id, SliceState.Withdrawn);
        _assertHoldsNothing(id);
        assertEq(usdc.balanceOf(seller), BOND, "bond back to the seller");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        assertEq(desk.ownerOf(id), seller, "title stays with the seller");
    }

    function test_withdraw_fromMatched_refundsTheBuyerAndPaysItTheBond() public {
        uint256 id = _sliceAt(SliceState.Matched);
        _expectTransition(id, SliceState.Matched, SliceState.Withdrawn, seller, bytes32(0));
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.Refunded(id, buyer, ASK);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.BondReleased(id, buyer, BOND);
        vm.prank(seller);
        desk.withdrawAfterMatch(id);

        _assertState(id, SliceState.Withdrawn);
        _assertHoldsNothing(id);
        assertEq(usdc.balanceOf(buyer), uint256(ASK) + BOND, "buyer refunded and paid the bond for its costs");
        assertEq(usdc.balanceOf(seller), 0, "seller forfeits the bond");
        assertEq(usdc.balanceOf(treasury), 0, "no fee");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        assertEq(desk.ownerOf(id), seller, "title stays with the seller");
    }

    function test_withdraw_reverts() public {
        uint256 listed = _sliceAt(SliceState.Listed);
        uint256 matched = _sliceAt(SliceState.Matched);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.NotSeller.selector, listed));
        vm.prank(buyer);
        desk.withdraw(listed);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.NotSeller.selector, matched));
        vm.prank(buyer);
        desk.withdrawAfterMatch(matched);
        // each exit names the state it leaves: a delisting never runs from Matched, nor the reverse
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, matched, SliceState.Matched));
        vm.prank(seller);
        desk.withdraw(matched);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, listed, SliceState.Listed));
        vm.prank(seller);
        desk.withdrawAfterMatch(listed);

        // after transferBy the slice can only expire
        vm.warp(transferBy + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        vm.prank(seller);
        desk.withdraw(listed);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        vm.prank(seller);
        desk.withdrawAfterMatch(matched);

        vm.warp(transferBy); // inclusive
        vm.startPrank(seller);
        desk.withdraw(listed);
        desk.withdrawAfterMatch(matched);
        vm.stopPrank();
        _assertState(listed, SliceState.Withdrawn);
        _assertState(matched, SliceState.Withdrawn);
    }

    function test_expire_fromEveryOpenStateByAnyone() public {
        SliceState[4] memory sources =
            [SliceState.Listed, SliceState.Matched, SliceState.ConsentRequested, SliceState.Consented];
        uint256[4] memory ids;
        for (uint256 i = 0; i < 4; ++i) {
            ids[i] = _sliceAt(sources[i]);
        }
        vm.warp(transferBy); // the last second: still alive
        for (uint256 i = 0; i < 4; ++i) {
            vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
            desk.expire(ids[i]);
        }

        vm.warp(transferBy + 1);
        for (uint256 i = 0; i < 4; ++i) {
            uint256 escrow = i == 0 ? 0 : ASK;
            uint256 buyerBefore = usdc.balanceOf(buyer);
            uint256 sellerBefore = usdc.balanceOf(seller);
            _expectTransition(ids[i], sources[i], SliceState.Expired, stranger, bytes32(0));
            if (escrow != 0) {
                vm.expectEmit(true, true, true, true, address(desk));
                emit ICommitmentDesk.Refunded(ids[i], buyer, ASK);
            }
            vm.expectEmit(true, true, true, true, address(desk));
            emit ICommitmentDesk.BondReleased(ids[i], seller, BOND);
            vm.prank(stranger);
            desk.expire(ids[i]);
            _assertState(ids[i], SliceState.Expired);
            _assertHoldsNothing(ids[i]);
            assertEq(usdc.balanceOf(buyer) - buyerBefore, escrow, "buyer refunded in full");
            assertEq(usdc.balanceOf(seller) - sellerBefore, BOND, "bond back to the seller");
        }
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        assertEq(usdc.balanceOf(treasury), 0, "no fee on an exit");
    }

    function test_failExecution_afterTheWindowRefundsTheBuyer() public {
        uint256 id = _sliceAt(SliceState.Consented);
        uint64 executionDeadline = desk.executionDeadline(id);
        assertEq(uint256(executionDeadline), T0 + WINDOW, "consentedAt + window");
        vm.warp(executionDeadline);
        vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
        desk.failExecution(id);

        vm.warp(executionDeadline + 1);
        _expectTransition(id, SliceState.Consented, SliceState.FailedExecution, stranger, bytes32(0));
        _expectTransition(id, SliceState.FailedExecution, SliceState.Refunded, stranger, bytes32(0));
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.Refunded(id, buyer, ASK);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.BondReleased(id, seller, BOND);
        vm.prank(stranger);
        desk.failExecution(id);

        _assertState(id, SliceState.Refunded);
        _assertHoldsNothing(id);
        assertEq(usdc.balanceOf(buyer), ASK, "buyer refunded in full");
        assertEq(usdc.balanceOf(seller), BOND, "bond back to the seller");
        assertEq(usdc.balanceOf(treasury), 0, "no fee");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
    }

    /// @dev The window was cut short by transferBy (executionDeadline == transferBy). Once transferBy has passed
    ///      both the expiry and the execution-window condition hold: expire wins, failExecution reverts.
    function test_precedence_expireWinsOnceTransferByHasPassed() public {
        transferBy = uint64(block.timestamp) + 7 days; // shorter than the 14-day window
        uint256 id = _sliceAt(SliceState.Consented);
        assertEq(uint256(desk.executionDeadline(id)), transferBy, "window cut short by transferBy");
        bytes memory signature = _signExecution(id, EXECUTION);

        vm.warp(transferBy); // the last second: still executable, no exit open
        vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
        desk.failExecution(id);
        vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
        desk.expire(id);

        vm.warp(transferBy + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.confirmExecution(id, EXECUTION, signature);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.failExecution(id);
        _expectTransition(id, SliceState.Consented, SliceState.Expired, stranger, bytes32(0));
        vm.prank(stranger);
        desk.expire(id);
        _assertState(id, SliceState.Expired);
        assertEq(usdc.balanceOf(buyer), ASK, "buyer refunded in full");
        assertEq(usdc.balanceOf(seller), BOND, "bond back to the seller");
    }

    /// @dev The window closes before transferBy: failExecution applies in (executionDeadline, transferBy], expire
    ///      after transferBy, and both move the same money.
    function test_precedence_failExecutionUntilTransferByThenExpire() public {
        uint256 id = _sliceAt(SliceState.Consented);
        uint64 executionDeadline = desk.executionDeadline(id);
        assertLt(uint256(executionDeadline), transferBy, "window closes first");

        vm.warp(executionDeadline + 1);
        vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
        desk.expire(id);

        vm.warp(transferBy); // the last second at which failExecution applies
        vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
        desk.expire(id);
        uint256 snapshot = vm.snapshotState();
        desk.failExecution(id);
        _assertState(id, SliceState.Refunded);
        uint256 buyerAfterFailure = usdc.balanceOf(buyer);
        uint256 sellerAfterFailure = usdc.balanceOf(seller);
        vm.revertToState(snapshot);

        vm.warp(transferBy + 1);
        vm.expectRevert(ICommitmentDesk.DeadlinePassed.selector);
        desk.failExecution(id);
        desk.expire(id);
        _assertState(id, SliceState.Expired);
        assertEq(usdc.balanceOf(buyer), buyerAfterFailure, "same refund");
        assertEq(usdc.balanceOf(seller), sellerAfterFailure, "same bond release");
        assertEq(buyerAfterFailure, ASK, "full refund");
    }

    function test_executionWindow_isFixedAtConsent() public {
        uint256 early = _sliceAt(SliceState.Consented);
        vm.prank(admin);
        desk.setDeskParams(BOND, 3 days);
        assertEq(uint256(desk.executionDeadline(early)), T0 + WINDOW, "in-flight deadline unchanged");
        uint256 late = _sliceAt(SliceState.Consented);
        assertEq(uint256(desk.executionDeadline(late)), T0 + 3 days, "later consents use the new window");

        vm.warp(T0 + 3 days + 1);
        desk.failExecution(late);
        vm.expectRevert(ICommitmentDesk.DeadlineNotPassed.selector);
        desk.failExecution(early);
        _execute(early);
        _assertState(early, SliceState.Executed);
        _assertState(late, SliceState.Refunded);
    }

    // ── Disallowed transitions ──────────────────────────────────────────────────────────
    // From every state a slice can rest in, every action not allowed from it reverts InvalidState(id, state),
    // even when called by the account entitled to it with an otherwise valid signature. (Settled and
    // FailedExecution are passed through inside one call and never observed at rest.)

    function test_invalidState_unknownSlice() public {
        _assertOnlyAllowedActions(SliceState.None);
    }

    function test_invalidState_fromIntake() public {
        _assertOnlyAllowedActions(SliceState.Intake);
    }

    function test_invalidState_fromAttested() public {
        _assertOnlyAllowedActions(SliceState.Attested);
    }

    function test_invalidState_fromKybCleared() public {
        _assertOnlyAllowedActions(SliceState.KybCleared);
    }

    function test_invalidState_fromConsentPrecheck() public {
        _assertOnlyAllowedActions(SliceState.ConsentPrecheck);
    }

    function test_invalidState_fromListed() public {
        _assertOnlyAllowedActions(SliceState.Listed);
    }

    function test_invalidState_fromMatched() public {
        _assertOnlyAllowedActions(SliceState.Matched);
    }

    function test_invalidState_fromConsentRequested() public {
        _assertOnlyAllowedActions(SliceState.ConsentRequested);
    }

    function test_invalidState_fromConsented() public {
        _assertOnlyAllowedActions(SliceState.Consented);
    }

    function test_invalidState_fromExecuted() public {
        _assertOnlyAllowedActions(SliceState.Executed);
    }

    function test_invalidState_fromPrinted() public {
        _assertOnlyAllowedActions(SliceState.Printed);
    }

    function test_invalidState_fromRejected() public {
        _assertOnlyAllowedActions(SliceState.Rejected);
    }

    function test_invalidState_fromWithdrawn() public {
        _assertOnlyAllowedActions(SliceState.Withdrawn);
    }

    function test_invalidState_fromExpired() public {
        _assertOnlyAllowedActions(SliceState.Expired);
    }

    function test_invalidState_fromRefused() public {
        _assertOnlyAllowedActions(SliceState.Refused);
    }

    function test_invalidState_fromRefunded() public {
        _assertOnlyAllowedActions(SliceState.Refunded);
    }

    // ── Pause ───────────────────────────────────────────────────────────────────────────

    function test_pause_blocksOnlyNewRisk() public {
        uint256 intake = _sliceAt(SliceState.Intake);
        uint256 precheck = _sliceAt(SliceState.ConsentPrecheck);
        uint256 listed = _sliceAt(SliceState.Listed);
        uint256 matched = _sliceAt(SliceState.Matched);
        uint256 requested = _sliceAt(SliceState.ConsentRequested);
        uint256 consented = _sliceAt(SliceState.Consented);
        uint256 executed = _sliceAt(SliceState.Executed);
        _fundBond();
        _fundEscrow(stranger, listed);
        vm.prank(admin);
        desk.pause();

        // new risk is blocked
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(seller);
        desk.intake(INSTRUMENT_PTU, DGT.EUW, SLICE_TERMS_URI);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(seller);
        desk.list(precheck, ASK, SaleMode.Desk, transferBy);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(stranger);
        desk.matchSlice(listed);

        // what is in flight carries on, and every exit stays open
        vm.prank(attestor1);
        desk.attest(intake, _docsHash(intake), FACE, BILLING, BEST_ALT);
        vm.prank(admin);
        desk.reject(intake, REASON);
        vm.prank(admin);
        desk.requestConsent(matched, LETTER);
        _consent(requested, true);
        _execute(consented);
        desk.settle(executed);
        vm.prank(seller);
        desk.withdraw(listed);
        vm.warp(T0 + WINDOW + 1);
        desk.failExecution(requested); // consented at T0, window closed
        vm.warp(transferBy + 1);
        desk.expire(matched);
        _assertState(intake, SliceState.Rejected);
        _assertState(listed, SliceState.Withdrawn);
        _assertState(matched, SliceState.Expired);
        _assertState(requested, SliceState.Refunded);
        _assertState(consented, SliceState.Executed);
        _assertState(executed, SliceState.Printed);

        vm.prank(admin);
        desk.unpause();
        vm.prank(seller);
        desk.list(precheck, ASK, SaleMode.Desk, uint64(block.timestamp) + 1 days);
        _assertState(precheck, SliceState.Listed);
    }

    function test_pause_needsThePauserRole() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.PAUSER_ROLE)
        );
        vm.prank(stranger);
        desk.pause();
        vm.prank(admin);
        desk.pause();
        assertTrue(desk.paused(), "paused");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.PAUSER_ROLE)
        );
        vm.prank(stranger);
        desk.unpause();
        vm.prank(admin);
        desk.unpause();
        assertFalse(desk.paused(), "unpaused");
    }

    // ── Title NFT ───────────────────────────────────────────────────────────────────────

    function test_title_cannotBeTransferredOrApproved() public {
        uint256 id = _sliceAt(SliceState.Listed);
        vm.startPrank(seller);
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        desk.transferFrom(seller, stranger, id);
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        desk.safeTransferFrom(seller, stranger, id);
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        desk.safeTransferFrom(seller, stranger, id, "");
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        desk.approve(stranger, id);
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        desk.setApprovalForAll(stranger, true);
        vm.stopPrank();
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        vm.prank(stranger);
        desk.transferFrom(seller, stranger, id);

        assertEq(desk.ownerOf(id), seller, "still the seller's");
        assertEq(desk.getApproved(id), address(0), "no approval");
        assertFalse(desk.isApprovedForAll(seller, stranger), "no operator");
    }

    function test_title_movesToTheBuyerOnlyAtSettlement() public {
        uint256 id = _sliceAt(SliceState.Executed);
        assertEq(desk.ownerOf(id), seller, "the seller's until settlement");
        desk.settle(id);
        assertEq(desk.ownerOf(id), buyer, "the buyer's after settlement");
        assertEq(desk.balanceOf(seller), 0, "seller balance");
        assertEq(desk.balanceOf(buyer), 1, "buyer balance");
        vm.expectRevert(ICommitmentDesk.NonTransferable.selector);
        vm.prank(buyer);
        desk.transferFrom(buyer, stranger, id);
    }

    function test_tokenURI_ofAnUnknownSliceReverts() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, UNKNOWN_ID));
        desk.tokenURI(UNKNOWN_ID);
    }

    function test_supportsInterface() public view {
        assertTrue(desk.supportsInterface(type(IERC165).interfaceId), "ERC-165");
        assertTrue(desk.supportsInterface(type(IERC721).interfaceId), "ERC-721");
        assertTrue(desk.supportsInterface(type(IERC721Metadata).interfaceId), "ERC-721 metadata");
        assertTrue(desk.supportsInterface(type(IAccessControl).interfaceId), "access control");
        assertTrue(desk.supportsInterface(type(ICommitmentDesk).interfaceId), "commitment desk");
        assertFalse(desk.supportsInterface(type(IERC1271).interfaceId), "not a wallet");
        assertFalse(desk.supportsInterface(0xffffffff), "invalid id");
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    function test_setDeskParams_boundsAndRole() public {
        uint128 maxBond = desk.MAX_LISTING_BOND();
        uint64 minWindow = desk.MIN_EXECUTION_WINDOW();
        uint64 maxWindow = desk.MAX_EXECUTION_WINDOW();
        assertEq(uint256(maxBond), 100_000e6, "max bond");
        assertEq(uint256(minWindow), 1 hours, "min window");
        assertEq(uint256(maxWindow), 90 days, "max window");

        vm.startPrank(admin);
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.DeskParamsUpdated(maxBond, maxWindow);
        desk.setDeskParams(maxBond, maxWindow);
        assertEq(uint256(desk.listingBond()), maxBond, "bond at max");
        assertEq(uint256(desk.executionWindow()), maxWindow, "window at max");
        desk.setDeskParams(0, minWindow);
        assertEq(uint256(desk.listingBond()), 0, "bond at zero");
        assertEq(uint256(desk.executionWindow()), minWindow, "window at min");

        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.InvalidDeskParams.selector, maxBond + 1, WINDOW));
        desk.setDeskParams(maxBond + 1, WINDOW);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.InvalidDeskParams.selector, BOND, minWindow - 1));
        desk.setDeskParams(BOND, minWindow - 1);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.InvalidDeskParams.selector, BOND, maxWindow + 1));
        desk.setDeskParams(BOND, maxWindow + 1);
        vm.stopPrank();

        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        desk.setDeskParams(BOND, WINDOW);
    }

    function test_setTreasury_redirectsLaterFees() public {
        address newTreasury = makeAddr("newTreasury");
        uint256 id = _sliceAt(SliceState.Executed);
        vm.expectEmit(true, true, true, true, address(desk));
        emit CommitmentDesk.TreasuryUpdated(newTreasury);
        vm.prank(admin);
        desk.setTreasury(newTreasury);
        assertEq(desk.treasury(), newTreasury, "treasury");
        desk.settle(id);
        assertEq(usdc.balanceOf(newTreasury), 5_000e6, "fees to the new treasury");
        assertEq(usdc.balanceOf(treasury), 0, "nothing to the old one");

        vm.expectRevert(CommitmentDesk.ZeroAddress.selector);
        vm.prank(admin);
        desk.setTreasury(address(0));
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        desk.setTreasury(stranger);
    }

    function test_setConsentAuthority_setsAndRemoves() public {
        assertEq(desk.consentAuthority(OTHER_INSTRUMENT), address(0), "none yet");
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.ConsentAuthorityUpdated(OTHER_INSTRUMENT, relayer);
        vm.prank(admin);
        desk.setConsentAuthority(OTHER_INSTRUMENT, relayer);
        assertEq(desk.consentAuthority(OTHER_INSTRUMENT), relayer, "set");

        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.ConsentAuthorityUpdated(OTHER_INSTRUMENT, address(0));
        vm.prank(admin);
        desk.setConsentAuthority(OTHER_INSTRUMENT, address(0));
        assertEq(desk.consentAuthority(OTHER_INSTRUMENT), address(0), "removed");

        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        vm.prank(admin);
        desk.setConsentAuthority(bytes32(0), relayer);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        desk.setConsentAuthority(OTHER_INSTRUMENT, stranger);
    }

    function test_setKyb_isIdempotentAndRoleGated() public {
        vm.recordLogs();
        vm.startPrank(admin);
        desk.setKyb(buyer, true);
        desk.setKyb(buyer, true);
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(_countLogs(logs, address(desk), ICommitmentDesk.KybUpdated.selector), 1, "one update");
        assertTrue(desk.kybCleared(buyer), "cleared");

        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.KybUpdated(buyer, false);
        vm.prank(admin);
        desk.setKyb(buyer, false);
        assertFalse(desk.kybCleared(buyer), "revoked");

        vm.expectRevert(CommitmentDesk.ZeroAddress.selector);
        vm.prank(admin);
        desk.setKyb(address(0), true);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.KYB_ROLE)
        );
        vm.prank(stranger);
        desk.setKyb(stranger, true);
    }

    function test_views_unknownSlice() public view {
        Slice memory s = desk.getSlice(UNKNOWN_ID);
        assertEq(s.seller, address(0), "no seller");
        assertEq(uint256(s.state), uint256(SliceState.None), "state None");
        assertEq(s.termsURI, "", "no terms");
        assertEq(uint256(desk.executionDeadline(UNKNOWN_ID)), 0, "no execution deadline");
    }

    // ── Escrow conservation ─────────────────────────────────────────────────────────────

    /// @dev Every exit from every allowed source state and settlement, for any mode, ask and bond: the
    ///      slice holds nothing afterwards, the desk holds exactly the other open slice, and everything the
    ///      slice held is paid out to the right parties.
    function testFuzz_escrowConservation_everyEnding(uint256 endingSeed, uint8 modeSeed, uint256 askSeed, uint256 bondSeed)
        public
    {
        uint256 ending = endingSeed % 9;
        SaleMode mode = SaleMode(modeSeed % 3);
        uint256 bond = bound(bondSeed, 0, desk.MAX_LISTING_BOND());
        vm.prank(admin);
        desk.setDeskParams(uint128(bond), WINDOW);
        uint256 backgroundHeld = _openBackgroundSlice();
        uint128 ask = _askIn(mode, askSeed);

        (uint256 id, uint256 escrow) = _runToEnding(ending, mode, ask);

        _assertHoldsNothing(id);
        assertEq(usdc.balanceOf(address(desk)), backgroundHeld, "the desk holds only the other open slice");
        _assertPayout(ending, mode, ask, bond, escrow);
    }

    /// @dev Random interleavings of every action over three slices, with time passing: after each step the
    ///      desk's balance equals what the open slices hold and closed slices hold nothing; once everything is
    ///      closed the desk holds nothing and no value was created or lost.
    function testFuzz_escrowConservation_randomWalk(uint256 seed) public {
        _fund(seller, 1_000_000e6);
        _fund(buyer, 1_000_000e6);
        vm.prank(seller);
        usdc.approve(address(desk), type(uint256).max);
        vm.prank(buyer);
        usdc.approve(address(desk), type(uint256).max);
        vm.prank(admin);
        desk.setKyb(buyer, true);
        uint256 total = usdc.balanceOf(seller) + usdc.balanceOf(buyer);
        for (uint256 i = 0; i < 3; ++i) {
            _intake();
        }

        for (uint256 step = 0; step < 32; ++step) {
            _walk(seed, step);
            _assertAccounting();
        }

        vm.warp(transferBy + 1);
        for (uint256 id = 1; id <= 3; ++id) {
            SliceState state = desk.getSlice(id).state;
            if (state == SliceState.Executed) desk.settle(id);
            else if (_isOpen(state)) desk.expire(id);
        }
        _assertAccounting();
        assertEq(usdc.balanceOf(address(desk)), 0, "every slice closed: the desk holds nothing");
        assertEq(
            usdc.balanceOf(seller) + usdc.balanceOf(buyer) + usdc.balanceOf(treasury), total, "no value created or lost"
        );
    }

    /// @dev External entry to {_act}, so the random walk can attempt an action and carry on after a revert.
    function act(
        Action a,
        uint256 id,
        uint64 deadline,
        bool approved,
        bytes calldata consentSig,
        bytes calldata executionSig
    ) external {
        require(msg.sender == address(this), "self only");
        _act(a, id, deadline, approved, consentSig, executionSig);
    }

    // ── Helpers: slices ─────────────────────────────────────────────────────────────────

    function _docsHash(uint256 id) internal pure returns (bytes32) {
        return keccak256(abi.encode("tne.test.docs", id));
    }

    function _intake() internal returns (uint256 id) {
        vm.prank(seller);
        id = desk.intake(INSTRUMENT_PTU, DGT.EUW, SLICE_TERMS_URI);
    }

    /// @dev A new fixture slice of `seller`, ready to list (ConsentPrecheck).
    function _newSlice() internal returns (uint256) {
        return _prepareSlice(seller, FACE, BILLING, BEST_ALT);
    }

    /// @dev A new fixture slice of `seller` listed at `ask` in `mode`.
    function _listedAt(SaleMode mode, uint128 ask) internal returns (uint256 id) {
        id = _newSlice();
        _listSlice(id, ask, mode, transferBy);
    }

    /// @dev A new fixture slice driven along the main path (Desk mode, ASK, buyer `buyer`) to `target`.
    function _sliceAt(SliceState target) internal returns (uint256 id) {
        id = _intake();
        _advance(id, target);
    }

    /// @dev Moves `id` along the main path until it is in `target`.
    function _advance(uint256 id, SliceState target) internal {
        SliceState state = desk.getSlice(id).state;
        while (state != target) {
            _step(id, state);
            state = desk.getSlice(id).state;
        }
    }

    function _step(uint256 id, SliceState state) internal {
        if (state == SliceState.Intake) {
            vm.prank(attestor1);
            desk.attest(id, _docsHash(id), FACE, BILLING, BEST_ALT);
        } else if (state == SliceState.Attested) {
            vm.prank(admin);
            desk.clearKyb(id);
        } else if (state == SliceState.KybCleared) {
            vm.prank(admin);
            desk.precheckConsent(id);
        } else if (state == SliceState.ConsentPrecheck) {
            _listSlice(id, ASK, SaleMode.Desk, transferBy);
        } else if (state == SliceState.Listed) {
            _matchSliceAs(buyer, id);
        } else if (state == SliceState.Matched) {
            vm.prank(admin);
            desk.requestConsent(id, LETTER);
        } else if (state == SliceState.ConsentRequested) {
            _consent(id, true);
        } else if (state == SliceState.Consented) {
            _execute(id);
        } else if (state == SliceState.Executed) {
            desk.settle(id);
        } else {
            revert("not on the main path");
        }
    }

    /// @dev A slice resting in `target`, a main-path state or an exit (None: an id never used).
    function _sliceIn(SliceState target) internal returns (uint256 id) {
        if (target == SliceState.None) return UNKNOWN_ID;
        if (target == SliceState.Rejected) {
            id = _sliceAt(SliceState.Attested);
            vm.prank(attestor1);
            desk.reject(id, REASON);
        } else if (target == SliceState.Withdrawn) {
            id = _sliceAt(SliceState.Matched);
            vm.prank(seller);
            desk.withdrawAfterMatch(id);
        } else if (target == SliceState.Expired) {
            id = _sliceAt(SliceState.ConsentRequested);
            vm.warp(transferBy + 1);
            desk.expire(id);
        } else if (target == SliceState.Refused) {
            id = _sliceAt(SliceState.ConsentRequested);
            _consent(id, false);
        } else if (target == SliceState.Refunded) {
            id = _sliceAt(SliceState.Consented);
            vm.warp(desk.executionDeadline(id) + 1);
            desk.failExecution(id);
        } else {
            id = _sliceAt(target);
        }
        _assertState(id, target);
    }

    function _consent(uint256 id, bool approved) internal {
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory signature = _signConsent(id, approved, deadline);
        vm.prank(relayer);
        desk.submitConsent(id, approved, deadline, signature);
    }

    function _execute(uint256 id) internal {
        bytes memory signature = _signExecution(id, EXECUTION);
        vm.prank(relayer);
        desk.confirmExecution(id, EXECUTION, signature);
    }

    /// @dev Funds `seller` with the current listing bond and approves it.
    function _fundBond() internal {
        uint256 bond = desk.listingBond();
        _fund(seller, bond);
        vm.prank(seller);
        usdc.approve(address(desk), bond);
    }

    /// @dev KYB-clears `who`, funds it with the escrow of `id` and approves it, without matching.
    function _fundEscrow(address who, uint256 id) internal returns (uint256 escrow) {
        Slice memory s = desk.getSlice(id);
        (, uint16 buyerFeeBps) = desk.feesFor(s.mode);
        escrow = uint256(s.askPrice) + DGT.bps(s.askPrice, buyerFeeBps);
        if (!desk.kybCleared(who)) {
            vm.prank(admin);
            desk.setKyb(who, true);
        }
        _fund(who, escrow);
        vm.prank(who);
        usdc.approve(address(desk), escrow);
    }

    function _corridorOf(SaleMode mode) internal pure returns (uint128 floor, uint128 ceiling) {
        if (mode == SaleMode.Desk) return (DESK_FLOOR, DESK_CEILING);
        if (mode == SaleMode.RFQ) return (RFQ_FLOOR, DESK_CEILING);
        return (RFQ_FLOOR, POSTED_CEILING);
    }

    function _askIn(SaleMode mode, uint256 seed) internal pure returns (uint128) {
        (uint128 floor, uint128 ceiling) = _corridorOf(mode);
        return uint128(bound(seed, floor, ceiling));
    }

    function _closedFormCorridor(uint128 face, uint128 billing, uint128 bestAlt, SaleMode mode)
        internal
        view
        returns (uint256 floor, uint256 ceiling)
    {
        (uint16 sellerFeeBps, uint16 buyerFeeBps) = desk.feesFor(mode);
        uint256 room = face > billing ? uint256(face) - billing : 0;
        ceiling = room * 10_000 / (10_000 + uint256(buyerFeeBps));
        floor = uint256(bestAlt) * 10_000 / (10_000 - uint256(sellerFeeBps));
        if (floor > type(uint128).max) floor = type(uint128).max;
    }

    /// @dev At the ceiling the buyer's total (ask + buyer fee) fits in the room left after the provider's
    ///      billing; at an unsaturated floor the seller nets at least its best alternative after the seller fee.
    function _assertCorridorProperties(uint256 id, SaleMode mode, uint128 face, uint128 billing, uint128 bestAlt)
        internal
        view
    {
        (uint16 sellerFeeBps, uint16 buyerFeeBps) = desk.feesFor(mode);
        (uint128 floor, uint128 ceiling,) = desk.corridor(id, mode);
        uint256 room = face > billing ? uint256(face) - billing : 0;
        assertLe(uint256(ceiling) + DGT.bps(ceiling, buyerFeeBps), room, "escrow at the ceiling fits the room");
        if (floor < type(uint128).max) {
            assertGe(uint256(floor) - DGT.bps(floor, sellerFeeBps), bestAlt, "seller net at the floor");
        }
    }

    function _assertCorridor(uint256 id, SaleMode mode, uint128 expectedFloor, uint128 expectedCeiling, bool expectedEmpty)
        internal
        view
    {
        (uint128 floor, uint128 ceiling, bool empty) = desk.corridor(id, mode);
        assertEq(uint256(floor), expectedFloor, "floor");
        assertEq(uint256(ceiling), expectedCeiling, "ceiling");
        assertEq(empty, expectedEmpty, "empty");
    }

    function _assertListable(SaleMode mode, uint128 ask) internal {
        uint256 id = _listedAt(mode, ask);
        _assertState(id, SliceState.Listed);
        assertEq(uint256(desk.getSlice(id).askPrice), ask, "ask");
    }

    function _assertNotListable(SaleMode mode, uint128 ask, uint128 floor, uint128 ceiling) internal {
        uint256 id = _newSlice();
        _fundBond();
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.AskOutsideCorridor.selector, ask, floor, ceiling));
        vm.prank(seller);
        desk.list(id, ask, mode, transferBy);
    }

    /// @dev Five arm's-length prints between distinct pairs at `price`, then the keeper publishes: the slice
    ///      index has the official value `price`.
    function _publishOfficialSliceValue(uint64 price) internal {
        address recorder = makeAddr("sliceRecorder");
        vm.prank(admin);
        index.grantRole(Roles.RECORDER_ROLE, recorder);
        for (uint256 i = 0; i < 5; ++i) {
            address b = makeAddr(string.concat("indexBuyer", vm.toString(i)));
            address s = makeAddr(string.concat("indexSeller", vm.toString(i)));
            vm.prank(recorder);
            index.recordPrint(sliceKey, price, FACE, b, s);
        }
        _warpToNextPeriod();
        _publishPending(sliceKey);
        IndexPoint memory p = index.latest(sliceKey);
        assertEq(uint256(p.value), price, "official slice value");
        assertEq(uint256(p.flags), IndexFlags.SUFFICIENT, "sufficient");
    }

    // ── Helpers: settlement, exits, accounting ──────────────────────────────────────────

    function _assertSettlement(SaleMode mode, uint128 ask, uint128 sellerFee, uint128 buyerFee) internal {
        uint256 id = _listedAt(mode, ask);
        uint256 escrow = _matchSliceAs(buyer, id);
        assertEq(escrow, uint256(ask) + buyerFee, "escrow = ask + buyer fee");
        _advance(id, SliceState.Executed);

        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceSettled(id, buyer, ask - sellerFee, sellerFee, buyerFee);
        desk.settle(id);

        assertEq(usdc.balanceOf(seller), uint256(ask) - sellerFee + BOND, "seller: ask - seller fee + bond");
        assertEq(usdc.balanceOf(treasury), uint256(sellerFee) + buyerFee, "treasury: both fees");
        assertEq(usdc.balanceOf(buyer), 0, "buyer paid the escrow");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        _assertHoldsNothing(id);
        assertEq(desk.ownerOf(id), buyer, "title moved to the buyer");
    }

    /// @dev Expected events of settling the fixture slice (Desk mode, ASK, relayed by `relayer`).
    function _expectFixtureSettlement(uint256 id) internal {
        uint64 period = uint64(block.timestamp / INDEX_PERIOD);
        _expectTransition(id, SliceState.Executed, SliceState.Settled, relayer, bytes32(0));
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceSettled(id, buyer, 45_000e6, 5_000e6, 0);
        vm.expectEmit(true, true, true, true, address(desk));
        emit IERC721.Transfer(seller, buyer, id);
        _expectTransition(id, SliceState.Settled, SliceState.Printed, relayer, bytes32(0));
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.BondReleased(id, seller, BOND);
        vm.expectEmit(true, true, true, true, address(index));
        emit IComputePriceIndex.PrintRecorded(sliceKey, period, ASK_PER_FACE, FACE, buyer, seller, address(desk));
        vm.expectEmit(true, true, true, true, address(usdc));
        emit IERC20.Transfer(address(desk), seller, 45_000e6 + uint256(BOND));
        vm.expectEmit(true, true, true, true, address(usdc));
        emit IERC20.Transfer(address(desk), treasury, 5_000e6);
    }

    function _assertFixtureSettled(uint256 id) internal view {
        _assertState(id, SliceState.Printed);
        _assertHoldsNothing(id);
        assertEq(desk.ownerOf(id), buyer, "title with the buyer");
        assertEq(usdc.balanceOf(seller), 45_000e6 + uint256(BOND), "seller: ask - 10% + bond");
        assertEq(usdc.balanceOf(treasury), 5_000e6, "treasury: 10% of the ask");
        assertEq(usdc.balanceOf(buyer), 0, "buyer paid the ask");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        (uint64 price, uint64 at) = index.lastPrint(sliceKey);
        assertEq(uint256(price), ASK_PER_FACE, "print price per face");
        assertEq(uint256(at), block.timestamp, "print time");
        (uint32 n,, uint128 volume, uint64 vwap,) = index.periodStats(sliceKey, index.currentPeriod());
        assertEq(uint256(n), 1, "one print");
        assertEq(uint256(volume), FACE, "print volume = face value");
        assertEq(uint256(vwap), ASK_PER_FACE, "vwap");
    }

    /// @dev Source state of each ending: withdraw ← Listed, Matched; expire ← Listed, Matched,
    ///      ConsentRequested, Consented; refuse ← ConsentRequested; failExecution ← Consented; settle ← Executed.
    function _endingSource(uint256 ending) internal pure returns (SliceState) {
        SliceState[9] memory sources = [
            SliceState.Listed,
            SliceState.Matched,
            SliceState.Listed,
            SliceState.Matched,
            SliceState.ConsentRequested,
            SliceState.Consented,
            SliceState.ConsentRequested,
            SliceState.Consented,
            SliceState.Executed
        ];
        return sources[ending];
    }

    function _runToEnding(uint256 ending, SaleMode mode, uint128 ask) internal returns (uint256 id, uint256 escrow) {
        id = _listedAt(mode, ask);
        SliceState source = _endingSource(ending);
        if (source != SliceState.Listed) escrow = _matchSliceAs(buyer, id);
        _advance(id, source);
        _assertAccounting();

        if (ending == 0) {
            vm.prank(seller);
            desk.withdraw(id);
        } else if (ending == 1) {
            vm.prank(seller);
            desk.withdrawAfterMatch(id);
        } else if (ending <= 5) {
            vm.warp(transferBy + 1);
            desk.expire(id);
        } else if (ending == 6) {
            _consent(id, false);
        } else if (ending == 7) {
            vm.warp(desk.executionDeadline(id) + 1);
            desk.failExecution(id);
        } else {
            desk.settle(id);
        }
        _assertAccounting();
    }

    function _assertPayout(uint256 ending, SaleMode mode, uint128 ask, uint256 bond, uint256 escrow) internal view {
        uint256 toSeller = bond;
        uint256 toBuyer = escrow;
        uint256 toTreasury;
        if (ending == 1) {
            // withdrawn after a match: the bond pays the buyer's documented costs
            toSeller = 0;
            toBuyer = escrow + bond;
        } else if (ending == 8) {
            (uint16 sellerFeeBps,) = desk.feesFor(mode);
            uint256 sellerFee = DGT.bps(ask, sellerFeeBps);
            toSeller = uint256(ask) - sellerFee + bond;
            toBuyer = 0;
            toTreasury = sellerFee + (escrow - ask);
        }
        assertEq(usdc.balanceOf(seller), toSeller, "seller");
        assertEq(usdc.balanceOf(buyer), toBuyer, "buyer");
        assertEq(usdc.balanceOf(treasury), toTreasury, "treasury");
        assertEq(toSeller + toBuyer + toTreasury, escrow + bond, "everything held was paid out");
    }

    /// @dev Another seller's matched Posted slice that stays open (later transferBy) through the ending under
    ///      test; `held` is what it holds (escrow + bond).
    function _openBackgroundSlice() internal returns (uint256 held) {
        address otherSeller = makeAddr("otherSeller");
        address otherBuyer = makeAddr("otherBuyer");
        uint256 other = _prepareSlice(otherSeller, FACE, BILLING, BEST_ALT);
        _listSlice(other, ASK, SaleMode.Posted, transferBy + 30 days);
        _matchSliceAs(otherBuyer, other);
        Slice memory s = desk.getSlice(other);
        held = uint256(s.escrowed) + s.bond;
        assertEq(usdc.balanceOf(address(desk)), held, "background slice held");
    }

    function _isOpen(SliceState state) internal pure returns (bool) {
        return state == SliceState.Listed || state == SliceState.Matched || state == SliceState.ConsentRequested
            || state == SliceState.Consented || state == SliceState.Executed;
    }

    /// @dev The escrow identity: the desk's balance is Σ (escrowed + bond) over all slices, and a slice outside
    ///      the open states holds nothing.
    function _assertAccounting() internal view {
        uint256 held;
        uint256 count = desk.sliceCount();
        for (uint256 id = 1; id <= count; ++id) {
            Slice memory s = desk.getSlice(id);
            held += uint256(s.escrowed) + s.bond;
            if (!_isOpen(s.state)) {
                assertEq(uint256(s.escrowed), 0, "closed slice holds escrow");
                assertEq(uint256(s.bond), 0, "closed slice holds a bond");
            }
        }
        assertEq(usdc.balanceOf(address(desk)), held, "desk balance == escrow + bonds of open slices");
    }

    function _assertHoldsNothing(uint256 id) internal view {
        Slice memory s = desk.getSlice(id);
        assertEq(uint256(s.escrowed), 0, "escrow released");
        assertEq(uint256(s.bond), 0, "bond released");
    }

    function _assertState(uint256 id, SliceState expected) internal view {
        assertEq(uint256(desk.getSlice(id).state), uint256(expected), "slice state");
    }

    function _expectTransition(uint256 id, SliceState from, SliceState to, address actor, bytes32 note) internal {
        vm.expectEmit(true, true, true, true, address(desk));
        emit ICommitmentDesk.SliceTransition(id, from, to, actor, note);
    }

    function _countLogs(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (uint256 count) {
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == emitter && logs[i].topics.length != 0 && logs[i].topics[0] == topic0) ++count;
        }
    }

    // ── Helpers: signatures ─────────────────────────────────────────────────────────────

    function _consentStructHash(uint256 id, bool approved, uint64 deadline) internal view returns (bytes32) {
        Slice memory s = desk.getSlice(id);
        return keccak256(
            abi.encode(
                keccak256("Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)"),
                id,
                s.seller,
                s.buyer,
                approved,
                deadline
            )
        );
    }

    function _typedDigest(
        bytes32 structHash,
        string memory name,
        string memory version,
        uint256 chainId,
        address verifyingContract
    ) internal pure returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(EIP712_DOMAIN_TYPEHASH, keccak256(bytes(name)), keccak256(bytes(version)), chainId, verifyingContract)
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    // ── Helpers: transition matrix and random walk ──────────────────────────────────────

    function _allowedFrom(Action a, SliceState s) internal pure returns (bool) {
        if (a == Action.Attest) return s == SliceState.Intake;
        if (a == Action.ClearKyb) return s == SliceState.Attested;
        if (a == Action.PrecheckConsent) return s == SliceState.KybCleared;
        if (a == Action.List) return s == SliceState.ConsentPrecheck;
        if (a == Action.Match) return s == SliceState.Listed;
        if (a == Action.RequestConsent) return s == SliceState.Matched;
        if (a == Action.SubmitConsent) return s == SliceState.ConsentRequested;
        if (a == Action.ConfirmExecution) return s == SliceState.Consented;
        if (a == Action.Settle) return s == SliceState.Executed;
        if (a == Action.Reject) {
            return s == SliceState.Intake || s == SliceState.Attested || s == SliceState.KybCleared
                || s == SliceState.ConsentPrecheck;
        }
        if (a == Action.Withdraw) return s == SliceState.Listed; // delisting only
        if (a == Action.WithdrawAfterMatch) return s == SliceState.Matched;
        if (a == Action.Expire) {
            return s == SliceState.Listed || s == SliceState.Matched || s == SliceState.ConsentRequested
                || s == SliceState.Consented;
        }
        return s == SliceState.Consented; // FailExecution
    }

    function _nextMainAction(SliceState s) internal pure returns (Action) {
        if (s == SliceState.Intake) return Action.Attest;
        if (s == SliceState.Attested) return Action.ClearKyb;
        if (s == SliceState.KybCleared) return Action.PrecheckConsent;
        if (s == SliceState.ConsentPrecheck) return Action.List;
        if (s == SliceState.Listed) return Action.Match;
        if (s == SliceState.Matched) return Action.RequestConsent;
        if (s == SliceState.ConsentRequested) return Action.SubmitConsent;
        if (s == SliceState.Consented) return Action.ConfirmExecution;
        return Action.Settle;
    }

    /// @dev Performs `a` on `id` as the account entitled to it, with arguments valid for the action.
    function _act(
        Action a,
        uint256 id,
        uint64 deadline,
        bool approved,
        bytes memory consentSig,
        bytes memory executionSig
    ) internal {
        if (a == Action.Attest) {
            vm.prank(attestor1);
            desk.attest(id, _docsHash(id), FACE, BILLING, BEST_ALT);
        } else if (a == Action.ClearKyb) {
            vm.prank(admin);
            desk.clearKyb(id);
        } else if (a == Action.PrecheckConsent) {
            vm.prank(admin);
            desk.precheckConsent(id);
        } else if (a == Action.List) {
            vm.prank(seller);
            desk.list(id, ASK, listMode, transferBy);
        } else if (a == Action.Match) {
            vm.prank(buyer);
            desk.matchSlice(id);
        } else if (a == Action.RequestConsent) {
            vm.prank(admin);
            desk.requestConsent(id, LETTER);
        } else if (a == Action.SubmitConsent) {
            vm.prank(relayer);
            desk.submitConsent(id, approved, deadline, consentSig);
        } else if (a == Action.ConfirmExecution) {
            vm.prank(relayer);
            desk.confirmExecution(id, EXECUTION, executionSig);
        } else if (a == Action.Settle) {
            vm.prank(relayer);
            desk.settle(id);
        } else if (a == Action.Reject) {
            vm.prank(admin);
            desk.reject(id, REASON);
        } else if (a == Action.Withdraw) {
            vm.prank(seller);
            desk.withdraw(id);
        } else if (a == Action.WithdrawAfterMatch) {
            vm.prank(seller);
            desk.withdrawAfterMatch(id);
        } else if (a == Action.Expire) {
            vm.prank(relayer);
            desk.expire(id);
        } else if (a == Action.FailExecution) {
            vm.prank(relayer);
            desk.failExecution(id);
        }
    }

    /// @dev Builds a slice resting in `state` and checks that every action not allowed from it reverts
    ///      InvalidState(id, state) and leaves it there.
    function _assertOnlyAllowedActions(SliceState state) internal {
        uint256 id = _sliceIn(state);
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory consentSig = _signConsent(id, true, deadline);
        bytes memory executionSig = _signExecution(id, EXECUTION);
        uint256 disallowed;
        for (uint256 i = 0; i < ACTION_COUNT; ++i) {
            Action a = Action(i);
            if (_allowedFrom(a, state)) continue;
            vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, id, state));
            _act(a, id, deadline, true, consentSig, executionSig);
            ++disallowed;
        }
        assertGe(disallowed, ACTION_COUNT - 3, "at most three actions are allowed from any state");
        _assertState(id, state);
    }

    /// @dev One step of the random walk: a slice, an action (mostly the next main-path one, otherwise any),
    ///      some time passing, a sale mode for listings and a consent decision.
    function _walk(uint256 seed, uint256 step) internal {
        uint256 r = uint256(keccak256(abi.encode(seed, step)));
        uint256 id = 1 + r % 3;
        Action a = (r >> 8) % 3 == 0 ? Action((r >> 16) % ACTION_COUNT) : _nextMainAction(desk.getSlice(id).state);
        uint256[5] memory delays = [uint256(0), 0, 1 hours, 2 days, 9 days];
        vm.warp(block.timestamp + delays[(r >> 24) % 5]);
        listMode = SaleMode((r >> 32) % 3);
        bool approved = (r >> 40) % 4 != 0;
        uint64 deadline = uint64(block.timestamp) + 1 days;
        bytes memory consentSig = _signConsent(id, approved, deadline);
        bytes memory executionSig = _signExecution(id, EXECUTION);
        try this.act(a, id, deadline, approved, consentSig, executionSig) {} catch {}
    }
}
