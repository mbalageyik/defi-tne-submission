// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Chainlink Data Feeds consumer interface (verbatim surface of Chainlink's AggregatorV3Interface),
///         so any protocol that reads Chainlink feeds can read the compute price index unchanged.
interface AggregatorV3Interface {
    function decimals() external view returns (uint8);

    function description() external view returns (string memory);

    function version() external view returns (uint256);

    function getRoundData(uint80 _roundId)
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
