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
///         Pausing (PAUSER_ROLE) blocks only new risk: intake, list and matchSlice. Consent, execution,
///         settlement, withdrawals, expiries and refunds are never paused.
/// @dev Roles: DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin` at construction; ATTESTOR_ROLE (attest,
///      reject), KYB_ROLE (clearKyb, setKyb), OPERATOR_ROLE (precheckConsent, requestConsent, reject) and
///      PAUSER_ROLE are granted afterwards. The desk must hold RECORDER_ROLE on the index, or settle() reverts
///      and the slice waits in Executed, funds intact, until it is granted. Escrow accounting: the contract's
///      settlement-token balance equals Σ (escrowed + bond) over open slices; terminal slices hold 0. The
///      settlement token must be a plain ERC-20 (no transfer fee, no transfer hooks) such as USDC.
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

    /// @notice An ask whose price-per-face is below this share (bps) of the official slice index is refused.
    uint256 public constant STOLEN_INVENTORY_FLOOR_BPS = 4_000;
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
    uint256 private _sliceCount;

    mapping(uint256 sliceId => Slice) private _slices;
    mapping(uint256 sliceId => uint64) private _executionDeadlines;
    mapping(bytes32 instrument => address) private _consentAuthorities;
    mapping(address account => bool) private _kybCleared;

    event TreasuryUpdated(address indexed treasury);

    error ZeroAddress();
    /// @notice The account must be KYB-cleared (buyers to match, sellers to list).
    error KybRequired(address account);
    /// @notice Listing bond above {MAX_LISTING_BOND} or execution window outside its bounds.
    error InvalidDeskParams(uint128 listingBond, uint64 executionWindow);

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
    /// @dev Checks, in order: state, seller, askPrice > 0, transferBy > now (DeadlinePassed), consent authority
    ///      still set, seller still KYB-cleared, price-per-face > 0 (ZeroValue), stolen-inventory floor, empty
    ///      corridor, ask inside the corridor. Snapshots the current listing bond into the slice and pulls it
    ///      from the seller (approval needed); a zero bond pulls nothing. Paused: reverts EnforcedPause.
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
        bytes32 instrument = s.instrument;
        if (_consentAuthorities[instrument] == address(0)) revert UnknownAuthority(instrument);
        if (!_kybCleared[seller]) revert KybRequired(seller);

        uint256 pricePerFace = _pricePerFace(askPrice, s.faceValue);
        if (pricePerFace == 0) revert ZeroValue();
        uint256 referenceValue = index.latest(DGT.sliceIndexKey(instrument)).value;
        if (referenceValue != 0 && pricePerFace * BPS < referenceValue * STOLEN_INVENTORY_FLOOR_BPS) {
            revert BelowStolenInventoryFloor(pricePerFace, referenceValue);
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
    ///      after transferBy. Paused: reverts EnforcedPause.
    function matchSlice(uint256 sliceId) external whenNotPaused nonReentrant {
        Slice storage s = _inState(sliceId, SliceState.Listed);
        if (msg.sender == s.seller) revert SellerCannotBuy();
        if (!_kybCleared[msg.sender]) revert KybRequired(msg.sender);
        if (block.timestamp > s.transferBy) revert DeadlinePassed();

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
    /// @dev `signature` must be valid for {consentDigest}(sliceId, approved, deadline) from the instrument's
    ///      current consent authority: an ECDSA signature for an EOA authority, ERC-1271 for a contract
    ///      authority (e.g. a multisig). Reverts DeadlinePassed after `deadline` or after transferBy,
    ///      UnknownAuthority without an authority, BadSignature otherwise. A decision can be used once: the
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
        _checkAuthority(s.instrument, digest, signature);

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
        _checkAuthority(s.instrument, _executionDigest(sliceId, executionHash), signature);
        s.executionHash = executionHash;
        _transition(sliceId, s, SliceState.Executed, executionHash);
    }

    /// @inheritdoc ICommitmentDesk
    /// @dev No deadline: an executed slice always settles. Seller receives askPrice − sellerFee plus the bond;
    ///      the treasury receives sellerFee + buyerFee; the print goes to DGT.sliceIndexKey(instrument) at
    ///      askPrice × 1e6 / faceValue for volume faceValue.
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
        usdc.safeTransfer(seller, uint256(sellerProceeds) + bond);
        uint256 fees = uint256(sellerFee) + buyerFee;
        if (fees != 0) usdc.safeTransfer(treasury, fees);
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

    /// @notice Seller, from Listed (bond back to the seller) or Matched (buyer refunded in full and paid the
    ///         bond as documented costs). Reverts DeadlinePassed after transferBy (the slice can only expire).
    function withdraw(uint256 sliceId) external nonReentrant {
        Slice storage s = _slices[sliceId];
        SliceState state = s.state;
        if (state != SliceState.Listed && state != SliceState.Matched) revert InvalidState(sliceId, state);
        if (msg.sender != s.seller) revert NotSeller(sliceId);
        if (block.timestamp > s.transferBy) revert DeadlinePassed();
        _transition(sliceId, s, SliceState.Withdrawn, bytes32(0));
        _release(sliceId, s, state == SliceState.Matched ? s.buyer : s.seller);
    }

    /// @notice Anyone, from Listed, Matched, ConsentRequested or Consented once transferBy has passed
    ///         (block.timestamp > transferBy, else DeadlineNotPassed): buyer refunded in full, bond back to the
    ///         seller, no fee. Takes precedence over failExecution once transferBy has passed.
    function expire(uint256 sliceId) external nonReentrant {
        Slice storage s = _slices[sliceId];
        SliceState state = s.state;
        if (
            state != SliceState.Listed && state != SliceState.Matched && state != SliceState.ConsentRequested
                && state != SliceState.Consented
        ) revert InvalidState(sliceId, state);
        if (block.timestamp <= s.transferBy) revert DeadlineNotPassed();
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

    /// @dev Releases everything the slice holds: the escrow to the buyer, the bond to `bondRecipient`.
    function _release(uint256 sliceId, Slice storage s, address bondRecipient) private {
        uint128 escrow = s.escrowed;
        uint128 bond = s.bond;
        address buyer = s.buyer;
        s.escrowed = 0;
        s.bond = 0;
        if (escrow != 0) {
            emit Refunded(sliceId, buyer, escrow);
            usdc.safeTransfer(buyer, escrow);
        }
        if (bond != 0) {
            emit BondReleased(sliceId, bondRecipient, bond);
            usdc.safeTransfer(bondRecipient, bond);
        }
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

    function _checkAuthority(bytes32 instrument, bytes32 digest, bytes calldata signature) private view {
        address authority = _consentAuthorities[instrument];
        if (authority == address(0)) revert UnknownAuthority(instrument);
        if (!SignatureChecker.isValidSignatureNowCalldata(authority, digest, signature)) revert BadSignature();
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
