// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AggregatorV3Interface} from "../interfaces/external/AggregatorV3Interface.sol";
import {IIndexSource, IndexPoint} from "../interfaces/IComputePriceIndex.sol";

/// @title IndexFeed — one index key exposed through Chainlink's AggregatorV3Interface.
/// @notice Reads an {IIndexSource}: ComputePriceIndex on the execution chain, or IndexMirror on C-Chain (fed
///         over ICM). A protocol that consumes Chainlink feeds reads the compute price unchanged.
///         Round mapping: roundId = index period; answer = the point's published value (6 decimals: settlement
///         units per 1,000,000 dTok for DGT keys, per 1.000000 of face value for SLICE keys); startedAt =
///         updatedAt = the point's publishedAt (the release time for a released outlier hold);
///         answeredInRound = roundId. The value of a carried or held point is the last official value, so
///         the answer is always the official reference; read the source's flags for the disclosure.
///         Both getters revert NoData() when the point's value is 0: nothing published for that round, or no
///         official value existed yet when it was published.
/// @dev Stateless apart from its immutable configuration; no owner, nothing to pause.
contract IndexFeed is AggregatorV3Interface {
    /// @notice Answer decimals (prices are settlement-token base units, 6 decimals).
    uint8 public constant DECIMALS = 6;
    /// @notice Version of this adapter.
    uint256 public constant VERSION = 1;

    /// @notice Where points are read from.
    IIndexSource public immutable source;
    /// @notice Index key served by this feed, e.g. DGT.indexKey(G2, EUW, D2).
    bytes32 public immutable key;

    string private _description;

    /// @notice No published non-zero value for the requested round.
    error NoData();
    error ZeroAddress();

    constructor(IIndexSource source_, bytes32 key_, string memory description_) {
        if (address(source_) == address(0)) revert ZeroAddress();
        source = source_;
        key = key_;
        _description = description_;
    }

    /// @inheritdoc AggregatorV3Interface
    function decimals() external pure returns (uint8) {
        return DECIMALS;
    }

    /// @inheritdoc AggregatorV3Interface
    function description() external view returns (string memory) {
        return _description;
    }

    /// @inheritdoc AggregatorV3Interface
    function version() external pure returns (uint256) {
        return VERSION;
    }

    /// @inheritdoc AggregatorV3Interface
    /// @dev `_roundId` is an index period. Reverts NoData for a period beyond uint64, an unpublished period,
    ///      a zero value, or a source answering with a point of another period.
    function getRoundData(uint80 _roundId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        if (_roundId > type(uint64).max) revert NoData();
        IndexPoint memory p = source.pointAt(key, uint64(_roundId));
        if (p.period != _roundId) revert NoData();
        return _round(p);
    }

    /// @inheritdoc AggregatorV3Interface
    /// @dev The source's newest published point. Reverts NoData when its value is 0.
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return _round(source.latest(key));
    }

    function _round(IndexPoint memory p)
        private
        pure
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        if (p.value == 0) revert NoData();
        roundId = p.period;
        answer = int256(uint256(p.value));
        startedAt = p.publishedAt;
        updatedAt = p.publishedAt;
        answeredInRound = p.period;
    }
}
