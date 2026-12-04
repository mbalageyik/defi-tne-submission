# Exchange of AI on Avalanche — Build Specification (v1, 3 Dec 2026)

> Source of truth for every team (contracts, services, web, L1, docs, QA). Solidity interfaces in
> `contracts/contracts/interfaces/*.sol` and the math in `contracts/contracts/libraries/DGT.sol`
> are normative: implementations MUST conform to them (`contract X is IX`). If this document and an
> interface disagree, the interface wins; record the discrepancy in your report.

## 0. One paragraph

**Exchange of AI matches, Avalanche settles.** Exchange of AI (T&E — "Token and Exchange", *we build
the price of compute*) is a non-custodial market for AI inference capacity. Providers — a person with
a GPU or a Mac running open-weight models, or a data center running a cluster — sell **standardized,
graded throughput** (DGT lots) as ERC-1155 tokens against posted collateral. Buyers pay USDC into a
contract escrow in the same transaction that mints their units (delivery-versus-payment). A metering
gateway routes buyers' OpenAI-compatible requests to the sellers' nodes, measures delivery, and an
attestor committee signs the outcome; the contract then pays sellers for what they delivered and pays
buyers back for what they did not, plus an **imbalance payment** funded by the seller's collateral and,
beyond it, by an ERC-4626 **Delivery Assurance Fund**. Corporations can assign unused AI commitments
(reserved throughput under enterprise agreements) through a consent-gated **Commitment Desk** with
escrowed settlement. Every arm's-length trade becomes a **print** in an on-chain **Compute Price
Index** with IOSCO-style sufficiency flags, readable by any protocol through a Chainlink-compatible
feed and broadcast from the T&E L1 to C-Chain over Avalanche Interchain Messaging (ICM).

## 1. Who it is for (target users)

| User | Need | What they do here |
|---|---|---|
| Personal / local provider | Earn from an idle GPU or Mac without a sales team | Run `tne-node` next to Ollama / llama.cpp / vLLM, register, post small collateral ($25 min), sell hourly or daily lots |
| Data-center provider (neocloud, colo, enterprise cluster) | Sell reserved capacity forward with a credible counterparty | Register, qualify at G1–G2, post 10% collateral ($5,000 min), sell D/W/M lots |
| Buyer (startup, enterprise team, researcher, personal developer) | Reserved, graded, region- and data-class-specific throughput at a known price, with recourse if it is not delivered | Buy lots, generate an API key by signing, call an OpenAI-compatible endpoint, get refunds + imbalance automatically |
| Corporate holder of an unused AI commitment | Recover value from a commitment it will not consume | Intake a slice on the Commitment Desk; escrowed sale with provider consent |
| Liquidity provider | Underwrite delivery risk for the levy | Deposit USDC into the Delivery Assurance Fund (ERC-4626) |
| DeFi protocols / risk teams | A reference price for compute | Read `IndexFeed` (AggregatorV3Interface) on C-Chain or on the L1 |

## 2. Architecture

```
                       ┌────────────────────────────── T&E Compute L1 (Avalanche L1, subnet-evm) ─┐
 Provider node         │  ProviderRegistry   CapacityToken (ERC-1155)   CapacityExchange           │
 (tne-node: Ollama/    │  DeliveryOracle (M-of-N EIP-712)   ComputePriceIndex   AssuranceVault     │
  vLLM/llama.cpp) ─ws─►│  CommitmentDesk (ERC-721)   SettlementKeeper (Chainlink Automation API)   │
        ▲              │  IndexBroadcaster ──ICM──┐   SettlementTokenRemote (USDC bridged via ICM)  │
        │ jobs         └──────────────────────────┼────────────────────────────────────────────────┘
 ┌──────┴──────┐  reports (EIP-712)               │ ICM (Teleporter)
 │ T&E Gateway │──────────────────────────────►   ▼
 │ OpenAI API  │                     ┌──────────── Avalanche C-Chain (Fuji / Mainnet) ──────────────┐
 │ metering    │◄── buyers (API key  │  USDC   SettlementTokenHome (lock/release)                   │
 │ attestor    │    signed by wallet)│  IndexMirror ── IndexFeed (AggregatorV3Interface) per key    │
 └─────────────┘                     └──────────────────────────────────────────────────────────────┘
 Keeper: lists rolling series, publishes index periods, settles sellers, relays ICM (local dev).
 Web dApp (Vite + React + wagmi/viem): markets, provider console, buyer console, desk, index, fund, network.
```

**Deployment modes** (one codebase, `contracts/scripts/deploy.ts --mode`):
- `single`: everything on one chain (local Hardhat node 31337, Fuji C-Chain 43113, or our own Avalanche L1 on
  Fuji, chain id 20261205, deployed by `.github/workflows/deploy-l1.yml`: `docs/L1.md`). Settlement token =
  `MockUSDC` ("Test USDC", symbol `tUSDC`, 6 dp, public faucet) on test networks, or an existing USDC.
- `l1`: core on the T&E L1 (chainId **202612**), settlement token = `SettlementTokenRemote` (USDC bridged
  from C-Chain over ICM); on C-Chain: USDC, `SettlementTokenHome`, `IndexMirror`, `IndexFeed`s.
- `multichain-local`: two local Hardhat nodes (31337 = "C-Chain", 202612 = "T&E L1") with
  `MockTeleporterMessenger` on each and the keeper acting as the ICM relayer.

## 3. Units and rulebook (normative; see `DGT.sol`)

- Settlement token: 6 decimals. `$1 = 1_000_000`.
- **Price**: token base units per **1,000,000 dTok** (`$/M dTok`). `3_000_000` = $3.00/M dTok.
- **Lot**: 10,000 dTPM sustained over the whole window ⇒ `lotDTok = 10,000 × minutes(end − start)`.
- **Notional** = `price × lots × lotDTok / 1e6`. H lot at $3.00 = **$1.80**; D lot = $43.20; M (30 d) = $1,296.
- **Windows**: H = 1 h, D = 1 d, W = 7 d, M = 28–31 d, Q = 89–92 d. **Min order**: D 10 lots, W 5, else 1.
- **Tick**: G1–G2 $0.005/M dTok (`5_000`), G3–G4 $0.001/M dTok (`1_000`). Prices must be multiples.
- **Grades** (doc 04 §2.2): dCI floors G1 55 · G2 42 · G3 28 · G4 15; speed floors 40 / 60 / 150 / 400 tok/s
  (G1 slowest-allowed because frontier). Higher grade delivers at par (a G2 endpoint can sell G2–G4).
- **Data classes**: D0 Open · D1 No-Train · D2 ZDR · D3 ZDR + resident + certified; higher class delivers lower.
- **Hubs**: USE, EUW, TRC (TRC is a segregated book; production settles in a TRY token — same contracts,
  separate deployment). No unilateral region substitution.
