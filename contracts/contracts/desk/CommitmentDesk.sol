// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {ICommitmentDesk, SaleMode, Slice, SliceState} from "../interfaces/ICommitmentDesk.sol";
import {IComputePriceIndex} from "../interfaces/IComputePriceIndex.sol";
import {DGT} from "../libraries/DGT.sol";
import {Roles} from "../libraries/Roles.sol";

/// @dev The part of ComputePriceIndex the stolen-inventory floor reads (its keyInfo view, ABI-compatible).
interface IOfficialValueSource {
    struct OfficialInfo {
        bool known;
        uint64 firstPeriod;
        uint64 nextPeriod;
        uint64 publishedCount;
        uint64 officialValue;
        uint64 officialPeriod;
    }

    function keyInfo(bytes32 key) external view returns (OfficialInfo memory);
}

/// @title CommitmentDesk — the assignment market for corporate AI commitments, settled in escrow.
/// @notice A seller with an unused commitment (reserved throughput under an enterprise agreement) opens a
///         slice; the desk attests the documents, clears KYB and confirms a consent authority; the seller lists
///         it inside the price corridor; a KYB-cleared buyer matches it and its funds are escrowed by this
///         contract at once, so a provider's consent is never spent on an unfunded buyer; the provider's
///         consent authority signs the consent and then the execution confirmation (EIP-712); settlement pays
///         the seller, sends the fees to the treasury, moves the title NFT to the buyer and records a print to
///         the ComputePriceIndex. Every exit refunds the buyer in full and charges no fee; the listing bond
///         goes back to the seller except when the seller withdraws after a match (then it pays the buyer's
///         documented costs).
///
///         Lifecycle (ICommitmentDesk): Intake → Attested → KybCleared → ConsentPrecheck → Listed → Matched →
///         ConsentRequested → Consented → Executed → Settled → Printed (Settled is passed through inside
///         settle()). Exits: Rejected ← Intake…ConsentPrecheck · Withdrawn ← Listed, Matched · Expired ←
///         Listed, Matched, ConsentRequested, Consented · Refused ← ConsentRequested · FailedExecution →
///         Refunded ← Consented. Any other call reverts InvalidState(sliceId, currentState). Nothing leaves
///         Executed but settle().
///
///         Deadlines (inclusive: an action at exactly the deadline is on time; exits open one second later):
///         - transferBy, set at listing (must be in the future), is the last second at which an open slice
///           (Listed, Matched, ConsentRequested, Consented) can progress. After it, matchSlice, requestConsent,
///           submitConsent, confirmExecution, withdraw and failExecution revert DeadlinePassed, and expire is
///           the only way out.
///         - The execution deadline, fixed at consent, is min(transferBy, consentedAt + executionWindow) with
///           the execution window in force at consent (later parameter changes do not move it).
///           confirmExecution is accepted until it; failExecution opens strictly after it.
///         - Precedence when transferBy passes while Consented: both the expiry and the execution-window
///           condition then hold, and expire wins. failExecution is accepted only in
///           (executionDeadline, transferBy], i.e. when the execution window closed while the assignment was
///           otherwise still alive (consentedAt + executionWindow < transferBy); a window cut short by
///           transferBy ends in Expired. Both exits move the same money: full refund, bond to the seller.
///
///         Prices and fees (feesFor): Desk 10% seller · RFQ 8% seller · Posted 8% seller + 2% buyer, in bps of
///         the ask, charged only at settlement. Corridor (closed form): ceiling = (faceValue −
///         providerBilling) × 1e4 / (1e4 + buyerFeeBps), 0 if providerBilling ≥ faceValue; floor =
///         bestAlternative × 1e4 / (1e4 − sellerFeeBps); empty if floor > ceiling. At listing, in this order:
///         price-per-face = ask × 1e6 / faceValue must be > 0; the stolen-inventory floor (if the slice index
///         has an official value V = index.latest(sliceIndexKey).value > 0, price-per-face × 1e4 < V × 4,000
///         is refused); then the corridor. The print at settlement: key DGT.sliceIndexKey(instrument), price
///         price-per-face, volume faceValue.
///
///         Title NFT: minted to the seller at intake (id = sliceId), moved to the buyer at settlement, and
///         otherwise non-transferable — transfers and approvals revert NonTransferable. On an exit it stays
///         with the seller as the record of the slice.
///
///         Security review fixes (each pinned by a test in test/SecurityRegressionsDesk.t.sol):
///         - The seller states which exit it means: {withdraw} delists from Listed only (bond back to the
///           seller); {withdrawAfterMatch} backs out from Matched only (buyer refunded and paid the bond). A
///           match ordered before a delisting therefore makes the delisting revert instead of turning it into
///           a bond payment to whoever matched.
///         - Every payment is pushed with a fallback: a transfer the settlement token refuses (e.g. a
///           blocklisted address) is credited to {claimable} for that account, which {claim}s it later. So a
///           blocklisted seller can no longer freeze the buyer's refund, nor the reverse.
///         - The consent authority is recorded at listing ({sliceAuthority}). Consent and execution must be
///           signed by it and it must still be the instrument's authority: governance can remove or rotate
///           an authority (which blocks the slices listed under the old one) but never sign for them with a
///           new key. A Listed, Matched or ConsentRequested slice whose recorded authority is no longer the
///           instrument's can be expired at once (full refund, bond to the seller).
///         - matchSlice requires the slice's authority to be unchanged and the seller still KYB-cleared;
///           transferBy is at most MAX_TRANSFER_WINDOW after listing.
///         - The stolen-inventory floor is a governance parameter ({stolenInventoryFloor}, at most
///           STOLEN_INVENTORY_FLOOR_BPS, 0 = off) and applies only while the index's official value is at
///           most `maxReferenceAge` old.
///         - Accepted: intake stays permissionless (a corporate seller opens a slice before KYB); clients
///           read slices in pages and hide Intake rows from strangers. PAUSER can stop intakes.
///
///         Pausing (PAUSER_ROLE) blocks only new risk: intake, list and matchSlice. Consent, execution,
///         settlement, withdrawals, expiries, claims and refunds are never paused.
/// @dev Roles: DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin` at construction; ATTESTOR_ROLE (attest,
///      reject), KYB_ROLE (clearKyb, setKyb), OPERATOR_ROLE (precheckConsent, requestConsent, reject) and
///      PAUSER_ROLE are granted afterwards. The desk must hold RECORDER_ROLE on the index, or settle() reverts
///      and the slice waits in Executed, funds intact, until it is granted. Escrow accounting: the contract's
///      settlement-token balance equals Σ (escrowed + bond) over open slices + Σ claimable; terminal slices
///      hold 0. The settlement token must be a plain ERC-20 (no transfer fee, no transfer hooks) such as USDC.
contract CommitmentDesk is ICommitmentDesk, ERC721, EIP712, AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice Desk parameters (listing bond, execution window), consent authorities, treasury.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;
    /// @notice Attests slice documents and values; may reject before listing.
    bytes32 public constant ATTESTOR_ROLE = Roles.ATTESTOR_ROLE;
    /// @notice KYB vendor / compliance desk: clears sellers and buyers.
    bytes32 public constant KYB_ROLE = Roles.KYB_ROLE;
    /// @notice Desk operations: consent precheck, consent request, rejections.
    bytes32 public constant OPERATOR_ROLE = Roles.OPERATOR_ROLE;
    /// @notice Pauses new risk (intake, list, match).
    bytes32 public constant PAUSER_ROLE = Roles.PAUSER_ROLE;

    /// @notice EIP-712 type hash of a consent decision by the instrument's consent authority.
    bytes32 public constant CONSENT_TYPEHASH =
        keccak256("Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)");
    /// @notice EIP-712 type hash of the authority's confirmation of the three operations.
    bytes32 public constant EXECUTION_TYPEHASH = keccak256("Execution(uint256 sliceId,bytes32 executionHash)");

    /// @notice Default (and highest) stolen-inventory floor: an ask whose price-per-face is below this share
    ///         (bps) of a fresh official slice index value is refused.
    uint256 public constant STOLEN_INVENTORY_FLOOR_BPS = 4_000;
    /// @notice Default age limit of the official value the floor uses: 90 days.
    uint64 public constant DEFAULT_MAX_REFERENCE_AGE = 90 days;
    /// @notice Governance bounds on that age limit.
    uint64 public constant MIN_REFERENCE_AGE = 1 days;
    uint64 public constant MAX_REFERENCE_AGE = 365 days;
    /// @notice Latest transferBy a listing may set, counted from the listing: 180 days.
    uint64 public constant MAX_TRANSFER_WINDOW = 180 days;
    /// @notice Default listing bond: $250 (6-decimal settlement token).
    uint128 public constant DEFAULT_LISTING_BOND = 250e6;
    /// @notice Default execution window after consent: 14 days.
    uint64 public constant DEFAULT_EXECUTION_WINDOW = 14 days;
    /// @notice Governance bound on the listing bond: $100,000.
    uint128 public constant MAX_LISTING_BOND = 100_000e6;
    /// @notice Governance bounds on the execution window.
    uint64 public constant MIN_EXECUTION_WINDOW = 1 hours;
    uint64 public constant MAX_EXECUTION_WINDOW = 90 days;

    uint256 private constant BPS = 10_000;
    uint256 private constant PRICE_SCALE = 1_000_000;

    /// @notice Settlement token (USDC, 6 decimals).
    IERC20 public immutable usdc;
    /// @notice Index that receives the settlement prints and supplies the stolen-inventory reference.
    IComputePriceIndex public immutable index;
    /// @notice Receives desk fees at settlement.
    address public treasury;

    uint128 private _listingBond;
    uint64 private _executionWindow;
    uint16 private _floorBps;
    uint64 private _maxReferenceAge;
    uint256 private _sliceCount;

    mapping(uint256 sliceId => Slice) private _slices;
    mapping(uint256 sliceId => uint64) private _executionDeadlines;
    mapping(bytes32 instrument => address) private _consentAuthorities;
    mapping(address account => bool) private _kybCleared;
    /// @dev The consent authority of the instrument when the slice was listed.
    mapping(uint256 sliceId => address) private _sliceAuthorities;
    /// @dev Payments the settlement token refused, held for {claim}.
    mapping(address account => uint256) private _claimable;

    event TreasuryUpdated(address indexed treasury);
    /// @notice A payment to `to` was refused by the settlement token and is held for {claim}.
    event PaymentHeld(address indexed to, uint256 amount);
    /// @notice `account` claimed `amount` of held payments.
    event Claimed(address indexed account, uint256 amount);
    event StolenInventoryFloorUpdated(uint16 floorBps, uint64 maxReferenceAge);

    error ZeroAddress();
    /// @notice The account must be KYB-cleared (buyers to match, sellers to list).
    error KybRequired(address account);
    /// @notice Listing bond above {MAX_LISTING_BOND} or execution window outside its bounds.
    error InvalidDeskParams(uint128 listingBond, uint64 executionWindow);
    /// @notice transferBy later than MAX_TRANSFER_WINDOW after the listing.
    error TransferByTooLate(uint64 transferBy, uint64 latest);
    /// @notice Floor above STOLEN_INVENTORY_FLOOR_BPS or age limit outside its bounds.
    error InvalidFloorParams(uint16 floorBps, uint64 maxReferenceAge);

    constructor(address admin, IERC20 usdc_, IComputePriceIndex index_, address treasury_)
        ERC721("T&E Commitment Slice", "TNE-SLICE")
        EIP712("TNE Commitment Desk", "1")
    {
        if (
            admin == address(0) || address(usdc_) == address(0) || address(index_) == address(0)
                || treasury_ == address(0)
        ) revert ZeroAddress();
        usdc = usdc_;
        index = index_;
        treasury = treasury_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
        _setDeskParams(DEFAULT_LISTING_BOND, DEFAULT_EXECUTION_WINDOW);
        _setFloor(uint16(STOLEN_INVENTORY_FLOOR_BPS), DEFAULT_MAX_REFERENCE_AGE);
        emit TreasuryUpdated(treasury_);
    }

    // ── Lifecycle ───────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICommitmentDesk
    /// @dev Slice ids start at 1. Reverts ZeroValue for a zero instrument and DGT.InvalidRegion for a region
    ///      outside USE / EUW / TRC. Paused: reverts EnforcedPause.
    function intake(bytes32 instrument, uint8 region, string calldata termsURI)
        external
        whenNotPaused
        returns (uint256 sliceId)
    {
        if (instrument == bytes32(0)) revert ZeroValue();
        if (region >= DGT.REGION_COUNT) revert DGT.InvalidRegion(region);

        sliceId = ++_sliceCount;
        Slice storage s = _slices[sliceId];
        s.seller = msg.sender;
        s.region = region;
        s.instrument = instrument;
        s.termsURI = termsURI;
        _mint(msg.sender, sliceId);

        emit SliceIntake(sliceId, msg.sender, instrument, region, termsURI);
        _transition(sliceId, s, SliceState.Intake, bytes32(0));
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Also requires a non-zero docsHash. The transition note is docsHash.
    function attest(uint256 sliceId, bytes32 docsHash, uint128 faceValue, uint128 providerBilling, uint128 bestAlternative)
        external
        onlyRole(ATTESTOR_ROLE)
    {
        Slice storage s = _inState(sliceId, SliceState.Intake);
        if (faceValue == 0 || docsHash == bytes32(0)) revert ZeroValue();
        s.docsHash = docsHash;
        s.faceValue = faceValue;
        s.providerBilling = providerBilling;
        s.bestAlternative = bestAlternative;

        emit SliceAttested(sliceId, docsHash, faceValue, providerBilling, bestAlternative);
        _transition(sliceId, s, SliceState.Attested, docsHash);
    }

    /// @inheritdoc ICommitmentDesk
    function clearKyb(uint256 sliceId) external onlyRole(KYB_ROLE) {
        Slice storage s = _inState(sliceId, SliceState.Attested);
        _setKyb(s.seller, true);
        _transition(sliceId, s, SliceState.KybCleared, bytes32(0));
    }

    /// @inheritdoc ICommitmentDesk
    function precheckConsent(uint256 sliceId) external onlyRole(OPERATOR_ROLE) {
        Slice storage s = _inState(sliceId, SliceState.KybCleared);
        if (_consentAuthorities[s.instrument] == address(0)) revert UnknownAuthority(s.instrument);
        _transition(sliceId, s, SliceState.ConsentPrecheck, bytes32(0));
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Checks, in order: state, seller, askPrice > 0, now < transferBy ≤ now + MAX_TRANSFER_WINDOW
    ///      (DeadlinePassed, TransferByTooLate), consent authority still set, seller still KYB-cleared,
    ///      price-per-face > 0 (ZeroValue), stolen-inventory floor (only against a fresh official value, see
    ///      {stolenInventoryFloor}), empty corridor, ask inside the corridor. Records the instrument's consent
    ///      authority for the slice. Snapshots the current listing bond into the slice and pulls it from the
    ///      seller (approval needed); a zero bond pulls nothing. Paused: reverts EnforcedPause.
    function list(uint256 sliceId, uint128 askPrice, SaleMode mode, uint64 transferBy)
        external
        whenNotPaused
        nonReentrant
    {
        Slice storage s = _inState(sliceId, SliceState.ConsentPrecheck);
        address seller = s.seller;
        if (msg.sender != seller) revert NotSeller(sliceId);
        if (askPrice == 0) revert ZeroValue();
        if (transferBy <= block.timestamp) revert DeadlinePassed();
        if (transferBy > block.timestamp + MAX_TRANSFER_WINDOW) {
            revert TransferByTooLate(transferBy, uint64(block.timestamp) + MAX_TRANSFER_WINDOW);
        }
        bytes32 instrument = s.instrument;
        {
            address authority = _consentAuthorities[instrument];
            if (authority == address(0)) revert UnknownAuthority(instrument);
            _sliceAuthorities[sliceId] = authority;
        }
        if (!_kybCleared[seller]) revert KybRequired(seller);
        {
            uint256 pricePerFace = _pricePerFace(askPrice, s.faceValue);
            if (pricePerFace == 0) revert ZeroValue();
            uint256 referenceValue = _floorReference(instrument);
            if (referenceValue != 0 && pricePerFace * BPS < referenceValue * _floorBps) {
                revert BelowStolenInventoryFloor(pricePerFace, referenceValue);
            }
        }
        (uint128 floor, uint128 ceiling, bool empty) = _corridor(s, mode);
        if (empty) revert EmptyCorridor(floor, ceiling);
        if (askPrice < floor || askPrice > ceiling) revert AskOutsideCorridor(askPrice, floor, ceiling);

        uint128 bond = _listingBond;
        s.askPrice = askPrice;
        s.mode = mode;
        s.transferBy = transferBy;
        s.bond = bond;

        emit SliceListed(sliceId, askPrice, mode, floor, ceiling, transferBy);
        _transition(sliceId, s, SliceState.Listed, bytes32(0));

        if (bond != 0) usdc.safeTransferFrom(seller, address(this), bond);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev The buyer must be KYB-cleared (setKyb) and approve askPrice + buyer fee. Reverts DeadlinePassed
    ///      after transferBy, UnknownAuthority when the slice's consent authority is no longer the
    ///      instrument's (removed or rotated: the slice could never be consented), and KybRequired(seller)
    ///      when the seller's KYB was revoked. Paused: reverts EnforcedPause.
    function matchSlice(uint256 sliceId) external whenNotPaused nonReentrant {
        Slice storage s = _inState(sliceId, SliceState.Listed);
        if (msg.sender == s.seller) revert SellerCannotBuy();
        if (!_kybCleared[msg.sender]) revert KybRequired(msg.sender);
        if (block.timestamp > s.transferBy) revert DeadlinePassed();
        if (!_authorityCurrent(sliceId, s.instrument)) revert UnknownAuthority(s.instrument);
        if (!_kybCleared[s.seller]) revert KybRequired(s.seller);

        (, uint16 buyerFeeBps) = feesFor(s.mode);
        uint128 askPrice = s.askPrice;
        // ask ≤ ceiling ≤ (faceValue − providerBilling) × 1e4 / (1e4 + buyerFeeBps), so escrow ≤ faceValue.
        uint128 escrow = askPrice + DGT.bps(askPrice, buyerFeeBps).toUint128();
        s.buyer = msg.sender;
        s.escrowed = escrow;
        s.matchedAt = uint64(block.timestamp);

        emit SliceMatched(sliceId, msg.sender, escrow);
        _transition(sliceId, s, SliceState.Matched, bytes32(0));

        usdc.safeTransferFrom(msg.sender, address(this), escrow);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Requires a non-zero consentLetterHash (the transition note). Reverts DeadlinePassed after transferBy.
    function requestConsent(uint256 sliceId, bytes32 consentLetterHash) external onlyRole(OPERATOR_ROLE) {
        Slice storage s = _inState(sliceId, SliceState.Matched);
        if (consentLetterHash == bytes32(0)) revert ZeroValue();
        if (block.timestamp > s.transferBy) revert DeadlinePassed();
        s.consentLetterHash = consentLetterHash;
        _transition(sliceId, s, SliceState.ConsentRequested, consentLetterHash);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev `signature` must be valid for {consentDigest}(sliceId, approved, deadline) from the consent
    ///      authority recorded at listing ({sliceAuthority}), which must still be the instrument's authority:
    ///      an ECDSA signature for an EOA authority, ERC-1271 for a contract authority (e.g. a multisig).
    ///      Reverts DeadlinePassed after `deadline` or after transferBy, UnknownAuthority when the authority was
    ///      removed or rotated since listing, BadSignature otherwise. A decision can be used once: the
    ///      state moves on, so replaying it reverts InvalidState, and the digest binds sliceId, seller, buyer,
    ///      the decision, this chain and this contract. Approval fixes the execution deadline. The
    ///      transition note is the consent digest.
    function submitConsent(uint256 sliceId, bool approved, uint64 deadline, bytes calldata signature)
        external
        nonReentrant
    {
        Slice storage s = _inState(sliceId, SliceState.ConsentRequested);
        uint64 transferBy = s.transferBy;
        if (block.timestamp > deadline || block.timestamp > transferBy) revert DeadlinePassed();
        bytes32 digest = _consentDigest(sliceId, s, approved, deadline);
        _checkAuthority(sliceId, s.instrument, digest, signature);

        if (approved) {
            uint64 nowTs = uint64(block.timestamp);
            uint64 windowEnd = nowTs + _executionWindow;
            s.consentedAt = nowTs;
            _executionDeadlines[sliceId] = windowEnd < transferBy ? windowEnd : transferBy;
            _transition(sliceId, s, SliceState.Consented, digest);
        } else {
            _transition(sliceId, s, SliceState.Refused, digest);
            _release(sliceId, s, s.seller);
        }
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Inclusive deadline: accepted while block.timestamp ≤ executionDeadline(sliceId), else
    ///      DeadlinePassed. Requires a non-zero executionHash (the transition note); signature rules as in
    ///      {submitConsent}, over {executionDigest}.
    function confirmExecution(uint256 sliceId, bytes32 executionHash, bytes calldata signature) external {
        Slice storage s = _inState(sliceId, SliceState.Consented);
        if (executionHash == bytes32(0)) revert ZeroValue();
        if (block.timestamp > _executionDeadlines[sliceId]) revert DeadlinePassed();
        _checkAuthority(sliceId, s.instrument, _executionDigest(sliceId, executionHash), signature);
        s.executionHash = executionHash;
        _transition(sliceId, s, SliceState.Executed, executionHash);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev No deadline: an executed slice always settles. Seller receives askPrice − sellerFee plus the bond;
    ///      the treasury receives sellerFee + buyerFee (each held for {claim} if the token refuses it); the
    ///      print goes to DGT.sliceIndexKey(instrument) at askPrice × 1e6 / faceValue for volume faceValue.
    function settle(uint256 sliceId) external nonReentrant {
        Slice storage s = _inState(sliceId, SliceState.Executed);
        address seller = s.seller;
        address buyer = s.buyer;
        uint128 askPrice = s.askPrice;
        uint128 faceValue = s.faceValue;
        uint128 bond = s.bond;
        (uint16 sellerFeeBps,) = feesFor(s.mode);
        uint128 sellerFee = DGT.bps(askPrice, sellerFeeBps).toUint128();
        uint128 buyerFee = s.escrowed - askPrice;
        uint128 sellerProceeds = askPrice - sellerFee;

        s.escrowed = 0;
        s.bond = 0;
        _transition(sliceId, s, SliceState.Settled, bytes32(0));
        emit SliceSettled(sliceId, buyer, sellerProceeds, sellerFee, buyerFee);
        _transfer(seller, buyer, sliceId);
        _transition(sliceId, s, SliceState.Printed, bytes32(0));
        if (bond != 0) emit BondReleased(sliceId, seller, bond);

        index.recordPrint(
            DGT.sliceIndexKey(s.instrument), _pricePerFace(askPrice, faceValue).toUint64(), faceValue, buyer, seller
        );
        _pay(seller, uint256(sellerProceeds) + bond);
        _pay(treasury, uint256(sellerFee) + buyerFee);
    }

    // ── Exits ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICommitmentDesk
    /// @dev ATTESTOR_ROLE or OPERATOR_ROLE (else AccessControlUnauthorizedAccount(caller, OPERATOR_ROLE)), from
    ///      Intake, Attested, KybCleared or ConsentPrecheck. Nothing is held yet, so nothing moves. The
    ///      transition note is reasonCode.
    function reject(uint256 sliceId, bytes32 reasonCode) external {
        if (!hasRole(ATTESTOR_ROLE, msg.sender) && !hasRole(OPERATOR_ROLE, msg.sender)) {
            revert AccessControlUnauthorizedAccount(msg.sender, OPERATOR_ROLE);
        }
        Slice storage s = _slices[sliceId];
        SliceState state = s.state;
        if (
            state != SliceState.Intake && state != SliceState.Attested && state != SliceState.KybCleared
                && state != SliceState.ConsentPrecheck
        ) revert InvalidState(sliceId, state);
        _transition(sliceId, s, SliceState.Rejected, reasonCode);
    }

    /// @notice Seller delists, from Listed only: the bond goes back to the seller. A slice matched in the
    ///         meantime reverts InvalidState(sliceId, Matched) (use {withdrawAfterMatch} to back out of a match).
    ///         Reverts DeadlinePassed after transferBy (the slice can only expire).
    function withdraw(uint256 sliceId) external nonReentrant {
        _withdraw(sliceId, SliceState.Listed);
    }

    /// @notice Seller backs out of a match, from Matched only: the buyer is refunded in full and paid the bond
    ///         as documented costs. Reverts DeadlinePassed after transferBy (the slice can only expire).
    function withdrawAfterMatch(uint256 sliceId) external nonReentrant {
        _withdraw(sliceId, SliceState.Matched);
    }

    /// @notice Anyone, from Listed, Matched, ConsentRequested or Consented once transferBy has passed
    ///         (block.timestamp > transferBy, else DeadlineNotPassed): buyer refunded in full, bond back to the
    ///         seller, no fee. Takes precedence over failExecution once transferBy has passed. From Listed,
    ///         Matched or ConsentRequested also at once when the consent authority recorded at listing is no
    ///         longer the instrument's (removed or rotated by governance: the slice can never be consented).
    function expire(uint256 sliceId) external nonReentrant {
        Slice storage s = _slices[sliceId];
        SliceState state = s.state;
        if (
            state != SliceState.Listed && state != SliceState.Matched && state != SliceState.ConsentRequested
                && state != SliceState.Consented
        ) revert InvalidState(sliceId, state);
        bool orphaned = state != SliceState.Consented && !_authorityCurrent(sliceId, s.instrument);
        if (block.timestamp <= s.transferBy && !orphaned) revert DeadlineNotPassed();
        _transition(sliceId, s, SliceState.Expired, bytes32(0));
        _release(sliceId, s, s.seller);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Accepted in (executionDeadline, transferBy]: DeadlineNotPassed before, DeadlinePassed after
    ///      transferBy (expire applies). Buyer refunded in full, bond back to the seller, no fee.
    function failExecution(uint256 sliceId) external nonReentrant {
        Slice storage s = _inState(sliceId, SliceState.Consented);
        if (block.timestamp <= _executionDeadlines[sliceId]) revert DeadlineNotPassed();
        if (block.timestamp > s.transferBy) revert DeadlinePassed();
        _transition(sliceId, s, SliceState.FailedExecution, bytes32(0));
        _transition(sliceId, s, SliceState.Refunded, bytes32(0));
        _release(sliceId, s, s.seller);
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICommitmentDesk
    /// @dev GOVERNOR_ROLE. `signer` = address(0) removes the authority (precheck, listing and signatures for
    ///      the instrument then revert UnknownAuthority). Applies to slices already in flight.
    function setConsentAuthority(bytes32 instrument, address signer) external onlyRole(GOVERNOR_ROLE) {
        if (instrument == bytes32(0)) revert ZeroValue();
        _consentAuthorities[instrument] = signer;
        emit ConsentAuthorityUpdated(instrument, signer);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev KYB_ROLE. Idempotent: setting the current status emits nothing.
    function setKyb(address account, bool cleared) external onlyRole(KYB_ROLE) {
        if (account == address(0)) revert ZeroAddress();
        _setKyb(account, cleared);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev GOVERNOR_ROLE. listingBond ≤ MAX_LISTING_BOND; MIN_EXECUTION_WINDOW ≤ executionWindow ≤
    ///      MAX_EXECUTION_WINDOW. Applies to later listings (bond) and later consents (window) only.
    function setDeskParams(uint128 listingBond_, uint64 executionWindow_) external onlyRole(GOVERNOR_ROLE) {
        _setDeskParams(listingBond_, executionWindow_);
    }

    /// @notice GOVERNOR_ROLE. Stolen-inventory floor (bps of the official slice index value, at most
    ///         STOLEN_INVENTORY_FLOOR_BPS; 0 switches it off) and the oldest official value it uses
    ///         (MIN_REFERENCE_AGE ≤ maxReferenceAge ≤ MAX_REFERENCE_AGE). Applies to later listings.
    function setStolenInventoryFloor(uint16 floorBps, uint64 maxReferenceAge) external onlyRole(GOVERNOR_ROLE) {
        _setFloor(floorBps, maxReferenceAge);
    }

    /// @notice Pays the caller the payments the settlement token refused earlier ({claimable}). Never paused.
    function claim() external nonReentrant {
        uint256 amount = _claimable[msg.sender];
        if (amount == 0) revert ZeroValue();
        _claimable[msg.sender] = 0;
        emit Claimed(msg.sender, amount);
        usdc.safeTransfer(msg.sender, amount);
    }

    /// @notice GOVERNOR_ROLE. Where fees are paid from the next settlement on.
    function setTreasury(address treasury_) external onlyRole(GOVERNOR_ROLE) {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasuryUpdated(treasury_);
    }

    /// @notice PAUSER_ROLE. Blocks intake, list and matchSlice only.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice PAUSER_ROLE.
    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICommitmentDesk
    /// @dev An unknown id reads as an all-zero slice (state None). escrowed and bond are the amounts held
    ///      now: both are 0 once the slice is terminal.
    function getSlice(uint256 sliceId) external view returns (Slice memory) {
        return _slices[sliceId];
    }

    /// @inheritdoc ICommitmentDesk
    function sliceCount() external view returns (uint256) {
        return _sliceCount;
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Computed from the slice's attested values; all zero before attestation. Saturates at uint128.
    function corridor(uint256 sliceId, SaleMode mode) external view returns (uint128 floor, uint128 ceiling, bool empty) {
        return _corridor(_slices[sliceId], mode);
    }

    /// @inheritdoc ICommitmentDesk
    function feesFor(SaleMode mode) public pure returns (uint16 sellerFeeBps, uint16 buyerFeeBps) {
        if (mode == SaleMode.Desk) return (1_000, 0);
        if (mode == SaleMode.RFQ) return (800, 0);
        return (800, 200);
    }

    /// @inheritdoc ICommitmentDesk
    function consentAuthority(bytes32 instrument) external view returns (address) {
        return _consentAuthorities[instrument];
    }

    /// @inheritdoc ICommitmentDesk
    function kybCleared(address account) external view returns (bool) {
        return _kybCleared[account];
    }

    /// @inheritdoc ICommitmentDesk
    function listingBond() external view returns (uint128) {
        return _listingBond;
    }

    /// @inheritdoc ICommitmentDesk
    function executionWindow() external view returns (uint64) {
        return _executionWindow;
    }

    /// @notice Payments held for `account` because the settlement token refused them ({claim}).
    function claimable(address account) external view returns (uint256) {
        return _claimable[account];
    }

    /// @notice The instrument's consent authority recorded when the slice was listed (address(0) before).
    function sliceAuthority(uint256 sliceId) external view returns (address) {
        return _sliceAuthorities[sliceId];
    }

    /// @notice Current stolen-inventory floor (bps; 0 = off) and the oldest official value it uses (seconds).
    function stolenInventoryFloor() external view returns (uint16 floorBps, uint64 maxReferenceAge) {
        return (_floorBps, _maxReferenceAge);
    }

    /// @notice min(transferBy, consentedAt + executionWindow at consent); 0 until the slice is consented.
    function executionDeadline(uint256 sliceId) external view returns (uint64) {
        return _executionDeadlines[sliceId];
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev Binds the slice's current seller and buyer (the buyer is address(0) before a match).
    function consentDigest(uint256 sliceId, bool approved, uint64 deadline) external view returns (bytes32) {
        return _consentDigest(sliceId, _slices[sliceId], approved, deadline);
    }

    /// @inheritdoc ICommitmentDesk
    function executionDigest(uint256 sliceId, bytes32 executionHash) external view returns (bytes32) {
        return _executionDigest(sliceId, executionHash);
    }

    /// @notice EIP-712 domain separator ("TNE Commitment Desk", "1", this chain, this contract).
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice The slice's public terms (termsURI). Reverts for an id never minted.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return _slices[tokenId].termsURI;
    }

    /// @notice Title NFTs cannot be approved: only the desk moves them.
    function approve(address, uint256) public pure override {
        revert NonTransferable();
    }

    /// @notice Title NFTs cannot be approved: only the desk moves them.
    function setApprovalForAll(address, bool) public pure override {
        revert NonTransferable();
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721, AccessControl) returns (bool) {
        return interfaceId == type(ICommitmentDesk).interfaceId || super.supportsInterface(interfaceId);
    }

    // ── Internal ────────────────────────────────────────────────────────────────────────

    /// @dev Only desk-initiated updates (mint at intake, transfer at settlement) pass: every public transfer
    ///      path of ERC721 calls _update with the caller as `auth`, internal ones with address(0).
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (auth != address(0)) revert NonTransferable();
        return super._update(to, tokenId, auth);
    }

    function _inState(uint256 sliceId, SliceState expected) private view returns (Slice storage s) {
        s = _slices[sliceId];
        if (s.state != expected) revert InvalidState(sliceId, s.state);
    }

    function _transition(uint256 sliceId, Slice storage s, SliceState to, bytes32 note) private {
        SliceState from = s.state;
        s.state = to;
        s.updatedAt = uint64(block.timestamp);
        emit SliceTransition(sliceId, from, to, msg.sender, note);
    }

    function _withdraw(uint256 sliceId, SliceState from) private {
        Slice storage s = _inState(sliceId, from);
        if (msg.sender != s.seller) revert NotSeller(sliceId);
        if (block.timestamp > s.transferBy) revert DeadlinePassed();
        _transition(sliceId, s, SliceState.Withdrawn, bytes32(0));
        _release(sliceId, s, from == SliceState.Matched ? s.buyer : s.seller);
    }

    /// @dev Releases everything the slice holds: the escrow to the buyer, the bond to `bondRecipient`. Each leg
    ///      is paid on its own (see {_pay}), so neither party's address can block the other's money.
    function _release(uint256 sliceId, Slice storage s, address bondRecipient) private {
        uint128 escrow = s.escrowed;
        uint128 bond = s.bond;
        address buyer = s.buyer;
        s.escrowed = 0;
        s.bond = 0;
        if (escrow != 0) {
            emit Refunded(sliceId, buyer, escrow);
            _pay(buyer, escrow);
        }
        if (bond != 0) {
            emit BondReleased(sliceId, bondRecipient, bond);
            _pay(bondRecipient, bond);
        }
    }

    /// @dev Transfers `amount` to `to`; a transfer the settlement token refuses is held for `to` ({claim}).
    function _pay(address to, uint256 amount) private {
        if (amount == 0) return;
        if (!usdc.trySafeTransfer(to, amount)) {
            _claimable[to] += amount;
            emit PaymentHeld(to, amount);
        }
    }

    /// @dev True while the authority recorded for the slice at listing is still the instrument's authority.
    function _authorityCurrent(uint256 sliceId, bytes32 instrument) private view returns (bool) {
        address recorded = _sliceAuthorities[sliceId];
        return recorded != address(0) && recorded == _consentAuthorities[instrument];
    }

    /// @dev The official slice index value the floor compares against: 0 (no floor) when the floor is off,
    ///      there is no official value, or it is older than the age limit.
    function _floorReference(bytes32 instrument) private view returns (uint256) {
        if (_floorBps == 0) return 0;
        IOfficialValueSource.OfficialInfo memory info =
            IOfficialValueSource(address(index)).keyInfo(DGT.sliceIndexKey(instrument));
        if (info.officialValue == 0) return 0;
        uint256 age = (uint256(index.currentPeriod()) - info.officialPeriod) * index.periodLength();
        return age > _maxReferenceAge ? 0 : info.officialValue;
    }

    function _setFloor(uint16 floorBps, uint64 maxReferenceAge) private {
        if (
            floorBps > STOLEN_INVENTORY_FLOOR_BPS || maxReferenceAge < MIN_REFERENCE_AGE
                || maxReferenceAge > MAX_REFERENCE_AGE
        ) revert InvalidFloorParams(floorBps, maxReferenceAge);
        _floorBps = floorBps;
        _maxReferenceAge = maxReferenceAge;
        emit StolenInventoryFloorUpdated(floorBps, maxReferenceAge);
    }

    function _setKyb(address account, bool cleared) private {
        if (_kybCleared[account] == cleared) return;
        _kybCleared[account] = cleared;
        emit KybUpdated(account, cleared);
    }

    function _setDeskParams(uint128 listingBond_, uint64 executionWindow_) private {
        if (
            listingBond_ > MAX_LISTING_BOND || executionWindow_ < MIN_EXECUTION_WINDOW
                || executionWindow_ > MAX_EXECUTION_WINDOW
        ) revert InvalidDeskParams(listingBond_, executionWindow_);
        _listingBond = listingBond_;
        _executionWindow = executionWindow_;
        emit DeskParamsUpdated(listingBond_, executionWindow_);
    }

    function _corridor(Slice storage s, SaleMode mode) private view returns (uint128 floor, uint128 ceiling, bool empty) {
        (uint16 sellerFeeBps, uint16 buyerFeeBps) = feesFor(mode);
        uint256 faceValue = s.faceValue;
        uint256 billing = s.providerBilling;
        uint256 room = faceValue > billing ? faceValue - billing : 0;
        ceiling = uint128(room * BPS / (BPS + buyerFeeBps)); // ≤ room ≤ faceValue
        uint256 f = uint256(s.bestAlternative) * BPS / (BPS - sellerFeeBps);
        floor = f > type(uint128).max ? type(uint128).max : uint128(f);
        empty = floor > ceiling;
    }

    function _pricePerFace(uint128 askPrice, uint128 faceValue) private pure returns (uint256) {
        return uint256(askPrice) * PRICE_SCALE / faceValue;
    }

    function _checkAuthority(uint256 sliceId, bytes32 instrument, bytes32 digest, bytes calldata signature)
        private
        view
    {
        if (!_authorityCurrent(sliceId, instrument)) revert UnknownAuthority(instrument);
        if (!SignatureChecker.isValidSignatureNowCalldata(_sliceAuthorities[sliceId], digest, signature)) {
            revert BadSignature();
        }
    }

    function _consentDigest(uint256 sliceId, Slice storage s, bool approved, uint64 deadline)
        private
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(CONSENT_TYPEHASH, sliceId, s.seller, s.buyer, approved, deadline)));
    }

    function _executionDigest(uint256 sliceId, bytes32 executionHash) private view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(EXECUTION_TYPEHASH, sliceId, executionHash)));
    }
}
