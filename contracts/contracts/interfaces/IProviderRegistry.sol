// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Local = personal / community hardware (a GPU box or a Mac running open weights).
///         DataCenter = institutional capacity (neocloud, colo, enterprise cluster).
enum ProviderKind {
    Local,
    DataCenter
}

/// @notice Attested = open weights + weights digest (+ optional TEE quote): dispositive.
///         Surveilled = closed models, verified statistically (fingerprints, probes): probabilistic.
enum VerificationTrack {
    Attested,
    Surveilled
}

/// @notice Provisional on registration; Qualified once exchange-run probes pass; Deranked after a
///         grade failure (still eligible at the lower grade); Suspended blocks all new selling.
enum ProviderStatus {
    None,
    Provisional,
    Qualified,
    Deranked,
    Suspended
}

struct Provider {
    ProviderKind kind;
    ProviderStatus status;
    VerificationTrack track;
    uint8 grade; // 1 (G1) .. 4 (G4); 0 = not graded yet
    uint8 region; // DGT.USE / EUW / TRC
    uint8 dataClass; // highest data class qualified (0..3)
    uint64 registeredAt;
    uint64 updatedAt;
    bytes32 entityId; // operator / legal-entity id hash; ties wallets of one operator together for index relatedness
    bytes32 modelDigest; // sha256 of the served weights manifest (Attested track)
    bytes32 teeQuoteHash; // hash of the TEE attestation quote, 0 if none
    string metadataURI; // JSON: display name, models, hardware, node endpoint, contact
}

/// @title IProviderRegistry — who may sell capacity, at which grade, region and data class.
interface IProviderRegistry {
    event ProviderRegistered(
        address indexed provider, ProviderKind kind, uint8 region, bytes32 indexed entityId, bytes32 modelDigest, string metadataURI
    );
    event ProviderMetadataUpdated(address indexed provider, bytes32 modelDigest, string metadataURI, bool requalificationRequired);
    event ProviderQualified(
        address indexed provider, uint8 grade, uint8 dataClass, VerificationTrack track, bytes32 modelDigest, bytes32 teeQuoteHash
    );
    event ProviderDeranked(address indexed provider, uint8 fromGrade, uint8 toGrade, bytes32 reasonCode);
    event ProviderSuspended(address indexed provider, bytes32 reasonCode);
    event ProviderReinstated(address indexed provider);

    error AlreadyRegistered(address provider);
    error NotRegistered(address provider);
    error InvalidGrade(uint8 grade);
    error InvalidRegion(uint8 region);
    error InvalidDataClass(uint8 dataClass);
    error InvalidStatus(ProviderStatus status);
    error EmptyEntity();

    /// @notice Self-registration. Status becomes Provisional. `entityId` must be non-zero and must not be an
    ///         address entity (its high 96 bits must not all be zero).
    function register(ProviderKind kind, uint8 region, bytes32 entityId, bytes32 modelDigest, string calldata metadataURI)
        external;

    /// @notice Update metadata. If `modelDigest` changes, a Qualified/Deranked provider drops back to
    ///         Provisional (different weights must be re-verified before they can be sold).
    function updateMetadata(bytes32 modelDigest, string calldata metadataURI) external;

    /// @notice ATTESTOR_ROLE. Sets grade/class/track after probes pass. Status → Qualified.
    ///         Reverts for a Suspended provider (use reinstate first).
    function qualify(
        address provider,
        uint8 grade,
        uint8 dataClass,
        VerificationTrack track,
        bytes32 modelDigest,
        bytes32 teeQuoteHash
    ) external;

    /// @notice ATTESTOR_ROLE. Lowers the grade (newGrade > current grade number). Status → Deranked.
    function derank(address provider, uint8 newGrade, bytes32 reasonCode) external;

    /// @notice ATTESTOR_ROLE. Status → Suspended (no new selling; open positions still settle).
    function suspend(address provider, bytes32 reasonCode) external;

    /// @notice GOVERNOR_ROLE. Suspended → Provisional.
    function reinstate(address provider) external;

    function getProvider(address provider) external view returns (Provider memory);

    /// @notice True iff status ∈ {Qualified, Deranked} and provider.grade ≤ grade (numerically),
    ///         provider.region == region and provider.dataClass ≥ dataClass.
    function isEligible(address provider, uint8 grade, uint8 region, uint8 dataClass) external view returns (bool);

    function providerCount() external view returns (uint256);

    function providerAt(uint256 index) external view returns (address);

    /// @notice Entity of any account: the registered entityId for providers whose entity an attestor has
    ///         confirmed (qualification confirms it), otherwise bytes32(uint256(uint160(account))). Used by the
    ///         index to test arm's-length pairs.
    function entityOf(address account) external view returns (bytes32);
}