- **dTok normalization** (doc 04 §2.1, implemented in `@tne/sdk/dtok`): uncached input ×1.0; cache read
  ×0.10; cache write ×1.25 (5-min) / ×2.00 (1-h); output ×R_out (5.0 G1/G2, 4.0 G3, 3.0 G4); reasoning tokens
  count as output but capped at ρ = 4.0 × visible output; batch ×0.5; requests with > 200k context ×2.
- **Ticker**: `DGT.<G>.<R>.<D>.<W>.<label>`; label: H `YYYY-MM-DDTHH` · D `YYYY-MM-DD` · W `YYYY-Www` ·
  M `YYYY-MM` · Q `YYYYQn` (UTC, from `start`). Index key label: `DGT.<G>.<R>.<D>`.

### Fees, collateral, assurance (defaults; governance-bounded)

| Item | Default | Notes |
|---|---|---|
| Primary buyer fee | 600 bps of notional, at trade | of which **40 bps levy → AssuranceVault**, rest → treasury |
| Primary seller fee | 300 bps of **delivered** notional, at settlement | success-only; of which 40 bps levy → vault |
| Resale fee | 50 bps each side | of which 40 bps each side levy → vault |
| Reference price R | the key's index value, else a value governance sets per key | `setReferencePrice`; the index value always wins; without R no primary trading on the key (`NoReferencePrice`). The deploy sets $4.80 / $2.45 / $1.15 / $0.62 for the four §9 keys |
| Primary price floor | 70% of R | a primary price below it reverts `PriceBelowReference`, at `placeAsk` and again at every primary fill against the R of that moment; resale is not banded |
| Seller collateral | max(minimum, rate × open notional, open default exposure) | rate Local 20% / DataCenter 10%; minimum $25 (Local) / $5,000 (DataCenter) once any notional is open; open notional = unsettled positions + resting primary asks. Each primary fill adds its default exposure ⌈lots × lotDTok × (max(0, R − P) + max(α × R, A_floor) + 1) / 1e6⌉ at the R of the fill until its position settles, so a total default reported at spot ≤ R is paid from collateral alone; tested at every primary ask, fill and withdrawal |
| Imbalance adder | A = max(15% × P_spot, $0.25/M dTok) | IP = max(0, P_spot − P_k) + A ; Pay = S/1e6 × IP |
| Assurance cover cap | min($250,000, 15% of fund) per claim | claim = one seller-series settlement, paid once; the fund pays only what collateral cannot (with exposure collateral: a spot above the fill's R) |
| Assurance fund exits | two-step: `requestExit`, then withdraw / redeem in [request + 1 d, request + 3 d) | the window lets out at most the shares held at the request, less any that left the account since; shares received later wait for a request of their own |
| Report grace | 1 h (testnet/local) · 3 d (mainnet) | after it, a seller without a report settles as full delivery |
| Desk fees | Desk 10% seller · RFQ 8% seller · Posted 8% seller + 2% buyer | success-only; nothing on refused / expired / failed |
| Desk listing bond | $250 | back to the seller on every exit except `withdrawAfterMatch` (seller backs out of a match): then to the buyer as documented costs |
| Desk deadlines | execution 14 days after consent; `transferBy` ≤ 180 days after listing | after the execution deadline anyone can mark failed_execution → refund; after `transferBy` only expiry |
| Stolen-inventory floor | 40% of the slice key's official value | an ask whose price per 1.00 of face is lower is refused at listing, only while that value is at most 90 days old |
| Index period | 1 h (testnet/local) · 1 d (mainnet) | |

Governance hard caps (each contract refuses parameters outside them): fees ≤ 10%, resale fee ≤ primary
buyer fee, levy ≤ resale and seller fees; collateral rates 5–100%; α ≤ 50%; A_floor ≤ $10/M dTok; minimum
collateral ≤ $1,000 (Local) / $100,000 (DataCenter); report grace 1 h – 30 d (exchange). Cover cap ≤ 50% of
the fund and ≤ $10,000,000 per claim; exit cooldown and window 1 h – 30 d each (fund). Listing bond ≤
$100,000; execution window 1 h – 90 d; stolen-inventory floor ≤ 40% (0 switches it off), its reference age
1–365 days (desk). Reference prices, attestors, consent authorities and hold releases have no cap
(`docs/SECURITY-REVIEW.md` §7).

## 4. Contracts (Solidity 0.8.28, OpenZeppelin 5.6.1, evm cancun, optimizer 200)

Directory: `contracts/contracts/<area>/<Name>.sol`; tests `contracts/test/<Name>.t.sol` (Solidity, Hardhat 3
runner with Foundry-style cheatcodes via `contracts/test/utils/Test.sol` — **forge-std is not available**)
and `contracts/test/*.test.ts` (viem + `node:test`, for multi-contract flows). Every state-changing public
function: custom errors, events, `nonReentrant` where tokens move, checks-effects-interactions, `SafeERC20`.
`Pausable` blocks only new risk (orders, fills, matches, intakes); **never** cancels, withdrawals of free
collateral, settlement, redemption, refunds or expiries (users can always exit).

| Area / file | Contract | Constructor | Notes |
|---|---|---|---|
| `mocks/MockUSDC.sol` | MockUSDC | `()` | ERC20 + ERC20Permit, name "Test USDC", symbol "tUSDC", 6 dp; `faucet(uint256 amount)` mints ≤ 10,000e6 per call to caller; `mint(to, amt)` for MINTER (deployer). |
| `registry/ProviderRegistry.sol` | ProviderRegistry | `(address admin)` | implements IProviderRegistry; AccessControl. |
| `exchange/CapacityToken.sol` | CapacityToken | `(address admin, string baseURI)` | ERC1155 + ERC1155Supply + AccessControl; `uri(id)` = baseURI + id; `setBaseURI` (GOVERNOR). |
| `oracle/DeliveryOracle.sol` | DeliveryOracle | `(address admin, ICapacityToken token, address[] attestors, uint8 threshold)` | EIP712 ("TNE Delivery Oracle","1"). |
| `index/ComputePriceIndex.sol` | ComputePriceIndex | `(address admin, IProviderRegistry registry, uint64 periodLength)` | incremental aggregates; see §4.4. |
| `index/IndexFeed.sol` | IndexFeed | `(IIndexSource source, bytes32 key, string description)` | AggregatorV3Interface; decimals 6; roundId = period; answer = value; reverts `NoData()` when value == 0. |
| `vault/AssuranceVault.sol` | AssuranceVault | `(address admin, IERC20 asset)` | ERC4626 ("T&E Delivery Assurance Fund", "tneDAF"), `_decimalsOffset() = 6`. |
| `exchange/CapacityExchange.sol` | CapacityExchange | `(address admin, IERC20 usdc, ICapacityToken token, IProviderRegistry registry, IDeliveryOracle oracle, IComputePriceIndex index, IAssuranceVault vault, address treasury, ExchangeParams p)` | must stay < 24,576 bytes deployed; move pure helpers to libraries if needed. ERC1155Holder. |
| `keeper/SettlementKeeper.sol` | SettlementKeeper | `(ICapacityExchange exchange, ICapacityToken token)` | AutomationCompatibleInterface. `checkData = abi.encode(uint256 fromSeriesId, uint256 toSeriesId, uint256 maxItems)`; `performData = abi.encode(uint256[] seriesIds, address[] sellers)`; perform settles each with try/catch and emits `UpkeepPerformed(settled, failed)`. |
| `desk/CommitmentDesk.sol` | CommitmentDesk | `(address admin, IERC20 usdc, IComputePriceIndex index, address treasury)` | ERC721 ("T&E Commitment Slice", "TNE-SLICE"); transfers only by the desk. |
| `icm/MockTeleporterMessenger.sol` | MockTeleporterMessenger | `(bytes32 blockchainID)` | dev/test only; see §4.7. |
| `icm/IndexBroadcaster.sol` | IndexBroadcaster | `(address admin, ITeleporterMessenger messenger, IIndexSource index, bytes32 destinationBlockchainID, address mirror)` | |
| `icm/IndexMirror.sol` | IndexMirror | `(address admin, address messenger, bytes32 sourceBlockchainID, address broadcaster)` | ITeleporterReceiver + IIndexSource. |
| `icm/SettlementTokenHome.sol` | SettlementTokenHome | `(address admin, address messenger, IERC20 token)` | lock & release; `setRemote(bytes32 chainId, address remote)`. |
| `icm/SettlementTokenRemote.sol` | SettlementTokenRemote | `(address admin, address messenger, bytes32 homeBlockchainID, address home)` | ERC20 "USDC (bridged via ICM)", "USDC.e", 6 dp. |

### 4.1 ProviderRegistry
Behaviour per interface NatSpec. `register` needs a non-zero `entityId` that is not an address entity (its
high 96 bits all zero: `ReservedEntity`), so nobody can merge into another account's address entity.
`entityOf(a)` is the provider's declared entityId only once an attestor has confirmed it, else
`bytes32(uint256(uint160(a)))` (also for every unregistered account). Confirmation: `qualify` confirms the
registration, entity included; `confirmEntity(provider, entityId)` (ATTESTOR_ROLE; same rules as at
registration) sets and confirms one, to link the wallets of one operator or correct a declaration
(`ProviderEntityConfirmed`). `entityConfirmed(provider)` tells whether it happened. The index tests
arm's-length pairs and concentration with `entityOf`. `providerAt(i)` enumerates registration order.

### 4.2 CapacityToken
`createSeries` (LISTER_ROLE): `DGT.validateTerms`, `DGT.checkWindowLength`, `start > block.timestamp`; stores
`Series{…, lotDTPM: 10_000, minLots: DGT.minLots(window), tick: DGT.tick(grade), lotDTok: DGT.lotDTok(start,end),
indexKey: DGT.indexKey(grade,region,dataClass)}`. `mint`/`burn` MINTER_ROLE only.

### 4.3 CapacityExchange — exact semantics
Storage: orders (sequential ids from 1), per-series active order id set (swap-remove), per-series seller list,
positions (each with the default exposure its fills added), `SeriesBook`, collateral `deposited[seller]`,
`openNotional[seller]`, `openExposure[seller]`, bid locks, governance reference prices per index key,
`treasuryAccrued`.

- **Reference price and floor** (primary only): `referencePrice(key)` = `index.latest(key).value` when
  non-zero, else the governance value (`setReferencePrice(key, price)`, GOVERNOR_ROLE, 0 clears it). Every
  primary `placeAsk` and every primary fill (buy of a primary ask, primary `sell`) needs R ≠ 0
  (`NoReferencePrice(key)`) and `price × 1e4 ≥ R × PRIMARY_PRICE_FLOOR_BPS` (7,000; else
  `PriceBelowReference(price, R)`), against the R of that moment.
- **Collateral**: `required = 0` without open notional, else `max(minCollateral[kind], openNotional ×
  collateralBps[kind] / 1e4, openExposure)`. A primary fill's default exposure is `⌈lots × lotDTok ×
  (max(0, R − price) + max(alpha × R, adderFloor) + 1) / 1e6⌉` (the + 1 per M dTok absorbs the flooring of a
  multi-fill position VWAP at settlement); it joins the position and `openExposure[seller]` and leaves them
  at settlement. `depositCollateral` is open to anyone (`ZeroAmount` for 0); `withdrawCollateral(amount)` needs
  `deposited ≥ required + amount` (`InsufficientCollateral(deposited, required + amount)`), so the imbalance of
  a failure reported at a spot ≤ R stays behind until settlement. Views `collateralOf(seller) → (deposited,
  required, openNotional)` and `exposureOf(seller)`.
- **placeAsk(Primary)**: series exists, `now < start`, price > 0 and `price % tick == 0`, `lots ≥ minLots`,
  `registry.isEligible(maker, grade, region, dataClass)`, R and the floor; `openNotional += notional(price,
  lots)`; require `deposited ≥ required`. **placeAsk(Resale)**: `now < end`; transfer `lots` units maker →
  exchange.
- **placeBid**: `now < end`; lock `notional + primaryBuyerFee` (transferFrom).
- **buy(askId, lots, maxCost)**: taker ≠ maker; `lots ≤ remaining`; Primary requires `now < start`, the seller
  still eligible and the price still clear of the floor; Resale requires `now < end`. Cost = notional + fee;
  `cost ≤ maxCost`. Primary: the fill's exposure joins the maker's `openExposure` and the maker's collateral is
  tested again (`InsufficientCollateral` until the maker tops up, e.g. after a slash on another series);
  notional → escrow (`book.escrow`), fee split levy/treasury, `token.mint(buyer)`, position += (lots,
  notional, exposure), add seller to `sellersOf` on first fill (`sellerCount++`), `book.primaryLots += lots`,
  record print to index (`series.indexKey, price, lots × lotDTok, buyer, seller`). The ask's reserve becomes
  position notional (openNotional unchanged). Resale: seller gets notional − resale fee, buyer pays notional +
  resale fee, levies to vault, units exchange → buyer. No print for resale.
- **sell(bidId, lots, source)**: taker ≠ maker. Primary: `now < start`, eligibility, R and the floor on the
  bid's price, `openNotional += notional`, `openExposure += exposure`, collateral check, mint to bidder, same
  accounting as primary buy, print. Resale: `now < end`, units taker → bidder (requires approval), seller gets
  notional − resale fee, bidder's lock pays notional + resale fee, surplus of the lock for those lots refunded
  to the bidder immediately.
- **cancel**: maker only, any time; Primary ask releases reserve; Resale ask returns units; Bid refunds lock.
- **Fees**: levy → vault (`depositLevy`), the rest → treasury. A treasury transfer the settlement token refuses
  is kept in `treasuryAccrued` (`TreasuryFeeAccrued`) and paid to the current treasury by `sweepTreasury()`
  (anyone), so a blocked treasury stops no trade or settlement.
- **settleSeller**: `now ≥ end`; position exists and unsettled. Report present ⇒ use `deliveredBps`,
  `spotPrice`; else require `now ≥ end + reportGrace` ⇒ `deliveredBps = 10_000`, `spot = vwap`, `defaulted`.
  `delivered = notional × d / 1e4`; `refund = notional − delivered`; `sellerFee = bps(delivered,
  primarySellerFeeBps)`; `levy = bps(delivered, levyBps)`; `shortfall = lots × lotDTok × (1e4 − d) / 1e4`;
  `(imb,,) = DGT.imbalance(shortfall, vwap(notional,lots,lotDTok), spot, alpha, floor)`;
  `slash = min(imb, deposited[seller])`; `covered = vault.cover(keccak256(seriesId, seller), this, imb − slash)`
  if `imb > slash`; `uncovered = imb − slash − covered`; `buyerPool += refund + slash + covered`;
  `escrow −= notional`; pay seller `delivered − sellerFee` (a payout the token refuses is credited to the
  seller's collateral instead, `PayoutCredited`); levy → vault; `sellerFee − levy` → treasury;
  `openNotional −= notional`; `openExposure −=` the position's exposure; mark settled; when
  `settledSellers == sellerCount` ⇒ `finalized` + event.
- **redeem(seriesId, lots)**: finalized; `lots > 0` (`ZeroAmount`) and `lots ≤ primaryLots − redeemedLots`
  (`InsufficientRemaining`: units minted outside a primary trade never draw on the pool); burns caller's units;
  `payout = buyerPool × lots / primaryLots` (floor); transfers; tracks `redeemedLots`, `redeemedAmount`.
- **Reads**: `activeOrderIds(seriesId)` (normative, unbounded); `activeOrderCount(seriesId)` and
  `activeOrderIdsPage(seriesId, offset, limit)` (bounded: clients read resting orders in pages);
  `referencePrice(key)`, `exposureOf(seller)`, `treasuryAccrued()`.
- **Invariants (tested, incl. invariant/fuzz)**: token balance of exchange = Σ escrow + Σ (buyerPool −
  redeemedAmount) + Σ deposited collateral + Σ bid locks + `treasuryAccrued` (≥ once someone transfers the
  token in directly); `totalSupply(series) + redeemedLots == primaryLots`; `openNotional` = the notional of
  unsettled positions and resting primary asks; no exposure without an unsettled position; `required` follows
  the collateral rule; a settled seller never receives more than its notional; slashed + covered ≤ imbalance;
  a buyer pool = refunds + slashed collateral + fund cover; redemption never pays ahead of the pro rata share
  (dust < 1 base unit per redemption); no path lets a non-maker cancel or move another account's funds.

### 4.4 ComputePriceIndex
`period = block.timestamp / periodLength`. Per (key, period): `n, volume, notional (Σ price×volume)`,
per-pair volume (pair = keccak(buyerEntity, sellerEntity)), distinct pair count, max pair volume, per
seller-entity and buyer-entity volume and their maxima — all updated in `recordPrint` (O(1)). VWAP =
Σ price × volume / Σ volume. Related prints (same entity) are excluded (`PrintExcluded`, reason
`"RELATED"`; entities are `registry.entityOf`, so only attestor-confirmed entities link wallets, §4.1).
`publish` after the period ends computes flags (thresholds: n ≥ 5, pairs ≥ 3, pair ≤ 40%, seller ≤ 30%,
buyer ≤ 20%, outlier band 30%) per the interface NatSpec, appends to `publishedPeriods`, updates `latest`
(newest published point, whatever its flags) and the official value (used for carry and the outlier test).
Keys become known on first print or `setLabel`.

- **Holds**: a sufficient point more than 30% from the official value is published `OUTLIER_HOLD | CARRIED`
  with the official value. So is a sufficient point inside that band whose VWAP is more than 50% from the drift
  reference (**drift hold**, so the band cannot walk the value 29% a period without limit): the value of the
  point published 24 periods earlier, or of the drift anchor if that is later. The anchor is the key's first
  official period, moved forward by every release (`driftAnchorPeriod(key)`). A key's first sufficient point
  has no outlier or drift test.
- **Release**: `releaseHold(key, period)` (GOVERNOR_ROLE) turns a held point into value = VWAP, flags
  `SUFFICIENT | RELEASED`, `publishedAt` = the release time; the VWAP becomes the official value unless a later
  period already set one, and the drift anchor moves to `period`. It reverts `NotHeld` for a point that is not
  held and `ReleaseTooSoon(key, period)` in the second the point was published, so every released version
  carries a strictly newer `publishedAt` (broadcasters and the C-Chain mirror key versions on it).

### 4.5 AssuranceVault
ERC4626 with OZ virtual-offset protection (`_decimalsOffset() = 6`); a deposit or mint that would issue no
shares reverts `ZeroShares`. `depositLevy` (LEVY_ROLE) pulls tokens; `totalLevies` increments; 0 is a no-op.
`cover` (COVER_ROLE) pays `min(requested, coverCap(), asset.balanceOf(this))` once per claim id (again:
`ClaimAlreadyCovered`), `totalCovered` increments, emits `Covered`. Defaults `capAbsolute = 250_000e6`,
`capBps = 1_500`; `setCaps` refuses `capBps > 5,000` and `capAbsolute > MAX_CAP_ABSOLUTE` ($10,000,000).
Deposits and levies are never paused.

**Exits are two-step**, so an LP cannot leave between a public, final deficient report and the settlement
that draws the claim, nor redeem, settle and deposit again in one transaction to shrink the cap:
- `requestExit()` records the caller's share balance and opens a window [now + `exitCooldown`, … +
  `exitWindow`) (defaults 1 day and 2 days; `setExitParams`, GOVERNOR_ROLE, 1 h – 30 d each; a pending window
  keeps its times). A new request replaces the pending one.
- `maxWithdraw` and `maxRedeem` are 0 outside the window; inside it they cover at most the shares the request
  still covers (`exitSharesOf(owner)`): the balance at the request less every share that has left the account
  since (transfer, withdraw, redeem). Beyond that ERC-4626 reverts `ERC4626ExceededMaxWithdraw` /
  `ERC4626ExceededMaxRedeem`.
- Shares that arrive later (deposit, mint, transfer, also from a third party) neither join nor cancel the
  request: they wait a full cooldown under a request of their own. So nobody can keep an LP from exiting by
  sending it shares (security review C21), and shares moved to an address that requested earlier cannot leave
  through its window. Shares in cooldown keep bearing cover paid in the meantime.
- Views: `exitWindowOf(owner) → (opensAt, closesAt)`, `exitSharesOf(owner)`, `exitCooldown`, `exitWindow`.
  Governance keeps the cooldown above the exchange's report grace plus settlement latency (testnet: 1 day
  against a 1 h grace; mainnet: more than 3 days).

### 4.6 CommitmentDesk
Exactly the lifecycle in `ICommitmentDesk.sol`. Every transition emits `SliceTransition(id, from, to,
actor, note)`. On-chain deviation from the fiat rulebook, deliberate: buyer funds are escrowed by the
contract **at match** (not at consent) so a provider's consent is never spent on an unfunded buyer;
the contract, not T&E, holds them, and every exit refunds them in full. Price print on settlement:
key `DGT.sliceIndexKey(instrument)`, price `ask × 1e6 / faceValue`, volume `faceValue`, buyer/seller.

- **Listing** (`list`, seller): the instrument has a consent authority, which is recorded for the slice
  (`sliceAuthority(sliceId)`); the seller is KYB-cleared; `now < transferBy ≤ now + MAX_TRANSFER_WINDOW`
  (180 days, else `TransferByTooLate`); then, in this order, price per face > 0, the stolen-inventory floor
  and the corridor. The floor refuses `pricePerFace × 1e4 < V × floorBps` (`BelowStolenInventoryFloor`),
  where V is the slice key's official value, applied only while V is at most `maxReferenceAge` old
  (`setStolenInventoryFloor(floorBps, maxReferenceAge)`, GOVERNOR_ROLE: floorBps ≤ 4,000, 0 switches it off;
  age 1–365 days, default 90). The listing bond is pulled from the seller.
- **Match** (`matchSlice`, buyer): the buyer and, still, the seller are KYB-cleared, `now ≤ transferBy`, and
  the authority recorded at listing is still the instrument's (else `UnknownAuthority`).
- **Consent and execution**: signed (EIP-712) by the authority recorded at listing, and only while it is still
  the instrument's authority. A rotation or removal by governance (`setConsentAuthority`) therefore blocks the
  slices in flight instead of letting a new key approve them: Listed, Matched and ConsentRequested slices can
  then be expired at once (`expire`: full refund, bond to the seller); Consented ones fail execution after
  their deadline.
- **Seller exits name the state they leave**: `withdraw` delists from Listed only (bond back to the seller);
  `withdrawAfterMatch` backs out from Matched only (buyer refunded in full and paid the bond as documented
  costs). A match that lands before a delisting makes the delisting revert `InvalidState` and moves nothing.
- **Payments**: every refund, bond, proceeds and fee transfer is pushed with a fallback: an amount the
  settlement token refuses (e.g. a blocklisted address) is credited to `claimable(account)` (`PaymentHeld`) and
  that account collects it with `claim()` (never paused). One blocked party never freezes the other's money.
- **Parameters**: `setDeskParams(listingBond ≤ $100,000, executionWindow 1 h – 90 d)` apply to later listings
  and consents. Escrow accounting: the desk's balance = Σ (escrowed + bond) over open slices + Σ claimable.
- Intake stays permissionless (a corporate seller opens a slice before KYB); clients read slices in pages and
  show Intake rows to staff only (accepted, `docs/SECURITY-REVIEW.md` C14).

### 4.7 ICM contracts
- **MockTeleporterMessenger**: `sendCrossChainMessage` stores the message, returns
  `messageID = keccak256(blockchainID, nonce)`, emits
  `MessageSent(bytes32 indexed messageID, bytes32 indexed destinationBlockchainID, address indexed destinationAddress, address originSender, bytes message)`.
  `deliver(bytes32 sourceBlockchainID, bytes32 messageID, address originSender, address destination, bytes message)`
  (RELAYER_ROLE; idempotent per messageID) calls `ITeleporterReceiver(destination).receiveTeleporterMessage`.
- **IndexBroadcaster.broadcast(bytes32 key)**: reads `latest(key)`, sends
  `abi.encode(uint8(1) /*INDEX_POINT*/, key, IndexPoint)` to the mirror (requiredGasLimit 300,000).
- **IndexMirror**: accepts only from the messenger, the configured source chain and broadcaster address;
  stores points (monotonic by period) and serves `IIndexSource`.
- **SettlementTokenHome/Remote**: `send(address recipient, uint256 amount)` locks (home) or burns (remote)
  and sends `abi.encode(uint8(2) /*TRANSFER*/, recipient, amount)`; the receiver mints (remote) / releases
  (home). Only messenger + configured peer. Remote total supply ≤ amount locked at home (tested).

## 5. Off-chain services (Node 22, TypeScript, run with `tsx`; tests with `node:test`)

Shared code lives in `@tne/sdk` (`packages/sdk/src`): `abis.ts` (generated, `as const`), `deployments.ts`
(reads `packages/sdk/deployments/<chainId>.json`), `chains.ts` (localhost 31337, avalancheFuji 43113,
tneL1Local 202612), `dgt.ts` (constants, ticker/labels, lot math mirroring DGT.sol), `dtok.ts`
(normalization), `eip712.ts` (DeliveryReport, Consent, Execution typed data), `apiKey.ts`, `format.ts`.

**Deployments file** `packages/sdk/deployments/<chainId>.json`:
```json
{ "chainId": 31337, "network": "localhost", "mode": "single", "deployedAt": "ISO-8601", "blockNumber": 1,
  "deployer": "0x…", "explorer": null,
  "contracts": { "USDC": "0x…", "ProviderRegistry": "0x…", "CapacityToken": "0x…", "DeliveryOracle": "0x…",
    "ComputePriceIndex": "0x…", "AssuranceVault": "0x…", "CapacityExchange": "0x…", "CommitmentDesk": "0x…",
    "SettlementKeeper": "0x…" },
  "feeds": { "DGT.G2.EUW.D2": "0x…" },
  "icm": { "messenger": "0x…", "blockchainID": "0x…", "peer": { "chainId": 202612, "...": "..." } },
  "accounts": { "treasury": "0x…", "attestors": ["0x…"], "consentAuthority": "0x…", "ops": "0x…" },
  "params": { "indexPeriod": 3600, "reportGrace": 3600 } }
```

A chain the SDK does not define (our Avalanche L1 on Fuji) is described in the same file by an optional
`chain` section, which the deploy-l1 workflow writes with `pnpm --filter @tne/sdk chain set`:
`{ "name", "nativeCurrency": { "name", "symbol", "decimals" }, "rpcUrls": ["https://…"], "testnet": true,
"multicall3"?: "0x…", "avalanche"?: { "network": "fuji" | "mainnet", "subnetId"?, "blockchainId"? } }` (CB58
IDs, as the P-Chain shows them; the record's `explorer` is the chain's explorer). `deploymentChain(deployment)`
turns it into a viem chain and `listDeploymentChains()` lists the chains only records describe, so the web app
offers such a network without a code change.

### 5.1 Gateway (`services/gateway`, default `:8787`)
- `GET /health` · `GET /v1/models` (OpenAI list format, models served by connected nodes, with `tne` metadata)
- `POST /v1/chat/completions` (OpenAI-compatible, `stream` SSE supported). Auth `Authorization: Bearer <key>`
  where the key = `tne_` + base64url(JSON `{v:2,buyer,chainId,gateway,iat,exp,nonce}`) + `.` + signature
  (EIP-191 personal_sign of the canonical message built by `@tne/sdk/apiKey`, which names the gateway origin
  and the chain; lifetime ≤ 90 days; `{v:1,buyer,exp,nonce}` keys name no gateway and are accepted only by
  local devnet gateways without a public URL). A buyer revokes every key it made until a time with a signed
  revocation (`POST /v1/keys/revoke`, `@tne/sdk` `createKeyRevocation`). Gateway verifies the signature, the
  gateway and chain the key names, and that the buyer holds units of a series whose window is active
  (header `X-TNE-Series` selects one; else the largest
  balance; the balance of the series drawn on is read afresh per request). Rate limit: token bucket of
  `lots × 10,000` dTok per minute per (buyer, series); admission reserves the request's estimate (prompt +
  max_tokens × R_out, the check asking for at most one minute of the bucket), so a buyer's requests in
  flight stay within its entitlement. Refused before routing: a job larger than a node frame (413) and a
  request whose prompt + max_tokens exceed the grade's context at par (400 `context_length_exceeded`).
  Routes to a connected seller of that series (weighted by lots, filtered by requested model unless
  `model` is `auto`). Response = OpenAI shape + `tne: {seriesId, provider, dTok, receiptId}`. Every request
  writes a usage receipt (JSONL under `.tne/gateway/receipts/`). Usage is the node's report bounded by what
  the gateway observed: prompt tokens by the prompt text, completion tokens by max_tokens and the streamed
  text; a report no honest backend can produce is a protocol failure of the seller.
- `GET /v1/usage` (buyer, authed) · `GET /v1/providers` (connected nodes + measured tok/s, availability,
  probes) · `GET /v1/series/:id/delivery` (per-seller contracted dTok, availability, traffic shortfall,
  provisional deliveredBps) · `GET /v1/evidence/:seriesId/:seller`.
- Node WebSocket `GET /v1/nodes/connect`: `challenge{nonce, protocol, chainId}` → `hello{provider, gateway,
  signature, models[{id, digest}], backend, version}` (personal_sign of `"Exchange of AI node login\ngateway:
  <origin>\nchain: <chainId>\nnonce: <nonce>"`, `gateway` = the origin of the URL the node dialed; the gateway
  accepts its `GATEWAY_PUBLIC_URL` origins, or loopback ones when none is set, so a login cannot be relayed
  through another server; nodes dial remote gateways over wss://) → `welcome`;
  `job{jobId, request}` → `chunk{jobId, delta}`* → `done{jobId, usage{prompt_tokens,
  completion_tokens, reasoning_tokens?}, finish_reason}` | `error{jobId, message, reason?}` (`reason:
  "rejected"` when the backend refused the request itself: HTTP 400, 413 or 422); ping/pong.
- Measurement: probes every `PROBE_INTERVAL` (10 s local, 60 s testnet) per seller with an open position in
  an active series. A probe is an ordinary job (nothing marks it) with an unpredictable prompt and length;
  it passes if it completes, was streamed, and its speed, measured by the gateway (visible tokens, capped
  by what the streamed text can hold, over first chunk → done), meets the grade's speed floor (mock
  backends report their configured speed, trusted only on local devnets). `S_avail = (1 − availability) ×
  contracted`, `S_traffic` = dTok of failed buyer requests routed to the seller that the seller caused
  (≤ contracted): not counted are requests beyond the grade's context at par (by the gateway's upper bound
  of their tokens), refusals no other seller served, jobs sent while the seller already had a minute of its
  contracted dTok in flight, and outputs streamed at the speed floor past the job time limit (which fits
  max_tokens at the floor); each buyer's failures count for at most its entitlement so far. `S = max`,
  `deliveredBps = floor(1e4 × (1 − S / contracted))`.
