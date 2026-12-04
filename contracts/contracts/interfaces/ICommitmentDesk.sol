// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Doc 20 §3 lifecycle. Main path:
///   Intake → Attested → KybCleared → ConsentPrecheck → Listed → Matched → ConsentRequested
///   → Consented → Executed → Settled → Printed
/// Exits (source states):
///   Rejected        ← Intake, Attested, KybCleared, ConsentPrecheck        (attestor / operator)
///   Withdrawn       ← Listed (free) · Matched (seller bond paid to buyer as documented costs)
///   Expired         ← Listed, Matched, ConsentRequested, Consented     (transferBy passed; full refund)
///   Refused         ← ConsentRequested                                  (authority declines; full refund)
///   FailedExecution ← Consented (execution window passed) → Refunded    (full refund, no fee)
enum SliceState {
    None,
    Intake,
    Attested,
    KybCleared,
    ConsentPrecheck,
    Listed,
    Matched,
    ConsentRequested,
    Consented,
    Executed,
    Settled,
    Printed,
    Rejected,
    Withdrawn,
    Expired,
    Refused,
    FailedExecution,
    Refunded
}

/// @notice Fees (success-only, charged at settlement): Desk 10% seller · RFQ 8% seller · Posted 8% seller + 2% buyer.
enum SaleMode {
    Desk,
    RFQ,
    Posted
}

/// @notice A consent-gated slice of a corporate AI commitment (e.g. reserved throughput units under an
///         enterprise agreement) offered for assignment to a new buyer. ERC-721; the token is the title
///         record and is non-transferable except by the desk, which moves it to the buyer at settlement.
struct Slice {
    address seller;
    address buyer;
    SliceState state;
    SaleMode mode;
    uint8 region;
    uint64 transferBy; // execution deadline; after it, open slices can be expired by anyone
    uint64 matchedAt;
    uint64 consentedAt;
    uint64 updatedAt;
    bytes32 instrument; // instrument family, e.g. keccak256("AZURE_OPENAI_PTU")
    uint128 faceValue; // list value of the remaining commitment (attested)
    uint128 providerBilling; // what the provider still bills the buyer after assignment (attested)
    uint128 bestAlternative; // the seller's best alternative value for the unused commitment (attested)
    uint128 askPrice; // seller's ask
    uint128 escrowed; // buyer funds held by the contract (askPrice + buyer fee)
    uint128 bond; // seller listing bond held
    bytes32 docsHash; // SHA-256 of the order form / commitment documents
    bytes32 consentLetterHash;
    bytes32 executionHash; // provider's confirmation of the three operations
    string termsURI; // public slice schedule (units, term, SKU, region) as JSON
}

/// @title ICommitmentDesk — the assignment market for corporate AI commitments, settled in escrow.
/// @dev Corridor (closed form, per mode): ceiling = (faceValue − providerBilling) × 1e4 / (1e4 + buyerFeeBps);
///      floor = bestAlternative × 1e4 / (1e4 − sellerFeeBps). Empty if floor > ceiling.
///      Stolen-inventory floor: if the slice index has an official value V > 0, an ask whose
///      price-per-face (ask × 1e6 / faceValue) is below 40% of V is refused.
///      Consent and execution are EIP-712 signatures by the instrument's consent authority:
///      domain name "TNE Commitment Desk", version "1";
///      Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)
///      Execution(uint256 sliceId,bytes32 executionHash)
interface ICommitmentDesk {
    event SliceTransition(uint256 indexed sliceId, SliceState from, SliceState to, address indexed actor, bytes32 note);
    event SliceIntake(uint256 indexed sliceId, address indexed seller, bytes32 indexed instrument, uint8 region, string termsURI);
    event SliceAttested(uint256 indexed sliceId, bytes32 docsHash, uint128 faceValue, uint128 providerBilling, uint128 bestAlternative);
    event SliceListed(uint256 indexed sliceId, uint128 askPrice, SaleMode mode, uint128 floor, uint128 ceiling, uint64 transferBy);
    event SliceMatched(uint256 indexed sliceId, address indexed buyer, uint128 escrowed);
    event SliceSettled(uint256 indexed sliceId, address indexed buyer, uint128 sellerProceeds, uint128 sellerFee, uint128 buyerFee);
    event Refunded(uint256 indexed sliceId, address indexed to, uint128 amount);
    event BondReleased(uint256 indexed sliceId, address indexed to, uint128 amount);
    event ConsentAuthorityUpdated(bytes32 indexed instrument, address signer);
    event KybUpdated(address indexed account, bool cleared);
    event DeskParamsUpdated(uint128 listingBond, uint64 executionWindow);

