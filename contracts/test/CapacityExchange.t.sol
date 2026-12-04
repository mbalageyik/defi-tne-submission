// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ExchangeFixtures} from "./utils/Fixtures.sol";
import {MockUSDC} from "../contracts/mocks/MockUSDC.sol";
import {CapacityExchange} from "../contracts/exchange/CapacityExchange.sol";
import {SettlementMath} from "../contracts/exchange/lib/SettlementMath.sol";
import {
    ICapacityExchange,
    ExchangeParams,
    Order,
    Position,
    SeriesBook,
    Side,
    Source
} from "../contracts/interfaces/ICapacityExchange.sol";
import {ICapacityToken, Series} from "../contracts/interfaces/ICapacityToken.sol";
import {IAssuranceVault} from "../contracts/interfaces/IAssuranceVault.sol";
import {IComputePriceIndex} from "../contracts/interfaces/IComputePriceIndex.sol";
import {IDeliveryOracle} from "../contracts/interfaces/IDeliveryOracle.sol";
import {IProviderRegistry, ProviderKind, VerificationTrack} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IERC20Errors, IERC1155Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @dev Buyer contract that re-enters the exchange from its ERC-1155 acceptance hook.
contract ReentrantBuyer is ERC1155Holder {
    CapacityExchange internal immutable exchange;
    uint256 internal reenterOrderId;

    constructor(CapacityExchange exchange_, IERC20 usdc) {
        exchange = exchange_;
        usdc.approve(address(exchange_), type(uint256).max);
    }

    function buy(uint256 askId, uint64 lots, uint256 maxCost, uint256 reenterOrderId_) external {
        reenterOrderId = reenterOrderId_;
        exchange.buy(askId, lots, maxCost);
    }

    function onERC1155Received(address, address, uint256, uint256, bytes memory) public override returns (bytes4) {
        exchange.cancel(reenterOrderId);
        return this.onERC1155Received.selector;
    }
}

/// @dev Test USDC with a USDC-style blocklist: transfers to or from a blocked account revert.
contract BlocklistUSDC is MockUSDC {
    mapping(address account => bool) public blocked;

    error Blocked(address account);

    function setBlocked(address account, bool isBlocked) external {
        blocked[account] = isBlocked;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (blocked[from]) revert Blocked(from);
        if (blocked[to]) revert Blocked(to);
        super._update(from, to, value);
    }
}

/// @dev Exposes the pure settlement arithmetic for direct tests.
contract SettlementMathHarness {
    function assess(ExchangeParams memory p, SettlementMath.Inputs memory i)
        external
        pure
        returns (SettlementMath.Outcome memory)
    {
        return SettlementMath.assess(p, i);
    }
}

/// @notice Shared actors, series and trade helpers for the CapacityExchange suites.
abstract contract ExchangeTestBase is ExchangeFixtures {
    uint64 internal constant P300 = 3_000_000; // $3.00 / M dTok
    uint64 internal constant P245 = 2_450_000; // $2.45 / M dTok
    uint64 internal constant P062 = 620_000; // $0.62 / M dTok
    uint256 internal constant H_LOT_DTOK = 600_000; // 10,000 dTPM × 60 min

    address internal dcG2; // DataCenter · EUW · G2 · D2
    address internal dcG1; // DataCenter · EUW · G1 · D3
    address internal localG4; // Local · EUW · G4 · D0
    address internal localG3; // Local · EUW · G3 · D1
    address internal buyer1;
    address internal buyer2;
    address internal buyer3;
    address internal lp;
    address internal stranger;

    /// @dev DGT.G2.EUW.D2.H starting at T0 + 1 h.
    uint256 internal h;
    /// @dev DGT.G4.EUW.D0.H starting at T0 + 1 h.
    uint256 internal hG4;

    function setUp() public virtual override {
        super.setUp();
        dcG2 = _newProvider("Kestrel Labs", ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        dcG1 = _newProvider("Nordlys AI", ProviderKind.DataCenter, DGT.G1, DGT.EUW, DGT.D3);
        localG4 = _newProvider("Lisbon Homelab", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        localG3 = _newProvider("Ostrava GPU Co-op", ProviderKind.Local, DGT.G3, DGT.EUW, DGT.D1);
        buyer1 = makeAddr("Atlas Robotics");
        buyer2 = makeAddr("Meridian Bank AI team");
        buyer3 = makeAddr("Indie developer");
        lp = makeAddr("Assurance LP");
        stranger = makeAddr("stranger");
        h = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        hG4 = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour());
    }

    /// @dev Primary ask by `seller` fully taken by `buyer`; the ask id.
    function _trade(address seller, uint256 seriesId, uint64 price, uint64 lots, address buyer)
        internal
        returns (uint256 askId)
    {
        askId = _placeAsk(seller, seriesId, price, lots);
        _buy(buyer, askId, lots);
    }

    function _bal(address who) internal view returns (uint256) {
        return usdc.balanceOf(who);
    }

    function _units(address who, uint256 seriesId) internal view returns (uint256) {
        return token.balanceOf(who, seriesId);
    }

    function _deposited(address seller) internal view returns (uint256 deposited) {
        (deposited,,) = exchange.collateralOf(seller);
    }

    function _required(address seller) internal view returns (uint256 required) {
        (, required,) = exchange.collateralOf(seller);
    }

    function _open(address seller) internal view returns (uint256 open) {
        (,, open) = exchange.collateralOf(seller);
    }

    function _book(uint256 seriesId) internal view returns (SeriesBook memory) {
        return exchange.seriesBook(seriesId);
    }

    function _position(uint256 seriesId, address seller) internal view returns (Position memory) {
        return exchange.positionOf(seriesId, seller);
    }

    function _params() internal view returns (ExchangeParams memory) {
        return exchange.params();
    }

    function _setParams(ExchangeParams memory p) internal {
        vm.prank(admin);
        exchange.setParams(p);
    }

    function _settle(uint256 seriesId, address seller) internal {
        exchange.settleSeller(seriesId, seller);
    }

    function _redeem(address holder, uint256 seriesId, uint256 lots) internal returns (uint256 payout) {
        vm.prank(holder);
        payout = exchange.redeem(seriesId, lots);
    }

    function _ids1(uint256 a) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](1);
        ids[0] = a;
    }

    function _assertIds(uint256[] memory got, uint256[] memory want, string memory what) internal pure {
        assertEq(got.length, want.length, string.concat(what, ": length"));
        for (uint256 i = 0; i < want.length; ++i) {
            assertEq(got[i], want[i], what);
        }
    }

    /// @dev Σ escrow + unredeemed pools over `ids` + collateral of `sellers` + locks of bids 1..orderCount.
    function _accounted(uint256[] memory ids, address[] memory sellers) internal view returns (uint256 total) {
        for (uint256 i = 0; i < ids.length; ++i) {
            SeriesBook memory b = exchange.seriesBook(ids[i]);
            total += uint256(b.escrow) + b.buyerPool - b.redeemedAmount;
        }
        for (uint256 i = 0; i < sellers.length; ++i) {
            total += _deposited(sellers[i]);
        }
        uint256 n = exchange.orderCount();
        for (uint256 id = 1; id <= n; ++id) {
            total += exchange.bidLock(id);
        }
    }
}

