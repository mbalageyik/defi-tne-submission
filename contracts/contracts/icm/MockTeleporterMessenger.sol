// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {
    ITeleporterMessenger,
    ITeleporterReceiver,
    TeleporterMessageInput
} from "../interfaces/external/ITeleporterMessenger.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title MockTeleporterMessenger — local stand-in for the ICM TeleporterMessenger (development and tests only).
/// @notice One instance per local chain. `sendCrossChainMessage` stores the message and emits MessageSent; a
///         relayer holding RELAYER_ROLE (the keeper in `multichain-local` mode, or a test) reads it on the source
///         chain and calls `deliver` on the destination chain's instance, which calls the receiver exactly as the
///         TeleporterMessenger does: `receiveTeleporterMessage(sourceBlockchainID, originSender, message)` with
///         this contract as msg.sender.
///
///         Differences from Teleporter, deliberate for a local mock: delivery is authorised by RELAYER_ROLE
///         instead of a Warp signature (the relayer is trusted to pass the source chain, sender and payload it
///         read); relayer fees are not supported (a non-zero fee reverts, so no fee can be stranded here); a
///         receiver that reverts makes `deliver` revert and leaves the message undelivered, so the relayer
///         simply delivers it again later (Teleporter would store it for retryMessageExecution);
///         `allowedRelayerAddresses` and `requiredGasLimit` are stored for the relayer to honour, not enforced.
/// @dev messageID = keccak256(abi.encode(blockchainID, nonce)), nonces counting from 1. The deployer holds
///      DEFAULT_ADMIN_ROLE and RELAYER_ROLE. Never deploy on a public network.
contract MockTeleporterMessenger is ITeleporterMessenger, AccessControl {
    /// @notice Delivers messages (the local relayer).
    bytes32 public constant RELAYER_ROLE = Roles.RELAYER_ROLE;

    /// @notice A message sent from this chain, as stored for the relayer.
    struct SentMessage {
        uint256 nonce;
        bytes32 destinationBlockchainID;
        address destinationAddress;
        address originSender;
        uint256 requiredGasLimit;
        address[] allowedRelayerAddresses;
        bytes message;
    }

    /// @notice ICM blockchain ID of the chain this instance stands for.
    bytes32 public immutable blockchainID;
    /// @notice Messages sent so far (the nonce of the latest one).
    uint256 public messageNonce;

    mapping(bytes32 messageID => SentMessage) private _sent;
    mapping(bytes32 messageID => bool) private _delivered;

    event MessageSent(
        bytes32 indexed messageID,
        bytes32 indexed destinationBlockchainID,
        address indexed destinationAddress,
        address originSender,
        bytes message
    );
    event MessageDelivered(
        bytes32 indexed messageID,
        bytes32 indexed sourceBlockchainID,
        address indexed destination,
        address originSender,
        address relayer
    );

    error ZeroBlockchainID();
    error ZeroDestination();
    /// @notice Relayer fees are not supported by the mock.
    error FeeNotSupported(address feeTokenAddress, uint256 amount);
    error UnknownMessage(bytes32 messageID);

    constructor(bytes32 blockchainID_) {
        if (blockchainID_ == bytes32(0)) revert ZeroBlockchainID();
        blockchainID = blockchainID_;
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(RELAYER_ROLE, msg.sender);
    }

    /// @inheritdoc ITeleporterMessenger
    function sendCrossChainMessage(TeleporterMessageInput calldata messageInput) external returns (bytes32 messageID) {
        if (messageInput.destinationBlockchainID == bytes32(0)) revert ZeroBlockchainID();
        if (messageInput.destinationAddress == address(0)) revert ZeroDestination();
        if (messageInput.feeInfo.amount != 0) {
            revert FeeNotSupported(messageInput.feeInfo.feeTokenAddress, messageInput.feeInfo.amount);
        }
        uint256 nonce = ++messageNonce;
        messageID = calculateMessageID(nonce);

        SentMessage storage m = _sent[messageID];
        m.nonce = nonce;
        m.destinationBlockchainID = messageInput.destinationBlockchainID;
        m.destinationAddress = messageInput.destinationAddress;
        m.originSender = msg.sender;
        m.requiredGasLimit = messageInput.requiredGasLimit;
        m.allowedRelayerAddresses = messageInput.allowedRelayerAddresses;
        m.message = messageInput.message;

        emit MessageSent(
            messageID, messageInput.destinationBlockchainID, messageInput.destinationAddress, msg.sender, messageInput.message
        );
    }

    /// @notice RELAYER_ROLE. Delivers a message sent from `sourceBlockchainID` to `destination` on this chain.
    ///         Idempotent per messageID: a message already delivered is skipped without calling the receiver
    ///         again. Reverts with the receiver's error when the receiver reverts (nothing is recorded then).
    function deliver(
        bytes32 sourceBlockchainID,
        bytes32 messageID,
        address originSender,
        address destination,
        bytes calldata message
    ) external onlyRole(RELAYER_ROLE) {
        if (_delivered[messageID]) return;
        _delivered[messageID] = true;
        emit MessageDelivered(messageID, sourceBlockchainID, destination, originSender, msg.sender);
        ITeleporterReceiver(destination).receiveTeleporterMessage(sourceBlockchainID, originSender, message);
    }

    /// @notice ID of the message sent from this chain with `nonce`.
    function calculateMessageID(uint256 nonce) public view returns (bytes32) {
        return keccak256(abi.encode(blockchainID, nonce));
    }

    /// @notice A message sent from this chain; reverts UnknownMessage for an ID it never issued.
    function sentMessage(bytes32 messageID) external view returns (SentMessage memory) {
        SentMessage storage m = _sent[messageID];
        if (m.nonce == 0) revert UnknownMessage(messageID);
        return m;
    }

    /// @notice True once `messageID` has been delivered on this chain.
    function delivered(bytes32 messageID) external view returns (bool) {
        return _delivered[messageID];
    }
}
