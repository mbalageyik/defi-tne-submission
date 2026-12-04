// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

enum Side {
    Ask,
    Bid
}

/// @notice Primary = a provider sells new capacity (collateralised, mints units, creates a delivery
///         obligation). Resale = a holder sells units it already owns (units move, no new obligation).
enum Source {
    Primary,
    Resale
}

struct Order {
    uint256 seriesId;
    address maker;
    Side side;
    Source source; // asks: Primary or Resale; bids: always Primary (filled by either kind of seller)
    uint64 price; // $/M dTok in settlement-token base units, multiple of the series tick
    uint64 lots; // original size
    uint64 remaining;
    uint64 createdAt;
    bool active;
}

/// @notice A provider's primary delivery obligation in one series.
struct Position {
    uint64 lots;
    bool settled;
    bool defaulted; // settled by grace expiry without an oracle report (treated as full delivery)
    uint16 deliveredBps;
    uint128 notional; // buyer cash escrowed for this seller's obligation
    uint128 sellerPayout; // paid to the seller (delivered notional − seller fee)
    uint128 refund; // undelivered notional returned to the buyer pool
    uint128 imbalance; // imbalance payment owed (doc 04 §6.2)
    uint128 collateralSlashed; // part of imbalance paid from seller collateral
    uint128 vaultCovered; // part of imbalance paid by the AssuranceVault
}

struct SeriesBook {
    uint64 primaryLots; // units minted by primary trades
    uint64 settledLots; // primary lots whose seller is settled
    uint64 redeemedLots;
    uint32 sellerCount;
    uint32 settledSellers;
    uint128 escrow; // buyer cash held against unsettled obligations
    uint128 buyerPool; // refunds + imbalance owed to holders, paid pro rata on redemption
    uint128 redeemedAmount;
    bool finalized; // every seller settled ⇒ redemption open
}

/// @notice Rulebook parameters. Defaults: 600/300/50/40 bps fees, 2000/1000 bps collateral,
///         alpha 1500 bps, adder floor $0.25/M dTok, 1 h grace (testnet), $25 / $5,000 minimum collateral.
struct ExchangeParams {
    uint16 primaryBuyerFeeBps; // charged on top of notional at trade
    uint16 primarySellerFeeBps; // deducted from delivered notional at settlement (success-only)
    uint16 resaleFeeBps; // each side of a resale trade
    uint16 levyBps; // each side of every trade, carved out of the fee, paid to the AssuranceVault
    uint16 collateralBpsLocal;
    uint16 collateralBpsDataCenter;
    uint16 adderAlphaBps; // alpha in A = max(alpha · P_spot, A_floor)
    uint64 adderFloor; // A_floor, $/M dTok
    uint64 reportGrace; // seconds after window end before a seller may be settled without a report
    uint128 minCollateralLocal;
    uint128 minCollateralDataCenter;
}

/// @title ICapacityExchange — order book, atomic USDC delivery-versus-payment, seller collateral,
///        imbalance settlement and redemption for DGT capacity series.
/// @dev Money flow, primary trade:  buyer → (notional → series escrow) + (buyer fee → levy to vault, rest to treasury);
///      units minted to the buyer in the same transaction (DvP). At settlement the escrow pays the seller for
///      what was delivered; the undelivered part plus the imbalance payment (seller collateral first, then the
///      AssuranceVault) go to the series buyer pool, which holders redeem pro rata once every seller is settled.
interface ICapacityExchange {
    event CollateralDeposited(address indexed seller, uint256 amount);
    event CollateralWithdrawn(address indexed seller, uint256 amount);
    event OrderPlaced(
        uint256 indexed orderId, uint256 indexed seriesId, address indexed maker, Side side, Source source, uint64 price, uint64 lots
    );
    event OrderCancelled(uint256 indexed orderId, uint64 remaining);
    event Trade(
        uint256 indexed seriesId,
        uint256 indexed orderId,
        address indexed buyer,
        address seller,
        Source source,
        uint64 price,
        uint64 lots,
        uint256 notional,
        uint256 buyerFee,
        uint256 sellerFee
    );
    event SellerSettled(
        uint256 indexed seriesId,
        address indexed seller,
        uint16 deliveredBps,
        uint256 sellerPayout,
        uint256 refund,
        uint256 imbalance,
        uint256 collateralSlashed,
        uint256 vaultCovered,
        uint256 uncovered,
        bool defaulted
    );
    event SeriesFinalized(uint256 indexed seriesId, uint256 buyerPool, uint256 primaryLots);
    event Redeemed(uint256 indexed seriesId, address indexed holder, uint256 lots, uint256 payout);
    event ParamsUpdated(ExchangeParams params);
    event TreasuryUpdated(address treasury);