contract CapacityExchangeTest is ExchangeTestBase {
    // ── Constructor, roles, parameters ──────────────────────────────────────────────────

    function test_constructor_state() public view {
        assertEq(address(exchange.usdc()), address(usdc), "usdc");
        assertEq(address(exchange.token()), address(token), "token");
        assertEq(address(exchange.registry()), address(registry), "registry");
        assertEq(address(exchange.oracle()), address(oracle), "oracle");
        assertEq(address(exchange.index()), address(index), "index");
        assertEq(address(exchange.vault()), address(vault), "vault");
        assertEq(exchange.treasury(), treasury, "treasury");
        assertEq(exchange.orderCount(), 0, "no orders");
        assertTrue(exchange.hasRole(exchange.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(exchange.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertTrue(exchange.hasRole(Roles.PAUSER_ROLE, admin), "pauser wired by fixture");
        assertEq(exchange.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "governor id");
        assertEq(exchange.PAUSER_ROLE(), Roles.PAUSER_ROLE, "pauser id");
        assertEq(usdc.allowance(address(exchange), address(vault)), type(uint256).max, "vault pulls levies");
        assertFalse(exchange.paused(), "not paused");
        assertEq(uint256(exchange.MAX_FEE_BPS()), 1_000, "fee cap");
        assertEq(uint256(exchange.MIN_COLLATERAL_BPS()), 500, "collateral floor");
        assertEq(uint256(exchange.MAX_COLLATERAL_BPS()), 10_000, "collateral cap");
        assertEq(uint256(exchange.MAX_ADDER_ALPHA_BPS()), 5_000, "alpha cap");
        assertEq(uint256(exchange.MAX_REPORT_GRACE()), 30 days, "grace cap");
        assertEq(exchange.LEVY_PRIMARY_BUYER(), bytes32("PRIMARY_BUYER_FEE"), "levy tag");
        assertEq(exchange.LEVY_PRIMARY_SELLER(), bytes32("PRIMARY_SELLER_FEE"), "levy tag");
        assertEq(exchange.LEVY_RESALE(), bytes32("RESALE_FEE"), "levy tag");
    }

    function test_constructor_defaultParamsAreTheRulebook() public view {
        ExchangeParams memory p = _params();
        assertEq(uint256(p.primaryBuyerFeeBps), 600, "primary buyer fee");
        assertEq(uint256(p.primarySellerFeeBps), 300, "primary seller fee");
        assertEq(uint256(p.resaleFeeBps), 50, "resale fee");
        assertEq(uint256(p.levyBps), 40, "levy");
        assertEq(uint256(p.collateralBpsLocal), 2_000, "local collateral");
        assertEq(uint256(p.collateralBpsDataCenter), 1_000, "dc collateral");
        assertEq(uint256(p.adderAlphaBps), 1_500, "alpha");
        assertEq(uint256(p.adderFloor), 250_000, "adder floor $0.25");
        assertEq(uint256(p.reportGrace), 1 hours, "testnet grace");
        assertEq(uint256(p.minCollateralLocal), 25 * USD, "local minimum");
        assertEq(uint256(p.minCollateralDataCenter), 5_000 * USD, "dc minimum");
    }

    function test_constructor_emitsParamsAndTreasury() public {
        ExchangeParams memory p = _defaultExchangeParams();
        vm.expectEmit(false, false, false, true);
        emit ICapacityExchange.ParamsUpdated(p);
        vm.expectEmit(false, false, false, true);
        emit ICapacityExchange.TreasuryUpdated(treasury);
        new CapacityExchange(admin, usdc, token, registry, oracle, index, vault, treasury, p);
    }

    function test_constructor_revertsOnZeroAddresses() public {
        ExchangeParams memory p = _defaultExchangeParams();
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(address(0), usdc, token, registry, oracle, index, vault, treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, IERC20(address(0)), token, registry, oracle, index, vault, treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, usdc, ICapacityToken(address(0)), registry, oracle, index, vault, treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, usdc, token, IProviderRegistry(address(0)), oracle, index, vault, treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, usdc, token, registry, IDeliveryOracle(address(0)), index, vault, treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, usdc, token, registry, oracle, IComputePriceIndex(address(0)), vault, treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, usdc, token, registry, oracle, index, IAssuranceVault(address(0)), treasury, p);
        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        new CapacityExchange(admin, usdc, token, registry, oracle, index, vault, address(0), p);
    }

    function test_constructor_revertsOnInvalidParams() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = 1_001;
        vm.expectRevert(ICapacityExchange.InvalidParams.selector);
        new CapacityExchange(admin, usdc, token, registry, oracle, index, vault, treasury, p);
    }

    function test_setParams_updatesAndEmits() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = 500;
        p.primarySellerFeeBps = 250;
        p.resaleFeeBps = 40;
        p.levyBps = 30;
        p.collateralBpsLocal = 2_500;
        p.collateralBpsDataCenter = 1_200;
        p.adderAlphaBps = 2_000;
        p.adderFloor = 300_000;
        p.reportGrace = 3 days;
        p.minCollateralLocal = 30e6;
        p.minCollateralDataCenter = 6_000e6;
        vm.expectEmit(false, false, false, true, address(exchange));
        emit ICapacityExchange.ParamsUpdated(p);
        _setParams(p);
        assertEq(keccak256(abi.encode(_params())), keccak256(abi.encode(p)), "stored");
    }

    function test_setParams_onlyGovernor() public {
        ExchangeParams memory p = _defaultExchangeParams();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        exchange.setParams(p);
    }

    function test_setParams_enforcesEveryBound() public {
        ExchangeParams memory base = _defaultExchangeParams();
        ExchangeParams memory p;

        p = base;
        p.primaryBuyerFeeBps = 1_001;
        _expectInvalidParams(p);
        p = base;
        p.primarySellerFeeBps = 1_001;
        _expectInvalidParams(p);
        p = base;
        p.resaleFeeBps = 1_001;
        p.primaryBuyerFeeBps = 1_000;
        _expectInvalidParams(p);
        p = base;
        p.resaleFeeBps = 601; // above the primary buyer fee a bid lock prices in
        _expectInvalidParams(p);
        p = base;
        p.levyBps = 51; // above the resale fee
        _expectInvalidParams(p);
        p = base;
        p.primarySellerFeeBps = 39; // below the levy
        _expectInvalidParams(p);
        p = base;
        p.collateralBpsLocal = 499;
        _expectInvalidParams(p);
        p = base;
        p.collateralBpsLocal = 10_001;
        _expectInvalidParams(p);
        p = base;
        p.collateralBpsDataCenter = 499;
        _expectInvalidParams(p);
        p = base;
        p.collateralBpsDataCenter = 10_001;
        _expectInvalidParams(p);
        p = base;
        p.adderAlphaBps = 5_001;
        _expectInvalidParams(p);
        p = base;
        p.reportGrace = 30 days + 1;
        _expectInvalidParams(p);
        // security review: the adder floor, the minimum collateral and the grace are bounded too
        p = base;
        p.adderFloor = exchange.MAX_ADDER_FLOOR() + 1;
        _expectInvalidParams(p);
        p = base;
        p.adderFloor = type(uint64).max;
        _expectInvalidParams(p);
        p = base;
        p.minCollateralLocal = exchange.MAX_MIN_COLLATERAL_LOCAL() + 1;
        _expectInvalidParams(p);
        p = base;
        p.minCollateralDataCenter = exchange.MAX_MIN_COLLATERAL_DATA_CENTER() + 1;
        _expectInvalidParams(p);
        p = base;
        p.minCollateralDataCenter = type(uint128).max;
        _expectInvalidParams(p);
        p = base;
        p.reportGrace = exchange.MIN_REPORT_GRACE() - 1;
        _expectInvalidParams(p);
        p = base;
        p.reportGrace = 0;
        _expectInvalidParams(p);
    }

    function test_setParams_acceptsTheBoundaries() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = 1_000;
        p.primarySellerFeeBps = 1_000;
        p.resaleFeeBps = 1_000;
        p.levyBps = 1_000;
        p.collateralBpsLocal = 10_000;
        p.collateralBpsDataCenter = 500;
        p.adderAlphaBps = 5_000;
        p.adderFloor = exchange.MAX_ADDER_FLOOR();
        p.reportGrace = 30 days;
        p.minCollateralLocal = exchange.MAX_MIN_COLLATERAL_LOCAL();
        p.minCollateralDataCenter = exchange.MAX_MIN_COLLATERAL_DATA_CENTER();
        _setParams(p);
        p.primaryBuyerFeeBps = 0;
        p.primarySellerFeeBps = 0;
        p.resaleFeeBps = 0;
        p.levyBps = 0;
        p.collateralBpsLocal = 500;
        p.collateralBpsDataCenter = 10_000;
        p.adderAlphaBps = 0;
        p.adderFloor = 0;
        p.reportGrace = exchange.MIN_REPORT_GRACE(); // attestors always get an hour to report
        p.minCollateralLocal = 0;
        p.minCollateralDataCenter = 0;
        _setParams(p);
        assertEq(keccak256(abi.encode(_params())), keccak256(abi.encode(p)), "zero fees accepted");
    }

    function _expectInvalidParams(ExchangeParams memory p) internal {
        vm.expectRevert(ICapacityExchange.InvalidParams.selector);
        vm.prank(admin);
        exchange.setParams(p);
    }

    function test_setTreasury() public {
        address newTreasury = makeAddr("new treasury");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        exchange.setTreasury(newTreasury);

        vm.expectRevert(CapacityExchange.ZeroAddress.selector);
        vm.prank(admin);
        exchange.setTreasury(address(0));

        vm.expectEmit(false, false, false, true, address(exchange));
        emit ICapacityExchange.TreasuryUpdated(newTreasury);
        vm.prank(admin);
        exchange.setTreasury(newTreasury);
        assertEq(exchange.treasury(), newTreasury, "updated");

        // fees of the next trade go to the new treasury: 1 lot at $3.00 → fee 108,000 − levy 7,200
        _depositCollateral(dcG2, 5_000 * USD);
        _trade(dcG2, h, P300, 1, buyer1);
        assertEq(_bal(newTreasury), 100_800, "new treasury paid");
        assertEq(_bal(treasury), 0, "old treasury not paid");
    }

    function test_pause_onlyPauser() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.PAUSER_ROLE)
        );
        vm.prank(stranger);
        exchange.pause();
        vm.prank(admin);
        exchange.pause();
        assertTrue(exchange.paused(), "paused");
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.PAUSER_ROLE)
        );
        vm.prank(stranger);
        exchange.unpause();
        vm.prank(admin);
        exchange.unpause();
        assertFalse(exchange.paused(), "unpaused");
    }

    function test_supportsInterface() public view {
        assertTrue(exchange.supportsInterface(type(ICapacityExchange).interfaceId), "ICapacityExchange");
        assertTrue(exchange.supportsInterface(type(IERC1155Receiver).interfaceId), "IERC1155Receiver");
        assertTrue(exchange.supportsInterface(type(IAccessControl).interfaceId), "IAccessControl");
        assertTrue(exchange.supportsInterface(type(IERC165).interfaceId), "IERC165");
        assertFalse(exchange.supportsInterface(0xffffffff), "invalid id");
    }

    // ── Collateral ──────────────────────────────────────────────────────────────────────

    function test_depositCollateral() public {
        _fund(dcG2, 6_000 * USD);
        vm.startPrank(dcG2);
        usdc.approve(address(exchange), 6_000 * USD);
        vm.expectEmit(true, false, false, true, address(exchange));
        emit ICapacityExchange.CollateralDeposited(dcG2, 6_000 * USD);
        exchange.depositCollateral(6_000 * USD);
        vm.stopPrank();
        (uint256 deposited, uint256 required, uint256 open) = exchange.collateralOf(dcG2);
        assertEq(deposited, 6_000 * USD, "deposited");
        assertEq(required, 0, "nothing open, nothing required");
        assertEq(open, 0, "open");
        assertEq(_bal(address(exchange)), 6_000 * USD, "held by the exchange");
        assertEq(_bal(dcG2), 0, "pulled");
    }

    function test_depositCollateral_reverts() public {
        vm.expectRevert(ICapacityExchange.ZeroAmount.selector);
        vm.prank(dcG2);
        exchange.depositCollateral(0);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(exchange), 0, 1)
        );
        vm.prank(dcG2);
        exchange.depositCollateral(1);
    }

    function test_withdrawCollateral_allWhenNothingIsOpen() public {
        _depositCollateral(dcG2, 6_000 * USD);
        vm.expectEmit(true, false, false, true, address(exchange));
        emit ICapacityExchange.CollateralWithdrawn(dcG2, 6_000 * USD);
        vm.prank(dcG2);
        exchange.withdrawCollateral(6_000 * USD);
        assertEq(_deposited(dcG2), 0, "withdrawn");
        assertEq(_bal(dcG2), 6_000 * USD, "paid back");
    }

    function test_withdrawCollateral_onlyTheFreePart() public {
        // DataCenter: an M lot at $3.00 is $1,296 of open notional → required max($5,000, $129.60) = $5,000
        uint256 m = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, _nextHour());
        _depositCollateral(dcG2, 5_500 * USD);
        _placeAsk(dcG2, m, P300, 1);
        assertEq(_required(dcG2), 5_000 * USD, "dc minimum binds");

        vm.expectRevert(
            abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 5_500 * USD, 5_500 * USD + 1)
        );
        vm.prank(dcG2);
        exchange.withdrawCollateral(500 * USD + 1);

        vm.prank(dcG2);
        exchange.withdrawCollateral(500 * USD);
        assertEq(_deposited(dcG2), 5_000 * USD, "exactly the requirement left");

        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 5_000 * USD, 5_000 * USD + 1));
        vm.prank(dcG2);
        exchange.withdrawCollateral(1);
    }

    function test_withdrawCollateral_reverts() public {
        vm.expectRevert(ICapacityExchange.ZeroAmount.selector);
        vm.prank(dcG2);
        exchange.withdrawCollateral(0);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 0, 1));
        vm.prank(dcG2);
        exchange.withdrawCollateral(1);
    }

    function test_collateralOf_localRateAndMinimum() public {
        uint256 d = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_D, uint64(T0 + 1 days));
        // D lot = 10,000 dTPM × 1,440 min = 14,400,000 dTok; at $0.62 a lot is $8.928
        _depositCollateral(localG4, 400 * USD);
        _placeAsk(localG4, d, P062, 10); // $89.28 open: 20% = $17.856 < $25 minimum
        (uint256 deposited, uint256 required, uint256 open) = exchange.collateralOf(localG4);
        assertEq(open, 89_280_000, "open notional");
        assertEq(required, 25 * USD, "local minimum binds");
        assertEq(deposited, 400 * USD, "deposited");
        _placeAsk(localG4, d, P062, 190); // $1,785.60 open: 20% = $357.12
        (, required, open) = exchange.collateralOf(localG4);
        assertEq(open, 1_785_600_000, "open notional");
        assertEq(required, 357_120_000, "20% binds");
    }

    function test_collateralOf_dataCenterRateAndMinimum() public {
        uint256 m = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, _nextHour());
        _depositCollateral(dcG2, 7_000 * USD);
        _placeAsk(dcG2, m, P300, 1); // $1,296: 10% = $129.60 < $5,000
        assertEq(_open(dcG2), 1_296 * USD, "M lot notional $1,296");
        assertEq(_required(dcG2), 5_000 * USD, "dc minimum binds");
        _placeAsk(dcG2, m, P300, 49); // 50 lots = $64,800: 10% = $6,480
        assertEq(_open(dcG2), 64_800 * USD, "open");
        assertEq(_required(dcG2), 6_480 * USD, "10% binds");
    }

    function test_collateralOf_localPaysTwiceTheDataCenterRate() public {
        // the same $1,296 M lot needs $259.20 from a Local provider (20%) and $5,000 from a DataCenter (min)
        uint256 m = _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_M, _nextHour());
        _depositCollateral(localG4, 259_200_000);
        _depositCollateral(dcG2, 5_000 * USD);
        _placeAsk(localG4, m, P300, 1);
        _placeAsk(dcG2, m, P300, 1);
        assertEq(_required(localG4), 259_200_000, "local 20%");
        assertEq(_required(dcG2), 5_000 * USD, "dc minimum");
    }

    function test_collateralOf_unknownAccount() public view {
        (uint256 deposited, uint256 required, uint256 open) = exchange.collateralOf(stranger);
        assertEq(deposited + required + open, 0, "all zero");
    }

    // ── placeAsk ────────────────────────────────────────────────────────────────────────

    function test_placeAsk_primary() public {
        _depositCollateral(dcG2, 5_000 * USD);
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.OrderPlaced(1, h, dcG2, Side.Ask, Source.Primary, P300, 10);
        uint256 id = _placeAsk(dcG2, h, P300, 10);
        assertEq(id, 1, "ids start at 1");
        assertEq(exchange.orderCount(), 1, "count");
        Order memory o = exchange.getOrder(id);
        assertEq(o.seriesId, h, "series");
        assertEq(o.maker, dcG2, "maker");
        assertEq(uint256(o.side), uint256(Side.Ask), "side");
        assertEq(uint256(o.source), uint256(Source.Primary), "source");
        assertEq(uint256(o.price), P300, "price");
        assertEq(uint256(o.lots), 10, "lots");
        assertEq(uint256(o.remaining), 10, "remaining");
        assertEq(uint256(o.createdAt), T0, "createdAt");
        assertTrue(o.active, "active");
        _assertIds(exchange.activeOrderIds(h), _ids1(id), "active ids");
        assertEq(_open(dcG2), 18 * USD, "10 H lots at $3.00 = $18 reserved");
        assertEq(exchange.bidLock(id), 0, "asks lock nothing");
        assertEq(_bal(address(exchange)), 5_000 * USD, "no cash moves");
    }

    function test_placeAsk_termsReverts() public {
        _depositCollateral(dcG2, 5_000 * USD);
        vm.startPrank(dcG2);
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, 99));
        exchange.placeAsk(99, P300, 1, Source.Primary);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InvalidPrice.selector, uint64(0), uint64(5_000)));
        exchange.placeAsk(h, 0, 1, Source.Primary);
        vm.expectRevert(
            abi.encodeWithSelector(ICapacityExchange.InvalidPrice.selector, uint64(3_001_000), uint64(5_000))
        );
        exchange.placeAsk(h, 3_001_000, 1, Source.Primary); // G2 tick is $0.005
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.BelowMinLots.selector, uint64(0), uint32(1)));
        exchange.placeAsk(h, P300, 0, Source.Primary);
        vm.stopPrank();

        // G3–G4 tick is $0.001
        _depositCollateral(localG4, 100 * USD);
        uint256 id = _placeAsk(localG4, hG4, 621_000, 1);
        assertEq(uint256(exchange.getOrder(id).price), 621_000, "G4 accepts $0.001 steps");

        // per-order minimums: D 10 lots, W 5 lots
        uint256 d = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_D, uint64(T0 + 1 days));
        uint256 w = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_W, uint64(T0 + 1 days));
        vm.startPrank(dcG2);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.BelowMinLots.selector, uint64(9), uint32(10)));
        exchange.placeAsk(d, P300, 9, Source.Primary);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.BelowMinLots.selector, uint64(4), uint32(5)));
        exchange.placeAsk(w, P300, 4, Source.Primary);
        exchange.placeAsk(d, P300, 10, Source.Primary);
        exchange.placeAsk(w, P300, 5, Source.Primary);
        vm.stopPrank();
    }

    function test_placeAsk_primaryClosesAtStart() public {
        _depositCollateral(dcG2, 5_000 * USD);
        vm.warp(_series(h).start - 1);
        _placeAsk(dcG2, h, P300, 1);
        vm.warp(_series(h).start);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        vm.prank(dcG2);
        exchange.placeAsk(h, P300, 1, Source.Primary);
    }

    function test_placeAsk_eligibilityMatrix() public {
        uint256 g1 = _createSeries(DGT.G1, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        uint256 g3 = _createSeries(DGT.G3, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        uint256 d3 = _createSeries(DGT.G2, DGT.EUW, DGT.D3, DGT.W_H, _nextHour());
        uint256 use = _createSeries(DGT.G2, DGT.USE, DGT.D2, DGT.W_H, _nextHour());
        _depositCollateral(dcG2, 5_000 * USD);
        _depositCollateral(dcG1, 5_000 * USD);

        // grade: a G2 endpoint delivers G2, G3 and G4 at par, never G1
        _placeAsk(dcG2, h, P300, 1);
        _placeAsk(dcG2, g3, 3_000_000, 1);
        _placeAsk(dcG2, hG4, P062, 1);
        _expectIneligible(dcG2, g1);
        // data class: D3 delivers against D2; D2 never against D3
        _placeAsk(dcG1, d3, P300, 1);
        _placeAsk(dcG1, h, P300, 1);
        _expectIneligible(dcG2, d3);
        // region: no substitution
        _expectIneligible(dcG2, use);
    }

    function test_placeAsk_eligibilityFollowsProviderStatus() public {
        uint256 g3 = _createSeries(DGT.G3, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        address provisional = makeAddr("provisional");
        vm.prank(provisional);
        registry.register(ProviderKind.DataCenter, DGT.EUW, keccak256("p"), keccak256("m"), "");
        _depositCollateral(provisional, 5_000 * USD);
        _expectIneligible(provisional, h);

        // deranked G2 → G3: still eligible at the lower grade only
        _depositCollateral(dcG2, 5_000 * USD);
        vm.prank(attestor1);
        registry.derank(dcG2, DGT.G3, "SPEED");
        _expectIneligible(dcG2, h);
        _placeAsk(dcG2, g3, 3_000_000, 1);

        // suspended: no new selling at all
        vm.prank(attestor1);
        registry.suspend(dcG2, "FRAUD");
        _expectIneligible(dcG2, g3);
    }

    function _expectIneligible(address seller, uint256 seriesId) internal {
        Series memory s = _series(seriesId);
        uint64 price = s.tick * 600; // $3.00 on the G1–G2 tick, $0.60 on the G3–G4 tick
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.SellerIneligible.selector, seller, seriesId));
        vm.prank(seller);
        exchange.placeAsk(seriesId, price, 1, Source.Primary);
    }

    function test_placeAsk_requiresCollateral() public {
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 0, 5_000 * USD));
        vm.prank(dcG2);
        exchange.placeAsk(h, P300, 1, Source.Primary);

        _depositCollateral(localG4, 24_990_000);
        vm.expectRevert(
            abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 24_990_000, 25 * USD)
        );
        vm.prank(localG4);
        exchange.placeAsk(hG4, P062, 1, Source.Primary);
        _depositCollateral(localG4, 10_000);
        _placeAsk(localG4, hG4, P062, 1);

        // the requirement covers every resting ask: a second ask that pushes 20% past the deposit fails
        // 336 more H lots at $0.62 add $124.992 → open $125.364 → 20% = $25.0728 > $25
        vm.expectRevert(
            abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 25 * USD, 25_072_800)
        );
        vm.prank(localG4);
        exchange.placeAsk(hG4, P062, 336, Source.Primary);
        _placeAsk(localG4, hG4, P062, 335); // open $124.992 → 20% = $24.9984: the $25 minimum binds
        assertEq(_required(localG4), 25 * USD, "exactly covered");
    }

    function test_placeAsk_paused() public {
        _depositCollateral(dcG2, 5_000 * USD);
        vm.prank(admin);
        exchange.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(dcG2);
        exchange.placeAsk(h, P300, 1, Source.Primary);
    }

    // ── Resale asks and escrow ──────────────────────────────────────────────────────────

    function test_placeAsk_resaleEscrowsUnits() public {
        _depositCollateral(dcG2, 5_000 * USD);
        _trade(dcG2, h, P300, 5, buyer1);
        vm.prank(buyer1);
        token.setApprovalForAll(address(exchange), true);
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.OrderPlaced(2, h, buyer1, Side.Ask, Source.Resale, 3_100_000, 3);
        vm.prank(buyer1);
        uint256 id = exchange.placeAsk(h, 3_100_000, 3, Source.Resale);
        assertEq(_units(buyer1, h), 2, "3 of 5 units escrowed");
        assertEq(_units(address(exchange), h), 3, "held by the exchange");
        assertEq(_open(buyer1), 0, "a resale ask reserves no collateral");
        assertEq(uint256(exchange.getOrder(id).source), uint256(Source.Resale), "resale");
        assertEq(token.totalSupply(h), 5, "supply unchanged");
    }

    function test_placeAsk_resaleWindowAndApproval() public {
        _depositCollateral(dcG2, 5_000 * USD);
        _trade(dcG2, h, P300, 5, buyer1);
        // needs the holder's approval
        vm.expectRevert(
            abi.encodeWithSelector(IERC1155Errors.ERC1155MissingApprovalForAll.selector, address(exchange), buyer1)
        );
        vm.prank(buyer1);
        exchange.placeAsk(h, P300, 1, Source.Resale);
        // and units
        vm.prank(buyer2);
        token.setApprovalForAll(address(exchange), true);
        vm.expectRevert(
            abi.encodeWithSelector(IERC1155Errors.ERC1155InsufficientBalance.selector, buyer2, 0, 1, h)
        );
        vm.prank(buyer2);
        exchange.placeAsk(h, P300, 1, Source.Resale);
        // open after start, until end
        _warpToStart(h);
        _placeResaleAsk(buyer1, h, P300, 1);
        vm.warp(_series(h).end - 1);
        _placeResaleAsk(buyer1, h, P300, 1);
        _warpToEnd(h);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        vm.prank(buyer1);
        exchange.placeAsk(h, P300, 1, Source.Resale);
    }

    function test_unsolicitedUnitTransfersAreRefused() public {
        _depositCollateral(dcG2, 5_000 * USD);
        _trade(dcG2, h, P300, 2, buyer1);
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InvalidReceiver.selector, address(exchange)));
        vm.prank(buyer1);
        token.safeTransferFrom(buyer1, address(exchange), h, 1, "");
        uint256[] memory ids = new uint256[](1);
        uint256[] memory values = new uint256[](1);
        ids[0] = h;
        values[0] = 1;
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InvalidReceiver.selector, address(exchange)));
        vm.prank(buyer1);
        token.safeBatchTransferFrom(buyer1, address(exchange), ids, values, "");
        assertEq(_units(address(exchange), h), 0, "nothing stranded");
        // hook answers directly
        assertEq(exchange.onERC1155Received(address(exchange), buyer1, h, 1, ""), bytes4(0), "not from the token");
        assertEq(exchange.onERC1155BatchReceived(address(exchange), buyer1, ids, values, ""), bytes4(0), "batch");
    }

    // ── placeBid ────────────────────────────────────────────────────────────────────────

    function test_placeBid_locksNotionalPlusPrimaryFee() public {
        // 5 H lots at $3.00 = $9.00 notional + 6% = $9.54 locked
        _fund(buyer1, 10 * USD);
        vm.startPrank(buyer1);
        usdc.approve(address(exchange), 10 * USD);
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.OrderPlaced(1, h, buyer1, Side.Bid, Source.Primary, P300, 5);
        uint256 id = exchange.placeBid(h, P300, 5);
        vm.stopPrank();
        assertEq(exchange.bidLock(id), 9_540_000, "lock");
        assertEq(_bal(buyer1), 460_000, "pulled");
        assertEq(_bal(address(exchange)), 9_540_000, "held");
        Order memory o = exchange.getOrder(id);
        assertEq(uint256(o.side), uint256(Side.Bid), "bid");
        assertEq(uint256(o.source), uint256(Source.Primary), "bids are recorded as Primary");
        _assertIds(exchange.activeOrderIds(h), _ids1(id), "active");
    }

    function test_placeBid_reverts() public {
        _fund(buyer1, 100 * USD);
        vm.startPrank(buyer1);
        usdc.approve(address(exchange), 100 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InvalidPrice.selector, uint64(2_999_999), uint64(5_000)));
        exchange.placeBid(h, 2_999_999, 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.BelowMinLots.selector, uint64(0), uint32(1)));
        exchange.placeBid(h, P300, 0);
        vm.stopPrank();
        // open after start, until end
        _warpToStart(h);
        vm.prank(buyer1);
        exchange.placeBid(h, P300, 1);
        _warpToEnd(h);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        vm.prank(buyer1);
        exchange.placeBid(h, P300, 1);
    }

    function test_placeBid_needsFunds() public {
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(exchange), 0, 1_908_000)
        );
        vm.prank(buyer1);
        exchange.placeBid(h, P300, 1);
    }

    // ── cancel ──────────────────────────────────────────────────────────────────────────

    function test_cancel_primaryAskReleasesTheReserve() public {
        _depositCollateral(dcG2, 5_000 * USD);
        uint256 id = _placeAsk(dcG2, h, P300, 10);
        _buy(buyer1, id, 4);
        assertEq(_open(dcG2), 18 * USD, "4 lots in a position + 6 resting");
        vm.expectEmit(true, false, false, true, address(exchange));
        emit ICapacityExchange.OrderCancelled(id, 6);
        vm.prank(dcG2);
        exchange.cancel(id);
        assertEq(_open(dcG2), 7_200_000, "only the filled 4 lots ($7.20) stay open");
        Order memory o = exchange.getOrder(id);
        assertFalse(o.active, "inactive");
        assertEq(uint256(o.remaining), 6, "remaining kept: the order was cancelled, not filled");
        assertEq(exchange.activeOrderIds(h).length, 0, "left the book");
    }

    function test_cancel_freesCollateral() public {
        _depositCollateral(dcG2, 5_000 * USD);
        uint256 id = _placeAsk(dcG2, h, P300, 10);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 5_000 * USD, 5_000 * USD + 1));
        vm.prank(dcG2);
        exchange.withdrawCollateral(1);
        vm.startPrank(dcG2);
        exchange.cancel(id);
        exchange.withdrawCollateral(5_000 * USD);
        vm.stopPrank();
        assertEq(_bal(dcG2), 5_000 * USD, "all of it back");
    }

    function test_cancel_resaleAskReturnsUnits() public {
        _depositCollateral(dcG2, 5_000 * USD);
        _trade(dcG2, h, P300, 5, buyer1);
        uint256 id = _placeResaleAsk(buyer1, h, P300, 5);
        _buy(buyer2, id, 2);
        vm.prank(buyer1);
        exchange.cancel(id);
        assertEq(_units(buyer1, h), 3, "the unsold 3 come back");
        assertEq(_units(address(exchange), h), 0, "escrow empty");
        assertEq(_units(buyer2, h), 2, "the sold 2 stay sold");
    }

    function test_cancel_bidRefundsTheRemainingLock() public {
        _depositCollateral(dcG2, 5_000 * USD);
        uint256 id = _placeBid(buyer1, h, P300, 5); // locks 9,540,000
        _sell(dcG2, id, 2, Source.Primary); // uses 3,816,000
        vm.expectEmit(true, false, false, true, address(exchange));
        emit ICapacityExchange.OrderCancelled(id, 3);
        vm.prank(buyer1);
        exchange.cancel(id);
        assertEq(exchange.bidLock(id), 0, "lock cleared");
        assertEq(_bal(buyer1), 5_724_000, "remaining lock refunded");
    }

    function test_cancel_reverts() public {
        _depositCollateral(dcG2, 5_000 * USD);
        uint256 id = _placeAsk(dcG2, h, P300, 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.UnknownOrder.selector, 0));
        exchange.cancel(0);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.UnknownOrder.selector, 2));
        exchange.cancel(2);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.NotMaker.selector, id));
        vm.prank(stranger);
        exchange.cancel(id);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.NotMaker.selector, id));
        vm.prank(admin);
        exchange.cancel(id);
        vm.prank(dcG2);
        exchange.cancel(id);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.OrderInactive.selector, id));
        vm.prank(dcG2);
        exchange.cancel(id);
        // a filled order is inactive too
        uint256 filled = _trade(dcG2, h, P300, 1, buyer1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.OrderInactive.selector, filled));
        vm.prank(dcG2);
        exchange.cancel(filled);
    }

    function test_cancel_worksWhilePausedAndAfterTheWindow() public {
        _depositCollateral(dcG2, 5_000 * USD);
        uint256 ask = _placeAsk(dcG2, h, P300, 1);
        uint256 bid = _placeBid(buyer1, h, P300, 1);
        vm.prank(admin);
        exchange.pause();
        vm.prank(dcG2);
        exchange.cancel(ask);
        _warpToEnd(h);
        vm.warp(block.timestamp + 30 days);
        vm.prank(buyer1);
        exchange.cancel(bid);
        assertEq(_bal(buyer1), 1_908_000, "bid refunded while paused, long after the window");
        assertEq(_open(dcG2), 0, "reserve released");
    }

    function test_activeOrderIds_swapRemove() public {
        _depositCollateral(dcG2, 5_000 * USD);
        uint256 a = _placeAsk(dcG2, h, P300, 1);
        uint256 b = _placeAsk(dcG2, h, 3_005_000, 1);
        uint256 c = _placeAsk(dcG2, h, 3_010_000, 1);
        uint256 d = _placeBid(buyer1, h, 2_900_000, 1);
        vm.prank(dcG2);
        exchange.cancel(a); // last (d) moves into a's slot
        uint256[] memory want = new uint256[](3);
        want[0] = d;
        want[1] = b;
        want[2] = c;
        _assertIds(exchange.activeOrderIds(h), want, "after removing the first");
        _buy(buyer2, c, 1); // c is last: plain pop
        uint256[] memory want2 = new uint256[](2);
        want2[0] = d;
        want2[1] = b;
        _assertIds(exchange.activeOrderIds(h), want2, "after filling the last");
        vm.prank(buyer1);
        exchange.cancel(d);
        _assertIds(exchange.activeOrderIds(h), _ids1(b), "after removing the first again");
        vm.prank(dcG2);
        exchange.cancel(b);
        assertEq(exchange.activeOrderIds(h).length, 0, "empty");
        assertEq(exchange.activeOrderIds(hG4).length, 0, "other series untouched");
    }

    function test_getOrder_unknown() public {
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.UnknownOrder.selector, 1));
        exchange.getOrder(1);
    }
}

