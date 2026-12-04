// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./Test.sol";
import {MockUSDC} from "../../contracts/mocks/MockUSDC.sol";
import {ProviderRegistry} from "../../contracts/registry/ProviderRegistry.sol";
import {CapacityToken} from "../../contracts/exchange/CapacityToken.sol";
import {DeliveryOracle} from "../../contracts/oracle/DeliveryOracle.sol";
import {AssuranceVault} from "../../contracts/vault/AssuranceVault.sol";
import {ComputePriceIndex} from "../../contracts/index/ComputePriceIndex.sol";
import {CommitmentDesk} from "../../contracts/desk/CommitmentDesk.sol";
import {CapacityExchange} from "../../contracts/exchange/CapacityExchange.sol";
import {SettlementKeeper} from "../../contracts/keeper/SettlementKeeper.sol";
import {ExchangeParams, Source} from "../../contracts/interfaces/ICapacityExchange.sol";
import {SaleMode} from "../../contracts/interfaces/ICommitmentDesk.sol";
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
///           CapacityExchange and are granted by the suite that deploys it ({ExchangeFixtures} below).
///         - `index` (ComputePriceIndex, {INDEX_PERIOD} periods) and `desk` (CommitmentDesk, fees to
///           `treasury`) are deployed by {_deployCore} through {_deployIndex} and {_deployDesk}. {_wireDesk}
///           (called by {_wireRoles}) grants the desk RECORDER_ROLE on the index; on the desk, `attestor1`
///           holds ATTESTOR_ROLE, `admin` holds KYB_ROLE, OPERATOR_ROLE and PAUSER_ROLE (the seed's Ops
///           account), and `consentAuthority` is the consent authority of {INSTRUMENT_PTU}.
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
    /// @notice Index period length (testnet / local rulebook value).
    uint64 internal constant INDEX_PERIOD = 1 hours;
    /// @notice Instrument family of fixture commitment slices (SDK `instrumentId("PTU.AZURE-OPENAI")`).
    bytes32 internal constant INSTRUMENT_PTU = keccak256("PTU.AZURE-OPENAI");
    /// @notice Public slice schedule URI used for fixture slices.
    string internal constant SLICE_TERMS_URI = "ipfs://tne-test-slice";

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
    /// @notice Receives protocol fees (desk fees at settlement).
    address public treasury;
    /// @notice Consent authority of {INSTRUMENT_PTU} on the desk (signs Consent and Execution).
    address public consentAuthority;
    /// @notice Private key of `consentAuthority`.
    uint256 internal consentAuthorityKey;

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
    /// @notice Compute Price Index over `registry` entities, {INDEX_PERIOD} periods.
    ComputePriceIndex public index;
    /// @notice Commitment Desk settling in `usdc`, printing to `index`, fees to `treasury`.
    CommitmentDesk public desk;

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
        treasury = makeAddr("treasury");
        (consentAuthority, consentAuthorityKey) = makeAddrAndKey("consentAuthority");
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
        _deployIndex();
        _deployDesk();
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

    function _deployIndex() internal virtual {
        index = new ComputePriceIndex(admin, registry, INDEX_PERIOD);
    }

    function _deployDesk() internal virtual {
        desk = new CommitmentDesk(admin, usdc, index, treasury);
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
        _wireDesk();
    }

    /// @notice Desk wiring: RECORDER_ROLE on the index; attestor1 attests; admin is KYB, operator and
    ///         pauser; `consentAuthority` signs for {INSTRUMENT_PTU}.
    function _wireDesk() internal virtual {
        vm.startPrank(admin);
        index.grantRole(Roles.RECORDER_ROLE, address(desk));
        desk.grantRole(Roles.ATTESTOR_ROLE, attestor1);
        desk.grantRole(Roles.KYB_ROLE, admin);
        desk.grantRole(Roles.OPERATOR_ROLE, admin);
        desk.grantRole(Roles.PAUSER_ROLE, admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, consentAuthority);
        vm.stopPrank();
    }

    function _labelContracts() internal virtual {
        vm.label(address(usdc), "MockUSDC");
        vm.label(address(registry), "ProviderRegistry");
        vm.label(address(token), "CapacityToken");
        vm.label(address(oracle), "DeliveryOracle");
        vm.label(address(vault), "AssuranceVault");
        vm.label(address(index), "ComputePriceIndex");
        vm.label(address(desk), "CommitmentDesk");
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

    // ── Index ───────────────────────────────────────────────────────────────────────────

    /// @notice What the keeper does for one key: publishes every ended, unpublished period in sequence.
    ///         `count` is the number of points published (0 for an unknown key).
    function _publishPending(bytes32 key) internal virtual returns (uint256 count) {
        ComputePriceIndex.KeyInfo memory info = index.keyInfo(key);
        if (!info.known) return 0;
        uint64 current = index.currentPeriod();
        for (uint64 p = info.nextPeriod; p < current; ++p) {
            index.publish(key, p);
            ++count;
        }
    }

    /// @notice Warps to the start of the next index period.
    function _warpToNextPeriod() internal {
        vm.warp((block.timestamp / INDEX_PERIOD + 1) * INDEX_PERIOD);
    }

    // ── Desk ────────────────────────────────────────────────────────────────────────────

    /// @notice Consent decision on `sliceId` signed by `consentAuthorityKey`.
    /// @dev Calls `desk.consentDigest`: sign BEFORE arming `vm.expectRevert`, `vm.expectEmit` or `vm.prank`.
    ///      The digest binds the slice's current buyer, so sign after the match.
    function _signConsent(uint256 sliceId, bool approved, uint64 deadline) internal view returns (bytes memory) {
        return signDigest(consentAuthorityKey, desk.consentDigest(sliceId, approved, deadline));
    }

    /// @notice Execution confirmation of `sliceId` signed by `consentAuthorityKey` (same caveat as {_signConsent}).
    function _signExecution(uint256 sliceId, bytes32 executionHash) internal view returns (bytes memory) {
        return signDigest(consentAuthorityKey, desk.executionDigest(sliceId, executionHash));
    }

    /// @notice Drives a new {INSTRUMENT_PTU} slice of `seller` (EUW) to ConsentPrecheck: intake (seller), attest
    ///         (attestor1), clearKyb and precheckConsent (admin).
    function _prepareSlice(address seller, uint128 faceValue, uint128 providerBilling, uint128 bestAlternative)
        internal
        virtual
        returns (uint256 sliceId)
    {
        vm.prank(seller);
        sliceId = desk.intake(INSTRUMENT_PTU, DGT.EUW, SLICE_TERMS_URI);
        vm.prank(attestor1);
        desk.attest(sliceId, keccak256(abi.encode("tne.test.docs", sliceId)), faceValue, providerBilling, bestAlternative);
        vm.startPrank(admin);
        desk.clearKyb(sliceId);
        desk.precheckConsent(sliceId);
        vm.stopPrank();
    }

    /// @notice Funds the seller with the listing bond, approves it and lists `sliceId`.
    function _listSlice(uint256 sliceId, uint128 askPrice, SaleMode mode, uint64 transferBy) internal virtual {
        address seller = desk.getSlice(sliceId).seller;
        uint256 bond = desk.listingBond();
        _fund(seller, bond);
        vm.startPrank(seller);
        usdc.approve(address(desk), bond);
        desk.list(sliceId, askPrice, mode, transferBy);
        vm.stopPrank();
    }

    /// @notice KYB-clears `buyer`, funds and approves askPrice + buyer fee, and matches `sliceId`.
    function _matchSliceAs(address buyer, uint256 sliceId) internal virtual returns (uint256 escrow) {
        (, uint16 buyerFeeBps) = desk.feesFor(desk.getSlice(sliceId).mode);
        uint256 askPrice = desk.getSlice(sliceId).askPrice;
        escrow = askPrice + DGT.bps(askPrice, buyerFeeBps);
        if (!desk.kybCleared(buyer)) {
            vm.prank(admin);
            desk.setKyb(buyer, true);
        }
        _fund(buyer, escrow);
        vm.startPrank(buyer);
        usdc.approve(address(desk), escrow);
        desk.matchSlice(sliceId);
        vm.stopPrank();
    }
}

