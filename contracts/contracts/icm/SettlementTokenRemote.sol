// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ITeleporterReceiver} from "../interfaces/external/ITeleporterMessenger.sol";
import {IcmApp, IcmMessages} from "./IcmApp.sol";

/// @title SettlementTokenRemote — USDC bridged from C-Chain to the T&E L1 over ICM ("USDC.e", 6 decimals).
/// @notice The settlement token of the exchange in `l1` mode. Minted only when a TRANSFER message from
///         SettlementTokenHome on C-Chain arrives (after the home contract locked the same amount); burned by
///         `send(recipient, amount)`, which asks the home contract to release that amount to `recipient` on C-Chain.
///         Messages are accepted only from the messenger, from the home chain and from the home contract, all
///         fixed at deployment.
/// @dev No role can mint, burn or move balances: DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE (granted to `admin`) only
///      administer roles. Total supply ≤ the amount locked by the home contract (see SettlementTokenHome).
contract SettlementTokenRemote is ERC20, ITeleporterReceiver, IcmApp, ReentrancyGuard {
    /// @notice Gas the home contract's receive is guaranteed (one token transfer).
    uint256 public constant REQUIRED_GAS_LIMIT = 200_000;

    /// @notice ICM blockchain ID of C-Chain.
    bytes32 public immutable homeBlockchainID;
    /// @notice SettlementTokenHome on C-Chain.
    address public immutable home;

    event TokensBridgedIn(address indexed recipient, uint256 amount);
    event TokensBurned(bytes32 indexed messageID, address indexed sender, address indexed recipient, uint256 amount);

    error ZeroAmount();

    constructor(address admin, address messenger_, bytes32 homeBlockchainID_, address home_)
        ERC20("USDC (bridged via ICM)", "USDC.e")
        IcmApp(admin, messenger_)
    {
        if (homeBlockchainID_ == bytes32(0)) revert ZeroBlockchainID();
        if (home_ == address(0)) revert ZeroAddress();
        homeBlockchainID = homeBlockchainID_;
        home = home_;
    }

    /// @notice 6 decimals, like USDC.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Burns `amount` of the caller's USDC.e and sends it to `recipient` on C-Chain.
    /// @return messageID The ICM message carrying the transfer.
    function send(address recipient, uint256 amount) external nonReentrant returns (bytes32 messageID) {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        _burn(msg.sender, amount);
        messageID = _sendMessage(homeBlockchainID, home, REQUIRED_GAS_LIMIT, IcmMessages.encodeTransfer(recipient, amount));
        emit TokensBurned(messageID, msg.sender, recipient, amount);
    }

    /// @inheritdoc ITeleporterReceiver
    /// @dev Mints a TRANSFER from the home contract. Reverts UnauthorizedMessenger, UnauthorizedSource,
    ///      MalformedMessage or UnknownMessageKind.
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external
        onlyMessenger
        nonReentrant
    {
        if (sourceBlockchainID != homeBlockchainID || originSenderAddress != home) {
            revert UnauthorizedSource(sourceBlockchainID, originSenderAddress);
        }
        (address recipient, uint256 amount) = IcmMessages.decodeTransfer(message);
        _mint(recipient, amount);
        emit TokensBridgedIn(recipient, amount);
    }
}
