// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {ERC1155Supply} from "@openzeppelin/contracts/token/ERC1155/extensions/ERC1155Supply.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ICapacityToken, Series} from "../interfaces/ICapacityToken.sol";
import {DGT} from "../libraries/DGT.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title CapacityToken — ERC-1155 claims on graded AI throughput (DGT lots), one id per series.
/// @notice A series is fixed by (grade, region, data class, window, start); at most one series exists
///         per such tuple, so a ticker DGT.<G>.<R>.<D>.<W>.<label> always resolves to a single id.
///         Units are minted only by the exchange in the same transaction as the buyer's payment, and
///         burned on redemption. Holders may transfer units freely (ERC-1155).
/// @dev The constructor grants DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin`. LISTER_ROLE (keeper /
///      ops) and MINTER_ROLE (CapacityExchange only) are granted afterwards. `mint` calls the
///      receiver's onERC1155Received hook, so mint and burn are `nonReentrant`; holder transfers stay
///      unguarded so receivers can forward units from inside their hooks.
contract CapacityToken is ICapacityToken, ERC1155, ERC1155Supply, AccessControl, ReentrancyGuard {
    using Strings for uint256;

    /// @notice Lists new series.
    bytes32 public constant LISTER_ROLE = Roles.LISTER_ROLE;
    /// @notice Mints and burns units (CapacityExchange).
    bytes32 public constant MINTER_ROLE = Roles.MINTER_ROLE;
    /// @notice Sets the metadata base URI.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;

    string private _baseTokenURI;
    uint256 private _seriesCount;
    mapping(uint256 seriesId => Series) private _series;
    mapping(bytes32 termsKey => uint256 seriesId) private _seriesIdByTerms;

    event BaseURIUpdated(string baseURI);

    error ZeroAddress();
    /// @notice A series with the same grade, region, data class, window and start already exists.
    error DuplicateSeries(uint256 seriesId);

    constructor(address admin, string memory baseURI_) ERC1155("") {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
        _baseTokenURI = baseURI_;
        emit BaseURIUpdated(baseURI_);
    }

    // ── Listing ─────────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityToken
    function createSeries(uint8 grade, uint8 region, uint8 dataClass, uint8 window, uint64 start, uint64 end)
        external
        onlyRole(LISTER_ROLE)
        returns (uint256 seriesId)
    {
        DGT.validateTerms(grade, region, dataClass, window);
        DGT.checkWindowLength(window, start, end);
        if (start <= block.timestamp) revert StartInPast(start);

        bytes32 termsKey = _termsKey(grade, region, dataClass, window, start);
        uint256 existing = _seriesIdByTerms[termsKey];
        if (existing != 0) revert DuplicateSeries(existing);

        seriesId = ++_seriesCount;
        bytes32 key = DGT.indexKey(grade, region, dataClass);
        _series[seriesId] = Series({
            grade: grade,
            region: region,
            dataClass: dataClass,
            window: window,
            start: start,
            end: end,
            lotDTPM: DGT.LOT_DTPM,
            minLots: DGT.minLots(window),
            tick: DGT.tick(grade),
            lotDTok: DGT.lotDTok(start, end),
            indexKey: key
        });
        _seriesIdByTerms[termsKey] = seriesId;

        emit SeriesCreated(seriesId, grade, region, dataClass, window, start, end, key);
    }

    // ── Supply (MINTER_ROLE) ────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityToken
    function mint(address to, uint256 seriesId, uint256 lots) external onlyRole(MINTER_ROLE) nonReentrant {
        _requireSeries(seriesId);
        _mint(to, seriesId, lots, "");
    }

    /// @inheritdoc ICapacityToken
    function burn(address from, uint256 seriesId, uint256 lots) external onlyRole(MINTER_ROLE) nonReentrant {
        _requireSeries(seriesId);
        _burn(from, seriesId, lots);
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    /// @notice GOVERNOR_ROLE. Metadata URI of id k becomes `baseURI_` + decimal(k).
    function setBaseURI(string calldata baseURI_) external onlyRole(GOVERNOR_ROLE) {
        _baseTokenURI = baseURI_;
        emit BaseURIUpdated(baseURI_);
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityToken
    function getSeries(uint256 seriesId) external view returns (Series memory) {
        _requireSeries(seriesId);
        return _series[seriesId];
    }

    /// @inheritdoc ICapacityToken
    function seriesCount() external view returns (uint256) {
        return _seriesCount;
    }

    /// @notice Id of the series with these terms, or 0 if none has been listed.
    function seriesIdOf(uint8 grade, uint8 region, uint8 dataClass, uint8 window, uint64 start)
        external
        view
        returns (uint256)
    {
        return _seriesIdByTerms[_termsKey(grade, region, dataClass, window, start)];
    }

    /// @notice True iff the series has been created (independent of its current supply).
    function exists(uint256 seriesId) public view override(ERC1155Supply, ICapacityToken) returns (bool) {
        return seriesId != 0 && seriesId <= _seriesCount;
    }

    /// @notice Units of `seriesId` in circulation.
    function totalSupply(uint256 seriesId) public view override(ERC1155Supply, ICapacityToken) returns (uint256) {
        return super.totalSupply(seriesId);
    }

    /// @notice Metadata base URI.
    function baseURI() external view returns (string memory) {
        return _baseTokenURI;
    }

    /// @notice baseURI + decimal id (ERC-1155 metadata).
    function uri(uint256 id) public view override returns (string memory) {
        return string.concat(_baseTokenURI, id.toString());
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC1155, AccessControl) returns (bool) {
        return interfaceId == type(ICapacityToken).interfaceId || super.supportsInterface(interfaceId);
    }

    // ── Internal ────────────────────────────────────────────────────────────────────────

    function _update(address from, address to, uint256[] memory ids, uint256[] memory values)
        internal
        override(ERC1155, ERC1155Supply)
    {
        super._update(from, to, ids, values);
    }

    function _requireSeries(uint256 seriesId) private view {
        if (!exists(seriesId)) revert UnknownSeries(seriesId);
    }

    function _termsKey(uint8 grade, uint8 region, uint8 dataClass, uint8 window, uint64 start)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(grade, region, dataClass, window, start));
    }
}
