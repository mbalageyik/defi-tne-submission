// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {
    ICapacityExchange,
    ExchangeParams,
    Order,
    Position,
    SeriesBook,
    Side,
    Source
} from "../interfaces/ICapacityExchange.sol";
import {ICapacityToken, Series} from "../interfaces/ICapacityToken.sol";
import {IProviderRegistry, ProviderKind} from "../interfaces/IProviderRegistry.sol";
import {IDeliveryOracle, DeliveryReport} from "../interfaces/IDeliveryOracle.sol";
import {IComputePriceIndex} from "../interfaces/IComputePriceIndex.sol";
import {IAssuranceVault} from "../interfaces/IAssuranceVault.sol";
import {DGT} from "../libraries/DGT.sol";
import {Roles} from "../libraries/Roles.sol";
import {SettlementMath} from "./lib/SettlementMath.sol";

/// @title CapacityExchange — order book, delivery-versus-payment, seller collateral, imbalance settlement
///        and redemption for DGT capacity series.
/// @notice Providers sell graded throughput (DGT lots) against posted collateral; buyers pay the settlement
///         token into this contract's escrow in the same transaction that mints their units. After the
///         delivery window, each seller is settled from the DeliveryOracle report: the seller is paid for
///         what it delivered, and the undelivered notional plus an imbalance payment (seller collateral
///         first, then the AssuranceVault) go to the series buyer pool, which holders redeem pro rata once
///         every seller of the series is settled.
///
///         Money flows (SPEC §4.3; fees are the defaults, all governance-bounded by {setParams}):
///         - Primary trade (buy of a primary ask, or a provider's primary sell into a bid): the buyer pays
///           notional + 600 bps. Notional → series escrow; of the fee, 40 bps of notional → AssuranceVault
///           levy, the rest → treasury. Units are minted to the buyer and a print is recorded in the
///           ComputePriceIndex (key = series index key, volume = lots × lotDTok).
///         - Resale trade (a holder's units): the buyer pays notional + 50 bps, the seller receives
///           notional − 50 bps; 40 bps of each side → AssuranceVault, the rest of both fees → treasury.
///           Units move to the buyer. Resale trades create no obligation and no print.
///         - Settlement of one seller: delivered = notional × d / 1e4; seller paid delivered − 300 bps of
///           delivered (40 bps of delivered → vault, rest → treasury); refund = notional − delivered;
///           imbalance per DGT.imbalance on the undelivered dTok; slashed = min(imbalance, collateral);
///           covered = vault cover for the rest (claim id keccak256(abi.encode(seriesId, seller)));
///           buyerPool += refund + slashed + covered.
///         - Redemption (once finalized): payout = buyerPool × lots / primaryLots, floored; the caller's
///           units are burned.
///
///         Clarifications of the interface, each pinned by a test:
///         - Every order (primary ask, resale ask, bid) must have price > 0, price % tick == 0 and
///           lots ≥ the series minimum; fills (buy / sell) take any lots ≤ remaining.
///         - A bid locks notional + the primary buyer fee in force at placement. The lock share of a fill
///           of `l` lots is notional(l) + that fee rate on it (the final fill of a bid takes the whole
///           remaining lock, so rounding dust goes back to the bidder). The bidder pays the current fee for
///           the fill's source; the rest of the share is refunded at once. A fill whose current cost
///           exceeds its share (fees raised after placement) reverts SlippageExceeded: the lock is the
///           bidder's maximum cost. {setParams} keeps resaleFeeBps ≤ primaryBuyerFeeBps, so under
///           unchanged parameters a lock always covers both kinds of fill.
///         - A seller payout the settlement token refuses (e.g. a blocklisted seller) is credited to the
///           seller's collateral balance instead ({PayoutCredited}), so no single seller can stop its
///           series from finalizing.
///         - Only units this contract pulls in for a resale ask are accepted; unsolicited ERC-1155
///           transfers are refused, so nobody can strand units here.
///         - Notional is exact (no rounding): a valid price is a multiple of at least 1,000 and lotDTok of
///           10,000, so price × lotDTok is a multiple of 1e6 and notional is additive across fills.
///
///         Primary prices and default exposure (security review fixes, each pinned by a test in
///         test/SecurityRegressionsExchange.t.sol):
///         - Every primary trade needs a reference price R for the series' index key: the index value
///           `index.latest(key).value`, or, while the key has none, the value governance set with
///           {setReferencePrice}. Without one, primary asks and fills revert NoReferencePrice. A primary
///           price below {PRIMARY_PRICE_FLOOR_BPS} of R reverts PriceBelowReference (at placeAsk, and again
///           at every primary fill against the R of that moment), so the units of a series, which share
///           one buyer pool pro rata, cannot be minted far below what other buyers paid.
///         - Every primary fill adds its default exposure at R, ceil(lots × lotDTok × (max(0, R − price) +
///           max(alpha · R, A_floor) + 1) / 1e6), to the seller's position and to the seller's open
///           exposure; the collateral requirement is max(minimum, rate × open notional, open exposure)
///           and is checked at the fill (also a buy of a resting ask, so a maker whose collateral was
///           slashed elsewhere cannot be filled). A total default reported at spot = R is therefore paid
///           from the seller's collateral alone: the Assurance Fund only covers the spot moving above R
///           after the fill, never the adder of a trade the seller priced itself.
///         - A treasury fee transfer the settlement token refuses is kept here ({treasuryAccrued}) and paid
///           to the current treasury by {sweepTreasury}, so a blocked treasury stops no trade or settlement.
///         - redeem never pays for more lots than the series' primary lots not yet redeemed.
///
///         Pausing (PAUSER_ROLE) blocks only new risk: placeAsk, placeBid, buy and sell. Cancels,
///         collateral deposits and withdrawals, settlement and redemption are never paused.
/// @dev Roles: DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin` at construction; PAUSER_ROLE is granted
///      afterwards. The exchange itself must hold MINTER_ROLE on the CapacityToken, RECORDER_ROLE on the
///      ComputePriceIndex, and LEVY_ROLE and COVER_ROLE on the AssuranceVault (the deploy script grants
///      them); without them trades or settlements revert and no state changes. The admins of those
///      contracts can therefore stop trading and settlement by revoking the roles (a governance trust
///      assumption, like {setParams}). The constructor approves the vault (immutable) for the settlement
///      token so it can pull levies. Solvency: the settlement-token balance of this contract ≥ Σ escrow +
///      Σ (buyerPool − redeemedAmount) + Σ collateral + Σ bid locks + treasuryAccrued, with equality unless
///      someone transfers the token here directly (test/ExchangeInvariants.t.sol).
///      Redemption rounding dust (< 1 base unit per redemption) stays inside its series' buyerPool −
///      redeemedAmount. The settlement token must be a plain ERC-20 (no transfer fee, no transfer hooks)
///      such as USDC.
contract CapacityExchange is ICapacityExchange, AccessControl, Pausable, ReentrancyGuard, ERC1155Holder {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice Sets rulebook parameters and the treasury.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;
    /// @notice Pauses new risk (orders and fills).
    bytes32 public constant PAUSER_ROLE = Roles.PAUSER_ROLE;

    /// @notice Hard cap on every fee rate (bps).
    uint16 public constant MAX_FEE_BPS = 1_000;
    /// @notice Bounds on the collateral rates (bps of open notional).
    uint16 public constant MIN_COLLATERAL_BPS = 500;
    uint16 public constant MAX_COLLATERAL_BPS = 10_000;
    /// @notice Hard cap on alpha in A = max(alpha · P_spot, A_floor) (bps).
    uint16 public constant MAX_ADDER_ALPHA_BPS = 5_000;
    /// @notice Hard cap on the report grace period.
    uint64 public constant MAX_REPORT_GRACE = 30 days;
    /// @notice Hard floor on the report grace period (attestors always get time to report).
    uint64 public constant MIN_REPORT_GRACE = 1 hours;
    /// @notice Hard cap on A_floor: $10 / M dTok.
    uint64 public constant MAX_ADDER_FLOOR = 10_000_000;
    /// @notice Hard caps on the minimum collateral per provider kind: $1,000 Local, $100,000 DataCenter.
    uint128 public constant MAX_MIN_COLLATERAL_LOCAL = 1_000e6;
    uint128 public constant MAX_MIN_COLLATERAL_DATA_CENTER = 100_000e6;
    /// @notice A primary price below this share (bps) of the key's reference price is refused.
    uint16 public constant PRIMARY_PRICE_FLOOR_BPS = 7_000;

    /// @notice AssuranceVault levy source tags (IAssuranceVault.LevyReceived `source`).
    bytes32 public constant LEVY_PRIMARY_BUYER = "PRIMARY_BUYER_FEE";
    bytes32 public constant LEVY_PRIMARY_SELLER = "PRIMARY_SELLER_FEE";
    bytes32 public constant LEVY_RESALE = "RESALE_FEE";

    uint256 private constant BPS = 10_000;

    /// @notice Settlement token (USDC, 6 decimals).
    IERC20 public immutable usdc;
    /// @notice DGT capacity token (ERC-1155, one id per series).
    ICapacityToken public immutable token;
    /// @notice Seller eligibility and provider kind.
    IProviderRegistry public immutable registry;
    /// @notice Delivery reports read at settlement.
    IDeliveryOracle public immutable oracle;
    /// @notice Receives a print for every primary trade.
    IComputePriceIndex public immutable index;
    /// @notice Delivery Assurance Fund: receives levies, pays cover.
    IAssuranceVault public immutable vault;

    /// @inheritdoc ICapacityExchange
    address public treasury;

    ExchangeParams private _params;
    uint256 private _orderCount;

    /// @dev A bid's remaining lock and the primary buyer fee rate in force when it was placed.
    struct BidLock {
        uint240 amount;
        uint16 feeBps;
    }

    /// @dev One fill, assembled once and handed to the primary or resale execution path.
    struct Fill {
        uint256 seriesId;
        uint256 orderId;
        address buyer;
        address seller;
        Source source;
        uint64 price;
        uint64 lots;
        uint256 notional;
        uint256 fee; // buyer fee (primary) or the fee each side pays (resale)
        uint256 exposure; // primary: collateral the fill adds (default exposure at the reference price)
        Series series;
    }

    mapping(uint256 orderId => Order) private _orders;
    mapping(uint256 bidId => BidLock) private _bidLocks;
    mapping(uint256 seriesId => uint256[]) private _activeIds;
    /// @dev 1-based position of an active order in `_activeIds[seriesId]`; 0 when inactive.
    mapping(uint256 orderId => uint256) private _activePosition;
    mapping(uint256 seriesId => address[]) private _sellers;
    mapping(uint256 seriesId => mapping(address seller => Position)) private _positions;
    mapping(uint256 seriesId => SeriesBook) private _books;
    mapping(address seller => uint256) private _deposited;
    mapping(address seller => uint256) private _openNotional;
    /// @dev Σ default exposure of the seller's unsettled primary positions (see the contract notice).
    mapping(address seller => uint256) private _openExposure;
    mapping(uint256 seriesId => mapping(address seller => uint256)) private _positionExposure;
    /// @dev Governance reference price per index key, used while the index has no value for the key.
    mapping(bytes32 key => uint64) private _referencePrices;
    uint256 private _treasuryAccrued;

    /// @notice A seller payout the settlement token refused was credited to the seller's collateral.
    event PayoutCredited(uint256 indexed seriesId, address indexed seller, uint256 amount);
    /// @notice Governance set the fallback reference price of `key` (0 clears it).
    event ReferencePriceUpdated(bytes32 indexed key, uint64 price);
    /// @notice A treasury fee transfer was refused by the settlement token and is kept for {sweepTreasury}.
    event TreasuryFeeAccrued(uint256 amount);
    /// @notice Accrued treasury fees were paid to `treasury`.
    event TreasuryFeesSwept(address indexed treasury, uint256 amount);

    error ZeroAddress();
    /// @notice A primary trade on an index key without a reference price (no index value, no governance value).
    error NoReferencePrice(bytes32 key);
    /// @notice A primary price below PRIMARY_PRICE_FLOOR_BPS of the key's reference price.
    error PriceBelowReference(uint64 price, uint256 referencePrice);

    constructor(
        address admin,
        IERC20 usdc_,
        ICapacityToken token_,
        IProviderRegistry registry_,
        IDeliveryOracle oracle_,
        IComputePriceIndex index_,
        IAssuranceVault vault_,
        address treasury_,
        ExchangeParams memory p
    ) {
        if (
            admin == address(0) || address(usdc_) == address(0) || address(token_) == address(0)
                || address(registry_) == address(0) || address(oracle_) == address(0) || address(index_) == address(0)
                || address(vault_) == address(0)
        ) revert ZeroAddress();
        usdc = usdc_;
        token = token_;
        registry = registry_;
        oracle = oracle_;
        index = index_;
        vault = vault_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
        _setParams(p);
        _setTreasury(treasury_);
        usdc_.forceApprove(address(vault_), type(uint256).max);
    }

    // ── Collateral (sellers) ────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityExchange
    /// @dev Pulls `amount` (approval needed). Open to any account; only providers can put it to use.
    function depositCollateral(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _deposited[msg.sender] += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit CollateralDeposited(msg.sender, amount);
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Reverts InsufficientCollateral(deposited, required + amount) when less than `amount` is free.
    ///      `required` includes the default exposure of unsettled positions, so the imbalance of a
    ///      reported failure at the reference price always stays behind until settlement. Collateral above
    ///      the requirement stays free, also after a failure report: the part of an imbalance due to the spot
    ///      moving above the reference after the fill is then the Assurance Fund's (accepted, finding 4).
    function withdrawCollateral(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 deposited = _deposited[msg.sender];
        uint256 needed = _requiredOf(msg.sender) + amount;
        if (deposited < needed) revert InsufficientCollateral(deposited, needed);
        _deposited[msg.sender] = deposited - amount;
        usdc.safeTransfer(msg.sender, amount);
        emit CollateralWithdrawn(msg.sender, amount);
    }

    /// @inheritdoc ICapacityExchange
    function collateralOf(address seller)
        external
        view
        returns (uint256 deposited, uint256 required, uint256 openNotional)
    {
        deposited = _deposited[seller];
        openNotional = _openNotional[seller];
        required = _requiredOf(seller);
    }

    /// @notice Σ default exposure of the seller's unsettled primary positions (the third term of the
    ///         collateral requirement, see the contract notice).
    function exposureOf(address seller) external view returns (uint256) {
        return _openExposure[seller];
    }

    // ── Orders ──────────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityExchange
    /// @dev Primary: trading closes at series start; the price must clear the reference floor
    ///      (NoReferencePrice, PriceBelowReference); the ask's notional joins the maker's open notional and
    ///      the collateral test runs on the new total. Resale: trading closes at series end; `lots` units
    ///      move from the maker into escrow here. Paused: reverts EnforcedPause.
    function placeAsk(uint256 seriesId, uint64 price, uint64 lots, Source source)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 orderId)
    {
        Series memory s = _orderTerms(seriesId, price, lots);
        if (source == Source.Primary) {
            _requireBefore(seriesId, s.start);
            _requireEligible(msg.sender, seriesId, s);
            _primaryReference(s, price);
            _reserve(msg.sender, DGT.notional(price, lots, s.lotDTok), 0);
        } else {
            _requireBefore(seriesId, s.end);
        }
        orderId = _place(seriesId, Side.Ask, source, price, lots);
        if (source == Source.Resale) _units().safeTransferFrom(msg.sender, address(this), seriesId, lots, "");
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Bids are recorded with source Primary; they can be filled by either kind of seller. The lock
    ///      remembers the primary buyer fee rate in force now (see the contract notice). Paused: reverts
    ///      EnforcedPause.
    function placeBid(uint256 seriesId, uint64 price, uint64 lots)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 orderId)
    {
        Series memory s = _orderTerms(seriesId, price, lots);
        _requireBefore(seriesId, s.end);
        uint16 feeBps = _params.primaryBuyerFeeBps;
        uint256 n = DGT.notional(price, lots, s.lotDTok);
        uint256 lock = n + DGT.bps(n, feeBps);
        orderId = _place(seriesId, Side.Bid, Source.Primary, price, lots);
        _bidLocks[orderId] = BidLock(lock.toUint240(), feeBps);
        usdc.safeTransferFrom(msg.sender, address(this), lock);
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Only the maker, only while active, at any time (also after the window and while paused).
    ///      Primary ask: its remaining notional leaves the maker's open notional. Resale ask: the remaining
    ///      units go back to the maker. Bid: the whole remaining lock is refunded.
    function cancel(uint256 orderId) external nonReentrant {
        Order storage o = _order(orderId);
        if (o.maker != msg.sender) revert NotMaker(orderId);
        if (!o.active) revert OrderInactive(orderId);
        _deactivate(orderId, o);
        uint64 remaining = o.remaining;
        emit OrderCancelled(orderId, remaining);

        if (o.side == Side.Bid) {
            uint256 lock = _bidLocks[orderId].amount;
            delete _bidLocks[orderId];
            if (lock != 0) usdc.safeTransfer(msg.sender, lock);
        } else if (o.source == Source.Primary) {
            _openNotional[msg.sender] -= DGT.notional(o.price, remaining, token.getSeries(o.seriesId).lotDTok);
        } else {
            _units().safeTransferFrom(address(this), msg.sender, o.seriesId, remaining, "");
        }
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Primary ask: before series start, with the maker still eligible and the price still clear of
    ///      the reference floor; the ask's reserve becomes the maker's position notional (open notional
    ///      unchanged), the fill's default exposure joins the maker's open exposure and the maker's
    ///      collateral is tested again (InsufficientCollateral when it no longer covers the requirement).
    ///      Resale ask: before series end; the units leave escrow. Paused: reverts EnforcedPause.
    function buy(uint256 askId, uint64 lots, uint256 maxCost) external whenNotPaused nonReentrant {
        (Order storage o,) = _take(askId, Side.Ask, lots);
        Fill memory f = _newFill(o, askId, lots, msg.sender, o.maker, o.source);
        uint256 cost = f.notional + f.fee;
        if (cost > maxCost) revert SlippageExceeded(cost, maxCost);
        if (f.source == Source.Primary) _reserve(f.seller, 0, f.exposure);
        usdc.safeTransferFrom(msg.sender, address(this), cost);
        if (f.source == Source.Primary) _executePrimary(f);
        else _executeResale(f, address(this));
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Primary: the caller must be eligible, the bid's price must clear the reference floor, and the
    ///      fill's notional and default exposure join the caller's open totals under the collateral test.
    ///      Resale: the caller's units go to the bidder (setApprovalForAll needed). The bidder pays from its
    ///      lock; the unused share of the lock for these lots is refunded at once. Paused: reverts
    ///      EnforcedPause.
    function sell(uint256 bidId, uint64 lots, Source source) external whenNotPaused nonReentrant {
        BidLock storage lock = _bidLocks[bidId];
        (Order storage o, bool last) = _take(bidId, Side.Bid, lots);
        Fill memory f = _newFill(o, bidId, lots, o.maker, msg.sender, source);
        if (source == Source.Primary) _reserve(msg.sender, f.notional, f.exposure);

        uint256 share = last ? lock.amount : f.notional + DGT.bps(f.notional, lock.feeBps);
        uint256 cost = f.notional + f.fee;
        if (cost > share) revert SlippageExceeded(cost, share);
        lock.amount -= share.toUint240(); // share ≤ lock.amount (see the contract notice)
        if (share != cost) usdc.safeTransfer(f.buyer, share - cost);

        if (source == Source.Primary) _executePrimary(f);
        else _executeResale(f, msg.sender);
    }

    // ── Settlement ──────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityExchange
    /// @dev Without a report, settles only from end + reportGrace (ReportPending before), as full delivery
    ///      at the position VWAP, flagged `defaulted`. The last seller settled finalizes the series.
    function settleSeller(uint256 seriesId, address seller) external nonReentrant {
        Position storage p = _positions[seriesId][seller];
        (SettlementMath.Inputs memory i, bool defaulted) = _settlementInputs(seriesId, seller, p);
        SettlementMath.Outcome memory out = SettlementMath.assess(_params, i);

        _deposited[seller] -= out.slashed;
        _openNotional[seller] -= i.notional;
        _openExposure[seller] -= _positionExposure[seriesId][seller];
        delete _positionExposure[seriesId][seller];
        p.settled = true;
        p.defaulted = defaulted;
        p.deliveredBps = i.deliveredBps.toUint16();
        p.sellerPayout = out.sellerPayout.toUint128();
        p.refund = out.refund.toUint128();
        p.imbalance = out.imbalance.toUint128();
        p.collateralSlashed = out.slashed.toUint128();

        uint256 covered;
        if (out.imbalance > out.slashed) {
            covered = vault.cover(claimIdOf(seriesId, seller), address(this), out.imbalance - out.slashed);
        }
        p.vaultCovered = covered.toUint128();
        _closePosition(seriesId, seller, p, out, covered);

        _payFees(out.sellerFee, out.levy, LEVY_PRIMARY_SELLER);
        if (out.sellerPayout != 0 && !usdc.trySafeTransfer(seller, out.sellerPayout)) {
            _deposited[seller] += out.sellerPayout;
            emit PayoutCredited(seriesId, seller, out.sellerPayout);
        }
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Reverts NotFinalized before every seller is settled, ZeroAmount for 0 lots,
    ///      InsufficientRemaining(lots, primaryLots − redeemedLots) beyond the lots the series sold and has
    ///      not redeemed yet (units minted outside a primary trade never draw on the pool), and the token's
    ///      ERC1155InsufficientBalance when the caller holds fewer than `lots` units. Never paused.
    function redeem(uint256 seriesId, uint256 lots) external nonReentrant returns (uint256 payout) {
        SeriesBook storage b = _books[seriesId];
        if (!b.finalized) revert NotFinalized(seriesId);
        if (lots == 0) revert ZeroAmount();
        uint64 n = lots.toUint64();
        uint64 left = b.primaryLots - b.redeemedLots;
        if (n > left) revert InsufficientRemaining(n, left);
        payout = (uint256(b.buyerPool) * lots) / b.primaryLots;
        b.redeemedLots += n;
        b.redeemedAmount += payout.toUint128();
        emit Redeemed(seriesId, msg.sender, lots, payout);
        token.burn(msg.sender, seriesId, lots);
        if (payout != 0) usdc.safeTransfer(msg.sender, payout);
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityExchange
    /// @dev Also requires resaleFeeBps ≤ primaryBuyerFeeBps (a bid lock prices in the higher fee). New
    ///      parameters apply to later trades and settlements; resting bids keep their lock.
    function setParams(ExchangeParams calldata p) external onlyRole(GOVERNOR_ROLE) {
        _setParams(p);
    }

    /// @inheritdoc ICapacityExchange
    /// @dev GOVERNOR_ROLE; reverts ZeroAddress for the zero address.
    function setTreasury(address treasury_) external onlyRole(GOVERNOR_ROLE) {
        _setTreasury(treasury_);
    }

    /// @notice GOVERNOR_ROLE. Reference price of index key `key` ($/M dTok) used while the index has no
    ///         value for it (a new key); 0 clears it. The index value always takes precedence.
    function setReferencePrice(bytes32 key, uint64 price) external onlyRole(GOVERNOR_ROLE) {
        _referencePrices[key] = price;
        emit ReferencePriceUpdated(key, price);
    }

    /// @notice Pays the treasury fees the settlement token refused earlier to the current treasury. Anyone
    ///         may call it; reverts ZeroAmount when nothing is accrued.
    function sweepTreasury() external nonReentrant {
        uint256 amount = _treasuryAccrued;
        if (amount == 0) revert ZeroAmount();
        _treasuryAccrued = 0;
        address to = treasury;
        emit TreasuryFeesSwept(to, amount);
        usdc.safeTransfer(to, amount);
    }

    /// @notice PAUSER_ROLE. Blocks placeAsk, placeBid, buy and sell.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice PAUSER_ROLE.
    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc ICapacityExchange
    function params() external view returns (ExchangeParams memory) {
        return _params;
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Reverts UnknownOrder for an id never issued. An inactive order with remaining > 0 was cancelled.
    function getOrder(uint256 orderId) external view returns (Order memory) {
        return _order(orderId);
    }

    /// @inheritdoc ICapacityExchange
    function orderCount() external view returns (uint256) {
        return _orderCount;
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Unbounded: a series with many resting orders can exceed an RPC's eth_call gas cap. Clients read
    ///      {activeOrderCount} and {activeOrderIdsPage} instead.
    function activeOrderIds(uint256 seriesId) external view returns (uint256[] memory) {
        return _activeIds[seriesId];
    }

    /// @notice Number of resting (active) orders of a series.
    function activeOrderCount(uint256 seriesId) external view returns (uint256) {
        return _activeIds[seriesId].length;
    }

    /// @notice At most `limit` ids of resting orders of a series, from position `offset` of the (unordered)
    ///         active set; empty past the end. Pages are consistent only while the book does not change.
    function activeOrderIdsPage(uint256 seriesId, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids)
    {
        uint256[] storage all = _activeIds[seriesId];
        uint256 n = all.length;
        if (offset >= n) return ids;
        uint256 count = n - offset < limit ? n - offset : limit;
        ids = new uint256[](count);
        for (uint256 i = 0; i < count; ++i) {
            ids[i] = all[offset + i];
        }
    }

    /// @notice Reference price of index key `key` ($/M dTok): the index value, else the governance value,
    ///         else 0 (no primary trading on the key).
    function referencePrice(bytes32 key) public view returns (uint256) {
        uint256 value = index.latest(key).value;
        return value != 0 ? value : _referencePrices[key];
    }

    /// @notice Treasury fees the settlement token refused, held until {sweepTreasury}.
    function treasuryAccrued() external view returns (uint256) {
        return _treasuryAccrued;
    }

    /// @inheritdoc ICapacityExchange
    /// @dev In order of first primary fill.
    function sellersOf(uint256 seriesId) external view returns (address[] memory) {
        return _sellers[seriesId];
    }

    /// @inheritdoc ICapacityExchange
    function positionOf(uint256 seriesId, address seller) external view returns (Position memory) {
        return _positions[seriesId][seller];
    }

    /// @inheritdoc ICapacityExchange
    function seriesBook(uint256 seriesId) external view returns (SeriesBook memory) {
        return _books[seriesId];
    }

    /// @inheritdoc ICapacityExchange
    /// @dev Fee at the current parameters for the ask's source. Reverts UnknownOrder or WrongSide.
    function quoteBuy(uint256 askId, uint64 lots) external view returns (uint256 notional, uint256 fee, uint256 total) {
        Order storage o = _order(askId);
        if (o.side != Side.Ask) revert WrongSide(askId);
        notional = DGT.notional(o.price, lots, token.getSeries(o.seriesId).lotDTok);
        fee = DGT.bps(notional, o.source == Source.Primary ? _params.primaryBuyerFeeBps : _params.resaleFeeBps);
        total = notional + fee;
    }

    /// @inheritdoc ICapacityExchange
    /// @dev 0 for asks, unknown ids and bids that are filled or cancelled.
    function bidLock(uint256 bidId) external view returns (uint256) {
        return _bidLocks[bidId].amount;
    }

    /// @notice AssuranceVault claim id of a seller's settlement in a series.
    function claimIdOf(uint256 seriesId, address seller) public pure returns (bytes32) {
        return keccak256(abi.encode(seriesId, seller));
    }

    // ── ERC-1155 receiver and ERC-165 ───────────────────────────────────────────────────

    /// @notice Accepts only units of `token` that this contract pulls in itself (resale ask escrow); any
    ///         other transfer is refused (the token then reverts ERC1155InvalidReceiver).
    function onERC1155Received(address operator, address, uint256, uint256, bytes memory)
        public
        view
        override
        returns (bytes4)
    {
        return msg.sender == address(token) && operator == address(this) ? this.onERC1155Received.selector : bytes4(0);
    }

    /// @notice Batch transfers are never solicited, so they are always refused.
    function onERC1155BatchReceived(address, address, uint256[] memory, uint256[] memory, bytes memory)
        public
        pure
        override
        returns (bytes4)
    {
        return bytes4(0);
    }

    function supportsInterface(bytes4 interfaceId) public view override(AccessControl, ERC1155Holder) returns (bool) {
        return interfaceId == type(ICapacityExchange).interfaceId || super.supportsInterface(interfaceId);
    }

    // ── Internal: orders ────────────────────────────────────────────────────────────────

    /// @dev Series terms every order must meet: price > 0 on the tick, lots ≥ the series minimum.
    function _orderTerms(uint256 seriesId, uint64 price, uint64 lots) private view returns (Series memory s) {
        s = token.getSeries(seriesId);
        if (price == 0 || price % s.tick != 0) revert InvalidPrice(price, s.tick);
        if (lots < s.minLots) revert BelowMinLots(lots, s.minLots);
    }

    function _place(uint256 seriesId, Side side, Source source, uint64 price, uint64 lots)
        private
        returns (uint256 orderId)
    {
        orderId = ++_orderCount;
        _orders[orderId] = Order({
            seriesId: seriesId,
            maker: msg.sender,
            side: side,
            source: source,
            price: price,
            lots: lots,
            remaining: lots,
            createdAt: block.timestamp.toUint64(),
            active: true
        });
        uint256[] storage ids = _activeIds[seriesId];
        ids.push(orderId);
        _activePosition[orderId] = ids.length;
        emit OrderPlaced(orderId, seriesId, msg.sender, side, source, price, lots);
    }

    /// @dev Marks the order inactive and swap-removes it from its series' active set.
    function _deactivate(uint256 orderId, Order storage o) private {
        o.active = false;
        uint256[] storage ids = _activeIds[o.seriesId];
        uint256 position = _activePosition[orderId];
        uint256 lastPosition = ids.length;
        if (position != lastPosition) {
            uint256 moved = ids[lastPosition - 1];
            ids[position - 1] = moved;
            _activePosition[moved] = position;
        }
        ids.pop();
        delete _activePosition[orderId];
    }

    function _order(uint256 orderId) private view returns (Order storage) {
        if (orderId == 0 || orderId > _orderCount) revert UnknownOrder(orderId);
        return _orders[orderId];
    }

    /// @dev Checks a taker's fill of `lots` from a resting order on `side` and takes them off the order.
    ///      `last` is true when the fill empties the order (which then leaves the book).
    function _take(uint256 orderId, Side side, uint64 lots) private returns (Order storage o, bool last) {
        o = _order(orderId);
        if (!o.active) revert OrderInactive(orderId);
        if (o.side != side) revert WrongSide(orderId);
        if (o.maker == msg.sender) revert SelfTrade();
        if (lots == 0) revert ZeroAmount();
        uint64 remaining = o.remaining;
        if (lots > remaining) revert InsufficientRemaining(lots, remaining);
        last = lots == remaining;
        o.remaining = remaining - lots;
        if (last) _deactivate(orderId, o);
    }

    /// @dev Prices a fill at the order's price and checks the trading window (and, for primary, the
    ///      seller's eligibility and the reference floor, and sizes the fill's default exposure) for `source`.
    function _newFill(Order storage o, uint256 orderId, uint64 lots, address buyer, address seller, Source source)
        private
        view
        returns (Fill memory f)
    {
        f.seriesId = o.seriesId;
        f.orderId = orderId;
        f.buyer = buyer;
        f.seller = seller;
        f.source = source;
        f.price = o.price;
        f.lots = lots;
        f.series = token.getSeries(f.seriesId);
        f.notional = DGT.notional(f.price, lots, f.series.lotDTok);
        if (source == Source.Primary) {
            _requireBefore(f.seriesId, f.series.start);
            _requireEligible(seller, f.seriesId, f.series);
            uint256 ref = _primaryReference(f.series, f.price);
            (,, uint256 ip) = DGT.imbalance(0, f.price, ref, _params.adderAlphaBps, _params.adderFloor);
            // + 1 per M dTok absorbs the flooring of a multi-fill position VWAP at settlement
            f.exposure = Math.ceilDiv(uint256(lots) * f.series.lotDTok * (ip + 1), DGT.PRICE_SCALE);
            f.fee = DGT.bps(f.notional, _params.primaryBuyerFeeBps);
        } else {
            _requireBefore(f.seriesId, f.series.end);
            f.fee = DGT.bps(f.notional, _params.resaleFeeBps);
        }
    }

    /// @dev Primary fill, with the buyer's notional + fee already held here: books the seller's position
    ///      and the series escrow, pays the fee, records the print and mints the buyer's units.
    function _executePrimary(Fill memory f) private {
        uint128 n = f.notional.toUint128();
        Position storage p = _positions[f.seriesId][f.seller];
        SeriesBook storage b = _books[f.seriesId];
        if (p.lots == 0) {
            _sellers[f.seriesId].push(f.seller);
            b.sellerCount += 1;
        }
        p.lots += f.lots;
        p.notional += n;
        _positionExposure[f.seriesId][f.seller] += f.exposure;
        b.primaryLots += f.lots;
        b.escrow += n;

        emit Trade(f.seriesId, f.orderId, f.buyer, f.seller, Source.Primary, f.price, f.lots, f.notional, f.fee, 0);
        _payFees(f.fee, DGT.bps(f.notional, _params.levyBps), LEVY_PRIMARY_BUYER);
        index.recordPrint(
            f.series.indexKey, f.price, (uint256(f.lots) * f.series.lotDTok).toUint128(), f.buyer, f.seller
        );
        token.mint(f.buyer, f.seriesId, f.lots);
    }

    /// @dev Resale fill, with the buyer's notional + fee already held here: pays the seller notional − fee,
    ///      both fees (levy to the vault), and moves the units from `unitsFrom` to the buyer.
    function _executeResale(Fill memory f, address unitsFrom) private {
        emit Trade(f.seriesId, f.orderId, f.buyer, f.seller, Source.Resale, f.price, f.lots, f.notional, f.fee, f.fee);
        _payFees(2 * f.fee, 2 * DGT.bps(f.notional, _params.levyBps), LEVY_RESALE);
        usdc.safeTransfer(f.seller, f.notional - f.fee);
        _units().safeTransferFrom(unitsFrom, f.buyer, f.seriesId, f.lots, "");
    }

    /// @dev Levy → AssuranceVault (pulled by the vault), the rest of the fee → treasury; a transfer the
    ///      settlement token refuses is accrued for {sweepTreasury} instead of reverting the trade.
    function _payFees(uint256 fee, uint256 levy, bytes32 levySource) private {
        if (levy != 0) vault.depositLevy(levy, levySource);
        if (fee > levy) {
            uint256 rest = fee - levy;
            if (!usdc.trySafeTransfer(treasury, rest)) {
                _treasuryAccrued += rest;
                emit TreasuryFeeAccrued(rest);
            }
        }
    }

    // ── Internal: settlement ────────────────────────────────────────────────────────────

    /// @dev Checks that the seller can be settled now and reads its delivery outcome: the oracle report,
    ///      or, once the grace period has passed without one, full delivery at the position VWAP.
    function _settlementInputs(uint256 seriesId, address seller, Position storage p)
        private
        view
        returns (SettlementMath.Inputs memory i, bool defaulted)
    {
        Series memory s = token.getSeries(seriesId);
        if (block.timestamp < s.end) revert WindowNotEnded(seriesId);
        if (p.lots == 0) revert NoPosition(seriesId, seller);
        if (p.settled) revert AlreadySettled(seriesId, seller);

        i.notional = p.notional;
        i.lots = p.lots;
        i.lotDTok = s.lotDTok;
        i.collateral = _deposited[seller];
        (bool reported, DeliveryReport memory report) = oracle.getReport(seriesId, seller);
        if (reported) {
            i.deliveredBps = report.deliveredBps;
            i.spotPrice = report.spotPrice;
        } else {
            uint256 graceEndsAt = uint256(s.end) + _params.reportGrace;
            if (block.timestamp < graceEndsAt) revert ReportPending(seriesId, seller, graceEndsAt);
            i.deliveredBps = BPS;
            i.spotPrice = DGT.vwap(i.notional, i.lots, i.lotDTok); // no shortfall, so no imbalance either
            defaulted = true;
        }
    }

    /// @dev Moves the settled position out of the series escrow into the buyer pool, counts the seller
    ///      as settled and finalizes the series with its last seller.
    function _closePosition(
        uint256 seriesId,
        address seller,
        Position storage p,
        SettlementMath.Outcome memory out,
        uint256 covered
    ) private {
        SeriesBook storage b = _books[seriesId];
        b.escrow -= p.notional;
        b.buyerPool += (out.refund + out.slashed + covered).toUint128();
        b.settledLots += p.lots;
        b.settledSellers += 1;
        emit SellerSettled(
            seriesId,
            seller,
            p.deliveredBps,
            out.sellerPayout,
            out.refund,
            out.imbalance,
            out.slashed,
            covered,
            out.imbalance - out.slashed - covered,
            p.defaulted
        );
        if (b.settledSellers == b.sellerCount) {
            b.finalized = true;
            emit SeriesFinalized(seriesId, b.buyerPool, b.primaryLots);
        }
    }

    // ── Internal: collateral and checks ─────────────────────────────────────────────────

    /// @dev Adds `notional` to the seller's open notional and `exposure` to its open exposure, and requires
    ///      the collateral for the new totals.
    function _reserve(address seller, uint256 notional, uint256 exposure) private {
        if (notional != 0) _openNotional[seller] += notional;
        if (exposure != 0) _openExposure[seller] += exposure;
        uint256 required = _requiredOf(seller);
        uint256 deposited = _deposited[seller];
        if (deposited < required) revert InsufficientCollateral(deposited, required);
    }

    /// @dev 0 without open notional, else max(minimum, open × rate / 1e4, open exposure) for the
    ///      provider's kind (open exposure is only ever non-zero with open notional).
    function _requiredOf(address seller) private view returns (uint256 required) {
        uint256 open = _openNotional[seller];
        if (open == 0) return 0;
        bool dataCenter = registry.getProvider(seller).kind == ProviderKind.DataCenter;
        required = DGT.bps(open, dataCenter ? _params.collateralBpsDataCenter : _params.collateralBpsLocal);
        uint256 minimum = dataCenter ? _params.minCollateralDataCenter : _params.minCollateralLocal;
        if (required < minimum) required = minimum;
        uint256 exposure = _openExposure[seller];
        if (required < exposure) required = exposure;
    }

    /// @dev The key's reference price; reverts NoReferencePrice without one and PriceBelowReference when
    ///      `price` is below PRIMARY_PRICE_FLOOR_BPS of it.
    function _primaryReference(Series memory s, uint64 price) private view returns (uint256 ref) {
        ref = referencePrice(s.indexKey);
        if (ref == 0) revert NoReferencePrice(s.indexKey);
        if (uint256(price) * BPS < ref * PRIMARY_PRICE_FLOOR_BPS) revert PriceBelowReference(price, ref);
    }

    function _requireEligible(address seller, uint256 seriesId, Series memory s) private view {
        if (!registry.isEligible(seller, s.grade, s.region, s.dataClass)) revert SellerIneligible(seller, seriesId);
    }

    function _requireBefore(uint256 seriesId, uint64 deadline) private view {
        if (block.timestamp >= deadline) revert TradingClosed(seriesId);
    }

    function _units() private view returns (IERC1155) {
        return IERC1155(address(token));
    }

    // ── Internal: governance ────────────────────────────────────────────────────────────

    function _setParams(ExchangeParams memory p) private {
        if (
            p.primaryBuyerFeeBps > MAX_FEE_BPS || p.primarySellerFeeBps > MAX_FEE_BPS || p.resaleFeeBps > MAX_FEE_BPS
                || p.resaleFeeBps > p.primaryBuyerFeeBps || p.levyBps > p.resaleFeeBps
                || p.levyBps > p.primarySellerFeeBps || p.collateralBpsLocal < MIN_COLLATERAL_BPS
                || p.collateralBpsLocal > MAX_COLLATERAL_BPS || p.collateralBpsDataCenter < MIN_COLLATERAL_BPS
                || p.collateralBpsDataCenter > MAX_COLLATERAL_BPS || p.adderAlphaBps > MAX_ADDER_ALPHA_BPS
                || p.adderFloor > MAX_ADDER_FLOOR || p.reportGrace < MIN_REPORT_GRACE
                || p.reportGrace > MAX_REPORT_GRACE || p.minCollateralLocal > MAX_MIN_COLLATERAL_LOCAL
                || p.minCollateralDataCenter > MAX_MIN_COLLATERAL_DATA_CENTER
        ) revert InvalidParams();
        _params = p;
        emit ParamsUpdated(p);
    }

    function _setTreasury(address treasury_) private {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasuryUpdated(treasury_);
    }
}
