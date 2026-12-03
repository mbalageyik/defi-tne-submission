// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Subset of Avalanche Interchain Messaging (ICM / Teleporter v1) used by Exchange of AI.
///         Production: the TeleporterMessenger deployed on C-Chain and on the T&E L1, with an AWM relayer.
///         Local/test: MockTeleporterMessenger + scripted relayer.
struct TeleporterFeeInfo {
    address feeTokenAddress;
    uint256 amount;
}

struct TeleporterMessageInput {
    bytes32 destinationBlockchainID;
    address destinationAddress;
    TeleporterFeeInfo feeInfo;
    uint256 requiredGasLimit;
    address[] allowedRelayerAddresses;
    bytes message;
}

interface ITeleporterMessenger {
    function sendCrossChainMessage(TeleporterMessageInput calldata messageInput) external returns (bytes32 messageID);
}

interface ITeleporterReceiver {
    /// @notice Called by the TeleporterMessenger on the destination chain.
    function receiveTeleporterMessage(bytes32 sourceBlockchainID, address originSenderAddress, bytes calldata message)
        external;
}