- Attestor: after a series ends, for each seller signs the EIP-712 `DeliveryReport` with `ATTESTOR_KEY`
  (spot = index `latest(key).value`, the key's official value, else the seller's own VWAP so the imbalance
  is the adder alone; a single print never sets the spot), writes the evidence JSON, uses
  its keccak256 as `evidenceHash`, and submits when the gateway holds `threshold` keys (demo: 1).

### 5.2 Node agent (`services/node`, CLI `tne-node`)
Commands: `init` (create `.tne/node/key.json` or use `TNE_PROVIDER_KEY`), `register --kind local|datacenter
--region USE|EUW|TRC --name <n> --model <m>`, `collateral deposit|withdraw <usd>`, `ask --series <id>
--price <usd per M dTok> --lots <n>`, `status`, `serve --gateway ws://… --backend ollama|openai|mock`.
Backends: **ollama** (`/api/chat` streaming; weights digest from `/api/tags`), **openai** (any
OpenAI-compatible server: vLLM, llama.cpp `server`, LM Studio), **mock** (deterministic text at a
configurable tok/s, for CI and demos). Reconnects with backoff; answers probes like jobs.

### 5.3 Keeper (`services/keeper`)
Loop: (1) keep the next N H-series listed for configured keys (LISTER key, optional); (2) publish every
ended, unpublished index period for known keys; (3) settle sellers of ended series (direct
`settleSeller`, or via `SettlementKeeper.checkUpkeep/performUpkeep`); (4) `multichain-local`: relay
`MessageSent` events between the two mock messengers and call `IndexBroadcaster.broadcast` after publish.
Local-only `--time-travel` HTTP endpoint (`POST /dev/advance {seconds}` → `evm_increaseTime` + mine)
used by the web "Fast-forward" button and the demo script.

