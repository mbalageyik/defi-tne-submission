// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice One seller's delivery outcome for one series, signed by the attestor committee.
/// @dev EIP-712 domain: name "TNE Delivery Oracle", version "1", chainId, verifyingContract = oracle.
///      Type string:
///      DeliveryReport(uint256 seriesId,address seller,uint16 deliveredBps,uint64 spotPrice,uint64 servedDTok,bytes32 evidenceHash)
struct DeliveryReport {
    uint256 seriesId;
    address seller;
    uint16 deliveredBps; // 10,000 × (1 − S / contracted dTok), S = max(S_traffic, S_avail)
    uint64 spotPrice; // P_spot used for imbalance pricing ($/M dTok)
    uint64 servedDTok; // dTok actually served to buyers (informational)
    bytes32 evidenceHash; // hash / merkle root of the off-chain evidence bundle (probe log, usage receipts)
}

/// @title IDeliveryOracle — M-of-N attestor committee for delivery outcomes.
interface IDeliveryOracle {
    event AttestorUpdated(address indexed attestor, bool active);
    event ThresholdUpdated(uint8 threshold);
    event ReportFinalized(
        uint256 indexed seriesId,
        address indexed seller,
        uint16 deliveredBps,
        uint64 spotPrice,
        uint64 servedDTok,
        bytes32 evidenceHash,
        uint8 signers
    );

    error WindowNotEnded(uint256 seriesId);
    error ReportExists(uint256 seriesId, address seller);
    error InvalidBps(uint16 deliveredBps);
    error NotEnoughSignatures(uint256 valid, uint256 threshold);
    error SignaturesNotSorted();
    error InvalidThreshold(uint8 threshold);

    /// @notice Anyone may submit. Requires block.timestamp ≥ series end, no existing report,
    ///         deliveredBps ≤ 10,000, and ≥ threshold valid signatures from distinct active attestors
    ///         (signatures ordered by strictly ascending signer address; ECDSA 65-byte r,s,v).
    function submitReport(DeliveryReport calldata report, bytes[] calldata signatures) external;

    function getReport(uint256 seriesId, address seller) external view returns (bool exists, DeliveryReport memory report);

    /// @notice EIP-712 digest attestors sign.
    function reportDigest(DeliveryReport calldata report) external view returns (bytes32);

    /// @notice GOVERNOR_ROLE.
    function setAttestor(address attestor, bool active) external;

    /// @notice GOVERNOR_ROLE. 1 ≤ threshold ≤ number of active attestors.
    function setThreshold(uint8 threshold) external;

    function isAttestor(address account) external view returns (bool);

    function threshold() external view returns (uint8);

    function attestors() external view returns (address[] memory);
}
