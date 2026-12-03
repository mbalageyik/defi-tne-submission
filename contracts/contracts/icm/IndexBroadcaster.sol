// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ITeleporterMessenger} from "../interfaces/external/ITeleporterMessenger.sol";
import {IIndexSource, IndexPoint} from "../interfaces/IComputePriceIndex.sol";
import {IcmApp, IcmMessages} from "./IcmApp.sol";

/// @title IndexBroadcaster — sends Compute Price Index points from the T&E L1 to the IndexMirror on C-Chain over ICM.
/// @notice Anyone may broadcast: `broadcast(key)` sends the index's newest published point of `key`,
///         `broadcastPeriod(key, period)` any published point (to backfill history, or to carry a released
///         outlier hold of an older period). The payload is abi.encode(uint8(1), key, point), sent to the mirror
///         with a required gas limit of 300,000 and no relayer fee.
///
///         Each version of a point (key, period, publishedAt) is sent at most once per destination, so a public
///         broadcast cannot be used to flood the relayer: a point is sent again only when it has changed (a
///         release rewrites publishedAt) or after the destination changes.
/// @dev The destination is set in the constructor, or later by GOVERNOR_ROLE when the mirror is deployed after
///      this contract (its constructor needs this contract's address). Broadcasting reverts DestinationNotSet
///      until both the destination chain and the mirror are set.
contract IndexBroadcaster is IcmApp {
    /// @notice Gas the mirror's receive is guaranteed on the destination (it stores one point).
    uint256 public constant REQUIRED_GAS_LIMIT = 300_000;

    /// @notice ComputePriceIndex (or any IIndexSource) whose points are broadcast.
    IIndexSource public immutable index;
    /// @notice ICM blockchain ID of C-Chain (or of the chain the mirror lives on).
    bytes32 public destinationBlockchainID;
    /// @notice IndexMirror on the destination chain.
    address public mirror;
    /// @notice Incremented each time the destination changes; points are de-duplicated per epoch.
    uint256 public destinationEpoch;

    mapping(uint256 epoch => mapping(bytes32 key => mapping(uint64 period => uint64 publishedAt))) private _sentAt;

    event DestinationUpdated(bytes32 indexed destinationBlockchainID, address indexed mirror, uint256 epoch);
    event PointBroadcast(
        bytes32 indexed key, uint64 indexed period, bytes32 indexed messageID, uint64 value, uint16 flags, uint64 publishedAt
    );

    /// @notice The index has no published point for (key, period); `period` is 0 when asking for the latest.
    error NothingPublished(bytes32 key, uint64 period);
    /// @notice This version of the point was already sent to the current destination.
    error AlreadyBroadcast(bytes32 key, uint64 period, uint64 publishedAt);
    error DestinationNotSet();

    /// @param destinationBlockchainID_ C-Chain's blockchain ID; may be 0 together with `mirror_` (set later).
    /// @param mirror_ IndexMirror address; may be address(0) until it is deployed (see {setDestination}).
    constructor(
        address admin,
        ITeleporterMessenger messenger_,
        IIndexSource index_,
        bytes32 destinationBlockchainID_,
        address mirror_
    ) IcmApp(admin, address(messenger_)) {
        if (address(index_) == address(0)) revert ZeroAddress();
        index = index_;
        if (destinationBlockchainID_ != bytes32(0) || mirror_ != address(0)) {
            _setDestination(destinationBlockchainID_, mirror_);
        }
    }

    /// @notice Sends the newest published point of `key` to the mirror.
    function broadcast(bytes32 key) external returns (bytes32 messageID) {
        IndexPoint memory p = index.latest(key);
        if (p.publishedAt == 0) revert NothingPublished(key, 0);
        return _broadcast(key, p);
    }

    /// @notice Sends the published point of `key` for `period` to the mirror.
    function broadcastPeriod(bytes32 key, uint64 period) external returns (bytes32 messageID) {
        IndexPoint memory p = index.pointAt(key, period);
        if (p.publishedAt == 0 || p.period != period) revert NothingPublished(key, period);
        return _broadcast(key, p);
    }

    /// @notice GOVERNOR_ROLE. Points broadcasts at `mirror_` on `destinationBlockchainID_` and opens a new epoch
    ///         (every point may be sent once more, e.g. to fill a newly deployed mirror).
    function setDestination(bytes32 destinationBlockchainID_, address mirror_) external onlyRole(GOVERNOR_ROLE) {
        _setDestination(destinationBlockchainID_, mirror_);
    }

    /// @notice publishedAt of the version of (key, period) last sent to the current destination; 0 if none.
    function lastBroadcast(bytes32 key, uint64 period) external view returns (uint64) {
        return _sentAt[destinationEpoch][key][period];
    }

    function _broadcast(bytes32 key, IndexPoint memory p) private returns (bytes32 messageID) {
        address mirror_ = mirror;
        if (mirror_ == address(0)) revert DestinationNotSet();
        mapping(uint64 => uint64) storage sent = _sentAt[destinationEpoch][key];
        if (sent[p.period] >= p.publishedAt) revert AlreadyBroadcast(key, p.period, p.publishedAt);
        sent[p.period] = p.publishedAt;
        messageID = _sendMessage(destinationBlockchainID, mirror_, REQUIRED_GAS_LIMIT, abi.encode(IcmMessages.INDEX_POINT, key, p));
        emit PointBroadcast(key, p.period, messageID, p.value, p.flags, p.publishedAt);
    }

    function _setDestination(bytes32 destinationBlockchainID_, address mirror_) private {
        if (destinationBlockchainID_ == bytes32(0)) revert ZeroBlockchainID();
        if (mirror_ == address(0)) revert ZeroAddress();
        destinationBlockchainID = destinationBlockchainID_;
        mirror = mirror_;
        uint256 epoch = ++destinationEpoch;
        emit DestinationUpdated(destinationBlockchainID_, mirror_, epoch);
    }
}