contract CapacityExchangeTradingTest is ExchangeTestBase {
    bytes32 internal keyG2;

    function setUp() public override {
        super.setUp();
        keyG2 = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        _depositCollateral(dcG2, 5_000 * USD);
        _depositCollateral(dcG1, 5_000 * USD);
        _depositCollateral(localG4, 100 * USD);
    }

    // ── Primary buys ────────────────────────────────────────────────────────────────────

    function test_buy_primary_rulebookHLot() public {
        // H lot at $3.00/M dTok = 600,000 dTok × $3 / 1e6 = $1.80; buyer fee 6% = $0.108, of which
        // 40 bps ($0.0072) is the assurance levy and $0.1008 goes to the treasury
        uint256 askId = _placeAsk(dcG2, h, P300, 1);
        (uint256 n, uint256 fee, uint256 total) = exchange.quoteBuy(askId, 1);
        assertEq(n, 1_800_000, "notional $1.80");
        assertEq(fee, 108_000, "fee $0.108");
        assertEq(total, 1_908_000, "total $1.908");

        _fund(buyer1, total);
        vm.prank(buyer1);
        usdc.approve(address(exchange), total);
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.Trade(h, askId, buyer1, dcG2, Source.Primary, P300, 1, 1_800_000, 108_000, 0);
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.LevyReceived(address(exchange), 7_200, "PRIMARY_BUYER_FEE");
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.PrintRecorded(
            keyG2, uint64(T0 / INDEX_PERIOD), P300, uint128(H_LOT_DTOK), buyer1, dcG2, address(exchange)
        );
        vm.prank(buyer1);
        exchange.buy(askId, 1, total);

        assertEq(_bal(buyer1), 0, "buyer paid notional + fee");
        assertEq(_bal(address(exchange)), 10_100 * USD + 1_800_000, "collateral + escrowed notional");
        assertEq(_bal(address(vault)), 7_200, "levy");
        assertEq(vault.totalLevies(), 7_200, "levy booked");
        assertEq(_bal(treasury), 100_800, "treasury share");
        assertEq(_units(buyer1, h), 1, "unit minted to the buyer (DvP)");
        assertEq(token.totalSupply(h), 1, "supply");

        Position memory p = _position(h, dcG2);
        assertEq(uint256(p.lots), 1, "position lots");
        assertEq(uint256(p.notional), 1_800_000, "position notional");
        assertFalse(p.settled, "open");
        address[] memory sellers = exchange.sellersOf(h);
        assertEq(sellers.length, 1, "one seller");
        assertEq(sellers[0], dcG2, "seller listed");
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.primaryLots), 1, "primary lots");
        assertEq(uint256(b.escrow), 1_800_000, "escrow");
        assertEq(uint256(b.sellerCount), 1, "seller count");
        assertEq(uint256(b.buyerPool), 0, "pool");
        assertFalse(b.finalized, "open series");
        assertEq(_open(dcG2), 1_800_000, "the ask's reserve became the position: open notional unchanged");
        Order memory o = exchange.getOrder(askId);
        assertFalse(o.active, "filled");
        assertEq(uint256(o.remaining), 0, "nothing remaining");

        (uint32 count, uint32 pairs, uint128 volume, uint64 vwap,) = index.periodStats(keyG2, index.currentPeriod());
        assertEq(uint256(count), 1, "one print");
        assertEq(uint256(pairs), 1, "one pair");
        assertEq(uint256(volume), H_LOT_DTOK, "volume = lots x lotDTok");
        assertEq(uint256(vwap), P300, "vwap");
        (uint64 lastPrice, uint64 lastTime) = index.lastPrint(keyG2);
        assertEq(uint256(lastPrice), P300, "last print price");
        assertEq(uint256(lastTime), T0, "last print time");
    }

    function test_buy_primary_rulebookMLot() public {
        // M (30 d) lot = 10,000 × 43,200 min = 432,000,000 dTok; at $3.00 = $1,296
        uint256 m = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, _nextHour());
        uint256 askId = _placeAsk(dcG2, m, P300, 1);
        (uint256 n, uint256 fee, uint256 total) = exchange.quoteBuy(askId, 1);
        assertEq(n, 1_296 * USD, "notional $1,296");
        assertEq(fee, 77_760_000, "fee 6% = $77.76");
        assertEq(total, 1_373_760_000, "total");
        _buy(buyer1, askId, 1);
        assertEq(vault.totalLevies(), 5_184_000, "levy 40 bps = $5.184");
        assertEq(_bal(treasury), 72_576_000, "treasury $72.576");
        assertEq(uint256(_book(m).escrow), 1_296 * USD, "escrow");
        (,, uint128 volume,,) = index.periodStats(keyG2, index.currentPeriod());
        assertEq(uint256(volume), 432_000_000, "print volume");
    }

    function test_buy_partialAndFullFills() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 10);
        _buy(buyer1, askId, 4);
        Order memory o = exchange.getOrder(askId);
        assertTrue(o.active, "still resting");
        assertEq(uint256(o.remaining), 6, "remaining");
        _assertIds(exchange.activeOrderIds(h), _ids1(askId), "on the book");

        _fund(buyer2, 100 * USD);
        vm.startPrank(buyer2);
        usdc.approve(address(exchange), 100 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientRemaining.selector, uint64(7), uint64(6)));
        exchange.buy(askId, 7, 100 * USD);
        exchange.buy(askId, 6, 100 * USD);
        vm.stopPrank();

        o = exchange.getOrder(askId);
        assertFalse(o.active, "filled");
        assertEq(uint256(o.remaining), 0, "remaining");
        assertEq(exchange.activeOrderIds(h).length, 0, "off the book");
        assertEq(uint256(_position(h, dcG2).lots), 10, "one position");
        assertEq(uint256(_position(h, dcG2).notional), 18 * USD, "position notional");
        assertEq(exchange.sellersOf(h).length, 1, "listed once");
        assertEq(_units(buyer1, h), 4, "buyer1");
        assertEq(_units(buyer2, h), 6, "buyer2");
        assertEq(_bal(buyer2), 100 * USD - 11_448_000, "6 lots: $10.80 + $0.648");
    }

    function test_buy_sellersListedInOrderOfFirstFill() public {
        _trade(dcG2, h, P300, 1, buyer1);
        _trade(dcG1, h, 3_005_000, 2, buyer2);
        _trade(dcG2, h, 3_010_000, 3, buyer3);
        address[] memory sellers = exchange.sellersOf(h);
        assertEq(sellers.length, 2, "two sellers");
        assertEq(sellers[0], dcG2, "first");
        assertEq(sellers[1], dcG1, "second");
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.sellerCount), 2, "count");
        assertEq(uint256(b.primaryLots), 6, "lots");
        assertEq(uint256(_position(h, dcG2).lots), 4, "dcG2 lots");
        // 1 × $1.80 + 3 × $1.806
        assertEq(uint256(_position(h, dcG2).notional), 1_800_000 + 5_418_000, "dcG2 notional at two prices");
        assertEq(uint256(b.escrow), 1_800_000 + 2 * 1_803_000 + 5_418_000, "escrow");
    }

    function test_buy_reverts() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 2);
        uint256 bidId = _placeBid(buyer3, h, P300, 1);
        _fund(buyer1, 10 * USD);
        vm.prank(buyer1);
        usdc.approve(address(exchange), 10 * USD);

        vm.startPrank(dcG2);
        vm.expectRevert(ICapacityExchange.SelfTrade.selector);
        exchange.buy(askId, 1, 10 * USD);
        vm.stopPrank();

        vm.startPrank(buyer1);
        vm.expectRevert(ICapacityExchange.ZeroAmount.selector);
        exchange.buy(askId, 0, 10 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.WrongSide.selector, bidId));
        exchange.buy(bidId, 1, 10 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.UnknownOrder.selector, 99));
        exchange.buy(99, 1, 10 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.SlippageExceeded.selector, 1_908_000, 1_907_999));
        exchange.buy(askId, 1, 1_907_999);
        vm.stopPrank();

        vm.prank(buyer2);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(exchange), 0, 1_908_000)
        );
        exchange.buy(askId, 1, 10 * USD);

        vm.prank(dcG2);
        exchange.cancel(askId);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.OrderInactive.selector, askId));
        vm.prank(buyer1);
        exchange.buy(askId, 1, 10 * USD);
    }

    function test_buy_primaryClosesAtStart() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 2);
        vm.warp(_series(h).start - 1);
        _buy(buyer1, askId, 1);
        vm.warp(_series(h).start);
        _fund(buyer2, 10 * USD);
        vm.startPrank(buyer2);
        usdc.approve(address(exchange), 10 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        exchange.buy(askId, 1, 10 * USD);
        vm.stopPrank();
    }

    function test_buy_primaryRechecksSellerEligibility() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 2);
        vm.prank(attestor1);
        registry.suspend(dcG2, "PROBE_FAIL");
        _fund(buyer1, 10 * USD);
        vm.startPrank(buyer1);
        usdc.approve(address(exchange), 10 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.SellerIneligible.selector, dcG2, h));
        exchange.buy(askId, 1, 10 * USD);
        vm.stopPrank();
        // the stale ask can still be cancelled by its maker
        vm.prank(dcG2);
        exchange.cancel(askId);
        assertEq(_open(dcG2), 0, "released");
    }

    function test_buy_paused() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 2);
        vm.prank(admin);
        exchange.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(buyer1);
        exchange.buy(askId, 1, 10 * USD);
    }

    function test_quoteBuy() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 10);
        (uint256 n, uint256 fee, uint256 total) = exchange.quoteBuy(askId, 10);
        assertEq(n, 18 * USD, "primary notional");
        assertEq(fee, 1_080_000, "primary 6%");
        assertEq(total, 19_080_000, "total");
        _buy(buyer1, askId, 10);
        uint256 resaleId = _placeResaleAsk(buyer1, h, P300, 10);
        (n, fee, total) = exchange.quoteBuy(resaleId, 4);
        assertEq(n, 7_200_000, "resale notional");
        assertEq(fee, 36_000, "resale 50 bps");
        assertEq(total, 7_236_000, "total");
        uint256 bidId = _placeBid(buyer2, h, P300, 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.WrongSide.selector, bidId));
        exchange.quoteBuy(bidId, 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.UnknownOrder.selector, 42));
        exchange.quoteBuy(42, 1);
    }

    // ── Resale buys ─────────────────────────────────────────────────────────────────────

    function test_buy_resale_feesBothSidesAndNoPrint() public {
        _trade(dcG2, h, P300, 5, buyer1);
        uint256 resaleId = _placeResaleAsk(buyer1, h, P300, 2);
        (uint32 printsBefore,, uint128 volumeBefore,,) = index.periodStats(keyG2, index.currentPeriod());
        uint256 vaultBefore = _bal(address(vault));
        uint256 treasuryBefore = _bal(treasury);
        uint256 sellerBefore = _bal(buyer1);

        // 2 lots × $1.80 = $3.60; 50 bps each side = $0.018, of which 40 bps ($0.0144) is levy
        _fund(buyer2, 3_618_000);
        vm.prank(buyer2);
        usdc.approve(address(exchange), 3_618_000);
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.Trade(h, resaleId, buyer2, buyer1, Source.Resale, P300, 2, 3_600_000, 18_000, 18_000);
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.LevyReceived(address(exchange), 28_800, "RESALE_FEE");
        vm.prank(buyer2);
        exchange.buy(resaleId, 2, 3_618_000);

        assertEq(_bal(buyer2), 0, "buyer paid notional + 50 bps");
        assertEq(_bal(buyer1) - sellerBefore, 3_582_000, "seller got notional - 50 bps");
        assertEq(_bal(address(vault)) - vaultBefore, 28_800, "levy both sides");
        assertEq(_bal(treasury) - treasuryBefore, 7_200, "10 bps both sides");
        assertEq(_units(buyer2, h), 2, "units released from escrow");
        assertEq(_units(address(exchange), h), 0, "escrow empty");
        (uint32 printsAfter,, uint128 volumeAfter,,) = index.periodStats(keyG2, index.currentPeriod());
        assertEq(uint256(printsAfter), uint256(printsBefore), "no print for resale");
        assertEq(uint256(volumeAfter), uint256(volumeBefore), "no volume for resale");
        assertEq(uint256(_book(h).primaryLots), 5, "no new primary lots");
        assertEq(uint256(_position(h, dcG2).lots), 5, "no new obligation");
        assertEq(token.totalSupply(h), 5, "no new units");
    }

    function test_buy_resaleOpenUntilEnd() public {
        _trade(dcG2, h, P300, 5, buyer1);
        uint256 resaleId = _placeResaleAsk(buyer1, h, P300, 5);
        _warpToStart(h);
        _buy(buyer2, resaleId, 1); // during delivery
        vm.warp(_series(h).end - 1);
        _buy(buyer2, resaleId, 1);
        _warpToEnd(h);
        _fund(buyer2, 10 * USD);
        vm.startPrank(buyer2);
        usdc.approve(address(exchange), 10 * USD);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        exchange.buy(resaleId, 1, 10 * USD);
        vm.stopPrank();
        assertEq(_units(buyer2, h), 2, "two bought");
    }

    // ── Bids: primary and resale fills ──────────────────────────────────────────────────

    function test_sell_primaryIntoBid() public {
        uint256 bidId = _placeBid(buyer1, h, P300, 5); // lock $9.54
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.Trade(h, bidId, buyer1, dcG2, Source.Primary, P300, 2, 3_600_000, 216_000, 0);
        vm.expectEmit(true, true, false, true, address(index));
        emit IComputePriceIndex.PrintRecorded(
            keyG2, uint64(T0 / INDEX_PERIOD), P300, uint128(2 * H_LOT_DTOK), buyer1, dcG2, address(exchange)
        );
        _sell(dcG2, bidId, 2, Source.Primary);

        assertEq(exchange.bidLock(bidId), 5_724_000, "lock minus 2 x ($1.80 + $0.108)");
        assertEq(_bal(buyer1), 0, "no surplus under unchanged parameters");
        assertEq(_units(buyer1, h), 2, "minted to the bidder");
        assertEq(uint256(_position(h, dcG2).notional), 3_600_000, "seller position");
        assertEq(_open(dcG2), 3_600_000, "open notional grows with a primary sell");
        assertEq(vault.totalLevies(), 14_400, "levy");
        assertEq(_bal(treasury), 201_600, "treasury");
        assertEq(uint256(_book(h).escrow), 3_600_000, "escrow");

        _sell(dcG1, bidId, 3, Source.Primary); // the last fill takes the whole remaining lock
        assertEq(exchange.bidLock(bidId), 0, "lock used up");
        assertFalse(exchange.getOrder(bidId).active, "bid filled");
        assertEq(exchange.sellersOf(h).length, 2, "two sellers");
        assertEq(_bal(address(exchange)), 10_100 * USD + 9 * USD, "collateral + escrow of 5 lots");
    }

    function test_sell_primaryChecksCollateralAndEligibility() public {
        uint256 bidId = _placeBid(buyer1, h, P300, 5);
        address bare = _newProvider("bare", ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientCollateral.selector, 0, 5_000 * USD));
        vm.prank(bare);
        exchange.sell(bidId, 1, Source.Primary);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.SellerIneligible.selector, localG4, h));
        vm.prank(localG4);
        exchange.sell(bidId, 1, Source.Primary);
        vm.warp(_series(h).start);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        vm.prank(dcG2);
        exchange.sell(bidId, 1, Source.Primary);
    }

    function test_sell_resaleRefundsTheFeeDifference() public {
        _trade(dcG2, h, P300, 4, buyer2);
        // bid 3 lots at $3.10: notional $5.58, lock $5.58 + 6% = $5.9148
        uint256 bidId = _placeBid(buyer1, h, 3_100_000, 3);
        assertEq(exchange.bidLock(bidId), 5_914_800, "lock");
        uint256 vaultBefore = _bal(address(vault));
        uint256 treasuryBefore = _bal(treasury);

        // 2 lots resale: notional $3.72; the lock's share is $3.72 + 6% = $3.9432; the bidder pays
        // $3.72 + 50 bps = $3.7386 and $0.2046 comes back at once
        vm.prank(buyer2);
        token.setApprovalForAll(address(exchange), true);
        vm.expectEmit(true, true, true, true, address(exchange));
        emit ICapacityExchange.Trade(h, bidId, buyer1, buyer2, Source.Resale, 3_100_000, 2, 3_720_000, 18_600, 18_600);
        vm.prank(buyer2);
        exchange.sell(bidId, 2, Source.Resale);

        assertEq(_bal(buyer1), 204_600, "fee difference refunded to the bidder");
        assertEq(exchange.bidLock(bidId), 5_914_800 - 3_943_200, "lock share consumed");
        assertEq(_bal(buyer2), 3_701_400, "seller got notional - 50 bps");
        assertEq(_bal(address(vault)) - vaultBefore, 29_760, "levy both sides");
        assertEq(_bal(treasury) - treasuryBefore, 7_440, "10 bps both sides");
        assertEq(_units(buyer1, h), 2, "units delivered to the bidder");
        assertEq(_units(buyer2, h), 2, "seller keeps the rest");
        assertEq(uint256(_book(h).primaryLots), 4, "no new primary lots");

        // the final fill takes the whole remaining lock: 1 lot resale pays $1.86 + $0.0093
        _sell(buyer2, bidId, 1, Source.Resale);
        assertEq(exchange.bidLock(bidId), 0, "lock used up");
        assertEq(_bal(buyer1), 204_600 + 1_971_600 - 1_869_300, "remaining lock minus cost refunded");
    }

    function test_sell_resaleWindowAndUnits() public {
        _trade(dcG2, h, P300, 2, buyer2);
        uint256 bidId = _placeBid(buyer1, h, P300, 5);
        vm.expectRevert(
            abi.encodeWithSelector(IERC1155Errors.ERC1155MissingApprovalForAll.selector, address(exchange), buyer2)
        );
        vm.prank(buyer2);
        exchange.sell(bidId, 1, Source.Resale);
        vm.prank(buyer3);
        token.setApprovalForAll(address(exchange), true);
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InsufficientBalance.selector, buyer3, 0, 1, h));
        vm.prank(buyer3);
        exchange.sell(bidId, 1, Source.Resale);
        _warpToStart(h);
        _sell(buyer2, bidId, 1, Source.Resale); // during delivery
        _warpToEnd(h);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.TradingClosed.selector, h));
        vm.prank(buyer2);
        exchange.sell(bidId, 1, Source.Resale);
    }

    function test_sell_reverts() public {
        uint256 askId = _placeAsk(dcG2, h, P300, 1);
        uint256 bidId = _placeBid(buyer1, h, P300, 2);
        vm.expectRevert(ICapacityExchange.SelfTrade.selector);
        vm.prank(buyer1);
        exchange.sell(bidId, 1, Source.Resale);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.WrongSide.selector, askId));
        vm.prank(dcG1);
        exchange.sell(askId, 1, Source.Primary);
        vm.expectRevert(ICapacityExchange.ZeroAmount.selector);
        vm.prank(dcG1);
        exchange.sell(bidId, 0, Source.Primary);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientRemaining.selector, uint64(3), uint64(2)));
        vm.prank(dcG1);
        exchange.sell(bidId, 3, Source.Primary);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.UnknownOrder.selector, 77));
        vm.prank(dcG1);
        exchange.sell(77, 1, Source.Primary);
        vm.prank(admin);
        exchange.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(dcG1);
        exchange.sell(bidId, 1, Source.Primary);
    }

    function test_bidLock_finalFillTakesTheRoundingDust() public {
        // a fee rate that does not divide evenly: 333 bps on a G4 H lot at $0.001 ($0.0006 notional)
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = 333;
        _setParams(p);
        _setReference(DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0), 1_000); // the tick is the market here
        uint256 bidId = _placeBid(buyer1, hG4, 1_000, 3);
        assertEq(exchange.bidLock(bidId), 1_800 + 59, "1,800 + floor(59.94)");
        _sell(localG4, bidId, 1, Source.Primary);
        assertEq(exchange.bidLock(bidId), 1_240, "share 600 + floor(19.98)");
        _sell(localG4, bidId, 1, Source.Primary);
        assertEq(exchange.bidLock(bidId), 621, "share 619");
        _sell(localG4, bidId, 1, Source.Primary);
        assertEq(exchange.bidLock(bidId), 0, "the last fill empties the lock");
        assertEq(_bal(buyer1), 2, "rounding dust refunded, never stranded");
        assertEq(uint256(_position(hG4, localG4).notional), 1_800, "notional is exact across fills");
    }

    function test_bidLock_feeCutAfterPlacementIsRefunded() public {
        uint256 bidId = _placeBid(buyer1, h, P300, 1); // lock 1,908,000 at 600 bps
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = 300;
        _setParams(p);
        _sell(dcG2, bidId, 1, Source.Primary); // pays 1,800,000 + 54,000
        assertEq(_bal(buyer1), 54_000, "the lower current fee applies; the difference comes back");
        assertEq(_bal(treasury) + vault.totalLevies(), 54_000, "fee at the current rate");
    }

    function test_bidLock_feeRiseAfterPlacementCapsTheBidder() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = 300;
        _setParams(p);
        uint256 bidId = _placeBid(buyer1, h, P300, 2); // lock 2 × 1,854,000
        p.primaryBuyerFeeBps = 600;
        _setParams(p);
        // a primary fill would now cost 1,908,000 for a 1,854,000 share: the lock is the bidder's maximum
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.SlippageExceeded.selector, 1_908_000, 1_854_000));
        vm.prank(dcG2);
        exchange.sell(bidId, 1, Source.Primary);
        // a resale fill still fits: 1,800,000 + 9,000
        _trade(dcG1, h, P300, 1, buyer2);
        _sell(buyer2, bidId, 1, Source.Resale);
        assertEq(_bal(buyer1), 45_000, "share - cost refunded");
        vm.prank(buyer1);
        exchange.cancel(bidId);
        assertEq(_bal(buyer1), 45_000 + 1_854_000, "the rest of the lock comes back on cancel");
    }

    // ── Reentrancy ──────────────────────────────────────────────────────────────────────

    function test_reentrancyFromTheMintHookIsBlocked() public {
        ReentrantBuyer attacker = new ReentrantBuyer(exchange, usdc);
        uint256 askId = _placeAsk(dcG2, h, P300, 1);
        uint256 victimBid = _placeBid(buyer1, h, P300, 1);
        _fund(address(attacker), 10 * USD);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        attacker.buy(askId, 1, 10 * USD, victimBid);
        assertEq(exchange.bidLock(victimBid), 1_908_000, "victim untouched");
        assertTrue(exchange.getOrder(askId).active, "trade rolled back");
    }
}