    error UnknownOrder(uint256 orderId);
    error OrderInactive(uint256 orderId);
    error NotMaker(uint256 orderId);
    error WrongSide(uint256 orderId);
    error SelfTrade();
    error InvalidPrice(uint64 price, uint64 tick);
    error BelowMinLots(uint64 lots, uint32 minLots);
    error InsufficientRemaining(uint64 requested, uint64 remaining);
    error SellerIneligible(address seller, uint256 seriesId);
    error InsufficientCollateral(uint256 deposited, uint256 required);
    error TradingClosed(uint256 seriesId);
    error WindowNotEnded(uint256 seriesId);
    error NoPosition(uint256 seriesId, address seller);
    error AlreadySettled(uint256 seriesId, address seller);
    error ReportPending(uint256 seriesId, address seller, uint256 graceEndsAt);
    error NotFinalized(uint256 seriesId);
    error SlippageExceeded(uint256 cost, uint256 maxCost);
    error InvalidParams();
    error ZeroAmount();

    // ── Collateral (sellers) ────────────────────────────────────────────────────────────
    function depositCollateral(uint256 amount) external;

    /// @notice Only free collateral (deposited − required) can be withdrawn. Never paused.
    function withdrawCollateral(uint256 amount) external;

    /// @notice deposited = collateral held; required = 0 if openNotional == 0, else
    ///         max(minCollateral[kind], openNotional × collateralBps[kind] / 1e4, open default exposure), where
    ///         the open default exposure is Σ over unsettled primary fills of lots × lotDTok × (max(0, R − price)
    ///         + max(alpha · R, A_floor) + 1) / 1e6 (rounded up) at the key's reference price R at the fill;
    ///         openNotional = unsettled primary position notional + remaining notional of resting primary asks.
    function collateralOf(address seller)
        external
        view
        returns (uint256 deposited, uint256 required, uint256 openNotional);

    // ── Orders ──────────────────────────────────────────────────────────────────────────
    /// @notice Primary: seller must be registry-eligible for the series and post collateral for the
    ///         ask's notional; the key needs a reference price R and price ≥ 70% of R; allowed until series
    ///         start. Resale: escrows `lots` units from the maker (requires setApprovalForAll); allowed until
    ///         series end.
    function placeAsk(uint256 seriesId, uint64 price, uint64 lots, Source source) external returns (uint256 orderId);

    /// @notice Locks notional + primary buyer fee (the higher fee) from the maker; any unused part is
    ///         refunded on fill (resale fills cost less) or on cancel. Allowed until series end.
    function placeBid(uint256 seriesId, uint64 price, uint64 lots) external returns (uint256 orderId);

    /// @notice Maker cancels; releases collateral reserve, units or bid lock. Never paused.
    function cancel(uint256 orderId) external;

    /// @notice Take an ask. Buyer pays notional + fee (primary 600 bps / resale 50 bps) via transferFrom;
    ///         `maxCost` bounds the total. Units are minted (primary) or released (resale) to the buyer
    ///         in the same transaction. Primary: the price must still be ≥ 70% of the key's reference price
    ///         and the maker's collateral must cover its requirement including the fill's default exposure.
    function buy(uint256 askId, uint64 lots, uint256 maxCost) external;

    /// @notice Hit a bid. `source` = Primary (an eligible provider sells new capacity; collateral
    ///         checked; before series start) or Resale (a holder delivers units; before series end).
    function sell(uint256 bidId, uint64 lots, Source source) external;

    // ── Settlement ──────────────────────────────────────────────────────────────────────
    /// @notice Permissionless once the window has ended. Uses the DeliveryOracle report for
    ///         (seriesId, seller); without one, only after end + reportGrace, as full delivery.
    function settleSeller(uint256 seriesId, address seller) external;

    /// @notice After the series is finalized: burns `lots` of the caller's units and pays
    ///         buyerPool × lots / primaryLots.
    function redeem(uint256 seriesId, uint256 lots) external returns (uint256 payout);

    // ── Governance ──────────────────────────────────────────────────────────────────────
    /// @notice GOVERNOR_ROLE. Caps: every fee ≤ 1,000 bps, levy ≤ each fee, collateral bps in
    ///         [500, 10,000], alpha ≤ 5,000 bps, adderFloor ≤ $10/M dTok, reportGrace in [1 hour, 30 days],
    ///         minCollateralLocal ≤ $1,000, minCollateralDataCenter ≤ $100,000.
    function setParams(ExchangeParams calldata params) external;

    function setTreasury(address treasury) external;

    // ── Views ───────────────────────────────────────────────────────────────────────────
    function params() external view returns (ExchangeParams memory);

    function treasury() external view returns (address);

    function getOrder(uint256 orderId) external view returns (Order memory);

    function orderCount() external view returns (uint256);

    /// @notice Ids of resting (active) orders of a series, unordered.
    function activeOrderIds(uint256 seriesId) external view returns (uint256[] memory);

    function sellersOf(uint256 seriesId) external view returns (address[] memory);

    function positionOf(uint256 seriesId, address seller) external view returns (Position memory);

    function seriesBook(uint256 seriesId) external view returns (SeriesBook memory);

    /// @notice Cost of taking `lots` of ask `askId`: notional, fee and total = notional + fee.
    function quoteBuy(uint256 askId, uint64 lots) external view returns (uint256 notional, uint256 fee, uint256 total);

    /// @notice Settlement-token amount currently locked for bid `bidId`.
    function bidLock(uint256 bidId) external view returns (uint256);
}
