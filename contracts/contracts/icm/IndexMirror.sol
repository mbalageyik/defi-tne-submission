// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ITeleporterReceiver} from "../interfaces/external/ITeleporterMessenger.sol";
import {IIndexSource, IndexPoint} from "../interfaces/IComputePriceIndex.sol";
import {IcmApp, IcmMessages} from "./IcmApp.sol";

/// @title IndexMirror — the Compute Price Index on C-Chain, fed over ICM by the IndexBroadcaster on the T&E L1.
/// @notice Serves {IIndexSource}, so an IndexFeed (Chainlink AggregatorV3Interface) can read it exactly as it reads
///         the ComputePriceIndex on the L1. Accepts messages only from its TeleporterMessenger, only from the
///         configured source chain and only from the configured broadcaster (all three fixed at deployment).
///
///         Points are stored per (key, period) as published on the L1:
///         - latest(key) is the point of the highest period received; it never moves back to an older period.
///         - A point for an older period (a late or backfilled message) is stored for pointAt and leaves latest
///           unchanged.
///         - A point replaces the stored point of its period only when its publishedAt is newer: that is how a
///           released outlier hold (which rewrites value, flags and publishedAt on the L1) arrives. A point
///           with the same or an older publishedAt (a replayed or out-of-order message) is ignored and emits
///           StalePointIgnored, without reverting, so the message channel never jams.
/// @dev GOVERNOR_ROLE can only set display labels; nothing can write a point except a message from the broadcaster.
contract IndexMirror is IIndexSource, ITeleporterReceiver, IcmApp {
    /// @notice Longest label accepted by {setLabel}, in bytes (as ComputePriceIndex).
    uint256 public constant MAX_LABEL_LENGTH = 64;

    /// @notice ICM blockchain ID of the T&E L1.
    bytes32 public immutable sourceBlockchainID;
    /// @notice IndexBroadcaster on the T&E L1.
    address public immutable broadcaster;

    /// @notice What the mirror holds for one key.
    struct KeyInfo {
        bool known; // at least one point received
        uint64 latestPeriod; // highest period received
        uint64 updatedAt; // block time of the last stored point
        uint32 points; // points stored (distinct periods)
    }

    bytes32[] private _keys;
    mapping(bytes32 key => KeyInfo) private _info;
    mapping(bytes32 key => mapping(uint64 period => IndexPoint)) private _points;
    mapping(bytes32 key => string) private _labels;

    event KeyAdded(bytes32 indexed key, uint64 firstPeriod);
    event PointMirrored(
        bytes32 indexed key,
        uint64 indexed period,
        uint64 value,
        uint64 vwap,
        uint32 n,
        uint32 pairs,
        uint16 flags,
        uint128 volume,
        uint64 publishedAt
    );
    event StalePointIgnored(bytes32 indexed key, uint64 indexed period, uint64 publishedAt, uint64 storedPublishedAt);
    event KeyLabelled(bytes32 indexed key, string label);

    /// @notice An empty label, or one longer than {MAX_LABEL_LENGTH} bytes.
    error InvalidLabel();

    constructor(address admin, address messenger_, bytes32 sourceBlockchainID_, address broadcaster_)
        IcmApp(admin, messenger_)
    {
        if (sourceBlockchainID_ == bytes32(0)) revert ZeroBlockchainID();
        if (broadcaster_ == address(0)) revert ZeroAddress();
        sourceBlockchainID = sourceBlockchainID_;
        broadcaster = broadcaster_;
    }

    /// @inheritdoc ITeleporterReceiver
    /// @dev Reverts UnauthorizedMessenger, UnauthorizedSource, MalformedMessage or UnknownMessageKind; ignores
    ///      stale points (see the contract notice).
    function receiveTeleporterMessage(bytes32 sourceBlockchainID_, address originSenderAddress, bytes calldata message)
        external
        onlyMessenger
    {
        if (sourceBlockchainID_ != sourceBlockchainID || originSenderAddress != broadcaster) {
            revert UnauthorizedSource(sourceBlockchainID_, originSenderAddress);
        }
        uint8 kind = IcmMessages.kindOf(message);
        if (kind != IcmMessages.INDEX_POINT) revert IcmMessages.UnknownMessageKind(kind);
        (, bytes32 key, IndexPoint memory p) = abi.decode(message, (uint8, bytes32, IndexPoint));

        uint64 storedAt = _points[key][p.period].publishedAt;
        if (p.publishedAt <= storedAt) {
            emit StalePointIgnored(key, p.period, p.publishedAt, storedAt);
            return;
        }

        KeyInfo storage info = _info[key];
        if (!info.known) {
            info.known = true;
            info.latestPeriod = p.period;
            _keys.push(key);
            emit KeyAdded(key, p.period);
        } else if (p.period > info.latestPeriod) {
            info.latestPeriod = p.period;
        }
        if (storedAt == 0) info.points += 1;
        info.updatedAt = uint64(block.timestamp);
        _points[key][p.period] = p;

        emit PointMirrored(key, p.period, p.value, p.vwap, p.n, p.pairs, p.flags, p.volume, p.publishedAt);
    }

    /// @notice GOVERNOR_ROLE. Display label of `key`, e.g. "DGT.G2.EUW.D2" (1–64 bytes).
    function setLabel(bytes32 key, string calldata label_) external onlyRole(GOVERNOR_ROLE) {
        uint256 length = bytes(label_).length;
        if (length == 0 || length > MAX_LABEL_LENGTH) revert InvalidLabel();
        _labels[key] = label_;
        emit KeyLabelled(key, label_);
    }

    /// @inheritdoc IIndexSource
    /// @dev The point of the highest period received; an all-zero point for a key never received.
    function latest(bytes32 key) external view returns (IndexPoint memory point) {
        KeyInfo storage info = _info[key];
        if (info.known) point = _points[key][info.latestPeriod];
    }

    /// @inheritdoc IIndexSource
    /// @dev An all-zero point when no point of that period has been received.
    function pointAt(bytes32 key, uint64 period) external view returns (IndexPoint memory) {
        return _points[key][period];
    }

    /// @notice What the mirror holds for `key` (all zero for a key never received).
    function keyInfo(bytes32 key) external view returns (KeyInfo memory) {
        return _info[key];
    }

    /// @notice Every key that has received a point, in order of first arrival.
    function keys() external view returns (bytes32[] memory) {
        return _keys;
    }

    /// @notice Display label of `key`; "" if never labelled.
    function label(bytes32 key) external view returns (string memory) {
        return _labels[key];
    }
}
