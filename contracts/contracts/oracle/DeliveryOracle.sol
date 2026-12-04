// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IDeliveryOracle, DeliveryReport} from "../interfaces/IDeliveryOracle.sol";
import {ICapacityToken} from "../interfaces/ICapacityToken.sol";
import {DGT} from "../libraries/DGT.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title DeliveryOracle — M-of-N attestor committee for per-seller delivery outcomes.
/// @notice After a series' delivery window ends, anyone can submit the committee-signed
///         {DeliveryReport} for one (series, seller). The first valid report is final; the exchange
///         reads it at settlement. Signatures are EIP-712 over domain ("TNE Delivery Oracle", "1").
/// @dev Signature rule: every signature is a 65-byte (r, s, v) ECDSA signature over {reportDigest};
///      recovered signers must be strictly ascending (which also rules out duplicates). Only signers
///      that are active attestors count toward the threshold; malformed signatures and signatures from
///      other keys count for nothing. The constructor grants DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to
///      `admin`.
contract DeliveryOracle is IDeliveryOracle, EIP712, AccessControl {
    /// @notice Changes the attestor set and threshold.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;

    /// @notice EIP-712 type hash of {DeliveryReport}.
    bytes32 public constant DELIVERY_REPORT_TYPEHASH = keccak256(
        "DeliveryReport(uint256 seriesId,address seller,uint16 deliveredBps,uint64 spotPrice,uint64 servedDTok,bytes32 evidenceHash)"
    );

    /// @notice Upper bound on the attestor set (threshold and signer counts are uint8).
    uint256 public constant MAX_ATTESTORS = type(uint8).max;

    /// @notice Source of series delivery windows.
    ICapacityToken public immutable token;

    uint8 private _threshold;
    address[] private _attestors;
    /// @dev 1-based position in `_attestors`; 0 = not an active attestor.
    mapping(address account => uint256) private _attestorPosition;

    mapping(uint256 seriesId => mapping(address seller => DeliveryReport)) private _reports;
    mapping(uint256 seriesId => mapping(address seller => bool)) private _reported;

    error ZeroAddress();
    error DuplicateAttestor(address attestor);
    error TooManyAttestors();

    constructor(address admin, ICapacityToken token_, address[] memory attestors_, uint8 threshold_)
        EIP712("TNE Delivery Oracle", "1")
    {
        if (admin == address(0) || address(token_) == address(0)) revert ZeroAddress();
        token = token_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
        for (uint256 i = 0; i < attestors_.length; ++i) {
            if (_attestorPosition[attestors_[i]] != 0) revert DuplicateAttestor(attestors_[i]);
            _addAttestor(attestors_[i]);
        }
        _setThreshold(threshold_);
    }

    // ── Reports ─────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IDeliveryOracle
    function submitReport(DeliveryReport calldata report, bytes[] calldata signatures) external {
        uint256 seriesId = report.seriesId;
        address seller = report.seller;
        if (block.timestamp < token.getSeries(seriesId).end) revert WindowNotEnded(seriesId);
        if (_reported[seriesId][seller]) revert ReportExists(seriesId, seller);
        if (report.deliveredBps > DGT.BPS) revert InvalidBps(report.deliveredBps);

        uint256 valid = _countValidSignatures(_reportDigest(report), signatures);
        if (valid < _threshold) revert NotEnoughSignatures(valid, _threshold);

        _reported[seriesId][seller] = true;
        _reports[seriesId][seller] = report;

        emit ReportFinalized(
            seriesId,
            seller,
            report.deliveredBps,
            report.spotPrice,
            report.servedDTok,
            report.evidenceHash,
            uint8(valid) // valid ≤ number of active attestors ≤ MAX_ATTESTORS
        );
    }

    /// @inheritdoc IDeliveryOracle
    function getReport(uint256 seriesId, address seller) external view returns (bool exists, DeliveryReport memory report) {
        exists = _reported[seriesId][seller];
        report = _reports[seriesId][seller];
    }

    /// @inheritdoc IDeliveryOracle
    function reportDigest(DeliveryReport calldata report) external view returns (bytes32) {
        return _reportDigest(report);
    }

    /// @notice EIP-712 domain separator for this chain and contract.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    /// @inheritdoc IDeliveryOracle
    /// @dev Idempotent: setting the current state is a no-op without an event. Deactivating an attestor
    ///      that would leave fewer active attestors than the threshold reverts with InvalidThreshold;
    ///      lower the threshold first.
    function setAttestor(address attestor, bool active) external onlyRole(GOVERNOR_ROLE) {
        bool current = _attestorPosition[attestor] != 0;
        if (current == active) return;
        if (active) {
            _addAttestor(attestor);
        } else {
            if (_attestors.length - 1 < _threshold) revert InvalidThreshold(_threshold);
            _removeAttestor(attestor);
        }
    }

    /// @inheritdoc IDeliveryOracle
    function setThreshold(uint8 threshold_) external onlyRole(GOVERNOR_ROLE) {
        _setThreshold(threshold_);
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IDeliveryOracle
    function isAttestor(address account) external view returns (bool) {
        return _attestorPosition[account] != 0;
    }

    /// @inheritdoc IDeliveryOracle
    function threshold() external view returns (uint8) {
        return _threshold;
    }

    /// @inheritdoc IDeliveryOracle
    /// @dev Active attestors, unordered.
    function attestors() external view returns (address[] memory) {
        return _attestors;
    }

    // ── Internal ────────────────────────────────────────────────────────────────────────

    function _reportDigest(DeliveryReport calldata r) private view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    DELIVERY_REPORT_TYPEHASH,
                    r.seriesId,
                    r.seller,
                    r.deliveredBps,
                    r.spotPrice,
                    r.servedDTok,
                    r.evidenceHash
                )
            )
        );
    }

    /// @dev Counts signatures from distinct active attestors. Reverts with SignaturesNotSorted when the
    ///      recovered signers of well-formed signatures are not strictly ascending.
    function _countValidSignatures(bytes32 digest, bytes[] calldata signatures) private view returns (uint256 valid) {
        address last;
        for (uint256 i = 0; i < signatures.length; ++i) {
            (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, signatures[i]);
            if (err != ECDSA.RecoverError.NoError) continue;
            if (signer <= last) revert SignaturesNotSorted();
            last = signer;
            if (_attestorPosition[signer] != 0) ++valid;
        }
    }

    function _addAttestor(address attestor) private {
        if (attestor == address(0)) revert ZeroAddress();
        if (_attestors.length >= MAX_ATTESTORS) revert TooManyAttestors();
        _attestors.push(attestor);
        _attestorPosition[attestor] = _attestors.length;
        emit AttestorUpdated(attestor, true);
    }

    function _removeAttestor(address attestor) private {
        uint256 index = _attestorPosition[attestor] - 1;
        uint256 lastIndex = _attestors.length - 1;
        if (index != lastIndex) {
            address moved = _attestors[lastIndex];
            _attestors[index] = moved;
            _attestorPosition[moved] = index + 1;
        }
        _attestors.pop();
        delete _attestorPosition[attestor];
        emit AttestorUpdated(attestor, false);
    }

    function _setThreshold(uint8 threshold_) private {
        if (threshold_ == 0 || threshold_ > _attestors.length) revert InvalidThreshold(threshold_);
        _threshold = threshold_;
        emit ThresholdUpdated(threshold_);
    }
}
