// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title MockUSDC — "Test USDC" (tUSDC), the settlement token on local and test networks.
/// @notice 6 decimals like USDC. Anyone can draw up to 10,000 tUSDC per call from the public faucet;
///         holders of MINTER_ROLE (the deployer) can mint any amount for seeding. Supports EIP-2612 permit.
/// @dev Test networks only. Never deploy as a settlement token on a production network.
contract MockUSDC is ERC20, ERC20Permit, AccessControl {
    /// @notice Role allowed to call {mint}. Granted to the deployer.
    bytes32 public constant MINTER_ROLE = Roles.MINTER_ROLE;

    /// @notice Largest amount one {faucet} call can mint (10,000 tUSDC).
    uint256 public constant FAUCET_LIMIT = 10_000e6;

    /// @notice A faucet request of zero or above {FAUCET_LIMIT}.
    error InvalidFaucetAmount(uint256 requested, uint256 limit);

    constructor() ERC20("Test USDC", "tUSDC") ERC20Permit("Test USDC") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(MINTER_ROLE, msg.sender);
    }

    /// @notice 6 decimals, like USDC: $1 = 1_000_000.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mints `amount` (1 .. 10,000e6) to the caller. No cooldown: test funds only.
    function faucet(uint256 amount) external {
        if (amount == 0 || amount > FAUCET_LIMIT) revert InvalidFaucetAmount(amount, FAUCET_LIMIT);
        _mint(msg.sender, amount);
    }

    /// @notice MINTER_ROLE. Mints `amount` to `to` (seeding, demo accounts).
    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }
}