## 6. Web app (`apps/web`: Vite 7 + React 19 + TypeScript + wagmi 2 + viem + react-router HashRouter)
Static build (GitHub Pages compatible, `base: './'`). Networks: Local devnet, Fuji, T&E L1 (local).
Wallets: injected (Core, MetaMask); on the local devnet a **demo-account switcher** (wagmi `mock`
connector over the Hardhat node's unlocked accounts: Ops, Attestor, providers, buyers, LP) so the full
flow runs without a browser wallet. Pages: Overview · Markets (series list) · Series (book, ticket,
prints, settlement) · Provide (register, collateral, asks, positions, node setup) · Use (holdings, API
key, quickstart, usage, redeem) · Desk (slices, lifecycle timeline, corridor, role actions) · Index
(keys, points, history, flags, methodology, feeds) · Assurance (fund, deposit/withdraw, cover log) ·
Network (chain, contracts + explorer links, L1 + ICM). Faucet button for tUSDC on test networks.
Local devnet: "Fast-forward" control (keeper time-travel) and live gateway measurements.

**Brand**: the Atlas design system, `docs/DESIGN.md` (it replaced the benchmark-administrator look of
`previous/TnE/BUILD.md`): a light page with ink type, one signal colour for the primary action and live
data, night instrument panels for dense data, Funnel Display, Funnel Sans and Spline Sans Mono
(self-hosted), 2–6 px corners, no gradients, no neon, no glassmorphism, no emoji. **Every number carries
unit + timestamp + n** where applicable. Copy rules: no "returns", "ROI", "investment", "yield", "APY",
"guaranteed savings", "democratise", "seamless", "revolutionary", "unlock"; claims are "we are building", never "we operate"
for things not live. Logos: `previous/TnE/exchange-of-ai-logo/*.svg`.

## 7. Avalanche L1 (`l1/`)
`genesis.json` (subnet-evm, chainId 202612, gas token **TNEG** for gas only), precompiles:
`txAllowListConfig` (KYB'd participants only — institutional mode), `contractDeployerAllowListConfig`,
`feeManagerConfig`, `contractNativeMinterConfig` (gas allocation to participants), `warpConfig`
(quorumNumerator 67) for ICM. `l1/README.md`: Builder Console path (no infra) and `avalanche-cli` path
(local and Fuji), ICM/Teleporter + relayer setup, PoA validator set (T&E + data-center providers).

## 8. Repository conventions
- Never commit secrets or private keys (the Hardhat default test mnemonic is public and acceptable for
  local dev only). Config via env (`.env.example` documents every variable).
- No AI model identifiers of the assistant in code/comments/docs.
- Numbers on screens and in docs: unit + timestamp + n. Claims rule applies to all prose.
- Tests: `pnpm --filter @tne/contracts test` (Solidity + TS), `pnpm --filter @tne/sdk test`,
  `pnpm --filter './services/*' test`, `pnpm e2e` (full local stack + Playwright).

## 9. Demo seed (deterministic; `contracts/scripts/seed.ts`)
Local accounts = Hardhat default mnemonic indices (public test mnemonic). On Fuji the deploy workflow derives
child keys from `FUJI_DEPLOYER_KEY` (`keccak256(deployerKey, index)`) and funds each with a little AVAX.
All names are fictional.

| # | Role | Name | Registry |
|---|---|---|---|
| 0 | Ops (admin, lister, KYB, operator, pauser) | T&E Ops | — |
| 1 | Attestor (oracle key, registry attestor, desk attestor) | Attestor 1 | — |
| 2 | Consent authority — **simulated** in the demo | Provider consent desk (simulated) | — |
| 3 | Treasury | T&E Treasury | — |
| 4 | Provider | Halden Compute | DataCenter · USE · G1 · D2 · Surveilled |
| 5 | Provider | Brightwater DC | DataCenter · EUW · G2 · D3 · Attested |
| 6 | Provider | Kestrel Labs | DataCenter · EUW · G2 · D2 · Attested |
| 7 | Provider | Nordlys AI | DataCenter · EUW · G1 · D3 · Attested |
| 8 | Provider | Calder Cloud | DataCenter · EUW · G2 · D2 · Surveilled |
| 9 | Provider (local) | Lisbon Homelab (RTX 4090) | Local · EUW · G4 · D0 · Attested |
| 10 | Provider (local) | Ostrava GPU Co-op (2× Mac Studio) | Local · EUW · G3 · D1 · Attested |
| 11–15 | Buyers | Atlas Robotics · Meridian Bank AI team · Indie developer · Kuzey Research Lab · Fjord Health | — |
| 16 | Liquidity provider | Assurance LP | — |
| 17 | Corporate seller | Corporate holder of an unused commitment | — |
| 18 | Provider | Ashgrove Compute | DataCenter · USE · G1 · D2 · Attested |
| 19 | Provider | Tidewater GPU Cloud | DataCenter · USE · G1 · D3 · Surveilled |
| 20 | Provider | Cobalt Ridge AI | DataCenter · USE · G1 · D2 · Attested |
| 21 | Provider | Harborline Inference | DataCenter · USE · G1 · D2 · Surveilled |
| 22–23 | Buyers | Pinecrest Legal Tech · Orbita Games | — |
| 24–27 | Corporate sellers | Brackenridge Insurance · Solenne Retail Group · Quarry Lane Logistics · Tamsin Media | — |

#0–#27 are the SDK's `DEV_ACCOUNTS` (the web app's demo-account switcher; `npx hardhat node` funds and signs
for 30 accounts). #18–#27 exist because the index rules need them: `DGT.G1.USE.D2` had a single eligible
seller (four more US East G1 data centers give it five), seven buyers keep every buyer under the 20% limit
without exact equality, and a SUFFICIENT commitment-slice point needs five unrelated sellers. Eligible demo
sellers per key: G1.USE.D2 5, G2.EUW.D2 4, G3.EUW.D1 5, G4.EUW.D0 6.

Seed content (local, using time travel to build history; Fuji: steps marked † only). Steps run in this order, so
the history ends where the demo starts:
1. † Deploy, wire roles, labels for keys `DGT.G1.USE.D2`, `DGT.G2.EUW.D2`, `DGT.G3.EUW.D1`, `DGT.G4.EUW.D0`,
   `SLICE.PTU.AZURE-OPENAI`, and the exchange's reference prices of the four DGT keys ($4.80, $2.45, $1.15,
   $0.62; used until the index publishes a value for the key, §3); faucet tUSDC to every account; LP deposits
   50,000 into the fund; the 11 providers register with their own entity ids, the attestor qualifies them
   (which confirms each entity, §4.1), providers post collateral (DataCenter 6,000–10,000; Local 150, enough
   for the default exposure of their step-2 sales and of all their step-5 asks taken at once).
