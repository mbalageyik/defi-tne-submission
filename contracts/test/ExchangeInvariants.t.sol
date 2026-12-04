// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./utils/Test.sol";
import {ExchangeFixtures} from "./utils/Fixtures.sol";
import {MockUSDC} from "../contracts/mocks/MockUSDC.sol";
import {ProviderRegistry} from "../contracts/registry/ProviderRegistry.sol";
import {CapacityToken} from "../contracts/exchange/CapacityToken.sol";
import {DeliveryOracle} from "../contracts/oracle/DeliveryOracle.sol";
import {AssuranceVault} from "../contracts/vault/AssuranceVault.sol";
import {CapacityExchange} from "../contracts/exchange/CapacityExchange.sol";
import {
    ExchangeParams,
    Order,
    Position,
    SeriesBook,
    Side,
    Source
} from "../contracts/interfaces/ICapacityExchange.sol";
import {Series} from "../contracts/interfaces/ICapacityToken.sol";
import {DeliveryReport} from "../contracts/interfaces/IDeliveryOracle.sol";
import {ProviderKind} from "../contracts/interfaces/IProviderRegistry.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @notice Drives CapacityExchange through random sequences of what market participants can do: the
///         operator lists hourly series and pauses or unpauses; providers post and withdraw collateral,
///         place primary asks and hit bids; buyers place bids, take asks, resell units through asks or into
///         bids, and redeem; time passes; the attestor committee reports delivery; anyone settles; an LP funds
///         the Delivery Assurance Fund.
/// @dev Every action works out from public state whether the exchange must accept it and then calls it
///      with try/catch: an action that must succeed but reverts is counted in {unexpectedReverts}; an
///      action that must fail but succeeds (a cancel by someone other than the maker, new risk while
///      paused, a settlement before the report or the grace end, a withdrawal beyond the free collateral)
///      is counted in {forbiddenSuccesses}. The invariant suite asserts both stay 0, so liveness of the
///      exits is checked along with the books.
contract ExchangeHandler is Test {
    uint256 internal constant USD = 1e6;
    uint256 internal constant MAX_SERIES = 10;
    uint64 internal constant MAX_LOTS = 40;

    // series filters
    uint8 internal constant BEFORE_START = 0; // primary trading open
    uint8 internal constant BEFORE_END = 1; // resale trading and bids open
    uint8 internal constant HELD = 2; // before end, with units outside the exchange
    uint8 internal constant SETTLING = 3; // ended, with an unsettled seller
    uint8 internal constant REDEEMING = 4; // finalized, with units outside the exchange

    // order filters
    uint8 internal constant ANY = 0;
    uint8 internal constant ASKS = 1; // asks that can be taken now
    uint8 internal constant BIDS = 2; // bids that can be hit now

    CapacityExchange public immutable exchange;
    CapacityToken public immutable token;
    MockUSDC public immutable usdc;
    DeliveryOracle public immutable oracle;
    AssuranceVault public immutable vault;
    ProviderRegistry public immutable registry;
    address public immutable admin;
    address public immutable lp;
    uint256 internal immutable attestorKey;

    address[] internal _sellers;
    address[] internal _buyers;
    mapping(bytes32 gradeAndStart => bool) internal _listed;

    /// @notice Actions that had to succeed but reverted (must stay 0).
    uint256 public unexpectedReverts;
    string public lastUnexpectedAction;
    bytes public lastUnexpectedReason;
    /// @notice Actions that had to fail but succeeded (must stay 0).
    uint256 public forbiddenSuccesses;
    string public lastForbidden;
    /// @notice Successful actions by name.
    mapping(string action => uint256) public done;
    /// @notice Redemptions per series (bounds the rounding dust a series may keep).
    mapping(uint256 seriesId => uint256) public redemptionsOf;

    constructor(
        ExchangeFixtures f,
        address[] memory sellers_,
        address[] memory buyers_,
        address lp_,
        uint256 attestorKey_
    ) {
        exchange = f.exchange();
        token = f.token();
        usdc = f.usdc();
        oracle = f.oracle();
        vault = f.vault();
        registry = f.registry();
        admin = f.admin();
        lp = lp_;
        attestorKey = attestorKey_;
        _sellers = sellers_;
        _buyers = buyers_;
        for (uint256 i = 0; i < sellers_.length; ++i) {
            vm.prank(sellers_[i]);
            usdc.approve(address(exchange), type(uint256).max);
        }
        for (uint256 i = 0; i < buyers_.length; ++i) {
            vm.startPrank(buyers_[i]);
            usdc.approve(address(exchange), type(uint256).max);
            token.setApprovalForAll(address(exchange), true);
            vm.stopPrank();
        }
        vm.prank(lp_);
        usdc.approve(address(vault), type(uint256).max);
        uint256 n = token.seriesCount();
        for (uint256 id = 1; id <= n; ++id) {
            Series memory s = token.getSeries(id);
            _listed[keccak256(abi.encode(s.grade, s.start))] = true;
        }
    }

    // ── Operator ────────────────────────────────────────────────────────────────────────

    /// @notice Lists G4.EUW.D0.H or G2.EUW.D2.H starting 1–6 hours ahead (up to MAX_SERIES series).
    function listSeries(uint256 seed) external {
        if (token.seriesCount() >= MAX_SERIES) return;
        bool g4 = seed % 2 == 0;
        uint8 grade = g4 ? DGT.G4 : DGT.G2;
        uint64 start = uint64((block.timestamp / 1 hours + 1 + (seed >> 8) % 6) * 1 hours);
        bytes32 key = keccak256(abi.encode(grade, start));
        if (_listed[key]) return;
        _listed[key] = true;
        vm.prank(admin);
        token.createSeries(grade, DGT.EUW, g4 ? DGT.D0 : DGT.D2, DGT.W_H, start, start + 1 hours);
        ++done["listSeries"];
    }

    /// @notice Pauses or unpauses (one call in four, so the market is open most of the time).
    function togglePause(uint256 seed) external {
        if (seed % 4 != 0) return;
        bool paused = exchange.paused();
        vm.prank(admin);
        if (paused) exchange.unpause();
        else exchange.pause();
        ++done["togglePause"];
    }

    // ── Collateral ──────────────────────────────────────────────────────────────────────

    function deposit(uint256 sellerSeed, uint256 amountSeed) external {
        address seller = _sellers[sellerSeed % _sellers.length];
        uint256 amount = bound(amountSeed, 1, 3_000 * USD);
        _mint(seller, amount);
        vm.prank(seller);
        try exchange.depositCollateral(amount) {
            ++done["deposit"];
        } catch (bytes memory reason) {
            _unexpected("deposit", reason);
        }
    }

    /// @notice Withdraws part of the free collateral, after checking one base unit more than it is refused.
    function withdraw(uint256 sellerSeed, uint256 amountSeed) external {
        address seller = _sellers[sellerSeed % _sellers.length];
        (uint256 deposited, uint256 required,) = exchange.collateralOf(seller);
        uint256 free = deposited > required ? deposited - required : 0;
        vm.prank(seller);
        try exchange.withdrawCollateral(free + 1) {
            _forbidden("withdrawal beyond the free collateral");
        } catch {}
        if (free == 0) return;
        uint256 amount = bound(amountSeed, 1, free);
        vm.prank(seller);
        try exchange.withdrawCollateral(amount) {
            ++done["withdraw"];
        } catch (bytes memory reason) {
            _unexpected("withdraw", reason);
        }
    }

    // ── Orders ──────────────────────────────────────────────────────────────────────────

    /// @notice Primary ask by an eligible provider, topping its collateral up to the requirement first.
    function placeAsk(uint256 sellerSeed, uint256 seriesSeed, uint256 priceSeed, uint256 lotsSeed) external {
        (uint256 seriesId, Series memory s) = _pickSeries(seriesSeed, BEFORE_START);
        if (seriesId == 0) return;
        address seller = _eligibleSeller(sellerSeed, s);
        if (seller == address(0)) return;
        uint64 price = _price(s, priceSeed);
        uint64 lots = uint64(bound(lotsSeed, s.minLots, MAX_LOTS));
        _ensureCollateral(seller, DGT.notional(price, lots, s.lotDTok));
        bool paused = exchange.paused();
        vm.prank(seller);
        try exchange.placeAsk(seriesId, price, lots, Source.Primary) returns (uint256) {
            _newRisk("placeAsk", paused, true, "");
        } catch (bytes memory reason) {
            _newRisk("placeAsk", paused, false, reason);
        }
    }

    /// @notice Resale ask by a holder, escrowing part of its units.
    function placeResaleAsk(uint256 holderSeed, uint256 seriesSeed, uint256 priceSeed, uint256 lotsSeed) external {
        (uint256 seriesId, Series memory s) = _pickSeries(seriesSeed, HELD);
        if (seriesId == 0) return;
        address holder = _holder(holderSeed, seriesId, address(0));
        if (holder == address(0)) return;
        uint256 balance = token.balanceOf(holder, seriesId);
        if (balance < s.minLots) return;
        uint64 lots = uint64(bound(lotsSeed, s.minLots, balance));
        uint64 price = _price(s, priceSeed);
        bool paused = exchange.paused();
        vm.prank(holder);
        try exchange.placeAsk(seriesId, price, lots, Source.Resale) returns (uint256) {
            _newRisk("placeResaleAsk", paused, true, "");
        } catch (bytes memory reason) {
            _newRisk("placeResaleAsk", paused, false, reason);
        }
    }

    /// @notice Bid by a buyer funded with exactly the lock.
    function placeBid(uint256 buyerSeed, uint256 seriesSeed, uint256 priceSeed, uint256 lotsSeed) external {
        (uint256 seriesId, Series memory s) = _pickSeries(seriesSeed, BEFORE_END);
        if (seriesId == 0) return;
        address buyer = _buyers[buyerSeed % _buyers.length];
        uint64 price = _price(s, priceSeed);
        uint64 lots = uint64(bound(lotsSeed, s.minLots, MAX_LOTS));
        uint256 n = DGT.notional(price, lots, s.lotDTok);
        _mint(buyer, n + DGT.bps(n, exchange.params().primaryBuyerFeeBps));
        bool paused = exchange.paused();
        vm.prank(buyer);
        try exchange.placeBid(seriesId, price, lots) returns (uint256) {
            _newRisk("placeBid", paused, true, "");
        } catch (bytes memory reason) {
            _newRisk("placeBid", paused, false, reason);
        }
    }

    /// @notice Someone other than the maker tries to cancel an active order (must fail), then the maker does.
    function cancel(uint256 orderSeed, uint256 intruderSeed) external {
        (uint256 orderId, Order memory o) = _pickOrder(orderSeed, ANY);
        if (orderId == 0) return;
        address intruder = _actor(intruderSeed);
        if (intruder != o.maker) {
            vm.prank(intruder);
            try exchange.cancel(orderId) {
                _forbidden("cancel by someone other than the maker");
            } catch {}
        }
        vm.prank(o.maker);
        try exchange.cancel(orderId) {
            ++done["cancel"];
        } catch (bytes memory reason) {
            _unexpected("cancel", reason);
        }
    }

    /// @notice A buyer takes part of an ask that is open for taking, funded with exactly the quoted total.
    function buy(uint256 buyerSeed, uint256 orderSeed, uint256 lotsSeed) external {
        (uint256 askId, Order memory o) = _pickOrder(orderSeed, ASKS);
        if (askId == 0) return;
        uint256 b = buyerSeed % _buyers.length;
        address buyer = _buyers[b] == o.maker ? _buyers[(b + 1) % _buyers.length] : _buyers[b];
        uint64 lots = uint64(bound(lotsSeed, 1, o.remaining));
        if (o.source == Source.Primary) _ensureCollateralForFill(o.maker, token.getSeries(o.seriesId), o.price, lots, 0);
        (,, uint256 total) = exchange.quoteBuy(askId, lots);
        _mint(buyer, total);
        bool paused = exchange.paused();
        vm.prank(buyer);
        try exchange.buy(askId, lots, total) {
            _newRisk("buy", paused, true, "");
        } catch (bytes memory reason) {
            _newRisk("buy", paused, false, reason);
        }
    }

    /// @notice An eligible provider (primary, before start) or a holder (resale, before end) hits a bid.
    function sell(uint256 sellerSeed, uint256 orderSeed, uint256 lotsSeed, bool resale) external {
        (uint256 bidId, Order memory o) = _pickOrder(orderSeed, BIDS);
        if (bidId == 0) return;
        Series memory s = token.getSeries(o.seriesId);
        address seller;
        uint64 lots;
        if (resale) {
            seller = _holder(sellerSeed, o.seriesId, o.maker);
            if (seller == address(0)) return;
            uint256 balance = token.balanceOf(seller, o.seriesId);
            lots = uint64(bound(lotsSeed, 1, balance < o.remaining ? balance : o.remaining));
        } else {
            if (block.timestamp >= s.start) return;
            seller = _eligibleSeller(sellerSeed, s);
            if (seller == address(0)) return;
            lots = uint64(bound(lotsSeed, 1, o.remaining));
            _ensureCollateralForFill(seller, s, o.price, lots, DGT.notional(o.price, lots, s.lotDTok));
        }
        bool paused = exchange.paused();
        vm.prank(seller);
        try exchange.sell(bidId, lots, resale ? Source.Resale : Source.Primary) {
            _newRisk(resale ? "sellResale" : "sellPrimary", paused, true, "");
        } catch (bytes memory reason) {
            _newRisk(resale ? "sellResale" : "sellPrimary", paused, false, reason);
        }
    }

    // ── Time, delivery and settlement ───────────────────────────────────────────────────

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 1 minutes, 3 hours));
        ++done["warp"];
    }

    /// @notice The attestor committee reports an unsettled, unreported seller of an ended series.
    function report(uint256 seriesSeed, uint256 sellerSeed, uint256 bpsSeed, uint256 spotSeed) external {
        (uint256 seriesId,) = _pickSeries(seriesSeed, SETTLING);
        if (seriesId == 0) return;
        address seller = _unsettledSeller(seriesId, sellerSeed, true);
        if (seller == address(0)) return;
        DeliveryReport memory r = DeliveryReport({
            seriesId: seriesId,
            seller: seller,
            deliveredBps: _deliveredBps(bpsSeed),
            spotPrice: uint64(bound(spotSeed, 0, 5_000_000)),
            servedDTok: 0,
            evidenceHash: keccak256(abi.encode("tne.invariant.evidence", seriesId, seller))
        });
        bytes[] memory signatures = new bytes[](1);
        signatures[0] = signDigest(attestorKey, oracle.reportDigest(r));
        try oracle.submitReport(r, signatures) {
            ++done["report"];
        } catch (bytes memory reason) {
            _unexpected("report", reason);
        }
    }

    /// @notice Anyone settles an unsettled seller of an ended series: must succeed once the seller is
    ///         reported or the grace has run out, and must fail before.
    function settle(uint256 seriesSeed, uint256 sellerSeed, uint256 callerSeed) external {
        (uint256 seriesId, Series memory s) = _pickSeries(seriesSeed, SETTLING);
        if (seriesId == 0) return;
        address seller = _unsettledSeller(seriesId, sellerSeed, false);
        (bool reported,) = oracle.getReport(seriesId, seller);
        bool due = reported || block.timestamp >= uint256(s.end) + exchange.params().reportGrace;
        vm.prank(_actor(callerSeed));
        try exchange.settleSeller(seriesId, seller) {
            if (due) ++done["settle"];
            else _forbidden("settlement before the report or the grace end");
        } catch (bytes memory reason) {
            if (due) _unexpected("settle", reason);
        }
    }

    /// @notice A holder redeems part of its units of a finalized series.
    function redeem(uint256 seriesSeed, uint256 holderSeed, uint256 lotsSeed) external {
        (uint256 seriesId,) = _pickSeries(seriesSeed, REDEEMING);
        if (seriesId == 0) return;
        address holder = _holder(holderSeed, seriesId, address(0));
        if (holder == address(0)) return;
        uint256 lots = bound(lotsSeed, 1, token.balanceOf(holder, seriesId));
        vm.prank(holder);
        try exchange.redeem(seriesId, lots) returns (uint256) {
            ++redemptionsOf[seriesId];
            ++done["redeem"];
        } catch (bytes memory reason) {
            _unexpected("redeem", reason);
        }
    }

    /// @notice The LP deposits into the Delivery Assurance Fund.
    function fundVault(uint256 amountSeed) external {
        uint256 amount = bound(amountSeed, 1 * USD, 300 * USD);
        _mint(lp, amount);
        vm.prank(lp);
        try vault.deposit(amount, lp) returns (uint256) {
            ++done["fundVault"];
        } catch (bytes memory reason) {
            _unexpected("fundVault", reason);
        }
    }

    // ── Views for the invariant suite ───────────────────────────────────────────────────

    function sellers() external view returns (address[] memory) {
        return _sellers;
    }

    function buyers() external view returns (address[] memory) {
        return _buyers;
    }

    // ── Internals ───────────────────────────────────────────────────────────────────────

    function _pickSeries(uint256 seed, uint8 filter) internal view returns (uint256 seriesId, Series memory s) {
        uint256 n = token.seriesCount();
        if (n == 0) return (0, s);
        uint256 offset = seed % n;
        for (uint256 i = 0; i < n; ++i) {
            uint256 id = 1 + (offset + i) % n;
            s = token.getSeries(id);
            if (_seriesMatches(id, s, filter)) return (id, s);
        }
        return (0, s);
    }

    function _seriesMatches(uint256 id, Series memory s, uint8 filter) internal view returns (bool) {
        if (filter == BEFORE_START) return block.timestamp < s.start;
        if (filter == BEFORE_END) return block.timestamp < s.end;
        if (filter == HELD) return block.timestamp < s.end && _held(id);
        SeriesBook memory b = exchange.seriesBook(id);
        if (filter == SETTLING) return block.timestamp >= s.end && b.settledSellers < b.sellerCount;
        return b.finalized && _held(id);
    }

    function _held(uint256 seriesId) internal view returns (bool) {
        return token.totalSupply(seriesId) > token.balanceOf(address(exchange), seriesId);
    }

    function _pickOrder(uint256 seed, uint8 filter) internal view returns (uint256 orderId, Order memory o) {
        uint256 n = token.seriesCount();
        if (n == 0) return (0, o);
        uint256 offset = seed % n;
        uint256 inner = seed >> 128;
        for (uint256 i = 0; i < n; ++i) {
            uint256 seriesId = 1 + (offset + i) % n;
            uint256[] memory ids = exchange.activeOrderIds(seriesId);
            if (ids.length == 0) continue;
            Series memory s = token.getSeries(seriesId);
            uint256 first = inner % ids.length;
            for (uint256 j = 0; j < ids.length; ++j) {
                orderId = ids[(first + j) % ids.length];
                o = exchange.getOrder(orderId);
                if (_orderMatches(o, s, filter)) return (orderId, o);
            }
        }
        return (0, o);
    }

    function _orderMatches(Order memory o, Series memory s, uint8 filter) internal view returns (bool) {
        if (filter == ANY) return true;
        if (filter == BIDS) return o.side == Side.Bid && block.timestamp < s.end;
        if (o.side != Side.Ask) return false;
        return block.timestamp < (o.source == Source.Primary ? s.start : s.end);
    }

    function _eligibleSeller(uint256 seed, Series memory s) internal view returns (address) {
        uint256 n = _sellers.length;
        uint256 offset = seed % n;
        for (uint256 i = 0; i < n; ++i) {
            address a = _sellers[(offset + i) % n];
            if (registry.isEligible(a, s.grade, s.region, s.dataClass)) return a;
        }
        return address(0);
    }

    function _holder(uint256 seed, uint256 seriesId, address except) internal view returns (address) {
        uint256 n = _buyers.length;
        uint256 offset = seed % n;
        for (uint256 i = 0; i < n; ++i) {
            address a = _buyers[(offset + i) % n];
            if (a != except && token.balanceOf(a, seriesId) != 0) return a;
        }
        return address(0);
    }

    function _unsettledSeller(uint256 seriesId, uint256 seed, bool unreportedOnly) internal view returns (address) {
        address[] memory list = exchange.sellersOf(seriesId);
        uint256 n = list.length;
        uint256 offset = seed % n;
        for (uint256 i = 0; i < n; ++i) {
            address a = list[(offset + i) % n];
            if (exchange.positionOf(seriesId, a).settled) continue;
            if (unreportedOnly) {
                (bool reported,) = oracle.getReport(seriesId, a);
                if (reported) continue;
            }
            return a;
        }
        return address(0);
    }

    function _actor(uint256 seed) internal view returns (address) {
        uint256 i = seed % (_sellers.length + _buyers.length + 1);
        if (i < _sellers.length) return _sellers[i];
        i -= _sellers.length;
        return i < _buyers.length ? _buyers[i] : lp;
    }

    /// @dev G1/G2: $2.00–$4.00 on the $0.005 tick; G3/G4: $0.42–$0.90 on the $0.001 tick (every price at or
    ///      above 70% of the fixture reference prices, $2.45 and $0.60).
    function _price(Series memory s, uint256 seed) internal pure returns (uint64) {
        if (s.grade <= DGT.G2) return uint64(bound(seed, 400, 800)) * s.tick;
        return uint64(bound(seed, 420, 900)) * s.tick;
    }

    /// @dev The rulebook cases (100%, 82%, 40%, 0%) plus anything in between.
    function _deliveredBps(uint256 seed) internal pure returns (uint16) {
        uint256 pick = seed % 5;
        if (pick == 0) return 10_000;
        if (pick == 1) return 8_200;
        if (pick == 2) return 4_000;
        if (pick == 3) return 0;
        return uint16(bound(seed >> 8, 0, 10_000));
    }

    /// @dev Deposits whatever `seller` lacks to carry `extraNotional` more open notional.
    function _ensureCollateral(address seller, uint256 extraNotional) internal {
        (uint256 deposited,, uint256 open) = exchange.collateralOf(seller);
        ExchangeParams memory p = exchange.params();
        bool local = registry.getProvider(seller).kind == ProviderKind.Local;
        uint256 needed = DGT.bps(open + extraNotional, local ? p.collateralBpsLocal : p.collateralBpsDataCenter);
        uint256 floor = local ? p.minCollateralLocal : p.minCollateralDataCenter;
        if (needed < floor) needed = floor;
        if (deposited >= needed) return;
        _mint(seller, needed - deposited);
        vm.prank(seller);
        exchange.depositCollateral(needed - deposited);
    }

    /// @dev Deposits whatever `seller` lacks for a primary fill of `lots` at `price`: `extraNotional` more open
    ///      notional (a primary sell) and the fill's default exposure at the key's reference price.
    function _ensureCollateralForFill(address seller, Series memory s, uint64 price, uint64 lots, uint256 extraNotional)
        internal
    {
        _ensureCollateral(seller, extraNotional);
        ExchangeParams memory p = exchange.params();
        (,, uint256 ip) =
            DGT.imbalance(0, price, exchange.referencePrice(s.indexKey), p.adderAlphaBps, p.adderFloor);
        uint256 needed = exchange.exposureOf(seller) + (uint256(lots) * s.lotDTok * (ip + 1) + 999_999) / 1_000_000;
        (uint256 deposited,,) = exchange.collateralOf(seller);
        if (deposited >= needed) return;
        _mint(seller, needed - deposited);
        vm.prank(seller);
        exchange.depositCollateral(needed - deposited);
    }

    function _mint(address to, uint256 amount) internal {
        vm.prank(admin);
        usdc.mint(to, amount);
    }

    /// @dev Outcome of an action that adds risk: refused with EnforcedPause while paused, accepted otherwise.
    function _newRisk(string memory action, bool paused, bool ok, bytes memory reason) internal {
        if (!paused) {
            if (ok) ++done[action];
            else _unexpected(action, reason);
        } else if (ok) {
            _forbidden(string.concat(action, " while paused"));
        } else if (keccak256(reason) == keccak256(abi.encodeWithSelector(Pausable.EnforcedPause.selector))) {
            ++done["refusedWhilePaused"];
        } else {
            _unexpected(action, reason);
        }
    }

    function _unexpected(string memory action, bytes memory reason) internal {
        ++unexpectedReverts;
        lastUnexpectedAction = action;
        lastUnexpectedReason = reason;
    }

    function _forbidden(string memory what) internal {
        ++forbiddenSuccesses;
        lastForbidden = what;
    }
}

