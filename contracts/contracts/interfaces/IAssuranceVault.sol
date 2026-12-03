// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IAssuranceVault — the Delivery Assurance Fund as an ERC-4626 vault over the settlement token.
/// @dev Inflows: the 40 bps levy on both sides of every DGT trade (pulled with transferFrom) and LP deposits.
///      Outflows: cover for imbalance payments a seller's collateral cannot meet, capped per claim at
///      min(capAbsolute, capBps × totalAssets / 1e4) (defaults $250,000 and 1,500 bps). Levies raise the
///      share price; cover lowers it. LPs take first-loss-after-collateral risk in exchange for the levy.
interface IAssuranceVault {
    event LevyReceived(address indexed from, uint256 amount, bytes32 indexed source);
    event Covered(bytes32 indexed claimId, address indexed to, uint256 requested, uint256 paid);
    event CapsUpdated(uint256 capAbsolute, uint16 capBps);

    error InvalidCaps();

    /// @notice LEVY_ROLE. Pulls `amount` from the caller and books it as levy income.
    function depositLevy(uint256 amount, bytes32 source) external;

    /// @notice COVER_ROLE. Pays min(requested, coverCap(), idle assets) to `to`; returns the amount paid.
    function cover(bytes32 claimId, address to, uint256 requested) external returns (uint256 paid);

    /// @notice min(capAbsolute, capBps × totalAssets() / 1e4).
    function coverCap() external view returns (uint256);

    /// @notice GOVERNOR_ROLE. capBps ≤ 5,000.
    function setCaps(uint256 capAbsolute, uint16 capBps) external;

    function totalLevies() external view returns (uint256);

    function totalCovered() external view returns (uint256);
}
