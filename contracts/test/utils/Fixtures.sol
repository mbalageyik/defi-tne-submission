// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./Test.sol";
import {MockUSDC} from "../../contracts/mocks/MockUSDC.sol";
import {ProviderRegistry} from "../../contracts/registry/ProviderRegistry.sol";
import {CapacityToken} from "../../contracts/exchange/CapacityToken.sol";
import {DeliveryOracle} from "../../contracts/oracle/DeliveryOracle.sol";
import {AssuranceVault} from "../../contracts/vault/AssuranceVault.sol";
import {ICapacityToken, Series} from "../../contracts/interfaces/ICapacityToken.sol";
import {DeliveryReport} from "../../contracts/interfaces/IDeliveryOracle.sol";
import {ProviderKind, VerificationTrack} from "../../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../../contracts/libraries/DGT.sol";
import {Roles} from "../../contracts/libraries/Roles.sol";

/// @title Fixtures — shared deployment of the core contracts for Solidity tests.
/// @notice `setUp()` runs, in order: {_setUpAccounts} → {_setUpClock} → {_deployCore} → {_wireRoles}
///         → {_labelContracts}. Every step is `internal virtual`, so a suite can extend one step
///         (call `super._deployCore()` and deploy the index / exchange / desk after it) or replace it.
///
///         Core wiring after `setUp()`:
///         - `admin` holds DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE on every core contract (constructors),
///           LISTER_ROLE on `token`, and MINTER_ROLE / DEFAULT_ADMIN_ROLE on `usdc` (it deploys it).
///         - `attestor1` holds ATTESTOR_ROLE on `registry` and is the only oracle attestor (threshold 1).
///         - Nobody holds MINTER_ROLE on `token` or LEVY_ROLE / COVER_ROLE on `vault`: those belong to
///           CapacityExchange and are granted by the suite that deploys it.
abstract contract Fixtures is Test {
    // ── Constants ───────────────────────────────────────────────────────────────────────

    /// @notice 2026-12-03T00:00:00Z (hour-aligned). The fixture clock starts here.
    uint64 internal constant T0 = 1_796_256_000;
    /// @notice $1 in settlement-token base units (6 decimals).
    uint256 internal constant USD = 1e6;
    /// @notice Metadata base URI given to CapacityToken.
    string internal constant BASE_URI = "tne://series/";
    /// @notice Metadata URI used for fixture providers.
    string internal constant PROVIDER_METADATA_URI = "ipfs://tne-test-provider";

    // ── Accounts ────────────────────────────────────────────────────────────────────────

    /// @notice Deploys and administers the core contracts (the "Ops" account of the seed).
    address public admin;
    /// @notice Attestor key #1: oracle attestor and registry ATTESTOR_ROLE holder.
    address public attestor1;
    /// @notice Private key of `attestor1` (Foundry-style `makeAddrAndKey("attestor1")`).
    uint256 internal attestor1Key;
    /// @notice Keys that sign delivery reports in {_signReport}; their addresses are the oracle's
    ///         initial attestors. Push more in an overridden {_setUpAccounts} for M-of-N suites.
    uint256[] internal attestorKeys;

    // ── Core contracts ──────────────────────────────────────────────────────────────────

    /// @notice Settlement token (tUSDC, 6 decimals).
    MockUSDC public usdc;
    /// @notice Provider registry.
    ProviderRegistry public registry;
    /// @notice ERC-1155 DGT capacity token.
    CapacityToken public token;
    /// @notice Delivery oracle (attestor committee).
    DeliveryOracle public oracle;
    /// @notice Delivery Assurance Fund (ERC-4626).
    AssuranceVault public vault;

    // ── Setup pipeline ──────────────────────────────────────────────────────────────────

    function setUp() public virtual {
        _setUpAccounts();
        _setUpClock();
        _deployCore();
        _wireRoles();
        _labelContracts();
    }

    /// @notice Creates the named accounts and attestor keys.
    function _setUpAccounts() internal virtual {
        admin = makeAddr("admin");
        (attestor1, attestor1Key) = makeAddrAndKey("attestor1");
        attestorKeys.push(attestor1Key);
    }

    /// @notice Moves the clock to {T0} so series can be listed in a realistic future.
    function _setUpClock() internal virtual {
        vm.warp(T0);
    }

    /// @notice Deploys the core contracts in dependency order.
    function _deployCore() internal virtual {
        _deployUsdc();
        _deployRegistry();
        _deployToken();
        _deployOracle();
        _deployVault();
    }

    function _deployUsdc() internal virtual {
        vm.prank(admin);
        usdc = new MockUSDC();
    }

    function _deployRegistry() internal virtual {
        registry = new ProviderRegistry(admin);
    }

    function _deployToken() internal virtual {
        token = new CapacityToken(admin, BASE_URI);
    }

    /// @notice Oracle over `token` with the addresses of {attestorKeys} and {_oracleThreshold}.
    function _deployOracle() internal virtual {
        address[] memory list = new address[](attestorKeys.length);
        for (uint256 i = 0; i < list.length; ++i) {
            list[i] = vm.addr(attestorKeys[i]);
        }
        oracle = new DeliveryOracle(admin, ICapacityToken(address(token)), list, _oracleThreshold());
    }

    function _deployVault() internal virtual {
        vault = new AssuranceVault(admin, usdc);
    }

    /// @notice Signatures the oracle requires (default 1).
    function _oracleThreshold() internal view virtual returns (uint8) {
        return 1;
    }

    /// @notice Grants the operational roles of the core contracts from `admin`.
    function _wireRoles() internal virtual {
        vm.startPrank(admin);
        token.grantRole(Roles.LISTER_ROLE, admin);
        registry.grantRole(Roles.ATTESTOR_ROLE, attestor1);
        vm.stopPrank();
    }

    function _labelContracts() internal virtual {
        vm.label(address(usdc), "MockUSDC");
        vm.label(address(registry), "ProviderRegistry");
        vm.label(address(token), "CapacityToken");
        vm.label(address(oracle), "DeliveryOracle");
        vm.label(address(vault), "AssuranceVault");
    }

    // ── Providers ───────────────────────────────────────────────────────────────────────

    /// @notice Registers `provider` (own entity, Attested track) and qualifies it at `grade` / `dataClass`.
    function _registerAndQualify(address provider, ProviderKind kind, uint8 grade, uint8 region, uint8 dataClass)
        internal
        virtual
    {
        _registerAndQualifyWithEntity(provider, _defaultEntityId(provider), kind, grade, region, dataClass);
    }

    /// @notice As {_registerAndQualify} with an explicit entity id (several wallets of one operator share
    ///         an entity; the index treats prints between them as related).
    function _registerAndQualifyWithEntity(
        address provider,
        bytes32 entityId,
        ProviderKind kind,
        uint8 grade,
        uint8 region,
        uint8 dataClass
    ) internal virtual {
        bytes32 digest = _defaultModelDigest(provider);
        vm.prank(provider);
        registry.register(kind, region, entityId, digest, PROVIDER_METADATA_URI);
        vm.prank(attestor1);
        registry.qualify(provider, grade, dataClass, VerificationTrack.Attested, digest, bytes32(0));
    }

    /// @notice Deterministic entity id of a fixture provider.
    function _defaultEntityId(address provider) internal pure virtual returns (bytes32) {
        return keccak256(abi.encode("tne.test.entity", provider));
    }

    /// @notice Deterministic weights digest of a fixture provider.
    function _defaultModelDigest(address provider) internal pure virtual returns (bytes32) {
        return keccak256(abi.encode("tne.test.model", provider));
    }

    // ── Series and time ─────────────────────────────────────────────────────────────────

    /// @notice Lists a series as `admin`; `end` follows from the window (H 1 h, D 1 d, W 7 d, M 30 d, Q 91 d).
    function _createSeries(uint8 grade, uint8 region, uint8 dataClass, uint8 window, uint64 start)
        internal
        virtual
        returns (uint256)
    {
        vm.prank(admin);
        return token.createSeries(grade, region, dataClass, window, start, _windowEnd(window, start));
    }

    /// @notice Canonical end of a window starting at `start`. Unknown windows get start + 1 h so the
    ///         token rejects them with DGT.InvalidWindow.
    function _windowEnd(uint8 window, uint64 start) internal pure virtual returns (uint64) {
        if (window == DGT.W_D) return start + 1 days;
        if (window == DGT.W_W) return start + 7 days;
        if (window == DGT.W_M) return start + 30 days;
        if (window == DGT.W_Q) return start + 91 days;
        return start + 1 hours;
    }

    /// @notice Start of the next full hour strictly after the current block time.
    function _nextHour() internal view returns (uint64) {
        return uint64((block.timestamp / 1 hours + 1) * 1 hours);
    }

    /// @notice Warps to the series' delivery start.
    function _warpToStart(uint256 seriesId) internal {
        vm.warp(token.getSeries(seriesId).start);
    }

    /// @notice Warps to the series' delivery end (reports become submittable).
    function _warpToEnd(uint256 seriesId) internal {
        vm.warp(token.getSeries(seriesId).end);
    }

    // ── Money ───────────────────────────────────────────────────────────────────────────

    /// @notice Mints `amount` tUSDC (base units) to `who`.
    function _fund(address who, uint256 amount) internal virtual {
        vm.prank(admin);
        usdc.mint(who, amount);
    }

    // ── Delivery reports ────────────────────────────────────────────────────────────────

    /// @notice A report with a deterministic evidence hash and no served-dTok figure.
    function _buildReport(uint256 seriesId, address seller, uint16 deliveredBps, uint64 spotPrice)
        internal
        pure
        returns (DeliveryReport memory r)
    {
        r = DeliveryReport({
            seriesId: seriesId,
            seller: seller,
            deliveredBps: deliveredBps,
            spotPrice: spotPrice,
            servedDTok: 0,
            evidenceHash: keccak256(abi.encode("tne.test.evidence", seriesId, seller))
        });
    }

    /// @notice Signs `r` with every key in {attestorKeys}, ordered by ascending signer address.
    /// @dev Makes an external call (`oracle.reportDigest`): build signatures BEFORE `vm.expectRevert`,
    ///      `vm.expectEmit` or `vm.prank`, or that cheatcode applies to the digest call instead.
    function _signReport(DeliveryReport memory r) internal view virtual returns (bytes[] memory) {
        return _signReportWith(r, attestorKeys);
    }

    /// @notice Signs `r` with `keys`, ordered by ascending signer address (the order the oracle requires).
    /// @dev Same caveat as {_signReport}: it calls the oracle, so sign before arming cheatcodes.
    function _signReportWith(DeliveryReport memory r, uint256[] memory keys) internal view returns (bytes[] memory sigs) {
        uint256[] memory sorted = _sortKeysBySigner(keys);
        bytes32 digest = oracle.reportDigest(r);
        sigs = new bytes[](sorted.length);
        for (uint256 i = 0; i < sorted.length; ++i) {
            sigs[i] = signDigest(sorted[i], digest);
        }
    }

    /// @notice Signs and submits `r` (the window must have ended). Do not arm `vm.expectRevert` before
    ///      it: sign with {_signReport} and call `oracle.submitReport` directly to test failures.
    function _submitReport(DeliveryReport memory r) internal virtual {
        oracle.submitReport(r, _signReport(r));
    }

    /// @notice Copy of `keys` sorted by ascending `vm.addr(key)`.
    function _sortKeysBySigner(uint256[] memory keys) internal pure returns (uint256[] memory sorted) {
        sorted = new uint256[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) {
            sorted[i] = keys[i];
        }
        for (uint256 i = 1; i < sorted.length; ++i) {
            uint256 key = sorted[i];
            address signer = vm.addr(key);
            uint256 j = i;
            while (j > 0 && vm.addr(sorted[j - 1]) > signer) {
                sorted[j] = sorted[j - 1];
                --j;
            }
            sorted[j] = key;
        }
    }

    /// @notice Series struct shortcut.
    function _series(uint256 seriesId) internal view returns (Series memory) {
        return token.getSeries(seriesId);
    }
}
