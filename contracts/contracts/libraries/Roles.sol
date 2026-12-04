// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Roles — AccessControl role identifiers shared by every Exchange of AI contract.
/// @dev DEFAULT_ADMIN_ROLE (0x00) is held by the deployer at deploy time and is meant to be
///      handed to a multisig / timelock before mainnet. Every role below is granted by it, so until then
///      that one key is trusted with everything the roles can do (security review finding 20, accepted for
///      the testnet): it can grant itself COVER_ROLE and draw up to the cover cap per fresh claim id from the
///      Assurance Fund, RECORDER_ROLE and record prints (and, as GOVERNOR, release holds), MINTER_ROLE and
///      mint units (redemption pays only up to a series' primary lots), and, as GOVERNOR of the
///      DeliveryOracle, change the attestor set and threshold. Hard caps that bound it anyway: fees, levy,
///      collateral rates, adder alpha and floor, minimum collateral, report grace (CapacityExchange),
///      capBps and capAbsolute (AssuranceVault), listing bond, execution window and stolen-inventory floor
///      (CommitmentDesk), exit cooldown and window (AssuranceVault).
library Roles {
    /// @notice Sets rulebook parameters (fees, collateral, grace periods). Bounded by hard caps in each contract.
    bytes32 internal constant GOVERNOR_ROLE = keccak256("GOVERNOR_ROLE");
    /// @notice Can pause new risk-taking (orders, matches). Never blocks withdrawals, refunds, settlement or redemption.
    bytes32 internal constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Exchange-run verification: qualifies, deranks and suspends providers; attests commitment slices.
    bytes32 internal constant ATTESTOR_ROLE = keccak256("ATTESTOR_ROLE");
    /// @notice KYB vendor / compliance desk: clears sellers of commitment slices.
    bytes32 internal constant KYB_ROLE = keccak256("KYB_ROLE");
    /// @notice Desk operations: consent precheck, consent request, rejections.
    bytes32 internal constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    /// @notice Lists new DGT series (CapacityToken.createSeries).
    bytes32 internal constant LISTER_ROLE = keccak256("LISTER_ROLE");
    /// @notice Mints / burns DGT capacity tokens (held by CapacityExchange only).
    bytes32 internal constant MINTER_ROLE = keccak256("MINTER_ROLE");
    /// @notice Records prints into the ComputePriceIndex (CapacityExchange and CommitmentDesk).
    bytes32 internal constant RECORDER_ROLE = keccak256("RECORDER_ROLE");
    /// @notice Pays the Delivery Assurance levy into the AssuranceVault (CapacityExchange).
    bytes32 internal constant LEVY_ROLE = keccak256("LEVY_ROLE");
    /// @notice Draws cover from the AssuranceVault for uncollateralised imbalance (CapacityExchange).
    bytes32 internal constant COVER_ROLE = keccak256("COVER_ROLE");
    /// @notice Relays ICM messages on the local mock messenger (dev / test only).
    bytes32 internal constant RELAYER_ROLE = keccak256("RELAYER_ROLE");
}
