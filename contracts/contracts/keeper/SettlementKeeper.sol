// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AutomationCompatibleInterface} from "../interfaces/external/AutomationCompatibleInterface.sol";
import {ICapacityExchange, SeriesBook} from "../interfaces/ICapacityExchange.sol";
import {ICapacityToken} from "../interfaces/ICapacityToken.sol";
import {IDeliveryOracle} from "../interfaces/IDeliveryOracle.sol";

/// @dev The one CapacityExchange getter the keeper needs beyond ICapacityExchange.
interface IExchangeOracleSource {
    function oracle() external view returns (IDeliveryOracle);
}

/// @title SettlementKeeper — Chainlink Automation-compatible upkeep that settles the sellers of ended series.
/// @notice `checkUpkeep` (simulated off-chain) scans a range of series and lists every (series, seller)
///         that CapacityExchange.settleSeller would accept now: the window has ended, the seller is not yet
///         settled, and either the DeliveryOracle holds its report or the report grace period has passed.
///         `performUpkeep` settles each listed pair with try/catch, so one failing pair never blocks the
///         others, and emits UpkeepPerformed(settled, failed). Settlement is permissionless on the exchange,
///         so anyone (a Chainlink upkeep, the T&E keeper service, a buyer) may call performUpkeep; the keeper
///         holds no funds and no roles.
///
///         Encodings (SPEC §4):
///         - checkData   = abi.encode(uint256 fromSeriesId, uint256 toSeriesId, uint256 maxItems). The range is
///           inclusive; fromSeriesId 0 reads as 1, toSeriesId 0 or past the last series reads as the last
///           series, maxItems 0 reads as {DEFAULT_MAX_ITEMS}.
///         - performData = abi.encode(uint256[] seriesIds, address[] sellers), pairs by position.
/// @dev The oracle is read from the exchange once, at construction (CapacityExchange exposes it as an
///      immutable). Scanning cost grows with the range: keep ranges to recently ended series.
contract SettlementKeeper is AutomationCompatibleInterface {
    /// @notice Items listed per checkUpkeep when checkData asks for 0.
    uint256 public constant DEFAULT_MAX_ITEMS = 50;

    /// @notice The exchange whose sellers this keeper settles.
    ICapacityExchange public immutable exchange;
    /// @notice The capacity token listing the series.
    ICapacityToken public immutable token;
    /// @notice The exchange's delivery oracle.
    IDeliveryOracle public immutable oracle;

    /// @notice One performUpkeep: `settled` pairs settled, `failed` pairs whose settlement reverted.
    event UpkeepPerformed(uint256 settled, uint256 failed);
    /// @notice settleSeller reverted for this pair; `reason` is the revert data.
    event SettlementFailed(uint256 indexed seriesId, address indexed seller, bytes reason);

    error ZeroAddress();
    /// @notice performData pairs a different number of series ids and sellers.
    error LengthMismatch(uint256 seriesIds, uint256 sellers);

    constructor(ICapacityExchange exchange_, ICapacityToken token_) {
        if (address(exchange_) == address(0) || address(token_) == address(0)) revert ZeroAddress();
        exchange = exchange_;
        token = token_;
        oracle = IExchangeOracleSource(address(exchange_)).oracle();
    }

    /// @inheritdoc AutomationCompatibleInterface
    /// @dev View: never changes state, so it can also be read directly.
    function checkUpkeep(bytes calldata checkData)
        external
        view
        override
        returns (bool upkeepNeeded, bytes memory performData)
    {
        (uint256 fromSeriesId, uint256 toSeriesId, uint256 maxItems) = abi.decode(checkData, (uint256, uint256, uint256));
        (uint256[] memory seriesIds, address[] memory sellers) = settleable(fromSeriesId, toSeriesId, maxItems);
        upkeepNeeded = seriesIds.length != 0;
        performData = abi.encode(seriesIds, sellers);
    }

    /// @inheritdoc AutomationCompatibleInterface
    /// @dev Pairs already settled (e.g. by someone else since checkUpkeep) are skipped and counted in
    ///      neither total; every other pair is either settled or failed.
    function performUpkeep(bytes calldata performData) external override {
        (uint256[] memory seriesIds, address[] memory sellers) = abi.decode(performData, (uint256[], address[]));
        if (seriesIds.length != sellers.length) revert LengthMismatch(seriesIds.length, sellers.length);
        uint256 settled;
        uint256 failed;
        for (uint256 i = 0; i < seriesIds.length; ++i) {
            uint256 seriesId = seriesIds[i];
            address seller = sellers[i];
            if (exchange.positionOf(seriesId, seller).settled) continue;
            try exchange.settleSeller(seriesId, seller) {
                ++settled;
            } catch (bytes memory reason) {
                ++failed;
                emit SettlementFailed(seriesId, seller, reason);
            }
        }
        emit UpkeepPerformed(settled, failed);
    }

    /// @notice Pairs settleSeller would accept now, scanning series [fromSeriesId, toSeriesId] in id order
    ///         and each series' sellers in order of first fill, up to `maxItems` pairs (range and limit
    ///         defaults as for checkData).
    function settleable(uint256 fromSeriesId, uint256 toSeriesId, uint256 maxItems)
        public
        view
        returns (uint256[] memory seriesIds, address[] memory sellers)
    {
        uint256 last = token.seriesCount();
        if (fromSeriesId == 0) fromSeriesId = 1;
        if (toSeriesId == 0 || toSeriesId > last) toSeriesId = last;
        if (maxItems == 0) maxItems = DEFAULT_MAX_ITEMS;
        seriesIds = new uint256[](maxItems);
        sellers = new address[](maxItems);

        uint256 grace = exchange.params().reportGrace;
        uint256 found;
        for (uint256 id = fromSeriesId; id <= toSeriesId && found < maxItems; ++id) {
            SeriesBook memory book = exchange.seriesBook(id);
            if (book.settledSellers == book.sellerCount) continue; // no sellers, or all settled
            uint256 end = token.getSeries(id).end;
            if (block.timestamp < end) continue;
            bool graceOver = block.timestamp >= end + grace;
            address[] memory list = exchange.sellersOf(id);
            for (uint256 j = 0; j < list.length && found < maxItems; ++j) {
                if (!_due(id, list[j], graceOver)) continue;
                seriesIds[found] = id;
                sellers[found] = list[j];
                ++found;
            }
        }
        assembly ("memory-safe") {
            mstore(seriesIds, found)
            mstore(sellers, found)
        }
    }

    function _due(uint256 seriesId, address seller, bool graceOver) private view returns (bool) {
        if (exchange.positionOf(seriesId, seller).settled) return false;
        if (graceOver) return true;
        (bool reported,) = oracle.getReport(seriesId, seller);
        return reported;
    }
}
