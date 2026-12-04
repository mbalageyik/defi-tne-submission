// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {
    ITeleporterMessenger,
    TeleporterFeeInfo,
    TeleporterMessageInput
} from "../interfaces/external/ITeleporterMessenger.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title IcmMessages — payloads carried over Avalanche Interchain Messaging between the T&E L1 and C-Chain.
/// @notice Every payload starts with a one-word message kind (SPEC §4.7):
///         - INDEX_POINT (1): abi.encode(uint8(1), bytes32 key, IndexPoint point), IndexBroadcaster → IndexMirror
///         - TRANSFER    (2): abi.encode(uint8(2), address recipient, uint256 amount), between
///           SettlementTokenHome and SettlementTokenRemote
library IcmMessages {
    uint8 internal constant INDEX_POINT = 1;
    uint8 internal constant TRANSFER = 2;

    /// @notice The payload is shorter than one ABI word or its first word is not a uint8.
    error MalformedMessage();
    /// @notice The payload's kind is not the one this receiver accepts.
    error UnknownMessageKind(uint8 kind);

    /// @notice Kind of `message` (its first ABI word).
    function kindOf(bytes calldata message) internal pure returns (uint8) {
        if (message.length < 32) revert MalformedMessage();
        uint256 word = uint256(bytes32(message[:32]));
        if (word > type(uint8).max) revert MalformedMessage();
        return uint8(word);
    }

    /// @notice Encodes a TRANSFER payload.
    function encodeTransfer(address recipient, uint256 amount) internal pure returns (bytes memory) {
        return abi.encode(TRANSFER, recipient, amount);
    }

    /// @notice Decodes a TRANSFER payload; reverts UnknownMessageKind for any other kind.
    function decodeTransfer(bytes calldata message) internal pure returns (address recipient, uint256 amount) {
        uint8 kind = kindOf(message);
        if (kind != TRANSFER) revert UnknownMessageKind(kind);
        (, recipient, amount) = abi.decode(message, (uint8, address, uint256));
    }
}

/// @title IcmApp — shared plumbing of the Exchange of AI ICM contracts.
/// @notice Holds the TeleporterMessenger this contract trusts (immutable: nobody can point a deployed bridge or
///         mirror at another messenger), sends messages without relayer fees and to any relayer (the T&E
///         relayer, or Avalanche's AWM relayer configured to relay these contracts' messages), and gates
///         receivers to that messenger.
/// @dev The constructor grants DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin`.
abstract contract IcmApp is AccessControl {
    /// @notice Routing configuration (peer addresses where a contract has any) and labels.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;

    /// @notice TeleporterMessenger on this chain (MockTeleporterMessenger on local chains).
    ITeleporterMessenger public immutable messenger;

    error ZeroAddress();
    error ZeroBlockchainID();
    /// @notice receiveTeleporterMessage called by anything but {messenger}.
    error UnauthorizedMessenger(address caller);
    /// @notice A message from a chain or sender other than the configured peer.
    error UnauthorizedSource(bytes32 sourceBlockchainID, address originSender);

    constructor(address admin, address messenger_) {
        if (admin == address(0) || messenger_ == address(0)) revert ZeroAddress();
        messenger = ITeleporterMessenger(messenger_);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
    }

    modifier onlyMessenger() {
        if (msg.sender != address(messenger)) revert UnauthorizedMessenger(msg.sender);
        _;
    }

    /// @dev Sends `payload` to `destination` on `destinationBlockchainID` with no fee and no relayer restriction.
    function _sendMessage(bytes32 destinationBlockchainID, address destination, uint256 requiredGasLimit, bytes memory payload)
        internal
        returns (bytes32 messageID)
    {
        messageID = messenger.sendCrossChainMessage(
            TeleporterMessageInput({
                destinationBlockchainID: destinationBlockchainID,
                destinationAddress: destination,
                feeInfo: TeleporterFeeInfo({feeTokenAddress: address(0), amount: 0}),
                requiredGasLimit: requiredGasLimit,
                allowedRelayerAddresses: new address[](0),
                message: payload
            })
        );
    }
}
