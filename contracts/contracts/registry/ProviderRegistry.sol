// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {
    IProviderRegistry,
    Provider,
    ProviderKind,
    ProviderStatus,
    VerificationTrack
} from "../interfaces/IProviderRegistry.sol";
import {DGT} from "../libraries/DGT.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title ProviderRegistry — who may sell DGT capacity, at which grade, region and data class.
/// @notice Lifecycle: register (Provisional) → qualify (Qualified) → derank (Deranked, lower grade) →
///         suspend (Suspended) → reinstate (Provisional). Only Qualified and Deranked providers are
///         eligible to sell, and only for series at or below their grade, in their own region and at
///         or below their data class. Suspension never touches open positions: those still settle.
///
///         Entities (security review finding 17): the entityId a provider declares at registration counts in
///         {entityOf} only once an attestor has qualified the provider (qualify confirms the registration,
///         entity included) or set it with {confirmEntity}; until then the provider is its own address entity,
///         like any unregistered account. A declared entityId may not be an address entity
///         (bytes32(uint256(uint160(a))) for some account a: ReservedEntity), so nobody can merge with another
///         account's address entity. The attestor can correct or link entities with {confirmEntity}.
///         Residual (THREAT-MODEL T5): one operator qualifying several wallets under different declared
///         entities is caught only by the attestor's own checks (KYB on the L1).
/// @dev The constructor grants DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin`; ATTESTOR_ROLE is
///      granted afterwards to the exchange-run verification key(s).
contract ProviderRegistry is IProviderRegistry, AccessControl {
    /// @notice Exchange-run verification: qualifies, deranks and suspends providers.
    bytes32 public constant ATTESTOR_ROLE = Roles.ATTESTOR_ROLE;
    /// @notice Governance: reinstates suspended providers.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;

    mapping(address provider => Provider) private _providers;
    address[] private _providerList;
    /// @dev The provider's entityId has been confirmed by an attestor (qualify or confirmEntity).
    mapping(address provider => bool) private _entityConfirmed;

    /// @notice An attestor confirmed (or set) the provider's entity.
    event ProviderEntityConfirmed(address indexed provider, bytes32 indexed entityId);

    error ZeroAddress();
    error ProviderIndexOutOfBounds(uint256 index, uint256 count);
    /// @notice The entityId is an address entity (the high 96 bits are zero), reserved for that account.
    error ReservedEntity(bytes32 entityId);

    constructor(address admin) {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
    }

    // ── Provider actions ────────────────────────────────────────────────────────────────

    /// @inheritdoc IProviderRegistry
    function register(ProviderKind kind, uint8 region, bytes32 entityId, bytes32 modelDigest, string calldata metadataURI)
        external
    {
        if (_providers[msg.sender].status != ProviderStatus.None) revert AlreadyRegistered(msg.sender);
        if (region >= DGT.REGION_COUNT) revert InvalidRegion(region);
        _checkEntity(entityId);

        uint64 nowTs = uint64(block.timestamp);
        Provider storage p = _providers[msg.sender];
        p.kind = kind;
        p.status = ProviderStatus.Provisional;
        p.region = region;
        p.registeredAt = nowTs;
        p.updatedAt = nowTs;
        p.entityId = entityId;
        p.modelDigest = modelDigest;
        p.metadataURI = metadataURI;
        _providerList.push(msg.sender);

        emit ProviderRegistered(msg.sender, kind, region, entityId, modelDigest, metadataURI);
    }

    /// @inheritdoc IProviderRegistry
    /// @dev `requalificationRequired` in the event is true when this update moved a Qualified or
    ///      Deranked provider back to Provisional. A Suspended provider stays Suspended.
    function updateMetadata(bytes32 modelDigest, string calldata metadataURI) external {
        Provider storage p = _registered(msg.sender);
        bool requalify = modelDigest != p.modelDigest
            && (p.status == ProviderStatus.Qualified || p.status == ProviderStatus.Deranked);
        if (requalify) p.status = ProviderStatus.Provisional;
        p.modelDigest = modelDigest;
        p.metadataURI = metadataURI;
        p.updatedAt = uint64(block.timestamp);

        emit ProviderMetadataUpdated(msg.sender, modelDigest, metadataURI, requalify);
    }

    // ── Verification (ATTESTOR_ROLE) ────────────────────────────────────────────────────

    /// @inheritdoc IProviderRegistry
    /// @dev `modelDigest` is the digest the attestor verified; it becomes the provider's current digest.
    ///      Re-qualifying a Qualified or Deranked provider (e.g. to restore a grade) is allowed.
    function qualify(
        address provider,
        uint8 grade,
        uint8 dataClass,
        VerificationTrack track,
        bytes32 modelDigest,
        bytes32 teeQuoteHash
    ) external onlyRole(ATTESTOR_ROLE) {
        Provider storage p = _registered(provider);
        if (p.status == ProviderStatus.Suspended) revert InvalidStatus(ProviderStatus.Suspended);
        if (grade < DGT.G1 || grade > DGT.G4) revert InvalidGrade(grade);
        if (dataClass > DGT.D3) revert InvalidDataClass(dataClass);

        p.status = ProviderStatus.Qualified;
        p.grade = grade;
        p.dataClass = dataClass;
        p.track = track;
        p.modelDigest = modelDigest;
        p.teeQuoteHash = teeQuoteHash;
        p.updatedAt = uint64(block.timestamp);
        if (!_entityConfirmed[provider]) {
            _entityConfirmed[provider] = true;
            emit ProviderEntityConfirmed(provider, p.entityId);
        }

        emit ProviderQualified(provider, grade, dataClass, track, modelDigest, teeQuoteHash);
    }

    /// @notice ATTESTOR_ROLE. Sets and confirms the entity of a registered provider: links wallets of one
    ///         operator, or corrects a declared entity. Same rules as at registration (non-zero, not an
    ///         address entity).
    function confirmEntity(address provider, bytes32 entityId) external onlyRole(ATTESTOR_ROLE) {
        Provider storage p = _registered(provider);
        _checkEntity(entityId);
        p.entityId = entityId;
        p.updatedAt = uint64(block.timestamp);
        _entityConfirmed[provider] = true;
        emit ProviderEntityConfirmed(provider, entityId);
    }

    /// @inheritdoc IProviderRegistry
    /// @dev Only a Qualified or Deranked provider can be deranked; `newGrade` must be a valid grade
    ///      strictly below the current one (a larger grade number).
    function derank(address provider, uint8 newGrade, bytes32 reasonCode) external onlyRole(ATTESTOR_ROLE) {
        Provider storage p = _registered(provider);
        ProviderStatus status = p.status;
        if (status != ProviderStatus.Qualified && status != ProviderStatus.Deranked) revert InvalidStatus(status);
        uint8 fromGrade = p.grade;
        if (newGrade <= fromGrade || newGrade > DGT.G4) revert InvalidGrade(newGrade);

        p.grade = newGrade;
        p.status = ProviderStatus.Deranked;
        p.updatedAt = uint64(block.timestamp);

        emit ProviderDeranked(provider, fromGrade, newGrade, reasonCode);
    }

    /// @inheritdoc IProviderRegistry
    function suspend(address provider, bytes32 reasonCode) external onlyRole(ATTESTOR_ROLE) {
        Provider storage p = _registered(provider);
        if (p.status == ProviderStatus.Suspended) revert InvalidStatus(ProviderStatus.Suspended);

        p.status = ProviderStatus.Suspended;
        p.updatedAt = uint64(block.timestamp);

        emit ProviderSuspended(provider, reasonCode);
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    /// @inheritdoc IProviderRegistry
    function reinstate(address provider) external onlyRole(GOVERNOR_ROLE) {
        Provider storage p = _registered(provider);
        if (p.status != ProviderStatus.Suspended) revert InvalidStatus(p.status);

        p.status = ProviderStatus.Provisional;
        p.updatedAt = uint64(block.timestamp);

        emit ProviderReinstated(provider);
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IProviderRegistry
    /// @dev An unregistered account reads as an all-zero record (status None) instead of reverting.
    function getProvider(address provider) external view returns (Provider memory) {
        return _providers[provider];
    }

    /// @inheritdoc IProviderRegistry
    function isEligible(address provider, uint8 grade, uint8 region, uint8 dataClass) external view returns (bool) {
        Provider storage p = _providers[provider];
        ProviderStatus status = p.status;
        if (status != ProviderStatus.Qualified && status != ProviderStatus.Deranked) return false;
        if (grade > DGT.G4) return false;
        return p.grade <= grade && p.region == region && p.dataClass >= dataClass;
    }

    /// @inheritdoc IProviderRegistry
    function providerCount() external view returns (uint256) {
        return _providerList.length;
    }

    /// @inheritdoc IProviderRegistry
    function providerAt(uint256 index) external view returns (address) {
        uint256 count = _providerList.length;
        if (index >= count) revert ProviderIndexOutOfBounds(index, count);
        return _providerList[index];
    }

    /// @inheritdoc IProviderRegistry
    /// @dev The declared entityId only once confirmed by an attestor (see the contract notice); an
    ///      unconfirmed provider, like an unregistered account, is bytes32(uint256(uint160(account))).
    function entityOf(address account) external view returns (bytes32) {
        if (!_entityConfirmed[account]) return bytes32(uint256(uint160(account)));
        return _providers[account].entityId;
    }

    /// @notice Whether an attestor has confirmed the provider's entity (qualify or confirmEntity).
    function entityConfirmed(address provider) external view returns (bool) {
        return _entityConfirmed[provider];
    }

    // ── Internal ────────────────────────────────────────────────────────────────────────

    function _checkEntity(bytes32 entityId) private pure {
        if (entityId == bytes32(0)) revert EmptyEntity();
        if (uint256(entityId) >> 160 == 0) revert ReservedEntity(entityId);
    }

    function _registered(address provider) private view returns (Provider storage p) {
        p = _providers[provider];
        if (p.status == ProviderStatus.None) revert NotRegistered(provider);
    }
}