2. A completed G4.EUW.D0 D series with mixed delivery: sellers at 100%, 82% (Kestrel Labs, 20 lots) and a local
   seller at 40% (Lisbon Homelab, 33 lots); reports signed by the attestor; all sellers settled; two buyers
   redeem. The key has no index value yet, so the reports price the shortfall at each seller's VWAP (the gateway
   attestor's rule, §5.1) and both imbalances ($12.96 and $71.28) are paid from the sellers' collateral, which
   holds each sale's default exposure at the reference price: the AssuranceVault covers nothing here (it only
   pays a spot above the fill's reference price, step 2b).

   **2b.** The Assurance Fund pays (local only; key `DGT.G3.EUW.D1`, hourly windows, so step 2's series is untouched).
   Ostrava GPU Co-op keeps $40 of collateral posted (it withdraws the rest; step 4 tops it up to $150 again) and
   sells 250 lots of the next hour at the $1.15 reference price to Pinecrest (150) and Orbita (100): $172.50,
   default exposure $37.50. While that hour delivers, the hour after it trades at $1.38 (+20%; six fills from four
   data centers to five buyers, simulated), which publishes as the key's first index value. Ostrava delivers
   nothing (simulated report, spot $1.38 by the attestor's rule, §5.1): the imbalance is 150,000,000 dTok ×
   (($1.38 − $1.15) + max(15% × $1.38, $0.25)) = $72.00, of which Ostrava's $40.00 collateral pays first and the
   AssuranceVault the $32.00 the spot moved above the reference of the fill (one claim, paid in full). Buyer pool
   $244.50: Pinecrest redeems its 150 units for $146.70; Orbita's 100 units ($97.80) stay redeemable. The second
   hour's four sellers are reported at 100% and settled. Step 4's first G3 period lands $0.23 below that first
   value, inside both bands, so the history's points do not change.

3. † Desk, instrument `PTU.AZURE-OPENAI` (an instrument family label; the consent authority is a simulated demo
   key and the UI says so): five slices (20 PTU × 4 months, $24,000 face each) taken through the full path incl.
   consent + execution signatures and settled in the same index period, from five sellers (#17, #24–#27) to five
   buyers (#12, #11, #14, #15, #22) at 0.63–0.67 of face → a SUFFICIENT `SLICE.PTU.AZURE-OPENAI` point at 0.65
   (live: the seed waits for the next period when the current one is about to end); then one slice each in
   Listed, ConsentRequested, Refused (refunded) and Intake.
4. History: 8 consecutive hourly periods of all four DGT keys. Each period: list one H series per key, 6–8
   primary trades per key spread over 5 buyers and 4 sellers (so points are SUFFICIENT) on gentle price paths
   around $4.80 (G1), $2.45 (G2), $1.15 (G3) and $0.62 (G4); period 3 deliberately thin for every key (2 trades
   → CARRIED); period 5: G2 jumps 35% (→ OUTLIER_HOLD, then released by ops at the start of period 6, a later
   block than its publication; the release moves G2's drift anchor, and period 6 at $2.48 is 25% from it, inside
   both bands). Advance time; publish each period; simulated 100% delivery reports; settle.
5. † Open market: H series for the next 3 hours and a D series for tomorrow for each key, resting primary asks
   from eligible providers, resting bids from buyers, a few fills (hourly lots), one resale ask.

End state of the local seed (asserted by `contracts/test/e2e.lifecycle.test.ts`): 51 series (35 finalized, 16 not
started) with 45 resting orders; every key, the slice key included, has published points and an official value,
the history with one CARRIED period per key and G2's RELEASED jump; desk slices Printed 5 · Listed 1 · Consent
requested 1 · Refused 1 · Intake 1; the AssuranceVault holds the LP's 50,000 plus levies less the $32.00 it
covered in step 2b (one claim). The live seed (steps 1, 3 and 5) ends with 16 series, 45 resting orders and the
same nine slices.

**After the seed: simulated market activity.** A seeded devnet runs about two days ahead of the wall clock, and
a live seed cannot move the clock, so later index periods would publish NO_TRADES. The same demo accounts keep
trading, and the activity is disclosed as simulated wherever it is shown:
- local devnets: the market-activity simulator `pnpm --filter @tne/keeper sim` (services/README.md, "Simulator"),
  a separate process beside the keeper that follows chain time (fast-forward and wall clock);
- Fuji: the Fuji keeper's activity step (`KEEPER_ACTIVITY=1`, `.github/workflows/fuji-keeper.yml`, twice an hour).

In every index period and DGT key (engine: `contracts/scripts/lib/activity.ts`, `activityRunner.ts`): primary
trades of the next listed hourly series from eligible demo sellers to demo buyers until the period is SUFFICIENT
(n ≥ 5, pairs ≥ 3, no pair > 40%, no seller > 30%, no buyer > 20%, counting every print already in the period,
anyone's; a period whose other prints are too large to dilute is left alone); prices on a seeded random walk per
key, mean-reverting to the levels above, within ±25% of them, ≤ 20% from the previous official value and, where
those bounds allow it, ≤ 40% from the drift reference (never an OUTLIER_HOLD or a drift hold), never below the
exchange's primary price floor (70% of its reference price), on the tick; a key without a reference price on
the exchange is skipped with the reason. The simulator also keeps resting asks and bids on the next hourly
series and cancels the demo accounts' stale orders. Decided from the chain alone (the period's PrintRecorded
logs and the resting orders), so restarts and parallel runs never trade twice for the same need. Demo accounts
are topped up with tUSDC from the faucet, gas (from Ops) and collateral as they need them; a seller's collateral
top-up covers its new asks and the default exposure of the fills the pass plans for it (plus 20% headroom).

## 10. Definition of done (acceptance)
- `pnpm install && pnpm build && pnpm test` green from a clean clone; `pnpm dev` brings up node + contracts +
  seed + gateway + one mock node + keeper + web in one command; `pnpm e2e` drives buy → use API → fast-forward
  → report → settle → redeem and a desk slice to Printed, headless, and passes.
- Contracts: every interface function implemented and tested; invariants in §4.3 tested; no high/critical
  finding open from the security review.
- Web: every page renders against local devnet with seeded data and against an empty network without errors;
  no console errors; brand rules hold; works at 1440 px and 390 px.
- Docs: README with problem / solution / target users, quickstart, architecture, deployments table, demo
  link, video script; business plan; L1 guide; threat model; submission checklist.