/// @notice SPEC §4.3 invariants of CapacityExchange under random sequences of {ExchangeHandler} actions.
/// @dev Uses the in-repo invariant runner support (`targetContract`); all checks live in one invariant
///      function so each run checks every property after every call at the cost of a single campaign.
contract ExchangeInvariantsTest is ExchangeFixtures {
    ExchangeHandler internal handler;

    struct Totals {
        uint256 lots;
        uint256 settledLots;
        uint256 settled;
        uint256 escrow;
        uint256 pool;
    }

    function setUp() public override {
        super.setUp();
        address[] memory sellers = new address[](4);
        sellers[0] = _newProvider("Kestrel Labs", ProviderKind.DataCenter, DGT.G2, DGT.EUW, DGT.D2);
        sellers[1] = _newProvider("Nordlys AI", ProviderKind.DataCenter, DGT.G1, DGT.EUW, DGT.D3);
        sellers[2] = _newProvider("Lisbon Homelab", ProviderKind.Local, DGT.G4, DGT.EUW, DGT.D0);
        sellers[3] = _newProvider("Ostrava GPU Co-op", ProviderKind.Local, DGT.G3, DGT.EUW, DGT.D1);
        address[] memory buyers = new address[](3);
        buyers[0] = makeAddr("Atlas Robotics");
        buyers[1] = makeAddr("Meridian Bank AI team");
        buyers[2] = makeAddr("Indie developer");
        address lp = makeAddr("Assurance LP");
        _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour());
        _createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, _nextHour() + 2 hours);
        _fundVault(lp, 200 * USD);
        handler = new ExchangeHandler(this, sellers, buyers, lp, attestor1Key);
        targetContract(address(handler));
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 64
    function invariant_booksBalance() public view {
        _checkHandler();
        ExchangeParams memory p = exchange.params();
        uint256 owed = _checkSeries(p);
        (uint256 locks, uint256[] memory restingAsks) = _checkOrders(p);
        owed += locks + _checkCollateral(p, restingAsks) + exchange.treasuryAccrued();
        assertEq(
            usdc.balanceOf(address(exchange)),
            owed,
            "exchange cash == escrow + unredeemed pools + collateral + bid locks + accrued treasury fees"
        );
    }

    /// @notice A scripted pass through every handler action, so the campaign above cannot pass by
    ///         doing nothing.
    function test_handler_reachesEveryAction() public {
        handler.deposit(0, 6_000 * USD); // Kestrel Labs
        handler.placeAsk(2, 1, 600, 10); // Lisbon Homelab: G4 series #2, 10 lots at $0.60
        handler.placeAsk(0, 0, 500, 20); // Kestrel Labs: G2 series #1, 20 lots at $2.50
        handler.buy(0, 0, 5); // Atlas takes 5 of Kestrel's ask
        handler.buy(1, 1, 10); // Meridian takes all of Lisbon's ask
        handler.placeBid(2, 1, 700, 6); // Indie bids for 6 lots of #2 at $0.70
        handler.sell(3, 1, 2, false); // Ostrava hits it for 2 (primary)
        handler.sell(1, 1, 1, true); // Meridian resells 1 into it
        handler.placeResaleAsk(0, 0, 450, 2); // Atlas offers 2 lots of #1 at $2.25
        handler.cancel(0, 4); // Atlas tries to cancel Kestrel's ask; Kestrel cancels it
        handler.fundVault(100 * USD);
        handler.togglePause(0);
        handler.placeBid(0, 0, 500, 1); // refused while paused
        handler.withdraw(0, 1); // exits work while paused
        handler.togglePause(0);
        handler.listSeries(1 + (3 << 8)); // G2 starting 4 h ahead
        handler.warp(3 hours); // series #1 and #2 ended, grace of #2 over
        handler.report(1, 0, 1, 2_600_000); // Lisbon delivered 82% on #2 with spot at $2.60
        handler.settle(1, 0, 0); // Lisbon (reported)
        handler.settle(1, 1, 0); // Ostrava (grace over, no report)
        handler.redeem(1, 1, 3); // Meridian redeems 3 lots of #2
        handler.withdraw(2, 1); // Lisbon's collateral is free again

        string[17] memory actions = [
            "listSeries",
            "togglePause",
            "deposit",
            "withdraw",
            "placeAsk",
            "placeResaleAsk",
            "placeBid",
            "cancel",
            "buy",
            "sellPrimary",
            "sellResale",
            "warp",
            "report",
            "settle",
            "redeem",
            "fundVault",
            "refusedWhilePaused"
        ];
        for (uint256 i = 0; i < actions.length; ++i) {
            assertGt(handler.done(actions[i]), 0, string.concat("action never succeeded: ", actions[i]));
        }
        assertEq(handler.done("settle"), 2, "both sellers of #2 settled");
        assertTrue(exchange.seriesBook(2).finalized, "#2 finalized");
        assertEq(handler.redemptionsOf(2), 1, "one redemption");
        invariant_booksBalance();
    }

    // ── Checks ──────────────────────────────────────────────────────────────────────────

    function _checkHandler() internal view {
        if (handler.unexpectedReverts() != 0) {
            fail(
                string.concat(
                    "an allowed action reverted: ",
                    handler.lastUnexpectedAction(),
                    " ",
                    vm.toString(bytes32(handler.lastUnexpectedReason()))
                )
            );
        }
        if (handler.forbiddenSuccesses() != 0) {
            fail(string.concat("a forbidden action succeeded: ", handler.lastForbidden()));
        }
    }

    /// @return held escrow plus unredeemed pools over every series
    function _checkSeries(ExchangeParams memory p) internal view returns (uint256 held) {
        uint256 n = token.seriesCount();
        for (uint256 id = 1; id <= n; ++id) {
            SeriesBook memory b = exchange.seriesBook(id);
            _checkPositions(id, b, p);
            _checkRedemption(id, b);
            held += uint256(b.escrow) + b.buyerPool - b.redeemedAmount;
        }
    }

    function _checkPositions(uint256 id, SeriesBook memory b, ExchangeParams memory p) internal view {
        address[] memory list = exchange.sellersOf(id);
        assertEq(list.length, b.sellerCount, "sellerCount == listed sellers");
        uint256 lotDTok = token.getSeries(id).lotDTok;
        Totals memory t;
        for (uint256 k = 0; k < list.length; ++k) {
            Position memory pos = exchange.positionOf(id, list[k]);
            assertGt(pos.lots, 0, "listed sellers hold a position");
            t.lots += pos.lots;
            if (pos.settled) {
                t.settledLots += pos.lots;
                ++t.settled;
                t.pool += uint256(pos.refund) + pos.collateralSlashed + pos.vaultCovered;
                _checkSettled(id, list[k], pos, lotDTok, p);
            } else {
                t.escrow += pos.notional;
                assertEq(
                    uint256(pos.sellerPayout) + pos.refund + pos.imbalance + pos.collateralSlashed + pos.vaultCovered,
                    0,
                    "unsettled positions carry no outcome"
                );
            }
        }
        assertEq(t.lots, b.primaryLots, "primaryLots == sum of position lots");
        assertEq(t.settledLots, b.settledLots, "settledLots == lots of settled positions");
        assertEq(t.settled, b.settledSellers, "settledSellers == settled positions");
        assertEq(t.escrow, b.escrow, "escrow == notional of unsettled positions");
        assertEq(t.pool, b.buyerPool, "buyerPool == refunds + slashed collateral + fund cover");
        assertEq(b.finalized, b.sellerCount != 0 && b.settledSellers == b.sellerCount, "finalized iff all settled");
    }

    function _checkSettled(uint256 id, address seller, Position memory pos, uint256 lotDTok, ExchangeParams memory p)
        internal
        view
    {
        uint256 delivered = (uint256(pos.notional) * pos.deliveredBps) / DGT.BPS;
        assertEq(pos.refund, pos.notional - delivered, "refund == undelivered notional");
        assertEq(
            pos.sellerPayout, delivered - DGT.bps(delivered, p.primarySellerFeeBps), "payout == delivered - seller fee"
        );
        assertLe(uint256(pos.collateralSlashed) + pos.vaultCovered, pos.imbalance, "slashed + covered <= imbalance");
        if (pos.defaulted) {
            assertEq(pos.deliveredBps, DGT.BPS, "a default settles as full delivery");
            assertEq(pos.imbalance, 0, "a default owes no imbalance");
            return;
        }
        (bool reported, DeliveryReport memory r) = oracle.getReport(id, seller);
        assertTrue(reported, "settled without a default means reported");
        assertEq(pos.deliveredBps, r.deliveredBps, "d comes from the report");
        uint256 shortfall = (uint256(pos.lots) * lotDTok * (DGT.BPS - r.deliveredBps)) / DGT.BPS;
        (uint256 pay,,) = DGT.imbalance(
            shortfall, DGT.vwap(pos.notional, pos.lots, lotDTok), r.spotPrice, p.adderAlphaBps, p.adderFloor
        );
        assertEq(pos.imbalance, pay, "imbalance at the reported spot and the position VWAP");
    }

    function _checkRedemption(uint256 id, SeriesBook memory b) internal view {
        assertEq(token.totalSupply(id) + b.redeemedLots, b.primaryLots, "supply + redeemed lots == minted lots");
        assertLe(b.redeemedAmount, b.buyerPool, "redeemed <= pool");
        if (!b.finalized) {
            assertEq(b.redeemedLots, 0, "no redemption before finalization");
            return;
        }
        // pro rata: the redeemed lots received at most their share pool × lots / primaryLots, and lost less
        // than one base unit per redemption to rounding
        uint256 entitled = uint256(b.buyerPool) * b.redeemedLots;
        uint256 paid = uint256(b.redeemedAmount) * b.primaryLots;
        assertGe(entitled, paid, "never paid ahead of the pro rata share");
        uint256 k = handler.redemptionsOf(id);
        if (k == 0) assertEq(entitled, paid, "no redemption, no dust");
        else assertLt(entitled - paid, k * b.primaryLots, "dust < 1 base unit per redemption");
    }

    /// @return locks cash locked by bids
    /// @return restingAsks remaining notional of active primary asks, per handler seller
    function _checkOrders(ExchangeParams memory p) internal view returns (uint256 locks, uint256[] memory restingAsks) {
        address[] memory sellers = handler.sellers();
        restingAsks = new uint256[](sellers.length);
        uint256 seriesN = token.seriesCount();
        uint256[] memory escrowedUnits = new uint256[](seriesN + 1);
        uint256[] memory active = new uint256[](seriesN + 1);
        uint256 n = exchange.orderCount();
        for (uint256 id = 1; id <= n; ++id) {
            Order memory o = exchange.getOrder(id);
            uint256 lock = exchange.bidLock(id);
            locks += lock;
            assertLe(o.remaining, o.lots, "remaining <= size");
            if (o.active) {
                assertGt(o.remaining, 0, "active orders have lots left");
                ++active[o.seriesId];
            }
            if (o.side == Side.Bid) {
                _checkBidLock(o, lock, p);
                continue;
            }
            assertEq(lock, 0, "asks lock no cash");
            if (!o.active) continue;
            if (o.source == Source.Resale) {
                escrowedUnits[o.seriesId] += o.remaining;
            } else {
                uint256 rest = DGT.notional(o.price, o.remaining, token.getSeries(o.seriesId).lotDTok);
                for (uint256 i = 0; i < sellers.length; ++i) {
                    if (sellers[i] == o.maker) restingAsks[i] += rest;
                }
            }
        }
        for (uint256 s = 1; s <= seriesN; ++s) {
            assertEq(
                token.balanceOf(address(exchange), s), escrowedUnits[s], "exchange holds exactly the escrowed resale units"
            );
            uint256[] memory ids = exchange.activeOrderIds(s);
            assertEq(ids.length, active[s], "active set == active orders of the series");
            for (uint256 j = 0; j < ids.length; ++j) {
                Order memory o = exchange.getOrder(ids[j]);
                assertTrue(o.active && o.seriesId == s, "active set lists active orders of its series");
            }
        }
    }

    function _checkBidLock(Order memory o, uint256 lock, ExchangeParams memory p) internal view {
        if (!o.active) {
            assertEq(lock, 0, "closed bids lock nothing");
            return;
        }
        uint256 rest = DGT.notional(o.price, o.remaining, token.getSeries(o.seriesId).lotDTok);
        assertGe(lock, rest + DGT.bps(rest, p.primaryBuyerFeeBps), "bid lock covers the rest at the primary fee");
    }

    /// @return total collateral deposited by the handler's sellers (the only depositors)
    function _checkCollateral(ExchangeParams memory p, uint256[] memory restingAsks)
        internal
        view
        returns (uint256 total)
    {
        address[] memory sellers = handler.sellers();
        uint256 seriesN = token.seriesCount();
        for (uint256 i = 0; i < sellers.length; ++i) {
            (uint256 deposited, uint256 required, uint256 open) = exchange.collateralOf(sellers[i]);
            uint256 expected = restingAsks[i];
            bool unsettled;
            for (uint256 s = 1; s <= seriesN; ++s) {
                Position memory pos = exchange.positionOf(s, sellers[i]);
                if (!pos.settled) expected += pos.notional;
                if (pos.lots != 0 && !pos.settled) unsettled = true;
            }
            assertEq(open, expected, "open notional == unsettled positions + resting primary asks");
            uint256 exposure = exchange.exposureOf(sellers[i]);
            if (!unsettled) assertEq(exposure, 0, "no exposure without an unsettled position");
            uint256 byRate = _requiredFor(sellers[i], open, p);
            assertEq(required, byRate > exposure ? byRate : exposure, "required follows the collateral rule");
            total += deposited;
        }
    }

    function _requiredFor(address seller, uint256 open, ExchangeParams memory p) internal view returns (uint256) {
        if (open == 0) return 0;
        bool local = registry.getProvider(seller).kind == ProviderKind.Local;
        uint256 required = DGT.bps(open, local ? p.collateralBpsLocal : p.collateralBpsDataCenter);
        uint256 floor = local ? p.minCollateralLocal : p.minCollateralDataCenter;
        return required > floor ? required : floor;
    }
}