contract CapacityExchangeSettlementTest is ExchangeTestBase {
    uint64 internal constant SPOT_260 = 2_600_000;
    uint64 internal constant SPOT_065 = 650_000;

    function setUp() public override {
        super.setUp();
        _depositCollateral(dcG2, 5_000 * USD);
        _depositCollateral(dcG1, 5_000 * USD);
    }

    function _claim(uint256 seriesId, address seller) internal pure returns (bytes32) {
        return keccak256(abi.encode(seriesId, seller));
    }

    /// @dev Default exposure of 500 hG4 lots at $0.62 against the $0.60 fixture reference: 300,000,000 dTok ×
    ///      (max(0, $0.60 − $0.62) + max(15% × $0.60, $0.25) + $0.000001) = $75.0003. It is above the 20% rate
    ///      ($37.20): a total default at the reference is paid from collateral alone.
    uint256 internal constant LOCAL_BIG_EXPOSURE = 75_000_300;

    /// @dev localG4 sells 500 lots of hG4 at $0.62 ($186 notional) to `buyer`, posting exactly the requirement
    ///      (its default exposure, LOCAL_BIG_EXPOSURE) as collateral.
    function _localBigTrade(address buyer) internal {
        _depositCollateral(localG4, LOCAL_BIG_EXPOSURE);
        _trade(localG4, hG4, P062, 500, buyer);
        assertEq(_required(localG4), LOCAL_BIG_EXPOSURE, "fully used collateral");
    }

    // ── Rulebook settlements ────────────────────────────────────────────────────────────

    function test_settle_fullDelivery() public {
        _trade(dcG2, h, P245, 10, buyer1); // $14.70 notional
        _warpToEnd(h);
        _report(h, dcG2, 10_000, P245);
        uint256 treasuryBefore = _bal(treasury);
        uint256 leviesBefore = vault.totalLevies();

        // payout = $14.70 − 3% = $14.259; levy 40 bps = $0.0588; treasury $0.3822
        vm.expectEmit(true, true, false, true, address(exchange));
        emit ICapacityExchange.SellerSettled(h, dcG2, 10_000, 14_259_000, 0, 0, 0, 0, 0, false);
        vm.expectEmit(true, false, false, true, address(exchange));
        emit ICapacityExchange.SeriesFinalized(h, 0, 10);
        vm.prank(stranger); // settlement is permissionless; the payout still goes to the seller
        exchange.settleSeller(h, dcG2);

        assertEq(_bal(dcG2), 14_259_000, "seller paid delivered - fee");
        assertEq(_bal(stranger), 0, "caller gets nothing");
        assertEq(_bal(treasury) - treasuryBefore, 382_200, "treasury");
        assertEq(vault.totalLevies() - leviesBefore, 58_800, "seller-fee levy");
        Position memory p = _position(h, dcG2);
        assertTrue(p.settled, "settled");
        assertFalse(p.defaulted, "reported");
        assertEq(uint256(p.deliveredBps), 10_000, "d");
        assertEq(uint256(p.sellerPayout), 14_259_000, "payout");
        assertEq(uint256(p.refund) + p.imbalance + p.collateralSlashed + p.vaultCovered, 0, "nothing owed");
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.escrow), 0, "escrow released");
        assertEq(uint256(b.buyerPool), 0, "nothing for holders");
        assertEq(uint256(b.settledLots), 10, "settled lots");
        assertEq(uint256(b.settledSellers), 1, "settled sellers");
        assertTrue(b.finalized, "finalized");
        assertEq(_open(dcG2), 0, "obligation closed");
        assertEq(_deposited(dcG2), 5_000 * USD, "collateral intact");
        assertEq(_redeem(buyer1, h, 10), 0, "redeems for nothing");
        assertEq(_units(buyer1, h), 0, "units burned");
    }

    function test_settle_partialDelivery_collateralPaysTheImbalance() public {
        _trade(dcG2, h, P245, 10, buyer1); // $14.70 at VWAP $2.45
        _warpToEnd(h);
        _report(h, dcG2, 8_200, SPOT_260);
        // delivered $12.054, refund $2.646, fee 3% = $0.36162 (levy $0.048216), payout $11.69238
        // shortfall 18% × 6,000,000 = 1,080,000 dTok; A = max(15% × $2.60, $0.25) = $0.39;
        // IP = ($2.60 − $2.45) + $0.39 = $0.54 → imbalance $0.5832, all from collateral
        vm.expectEmit(true, true, false, true, address(exchange));
        emit ICapacityExchange.SellerSettled(h, dcG2, 8_200, 11_692_380, 2_646_000, 583_200, 583_200, 0, 0, false);
        _settle(h, dcG2);

        assertEq(_bal(dcG2), 11_692_380, "payout");
        assertEq(_deposited(dcG2), 5_000 * USD - 583_200, "collateral slashed");
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.buyerPool), 3_229_200, "refund + imbalance");
        assertEq(vault.totalCovered(), 0, "the fund was not needed");
        (bool processed,) = vault.claimOf(_claim(h, dcG2));
        assertFalse(processed, "no claim filed");
        Position memory p = _position(h, dcG2);
        assertEq(uint256(p.refund), 2_646_000, "refund");
        assertEq(uint256(p.imbalance), 583_200, "imbalance");
        assertEq(uint256(p.collateralSlashed), 583_200, "slashed");
        assertEq(_redeem(buyer1, h, 10), 3_229_200, "holder receives refund + imbalance");
        assertEq(_bal(buyer1), 3_229_200, "paid");
    }

    function test_settle_collateralExhausted_vaultCovers() public {
        _fundVault(lp, 50_000 * USD);
        _localBigTrade(buyer1);
        _warpToEnd(hG4);
        _report(hG4, localG4, 0, SPOT_065);
        // nothing delivered: refund $186; shortfall 300,000,000 dTok; A = max(15% × $0.65, $0.25) = $0.25
        // (floor); IP = ($0.65 − $0.62) + $0.25 = $0.28 → imbalance $84: the collateral posted for the default
        // exposure at the reference ($75.0003) first, the fund the $8.9997 the spot moved above it
        vm.expectEmit(true, true, false, true, address(vault));
        emit IAssuranceVault.Covered(_claim(hG4, localG4), address(exchange), 8_999_700, 8_999_700);
        vm.expectEmit(true, true, false, true, address(exchange));
        emit ICapacityExchange.SellerSettled(
            hG4, localG4, 0, 0, 186_000_000, 84_000_000, LOCAL_BIG_EXPOSURE, 8_999_700, 0, false
        );
        _settle(hG4, localG4);

        assertEq(_deposited(localG4), 0, "collateral exhausted");
        assertEq(exchange.exposureOf(localG4), 0, "exposure released with the position");
        assertEq(uint256(_book(hG4).buyerPool), 270_000_000, "refund + collateral + cover");
        assertEq(vault.totalCovered(), 8_999_700, "fund paid the rest");
        (bool processed, uint256 paid) = vault.claimOf(_claim(hG4, localG4));
        assertTrue(processed, "claim processed");
        assertEq(paid, 8_999_700, "claim amount");
        assertEq(uint256(_position(hG4, localG4).vaultCovered), 8_999_700, "recorded");
        assertEq(_bal(address(vault)), 50_000 * USD + 744_000 - 8_999_700, "fund: levies in, cover out");
        assertEq(_redeem(buyer1, hG4, 500), 270_000_000, "holder made whole for the imbalance");
    }

    function test_settle_smallFund_leavesAnUncoveredRemainder() public {
        _fundVault(lp, 40 * USD);
        _localBigTrade(buyer1);
        // fund = $40 + $0.744 buyer-fee levy = $40.744 → cap 15% = $6.1116 < $8.9997 requested
        assertEq(vault.coverCap(), 6_111_600, "cap");
        _warpToEnd(hG4);
        _report(hG4, localG4, 0, SPOT_065);
        vm.expectEmit(true, true, false, true, address(exchange));
        emit ICapacityExchange.SellerSettled(
            hG4, localG4, 0, 0, 186_000_000, 84_000_000, LOCAL_BIG_EXPOSURE, 6_111_600, 2_888_100, false
        );
        _settle(hG4, localG4);
        assertEq(uint256(_book(hG4).buyerPool), 267_111_900, "uncovered part is not in the pool");
        Position memory p = _position(hG4, localG4);
        assertEq(uint256(p.imbalance), 84_000_000, "owed in full");
        assertEq(uint256(p.vaultCovered), 6_111_600, "covered up to the cap");
        assertEq(vault.totalCovered(), 6_111_600, "fund");
    }

    function test_settle_levyOnlyFund_coversUpToItsCap() public {
        _localBigTrade(buyer1);
        _warpToEnd(hG4);
        _report(hG4, localG4, 0, SPOT_065);
        _settle(hG4, localG4);
        // nothing delivered: IP = ($0.65 − $0.62) + $0.25 on 300,000,000 dTok = $84; collateral pays $75.0003;
        // only the buyer-fee levy ($0.744) sits in the fund: cap 15% = $0.1116; $8.8881 stays uncovered
        Position memory p = _position(hG4, localG4);
        assertEq(uint256(p.imbalance), 84_000_000, "imbalance");
        assertEq(uint256(p.collateralSlashed), LOCAL_BIG_EXPOSURE, "collateral exhausted");
        assertEq(uint256(p.vaultCovered), 111_600, "cap on the levy-only fund");
        assertEq(uint256(p.imbalance) - p.collateralSlashed - p.vaultCovered, 8_888_100, "uncovered");
        assertEq(
            uint256(_book(hG4).buyerPool), 186_000_000 + LOCAL_BIG_EXPOSURE + 111_600, "refund + collateral + cover"
        );
        assertTrue(_book(hG4).finalized, "finalized regardless");
    }

    function test_settle_mixedSeries_100_82_40() public {
        // SPEC §9 step 3: one series, three sellers, two buyers
        _fundVault(lp, 50_000 * USD);
        _trade(dcG2, hG4, P062, 100, buyer1); // $37.20
        _trade(dcG1, hG4, 630_000, 100, buyer2); // $37.80
        _depositCollateral(localG4, LOCAL_BIG_EXPOSURE); // the default exposure of 500 lots at the reference
        uint256 localAsk = _placeAsk(localG4, hG4, P062, 500); // $186
        _buy(buyer1, localAsk, 300);
        _buy(buyer2, localAsk, 200);
        assertEq(exchange.sellersOf(hG4).length, 3, "three sellers");

        _warpToEnd(hG4);
        _report(hG4, dcG2, 10_000, SPOT_065);
        _report(hG4, dcG1, 8_200, SPOT_065);
        _report(hG4, localG4, 4_000, SPOT_065);

        _settle(hG4, dcG2);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.NotFinalized.selector, hG4));
        vm.prank(buyer1);
        exchange.redeem(hG4, 1);
        _settle(hG4, dcG1);
        assertFalse(_book(hG4).finalized, "one seller left");
        _settle(hG4, localG4);

        // dcG1: refund $6.804; IP = ($0.65 − $0.63) + $0.25 = $0.27 on 10,800,000 dTok = $2.916 (collateral)
        Position memory p1 = _position(hG4, dcG1);
        assertEq(uint256(p1.refund), 6_804_000, "dcG1 refund");
        assertEq(uint256(p1.imbalance), 2_916_000, "dcG1 imbalance");
        assertEq(uint256(p1.collateralSlashed), 2_916_000, "dcG1 paid from collateral");
        // localG4: IP = ($0.65 − $0.62) + $0.25 on 180,000,000 dTok = $50.40, inside the collateral posted for
        // its default exposure, so the fund pays nothing (the pool is the same as when it covered part of it)
        Position memory pl = _position(hG4, localG4);
        assertEq(uint256(pl.collateralSlashed), 50_400_000, "local collateral pays the imbalance");
        assertEq(uint256(pl.vaultCovered), 0, "fund not needed");

        SeriesBook memory b = _book(hG4);
        assertTrue(b.finalized, "finalized");
        assertEq(uint256(b.buyerPool), 171_720_000, "pool");
        assertEq(uint256(b.primaryLots), 700, "lots");
        // pro rata over the series: buyer1 holds 400, buyer2 300
        assertEq(_redeem(buyer1, hG4, 400), 98_125_714, "buyer1 = floor(pool * 400 / 700)");
        assertEq(_redeem(buyer2, hG4, 300), 73_594_285, "buyer2 = floor(pool * 300 / 700)");
        b = _book(hG4);
        assertEq(uint256(b.redeemedLots), 700, "all redeemed");
        assertEq(uint256(b.redeemedAmount), 171_719_999, "1 base unit of dust stays");
        assertEq(token.totalSupply(hG4), 0, "burned");
    }

    function test_settle_spotBelowContractPrice_chargesTheAdderOnly() public {
        _trade(dcG2, h, P245, 10, buyer1);
        _warpToEnd(h);
        _report(h, dcG2, 8_200, 2_000_000);
        _settle(h, dcG2);
        // A = max(15% × $2.00, $0.25) = $0.30; IP = 0 + $0.30 on 1,080,000 dTok = $0.324
        assertEq(uint256(_position(h, dcG2).imbalance), 324_000, "adder only");
    }

    function test_settle_zeroDelivery() public {
        _trade(dcG2, h, P245, 10, buyer1);
        _warpToEnd(h);
        _report(h, dcG2, 0, P245);
        _settle(h, dcG2);
        // nothing delivered: no payout, no seller fee; A = 15% × $2.45 = $0.3675 on 6,000,000 dTok = $2.205
        Position memory p = _position(h, dcG2);
        assertEq(uint256(p.sellerPayout), 0, "no payout");
        assertEq(uint256(p.refund), 14_700_000, "full refund");
        assertEq(uint256(p.imbalance), 2_205_000, "imbalance on all of it");
        assertEq(_bal(dcG2), 0, "nothing paid");
        assertEq(uint256(_book(h).buyerPool), 16_905_000, "pool");
    }

    function test_settle_usesParametersInForceAtSettlement() public {
        _trade(dcG2, h, P245, 10, buyer1);
        ExchangeParams memory p = _defaultExchangeParams();
        p.primarySellerFeeBps = 200;
        _setParams(p);
        _warpToEnd(h);
        _report(h, dcG2, 10_000, P245);
        _settle(h, dcG2);
        assertEq(_bal(dcG2), 14_700_000 - 294_000, "2% seller fee");
    }

    // ── Timing and defaults ─────────────────────────────────────────────────────────────

    function test_settle_windowNotEnded() public {
        _trade(dcG2, h, P245, 1, buyer1);
        vm.warp(_series(h).end - 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.WindowNotEnded.selector, h));
        exchange.settleSeller(h, dcG2);
    }

    function test_settle_defaultAfterGrace_asFullDelivery() public {
        _trade(dcG2, h, P245, 10, buyer1);
        uint256 end = _series(h).end;
        vm.warp(end);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.ReportPending.selector, h, dcG2, end + 1 hours));
        exchange.settleSeller(h, dcG2);
        vm.warp(end + 1 hours - 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.ReportPending.selector, h, dcG2, end + 1 hours));
        exchange.settleSeller(h, dcG2);
        vm.warp(end + 1 hours);
        vm.expectEmit(true, true, false, true, address(exchange));
        emit ICapacityExchange.SellerSettled(h, dcG2, 10_000, 14_259_000, 0, 0, 0, 0, 0, true);
        exchange.settleSeller(h, dcG2);
        Position memory p = _position(h, dcG2);
        assertTrue(p.defaulted, "settled by grace expiry");
        assertEq(uint256(p.deliveredBps), 10_000, "treated as full delivery");
        assertEq(_bal(dcG2), 14_259_000, "paid as delivered");
    }

    function test_settle_lateReportStillWins() public {
        _trade(dcG2, h, P245, 10, buyer1);
        vm.warp(_series(h).end + 2 hours);
        _report(h, dcG2, 5_000, P245);
        _settle(h, dcG2);
        Position memory p = _position(h, dcG2);
        assertFalse(p.defaulted, "report present");
        assertEq(uint256(p.deliveredBps), 5_000, "report used");
    }

    function test_settle_graceFollowsTheParameters() public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.reportGrace = 3 days; // mainnet value
        _setParams(p);
        _trade(dcG2, h, P245, 1, buyer1);
        uint256 end = _series(h).end;
        vm.warp(end + 3 days - 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.ReportPending.selector, h, dcG2, end + 3 days));
        exchange.settleSeller(h, dcG2);
        vm.warp(end + 3 days);
        exchange.settleSeller(h, dcG2);
    }

    function test_settle_reverts() public {
        _trade(dcG2, h, P245, 1, buyer1);
        _warpToEnd(h);
        _report(h, dcG2, 10_000, P245);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.NoPosition.selector, h, stranger));
        exchange.settleSeller(h, stranger);
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, 999));
        exchange.settleSeller(999, dcG2);
        _settle(h, dcG2);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.AlreadySettled.selector, h, dcG2));
        exchange.settleSeller(h, dcG2);
    }

    // ── Redemption ──────────────────────────────────────────────────────────────────────

    function test_redeem_proRataExact() public {
        uint256 askId = _placeAsk(dcG2, h, P245, 10);
        _buy(buyer1, askId, 3);
        _buy(buyer2, askId, 7);
        _warpToEnd(h);
        _report(h, dcG2, 8_200, SPOT_260);
        _settle(h, dcG2);
        // pool $3.2292 over 10 lots
        vm.expectEmit(true, true, false, true, address(exchange));
        emit ICapacityExchange.Redeemed(h, buyer1, 3, 968_760);
        assertEq(_redeem(buyer1, h, 3), 968_760, "3/10");
        assertEq(_redeem(buyer2, h, 7), 2_260_440, "7/10");
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.redeemedAmount), uint256(b.buyerPool), "no dust");
        assertEq(uint256(b.redeemedLots), 10, "all lots");
    }

    function test_redeem_dustIsBoundedByTheNumberOfRedemptions() public {
        uint256 askId = _placeAsk(dcG2, h, P245, 3);
        _buy(buyer1, askId, 1);
        _buy(buyer2, askId, 1);
        _buy(buyer3, askId, 1);
        _warpToEnd(h);
        _report(h, dcG2, 8_201, SPOT_260);
        _settle(h, dcG2);
        // refund 793,359 + imbalance floor(323,820 × 0.54) = 174,862 → pool 968,221 = 3 × 322,740 + 1
        assertEq(uint256(_book(h).buyerPool), 968_221, "pool");
        assertEq(_redeem(buyer1, h, 1), 322_740, "floor");
        assertEq(_redeem(buyer2, h, 1), 322_740, "floor");
        assertEq(_redeem(buyer3, h, 1), 322_740, "floor");
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.buyerPool) - b.redeemedAmount, 1, "dust < number of redemptions");
        assertEq(
            _bal(address(exchange)) - _deposited(dcG2) - _deposited(dcG1), 1, "beyond collateral, only the dust is left"
        );
    }

    function test_redeem_inParts_tracksLotsAndAmount() public {
        _trade(dcG2, h, P245, 10, buyer1);
        _warpToEnd(h);
        _report(h, dcG2, 8_200, SPOT_260);
        _settle(h, dcG2);
        _redeem(buyer1, h, 4);
        SeriesBook memory b = _book(h);
        assertEq(uint256(b.redeemedLots), 4, "redeemed lots");
        assertEq(uint256(b.redeemedAmount), 1_291_680, "4/10 of the pool");
        assertEq(token.totalSupply(h) + b.redeemedLots, b.primaryLots, "supply + redeemed == primary lots");
        _redeem(buyer1, h, 6);
        b = _book(h);
        assertEq(token.totalSupply(h) + b.redeemedLots, b.primaryLots, "still");
        assertEq(uint256(b.redeemedAmount), 3_229_200, "everything");
    }

    function test_redeem_reverts() public {
        _trade(dcG2, h, P245, 3, buyer1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.NotFinalized.selector, h));
        vm.prank(buyer1);
        exchange.redeem(h, 1);
        _warpToEnd(h);
        _report(h, dcG2, 9_000, P245);
        _settle(h, dcG2);
        vm.expectRevert(ICapacityExchange.ZeroAmount.selector);
        vm.prank(buyer1);
        exchange.redeem(h, 0);
        // more than the series sold: refused before any burn
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.InsufficientRemaining.selector, 4, 3));
        vm.prank(buyer1);
        exchange.redeem(h, 4);
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InsufficientBalance.selector, stranger, 0, 1, h));
        vm.prank(stranger);
        exchange.redeem(h, 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityExchange.NotFinalized.selector, hG4));
        vm.prank(buyer1);
        exchange.redeem(hG4, 1); // a series without trades never finalizes
    }

    function test_redeem_byWhoeverHoldsTheUnits() public {
        _trade(dcG2, h, P245, 5, buyer1);
        vm.prank(buyer1);
        token.safeTransferFrom(buyer1, buyer3, h, 2, "");
        // units sitting in a resale ask come back on cancel and redeem like any other
        uint256 resaleId = _placeResaleAsk(buyer1, h, 2_500_000, 3);
        _warpToEnd(h);
        _report(h, dcG2, 8_000, P245);
        _settle(h, dcG2);
        uint256 pool = _book(h).buyerPool;
        assertEq(_redeem(buyer3, h, 2), (pool * 2) / 5, "transferee redeems");
        vm.prank(buyer1);
        exchange.cancel(resaleId);
        assertEq(_redeem(buyer1, h, 3), (pool * 3) / 5, "escrowed units after cancel");
    }

    // ── Pause semantics ─────────────────────────────────────────────────────────────────

    function test_pause_blocksOnlyNewRisk() public {
        uint256 askId = _placeAsk(dcG2, h, P245, 4);
        _buy(buyer1, askId, 2);
        uint256 bidId = _placeBid(buyer2, h, P245, 1);
        vm.prank(admin);
        exchange.pause();

        // new risk is refused
        vm.startPrank(dcG2);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        exchange.placeAsk(h, P245, 1, Source.Primary);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        exchange.sell(bidId, 1, Source.Primary);
        vm.stopPrank();
        vm.startPrank(buyer1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        exchange.placeBid(h, P245, 1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        exchange.buy(askId, 1, 10 * USD);
        vm.stopPrank();

        // every exit still works
        vm.prank(dcG2);
        exchange.cancel(askId);
        vm.prank(buyer2);
        exchange.cancel(bidId);
        assertEq(_bal(buyer2), 1_558_200, "bid refunded");
        _depositCollateral(dcG2, 1 * USD);
        vm.prank(dcG2);
        exchange.withdrawCollateral(1 * USD);
        _warpToEnd(h);
        _report(h, dcG2, 9_000, P245);
        _settle(h, dcG2);
        assertTrue(_book(h).finalized, "settled while paused");
        assertGt(_redeem(buyer1, h, 2), 0, "redeemed while paused");
        assertTrue(exchange.paused(), "still paused");
    }

    // ── Accounting ──────────────────────────────────────────────────────────────────────

    function test_accounting_balanceCoversEveryClaim() public {
        _fundVault(lp, 1_000 * USD);
        _depositCollateral(localG4, LOCAL_BIG_EXPOSURE);
        uint256 ask1 = _placeAsk(dcG2, h, P245, 6);
        _buy(buyer1, ask1, 4);
        _trade(localG4, hG4, P062, 500, buyer2);
        uint256 bid = _placeBid(buyer3, h, 2_400_000, 5);
        _sell(dcG1, bid, 2, Source.Primary);
        uint256 resale = _placeResaleAsk(buyer1, h, 2_500_000, 1);
        _buy(buyer3, resale, 1);

        uint256[] memory ids = new uint256[](2);
        ids[0] = h;
        ids[1] = hG4;
        address[] memory sellers = new address[](3);
        sellers[0] = dcG2;
        sellers[1] = dcG1;
        sellers[2] = localG4;
        assertEq(_bal(address(exchange)), _accounted(ids, sellers), "exact before settlement");

        _warpToEnd(h);
        _report(h, dcG2, 7_500, 2_700_000);
        _report(h, dcG1, 10_000, 2_700_000);
        _report(hG4, localG4, 4_000, SPOT_065);
        _settle(h, dcG2);
        _settle(h, dcG1);
        _settle(hG4, localG4);
        assertEq(_bal(address(exchange)), _accounted(ids, sellers), "exact after settlement");
        _redeem(buyer1, h, 3);
        _redeem(buyer2, hG4, 500);
        // redemption dust stays inside the unredeemed pool, so the books stay exact
        assertEq(_bal(address(exchange)), _accounted(ids, sellers), "exact after redemptions");
    }

    // ── Fuzz ────────────────────────────────────────────────────────────────────────────

    function testFuzz_primaryTrade_moneyFlows(uint256 priceSeed, uint256 lotsSeed) public {
        // $1.715 (70% of the $2.45 reference) .. $20 on the G2 tick
        uint64 price = uint64(bound(priceSeed, 343, 4_000)) * 5_000;
        uint64 lots = uint64(bound(lotsSeed, 1, 1_000));
        uint256 n = DGT.notional(price, lots, H_LOT_DTOK);
        _depositCollateral(dcG2, n); // ≥ 10% of the ask, never below $5,000 + n
        uint256 askId = _placeAsk(dcG2, h, price, lots);
        uint256 exchangeBefore = _bal(address(exchange));
        uint256 total = _buy(buyer1, askId, lots);
        uint256 fee = (n * 600) / 10_000;
        uint256 levy = (n * 40) / 10_000;
        assertEq(total, n + fee, "buyer pays notional + 6%");
        assertEq(_bal(address(exchange)) - exchangeBefore, n, "notional escrowed");
        assertEq(_bal(address(vault)), levy, "levy");
        assertEq(_bal(treasury), fee - levy, "treasury");
        assertEq(uint256(_book(h).escrow), n, "book escrow");
        assertEq((uint256(price) * lots * H_LOT_DTOK) % 1e6, 0, "notional is exact");
    }

    function testFuzz_settlement_waterfall(
        uint256 dSeed,
        uint256 spotSeed,
        uint256 collateralSeed,
        uint256 fundSeed
    ) public {
        uint16 d = uint16(bound(dSeed, 0, 10_000));
        uint64 spot = uint64(bound(spotSeed, 0, 5_000_000));
        uint256 collateral = bound(collateralSeed, LOCAL_BIG_EXPOSURE, 160 * USD); // ≥ the requirement
        uint256 fund = bound(fundSeed, 0, 2_000 * USD);
        if (fund > 0) _fundVault(lp, fund);
        _depositCollateral(localG4, collateral);
        _trade(localG4, hG4, P062, 500, buyer1);
        _warpToEnd(hG4);
        _report(hG4, localG4, d, spot);

        SettlementMath.Outcome memory want = new SettlementMathHarness().assess(
            _params(),
            SettlementMath.Inputs({
                notional: 186_000_000,
                lots: 500,
                lotDTok: H_LOT_DTOK,
                deliveredBps: d,
                spotPrice: spot,
                collateral: collateral
            })
        );
        uint256 capBefore = vault.coverCap();
        uint256 exchangeBefore = _bal(address(exchange));
        _settle(hG4, localG4);
        Position memory p = _position(hG4, localG4);

        assertEq(uint256(p.sellerPayout) + want.sellerFee + p.refund, 186_000_000, "payout + fee + refund = notional");
        assertLe(uint256(p.sellerPayout), 186_000_000, "never more than the notional");
        assertEq(uint256(p.imbalance), want.imbalance, "imbalance");
        assertEq(uint256(p.collateralSlashed), want.imbalance < collateral ? want.imbalance : collateral, "slash");
        uint256 rest = want.imbalance - p.collateralSlashed;
        uint256 expectedCover = rest < capBefore ? rest : capBefore;
        assertEq(uint256(p.vaultCovered), expectedCover, "cover = min(rest, cap)");
        SeriesBook memory b = _book(hG4);
        assertEq(uint256(b.buyerPool), uint256(p.refund) + p.collateralSlashed + p.vaultCovered, "pool");
        assertLe(uint256(b.buyerPool), 186_000_000 + want.imbalance, "pool <= escrowed notional + imbalance");
        assertEq(_deposited(localG4), collateral - p.collateralSlashed, "collateral left");
        assertEq(
            _bal(address(exchange)),
            exchangeBefore + p.vaultCovered - p.sellerPayout - want.sellerFee,
            "cash: cover in, payout and seller fee out"
        );
    }

    function testFuzz_redeem_proRata(uint256 aSeed, uint256 bSeed, uint256 dSeed) public {
        uint64 a = uint64(bound(aSeed, 1, 300));
        uint64 b = uint64(bound(bSeed, 1, 300));
        uint256 askId = _placeAsk(dcG2, h, P245, a + b);
        _buy(buyer1, askId, a);
        _buy(buyer2, askId, b);
        _warpToEnd(h);
        _report(h, dcG2, uint16(bound(dSeed, 0, 10_000)), SPOT_260);
        _settle(h, dcG2);
        uint256 pool = _book(h).buyerPool;
        uint256 pa = _redeem(buyer1, h, a);
        uint256 pb = _redeem(buyer2, h, b);
        assertEq(pa, (pool * a) / (a + b), "buyer1 pro rata");
        assertEq(pb, (pool * b) / (a + b), "buyer2 pro rata");
        assertLe(pa + pb, pool, "never more than the pool");
        assertLe(pool - pa - pb, 1, "dust < 2 redemptions");
    }

    function testFuzz_bidLock_everyFillSequenceReturnsTheWholeLock(uint256 seed) public {
        ExchangeParams memory p = _defaultExchangeParams();
        p.primaryBuyerFeeBps = uint16(bound(seed, 50, 1_000));
        p.resaleFeeBps = uint16(bound(seed >> 16, 40, p.primaryBuyerFeeBps));
        _setParams(p);
        _setReference(DGT.indexKey(DGT.G4, DGT.EUW, DGT.D0), 1_000); // any price from the tick up is valid
        _depositCollateral(localG4, 1_000 * USD);
        _trade(dcG2, hG4, 1_000, 200, buyer2); // resale inventory for buyer2
        uint64 lots = uint64(bound(seed >> 32, 1, 60));
        uint64 price = uint64(bound(seed >> 48, 1, 5_000)) * 1_000;
        uint256 bidId = _placeBid(buyer1, hG4, price, lots);
        uint256 lock = exchange.bidLock(bidId);
        uint256 paid;
        uint64 remaining = lots;
        uint256 step;
        while (remaining > 0) {
            uint256 r = uint256(keccak256(abi.encode(seed, step++)));
            uint64 take = uint64(bound(r, 1, remaining));
            bool resale = (r >> 128) % 2 == 1;
            uint256 n = DGT.notional(price, take, H_LOT_DTOK);
            paid += n + DGT.bps(n, resale ? p.resaleFeeBps : p.primaryBuyerFeeBps);
            _sell(resale ? buyer2 : localG4, bidId, take, resale ? Source.Resale : Source.Primary);
            remaining -= take;
        }
        assertEq(exchange.bidLock(bidId), 0, "lock used up");
        assertEq(_bal(buyer1), lock - paid, "every unused base unit came back");
        assertEq(_units(buyer1, hG4), lots, "every lot delivered");
    }
}

contract SettlementMathTest is ExchangeTestBase {
    SettlementMathHarness internal harness;

    function setUp() public override {
        super.setUp();
        harness = new SettlementMathHarness();
    }

    function test_matchesTheSdkVectors() public view {
        // packages/sdk/test/dgt.test.ts › settlement: "partial delivery covered by collateral"
        SettlementMath.Outcome memory o = harness.assess(
            _defaultExchangeParams(),
            SettlementMath.Inputs({
                notional: 18_000_000,
                lots: 10,
                lotDTok: H_LOT_DTOK,
                deliveredBps: 8_200,
                spotPrice: 3_000_000,
                collateral: 25_000_000
            })
        );
        assertEq(o.delivered, 14_760_000, "delivered");
        assertEq(o.refund, 3_240_000, "refund");
        assertEq(o.sellerFee, 442_800, "seller fee");
        assertEq(o.levy, 59_040, "levy");
        assertEq(o.sellerPayout, 14_317_200, "payout");
        assertEq(o.shortfallDTok, 1_080_000, "shortfall");
        assertEq(o.imbalance, 486_000, "imbalance");
        assertEq(o.slashed, 486_000, "slashed");

        // "total failure: collateral first, then the fund, then uncovered"
        o = harness.assess(
            _defaultExchangeParams(),
            SettlementMath.Inputs({
                notional: 1_296_000_000,
                lots: 1,
                lotDTok: 432_000_000,
                deliveredBps: 0,
                spotPrice: 4_000_000,
                collateral: 25_000_000
            })
        );
        assertEq(o.delivered, 0, "delivered");
        assertEq(o.sellerPayout, 0, "payout");
        assertEq(o.refund, 1_296_000_000, "refund");
        assertEq(o.shortfallDTok, 432_000_000, "shortfall");
        assertEq(o.imbalance, 691_200_000, "imbalance");
        assertEq(o.slashed, 25_000_000, "slashed");

        // "settlement by grace expiry: full delivery at the position VWAP"
        o = harness.assess(
            _defaultExchangeParams(),
            SettlementMath.Inputs({
                notional: 18_000_000,
                lots: 10,
                lotDTok: H_LOT_DTOK,
                deliveredBps: 10_000,
                spotPrice: 3_000_000,
                collateral: 0
            })
        );
        assertEq(o.refund, 0, "refund");
        assertEq(o.sellerFee, 540_000, "seller fee");
        assertEq(o.levy, 72_000, "levy");
        assertEq(o.sellerPayout, 17_460_000, "payout");
        assertEq(o.imbalance, 0, "imbalance");
    }

    function testFuzz_identities(uint256 nSeed, uint256 lotsSeed, uint256 dSeed, uint256 spotSeed, uint256 cSeed)
        public
        view
    {
        uint256 lots = bound(lotsSeed, 1, 1e9);
        uint256 notional = bound(nSeed, 1, 1e15);
        uint256 d = bound(dSeed, 0, 10_000);
        uint256 collateral = bound(cSeed, 0, 1e15);
        SettlementMath.Outcome memory o = harness.assess(
            _defaultExchangeParams(),
            SettlementMath.Inputs({
                notional: notional,
                lots: lots,
                lotDTok: H_LOT_DTOK,
                deliveredBps: d,
                spotPrice: bound(spotSeed, 0, type(uint64).max),
                collateral: collateral
            })
        );
        assertEq(o.sellerPayout + o.sellerFee + o.refund, notional, "conservation");
        assertLe(o.levy, o.sellerFee, "levy within fee");
        assertLe(o.slashed, o.imbalance, "slash within imbalance");
        assertLe(o.slashed, collateral, "slash within collateral");
        if (d == 10_000) assertEq(o.imbalance, 0, "full delivery owes nothing");
    }
}

/// @notice Settlement against a settlement token that can refuse transfers (USDC-style blocklist).
contract CapacityExchangeBlocklistTest is ExchangeTestBase {
    function _deployUsdc() internal override {
        vm.prank(admin);
        usdc = new BlocklistUSDC();
    }

    function test_settle_refusedPayoutIsCreditedToCollateral() public {
        _depositCollateral(dcG2, 5_000 * USD);
        _depositCollateral(dcG1, 5_000 * USD);
        _trade(dcG2, h, P245, 10, buyer1);
        _trade(dcG1, h, P245, 10, buyer2);
        BlocklistUSDC(address(usdc)).setBlocked(dcG2, true);
        _warpToEnd(h);
        _report(h, dcG2, 10_000, P245);
        _report(h, dcG1, 8_200, SPOT);

        vm.expectEmit(true, true, false, true, address(exchange));
        emit CapacityExchange.PayoutCredited(h, dcG2, 14_259_000);
        _settle(h, dcG2);
        _settle(h, dcG1);
        assertTrue(_book(h).finalized, "a blocked seller cannot hold the series hostage");
        assertEq(_deposited(dcG2), 5_000 * USD + 14_259_000, "payout kept for the seller as collateral");
        assertGt(_redeem(buyer2, h, 10), 0, "holders redeem");

        // once unblocked, the seller withdraws it (nothing is open any more)
        BlocklistUSDC(address(usdc)).setBlocked(dcG2, false);
        vm.prank(dcG2);
        exchange.withdrawCollateral(5_000 * USD + 14_259_000);
        assertEq(_bal(dcG2), 5_000 * USD + 14_259_000, "withdrawn");
    }

    uint64 internal constant SPOT = 2_600_000;
}
