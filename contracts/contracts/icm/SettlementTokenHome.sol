// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ITeleporterReceiver} from "../interfaces/external/ITeleporterMessenger.sol";
import {IcmApp, IcmMessages} from "./IcmApp.sol";

/// @title SettlementTokenHome — C-Chain side of the settlement-token bridge: locks USDC, releases it on return.
/// @notice `send(recipient, amount)` locks `amount` of the token here and sends a TRANSFER message
///         (abi.encode(uint8(2), recipient, amount)) to SettlementTokenRemote on the T&E L1, which mints the same
///         amount of USDC.e to `recipient`. A TRANSFER message from the remote (after it burned USDC.e) releases
///         tokens to its recipient. Messages are accepted only from the messenger, from the remote chain and from
///         the remote contract.
///
///         Conservation: {locked} = tokens sent − tokens released. The remote mints only against messages from
///         here and burns before it sends, so remote supply + amounts in flight = locked, and remote supply ≤
///         locked at all times. A release can never exceed {locked}, whatever the remote does.
/// @dev Tokens credited are measured as the balance increase, so a token that takes a transfer fee cannot make the
///      remote mint more than arrived. GOVERNOR_ROLE sets the remote ({setRemote}) and can change it only while
///      nothing is locked, so no outstanding USDC.e can be cut off from its backing.
contract SettlementTokenHome is ITeleporterReceiver, IcmApp, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Gas the remote's receive is guaranteed (one mint).
    uint256 public constant REQUIRED_GAS_LIMIT = 200_000;

    /// @notice The token locked here (USDC on C-Chain, or tUSDC on test networks).
    IERC20 public immutable token;
    /// @notice ICM blockchain ID of the T&E L1.
    bytes32 public remoteBlockchainID;
    /// @notice SettlementTokenRemote on the T&E L1.
    address public remote;
    /// @notice Tokens held against the remote's supply and messages in flight (sent − released).
    uint256 public locked;

    event RemoteSet(bytes32 indexed remoteBlockchainID, address indexed remote);
    event TokensLocked(bytes32 indexed messageID, address indexed sender, address indexed recipient, uint256 amount);
    event TokensReleased(address indexed recipient, uint256 amount);

    error RemoteNotSet();
    /// @notice The remote cannot change while tokens are locked against it.
    error OutstandingLocked(uint256 locked);
    /// @notice A release larger than what is locked.
    error ExceedsLocked(uint256 amount, uint256 locked);
    error ZeroAmount();

    constructor(address admin, address messenger_, IERC20 token_) IcmApp(admin, messenger_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice GOVERNOR_ROLE. Sets the remote chain and contract; only while nothing is locked.
    function setRemote(bytes32 chainId, address remote_) external onlyRole(GOVERNOR_ROLE) {
        if (chainId == bytes32(0)) revert ZeroBlockchainID();
        if (remote_ == address(0)) revert ZeroAddress();
        if (locked != 0) revert OutstandingLocked(locked);
        remoteBlockchainID = chainId;
        remote = remote_;
        emit RemoteSet(chainId, remote_);
    }

    /// @notice Locks `amount` from the caller (approval needed) and sends it to `recipient` on the T&E L1.
    /// @return messageID The ICM message carrying the transfer.
    function send(address recipient, uint256 amount) external nonReentrant returns (bytes32 messageID) {
        address remote_ = remote;
        if (remote_ == address(0)) revert RemoteNotSet();
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 balanceBefore = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - balanceBefore;
        if (received == 0) revert ZeroAmount();
        locked += received;

        messageID =
            _sendMessage(remoteBlockchainID, remote_, REQUIRED_GAS_LIMIT, IcmMessages.encodeTransfer(recipient, received));
        emit TokensLocked(messageID, msg.sender, recipient, received);
    }

    /// @inheritdoc ITeleporterReceiver
    /// @dev Releases a TRANSFER from the remote. Reverts UnauthorizedMessenger, UnauthorizedSource (also while no
    ///      remote is set), MalformedMessage, UnknownMessageKind or ExceedsLocked.
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external
        onlyMessenger
        nonReentrant
    {
        address remote_ = remote;
        if (remote_ == address(0) || sourceBlockchainID != remoteBlockchainID || originSenderAddress != remote_) {
            revert UnauthorizedSource(sourceBlockchainID, originSenderAddress);
        }
        (address recipient, uint256 amount) = IcmMessages.decodeTransfer(message);
        uint256 locked_ = locked;
        if (amount > locked_) revert ExceedsLocked(amount, locked_);
        locked = locked_ - amount;
        token.safeTransfer(recipient, amount);
        emit TokensReleased(recipient, amount);
    }
}