/// @title ExchangeFixtures — {Fixtures} plus CapacityExchange and SettlementKeeper, wired as the deploy
///        script wires them.
/// @notice Extends the pipeline: {_deployCore} also runs {_deployExchange} (params from {_exchangeParams},
///         the SPEC §3 defaults with the 1 h testnet grace) and {_deployKeeper}; {_wireRoles} also runs
///         {_wireExchange}, which grants the exchange MINTER_ROLE on `token`, RECORDER_ROLE on `index`,
///         LEVY_ROLE and COVER_ROLE on `vault`, and `admin` PAUSER_ROLE on the exchange. Suites that do not
///         need the exchange keep inheriting {Fixtures} unchanged.
abstract contract ExchangeFixtures is Fixtures {
    /// @notice Order book, escrow, collateral, settlement and redemption.
    CapacityExchange public exchange;
    /// @notice Automation upkeep over `exchange`.
    SettlementKeeper public keeper;

    // ── Setup pipeline ──────────────────────────────────────────────────────────────────

    function _deployCore() internal virtual override {
        super._deployCore();
        _deployExchange();
        _deployKeeper();
    }

    function _deployExchange() internal virtual {
        exchange =
            new CapacityExchange(admin, usdc, token, registry, oracle, index, vault, treasury, _exchangeParams());
    }

    function _deployKeeper() internal virtual {
        keeper = new SettlementKeeper(exchange, token);
    }

    /// @notice Parameters the exchange is deployed with (default {_defaultExchangeParams}).
    function _exchangeParams() internal view virtual returns (ExchangeParams memory) {
        return _defaultExchangeParams();
    }

    /// @notice SPEC §3 fee table: 600 / 300 / 50 bps fees with a 40 bps levy, collateral 20% Local / 10%
    ///         DataCenter with $25 / $5,000 minimums, A = max(15% × P_spot, $0.25/M dTok), 1 h report grace.
    function _defaultExchangeParams() internal pure returns (ExchangeParams memory) {
        return ExchangeParams({
            primaryBuyerFeeBps: 600,
            primarySellerFeeBps: 300,
            resaleFeeBps: 50,
            levyBps: 40,
            collateralBpsLocal: 2_000,
            collateralBpsDataCenter: 1_000,
            adderAlphaBps: 1_500,
            adderFloor: 250_000,
            reportGrace: 1 hours,
            minCollateralLocal: 25e6,
            minCollateralDataCenter: 5_000e6
        });
    }

    function _wireRoles() internal virtual override {
        super._wireRoles();
        _wireExchange();
    }

    /// @notice The roles CapacityExchange needs (the deploy script grants the same set).
    function _wireExchange() internal virtual {
        vm.startPrank(admin);
        token.grantRole(Roles.MINTER_ROLE, address(exchange));
        index.grantRole(Roles.RECORDER_ROLE, address(exchange));
        vault.grantRole(Roles.LEVY_ROLE, address(exchange));
        vault.grantRole(Roles.COVER_ROLE, address(exchange));
        exchange.grantRole(Roles.PAUSER_ROLE, admin);
        vm.stopPrank();
    }

    function _labelContracts() internal virtual override {
        super._labelContracts();
        vm.label(address(exchange), "CapacityExchange");
        vm.label(address(keeper), "SettlementKeeper");
    }

    // ── Series and reference prices ─────────────────────────────────────────────────────

    /// @notice Lists a series (see {Fixtures-_createSeries}) and, when its index key has no reference price
    ///         yet, gives it {_fixtureReference}, so primary trading is open on the key.
    function _createSeries(uint8 grade, uint8 region, uint8 dataClass, uint8 window, uint64 start)
        internal
        virtual
        override
        returns (uint256 seriesId)
    {
        seriesId = super._createSeries(grade, region, dataClass, window, start);
        bytes32 key = DGT.indexKey(grade, region, dataClass);
        if (exchange.referencePrice(key) == 0) _setReference(key, _fixtureReference(grade));
    }

    /// @notice $2.45 / M dTok for G1–G2 and $0.60 for G3–G4: at or below the prices the suites trade at, so
    ///         the reference floor (70% of it) only binds where a test sets its own reference.
    function _fixtureReference(uint8 grade) internal pure virtual returns (uint64) {
        return grade <= DGT.G2 ? 2_450_000 : 600_000;
    }

    /// @notice Sets the governance reference price of `key` (used while the index has no value for it).
    function _setReference(bytes32 key, uint64 price) internal {
        vm.prank(admin);
        exchange.setReferencePrice(key, price);
    }

    // ── Accounts and money ──────────────────────────────────────────────────────────────

    /// @notice A fresh registered provider, qualified at `grade` / `dataClass` in `region`.
    function _newProvider(string memory name, ProviderKind kind, uint8 grade, uint8 region, uint8 dataClass)
        internal
        returns (address provider)
    {
        provider = makeAddr(name);
        _registerAndQualify(provider, kind, grade, region, dataClass);
    }

    /// @notice Funds `seller` with `amount` and deposits it as collateral.
    function _depositCollateral(address seller, uint256 amount) internal {
        _fund(seller, amount);
        vm.startPrank(seller);
        usdc.approve(address(exchange), amount);
        exchange.depositCollateral(amount);
        vm.stopPrank();
    }

    /// @notice Funds `lp` and deposits `amount` into the Delivery Assurance Fund.
    function _fundVault(address lp, uint256 amount) internal {
        _fund(lp, amount);
        vm.startPrank(lp);
        usdc.approve(address(vault), amount);
        vault.deposit(amount, lp);
        vm.stopPrank();
    }

    /// @notice notional(price, lots, lotDTok of `seriesId`).
    function _notional(uint256 seriesId, uint64 price, uint64 lots) internal view returns (uint256) {
        return DGT.notional(price, lots, token.getSeries(seriesId).lotDTok);
    }

    // ── Orders and fills ────────────────────────────────────────────────────────────────

    /// @notice Primary ask by `seller` (collateral must already be posted).
    function _placeAsk(address seller, uint256 seriesId, uint64 price, uint64 lots) internal returns (uint256 orderId) {
        vm.prank(seller);
        orderId = exchange.placeAsk(seriesId, price, lots, Source.Primary);
    }

    /// @notice Resale ask by `holder`: approves the exchange for its units and escrows `lots` of them.
    function _placeResaleAsk(address holder, uint256 seriesId, uint64 price, uint64 lots)
        internal
        returns (uint256 orderId)
    {
        vm.startPrank(holder);
        token.setApprovalForAll(address(exchange), true);
        orderId = exchange.placeAsk(seriesId, price, lots, Source.Resale);
        vm.stopPrank();
    }

    /// @notice Bid by `buyer`, funded with exactly the lock (notional + primary buyer fee).
    function _placeBid(address buyer, uint256 seriesId, uint64 price, uint64 lots) internal returns (uint256 orderId) {
        uint256 n = _notional(seriesId, price, lots);
        uint256 lock = n + DGT.bps(n, exchange.params().primaryBuyerFeeBps);
        _fund(buyer, lock);
        vm.startPrank(buyer);
        usdc.approve(address(exchange), lock);
        orderId = exchange.placeBid(seriesId, price, lots);
        vm.stopPrank();
    }

    /// @notice `buyer` takes `lots` of `askId`, funded with exactly the quoted total (also its maxCost).
    function _buy(address buyer, uint256 askId, uint64 lots) internal returns (uint256 total) {
        (,, total) = exchange.quoteBuy(askId, lots);
        _fund(buyer, total);
        vm.startPrank(buyer);
        usdc.approve(address(exchange), total);
        exchange.buy(askId, lots, total);
        vm.stopPrank();
    }

    /// @notice `seller` hits `bidId` for `lots` (Resale: approves the exchange for its units first).
    function _sell(address seller, uint256 bidId, uint64 lots, Source source) internal {
        vm.startPrank(seller);
        if (source == Source.Resale) token.setApprovalForAll(address(exchange), true);
        exchange.sell(bidId, lots, source);
        vm.stopPrank();
    }

    // ── Settlement ──────────────────────────────────────────────────────────────────────

    /// @notice Submits the attestor-signed report for (`seriesId`, `seller`) (the window must have ended).
    function _report(uint256 seriesId, address seller, uint16 deliveredBps, uint64 spotPrice) internal {
        _submitReport(_buildReport(seriesId, seller, deliveredBps, spotPrice));
    }
}
