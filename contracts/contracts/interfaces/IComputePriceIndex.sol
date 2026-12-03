// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Flags on a published point (IOSCO Principle 7 data-sufficiency disclosure).
library IndexFlags {
    uint16 internal constant SUFFICIENT = 1 << 0; // every sufficiency test passed; value = period VWAP
    uint16 internal constant LOW_N = 1 << 1; // fewer than 5 arm's-length transactions
    uint16 internal constant LOW_PAIRS = 1 << 2; // fewer than 3 distinct unrelated buyer–seller pairs
    uint16 internal constant PAIR_CONCENTRATION = 1 << 3; // one pair > 40% of volume
    uint16 internal constant CONTRIBUTOR_CONCENTRATION = 1 << 4; // one seller entity > 30% of volume
    uint16 internal constant BUYER_CONCENTRATION = 1 << 5; // one buyer entity > 20% of volume
    uint16 internal constant OUTLIER_HOLD = 1 << 6; // |VWAP − last official| > 30%: held for administrator review
    uint16 internal constant CARRIED = 1 << 7; // value carried forward from the last official point
    uint16 internal constant NO_TRADES = 1 << 8; // no prints in the period
    uint16 internal constant RELEASED = 1 << 9; // an outlier hold released by the administrator
}

struct IndexPoint {
    uint64 period; // period number = floor(timestamp / periodLength)
    uint64 value; // published value ($/M dTok for DGT keys; per 1.000000 of face for SLICE keys); 0 if none yet
    uint64 vwap; // raw period VWAP of arm's-length prints (may differ from value when held/carried)
    uint64 publishedAt;
    uint32 n; // arm's-length transactions in the period
    uint32 pairs; // distinct unrelated buyer–seller entity pairs
    uint16 flags; // IndexFlags bitmask
    uint128 volume; // dTok (DGT) or face value (SLICE)
}

/// @notice Minimal read surface shared by ComputePriceIndex (execution chain) and IndexMirror
///         (C-Chain, fed over ICM). IndexFeed adapts either one to Chainlink's AggregatorV3Interface.
interface IIndexSource {
    function latest(bytes32 key) external view returns (IndexPoint memory);

    function pointAt(bytes32 key, uint64 period) external view returns (IndexPoint memory);
}

/// @title IComputePriceIndex — the reference price of AI compute, built from on-chain prints.
/// @dev Sufficiency (all must hold for SUFFICIENT): n ≥ 5, pairs ≥ 3, max pair share ≤ 40%,
///      max seller-entity share ≤ 30%, max buyer-entity share ≤ 20%. Prints between related
///      entities (registry.entityOf(buyer) == entityOf(seller)) are excluded and emit PrintExcluded.
///      Aggregates are maintained incrementally per (key, period) so publish() is O(1).
///      Insufficient period ⇒ value = last official value (CARRIED | reason flags), or 0 if none.
///      Sufficient but |VWAP − last official| > 30% ⇒ OUTLIER_HOLD, value = last official, until
///      releaseHold(); also held when |VWAP − drift reference| > 50%, the drift reference being the value
///      published 24 periods earlier (or at the first official period / last release, if later). First
///      sufficient point has no outlier test.
interface IComputePriceIndex is IIndexSource {
    event PrintRecorded(
        bytes32 indexed key, uint64 indexed period, uint64 price, uint128 volume, address buyer, address seller, address recorder
    );
    event PrintExcluded(bytes32 indexed key, uint64 indexed period, uint64 price, address buyer, address seller, bytes32 reason);
    event PointPublished(
        bytes32 indexed key, uint64 indexed period, uint64 value, uint64 vwap, uint32 n, uint32 pairs, uint16 flags, uint128 volume
    );
    event HoldReleased(bytes32 indexed key, uint64 indexed period, uint64 value);
    event KeyLabelled(bytes32 indexed key, string label);

    error PeriodNotEnded(uint64 period);
    error AlreadyPublished(bytes32 key, uint64 period);
    error NotHeld(bytes32 key, uint64 period);
    error ZeroPrice();

    /// @notice RECORDER_ROLE. Records a transaction print at block.timestamp's period.
    function recordPrint(bytes32 key, uint64 price, uint128 volume, address buyer, address seller) external;

    /// @notice Permissionless once the period has ended. Publishes even with zero prints (NO_TRADES | CARRIED).
    function publish(bytes32 key, uint64 period) external returns (IndexPoint memory);

    /// @notice GOVERNOR_ROLE (index administrator). Makes a held VWAP the official value.
    function releaseHold(bytes32 key, uint64 period) external;

    /// @notice GOVERNOR_ROLE or RECORDER_ROLE. Human label, e.g. "DGT.G2.EUW.D2".
    function setLabel(bytes32 key, string calldata label) external;

    function label(bytes32 key) external view returns (string memory);

    /// @notice Aggregates of a period so far (published or not): n, pairs, volume, vwap and the
    ///         flags the period would get if published now.
    function periodStats(bytes32 key, uint64 period)
        external
        view
        returns (uint32 n, uint32 pairs, uint128 volume, uint64 vwap, uint16 provisionalFlags);

    function periodLength() external view returns (uint64);

    function currentPeriod() external view returns (uint64);

    /// @notice Every key that has ever received a print or a label.
    function keys() external view returns (bytes32[] memory);

    /// @notice Periods of `key` that have been published, ascending.
    function publishedPeriods(bytes32 key) external view returns (uint64[] memory);

    function lastPrint(bytes32 key) external view returns (uint64 price, uint64 timestamp);
}
