// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice One DGT series = one ERC-1155 id. Ticker (built off-chain by @tne/sdk):
///         DGT.<G>.<R>.<D>.<W>.<label>  e.g. DGT.G2.EUW.D2.H.2026-12-04T10
struct Series {
    uint8 grade;
    uint8 region;
    uint8 dataClass;
    uint8 window;
    uint64 start; // delivery window start (unix seconds, inclusive)
    uint64 end; // delivery window end (exclusive)
    uint32 lotDTPM; // 10,000
    uint32 minLots; // per-order minimum
    uint64 tick; // price tick ($/M dTok, token base units)
    uint256 lotDTok; // dTok per lot over the window
    bytes32 indexKey; // DGT.indexKey(grade, region, dataClass)
}

/// @title ICapacityToken — ERC-1155 claims on graded AI throughput, one id per series.
/// @dev Holding 1 unit of id k = the right to draw 10,000 dTPM of grade G throughput in region R
///      under data class D for the whole window of series k, and to the series' refund/imbalance
///      pool at settlement. Minted only by CapacityExchange when a provider sells; burned on redemption.
interface ICapacityToken {
    event SeriesCreated(
        uint256 indexed seriesId,
        uint8 grade,
        uint8 region,
        uint8 dataClass,
        uint8 window,
        uint64 start,
        uint64 end,
        bytes32 indexed indexKey
    );

    error UnknownSeries(uint256 seriesId);
    error StartInPast(uint64 start);

    /// @notice LISTER_ROLE. Validates terms with DGT.validateTerms / checkWindowLength and requires
    ///         start > block.timestamp. Ids are sequential starting at 1.
    function createSeries(uint8 grade, uint8 region, uint8 dataClass, uint8 window, uint64 start, uint64 end)
        external
        returns (uint256 seriesId);

    function getSeries(uint256 seriesId) external view returns (Series memory);

    function seriesCount() external view returns (uint256);

    function exists(uint256 seriesId) external view returns (bool);

    /// @notice MINTER_ROLE.
    function mint(address to, uint256 seriesId, uint256 lots) external;

    /// @notice MINTER_ROLE. Burns from `from` without an approval check (the exchange burns
    ///         redeemed / escrowed units it is authorised to move).
    function burn(address from, uint256 seriesId, uint256 lots) external;

    function totalSupply(uint256 seriesId) external view returns (uint256);
}