    error InvalidState(uint256 sliceId, SliceState state);
    error NotSeller(uint256 sliceId);
    error UnknownAuthority(bytes32 instrument);
    error AskOutsideCorridor(uint128 ask, uint128 floor, uint128 ceiling);
    error EmptyCorridor(uint128 floor, uint128 ceiling);
    error BelowStolenInventoryFloor(uint256 pricePerFace, uint256 referenceValue);
    error DeadlinePassed();
    error DeadlineNotPassed();
    error BadSignature();
    error SellerCannotBuy();
    error NonTransferable();
    error ZeroValue();

    // ── Lifecycle ───────────────────────────────────────────────────────────────────────
    /// @notice Seller opens a slice; mints the title NFT (id = sliceId) to the seller. → Intake
    function intake(bytes32 instrument, uint8 region, string calldata termsURI) external returns (uint256 sliceId);

    /// @notice ATTESTOR_ROLE. Intake → Attested. faceValue > 0.
    function attest(uint256 sliceId, bytes32 docsHash, uint128 faceValue, uint128 providerBilling, uint128 bestAlternative)
        external;

    /// @notice KYB_ROLE. Attested → KybCleared (also marks the seller KYB-cleared).
    function clearKyb(uint256 sliceId) external;

    /// @notice OPERATOR_ROLE. KybCleared → ConsentPrecheck; requires a consent authority for the instrument.
    function precheckConsent(uint256 sliceId) external;

    /// @notice Seller. ConsentPrecheck → Listed. Checks corridor and stolen-inventory floor; pulls the listing bond.
    function list(uint256 sliceId, uint128 askPrice, SaleMode mode, uint64 transferBy) external;

    /// @notice Buyer (≠ seller). Listed → Matched. Escrows askPrice + buyer fee. Units are reserved.
    function matchSlice(uint256 sliceId) external;

    /// @notice OPERATOR_ROLE. Matched → ConsentRequested.
    function requestConsent(uint256 sliceId, bytes32 consentLetterHash) external;

    /// @notice Anyone relays the authority's signed decision. ConsentRequested → Consented (approve) or
    ///         → Refused (full refund to buyer, bond back to seller). Reverts after `deadline`.
    function submitConsent(uint256 sliceId, bool approve, uint64 deadline, bytes calldata signature) external;

    /// @notice Anyone relays the authority's execution confirmation. Consented → Executed, before
    ///         min(transferBy, consentedAt + executionWindow).
    function confirmExecution(uint256 sliceId, bytes32 executionHash, bytes calldata signature) external;

    /// @notice Anyone. Executed → Settled → Printed in one call: seller paid askPrice − seller fee,
    ///         fees to treasury, bond back, title NFT to buyer, print recorded to the index.
    function settle(uint256 sliceId) external;

    // ── Exits ───────────────────────────────────────────────────────────────────────────
    function reject(uint256 sliceId, bytes32 reasonCode) external;

    function withdraw(uint256 sliceId) external;

    function expire(uint256 sliceId) external;

    /// @notice Anyone, once the execution window has passed in Consented. → FailedExecution → Refunded.
    function failExecution(uint256 sliceId) external;

    // ── Governance ──────────────────────────────────────────────────────────────────────
    function setConsentAuthority(bytes32 instrument, address signer) external;

    function setKyb(address account, bool cleared) external;

    function setDeskParams(uint128 listingBond, uint64 executionWindow) external;

    // ── Views ───────────────────────────────────────────────────────────────────────────
    function getSlice(uint256 sliceId) external view returns (Slice memory);

    function sliceCount() external view returns (uint256);

    function corridor(uint256 sliceId, SaleMode mode) external view returns (uint128 floor, uint128 ceiling, bool empty);

    function feesFor(SaleMode mode) external pure returns (uint16 sellerFeeBps, uint16 buyerFeeBps);

    function consentAuthority(bytes32 instrument) external view returns (address);

    function kybCleared(address account) external view returns (bool);

    function listingBond() external view returns (uint128);

    function executionWindow() external view returns (uint64);

    function consentDigest(uint256 sliceId, bool approve, uint64 deadline) external view returns (bytes32);

    function executionDigest(uint256 sliceId, bytes32 executionHash) external view returns (bytes32);
}
