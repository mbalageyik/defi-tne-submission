# Exchange of AI — web design system (apps/web)

Normative for every screen of the dApp. It applies `previous/TnE/BUILD.md` (brand) and SPEC §6 to an
on-chain market: a benchmark administrator's document that happens to take orders. When this file and a
component disagree, fix the component.

**The one-line brief:** look older and more established than you are. Dense tables, rules not cards, one
accent colour for structure, amber only where a transaction happened, every figure with its unit, its
timestamp and its sample count.

---

## 1 · Tokens (`apps/web/src/styles/tokens.css`)

Colour comes only from these tokens. No hex literal outside `tokens.css`. No sixth hue.

| Token | Light | Dark | Used for — and only for |
|---|---|---|---|
| `--bg` | `#fdfdfc` | `#0f1519` | page ground |
| `--panel` | `#f6f6f4` | `#151d23` | raised regions: trade ticket, open menus, row hover |
| `--sunk` | `#f0f0ed` | `#121a1f` | inputs, code, the address strip |
| `--fg` | `#16202a` | `#e8edf1` | text, non-price quantities (counts, balances, lots) |
| `--mut` | `#5a6874` | `#8fa0ad` | secondary text, section labels, table headers |
| `--faint` | `#626f7b` | `#7a8a97` | provenance captions (timestamp · n · block); ≥ 4.5:1 on `--bg`, `--panel` and `--sunk` in both themes |
| `--line` | `#e2e6ea` | `#232e36` | structural rules: header, section, table head |
| `--hair` | `#eceff2` | `#1b242b` | row separators |
| `--accent` | `#1B4D6B` | `#6FB3D6` | structure: links, active nav, primary buttons, focus ring, **posted** prices (resting bids and asks) |
| `--signal` | `#8A5A00` | `#E3A93C` | **transacted** prices only: trade prices, last print, index values built from prints |
| `--critical` | `#9E1B2A` | `#E8737F` | errors, under-delivery, imbalance, slashing, suspension, failed transactions |
| `--ok` | `#1F5F44` | `#6BC49B` | settled, delivered in full, qualified, confirmed |
| `--ghost` | `#c3cbd2` | `#39454e` | empty, unfilled, not yet measured (the honest em dash) |

Theme: light is the base. The system preference applies dark unless the user stamped `data-theme="light"`;
an explicit choice stamps `data-theme` on `<html>` (switch in the footer: SYSTEM · LIGHT · DARK). Every
colour is defined for both themes.

Non-colour tokens:

| Token | Value | Rule |
|---|---|---|
| `--radius` | `2px` | everywhere; no pills, no circles except the sparkline end dot |
| shadows, blur, gradients | none | not one, including focus and menus (menus get a 1px `--line` border on `--panel`) |
| `--s1 … --s8` | 4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 px | spacing scale; nothing in between |
| `--content` | `1320px` | max content width |
| `--gutter` | 32 / 24 / 16 px | page padding ≥1024 / 640–1023 / <640 px |
| motion | none | hover and focus only. No transitions on numbers, no spinners, no skeleton shimmer |

## 2 · Type

Three faces, self-hosted (`public/fonts`, latin subsets, `font-display: swap`, the two body cuts preloaded).

| Role | Face | Token |
|---|---|---|
| Display | Martian Mono 800, width 80 (`martian-display.woff2`) | `--font-display` |
| Body / UI | IBM Plex Sans 400/500 | `--font-body` |
| Data | IBM Plex Mono 400/500 — every figure, ticker, address, label, nav, form value | `--font-data` |

Scale (px / line height / face). Nothing in between.

| Name | Size | Use |
|---|---|---|
| display-l | 34 / 1.1 / display | Overview headline (one per app) |
| display-m | 22 / 1.15 / display | page title |
| display-s | 17 / 1.25 / display | series ticker on the series page |
| figure-l | 28 / 1.1 / data 500 | stat values |
| figure-m | 20 / 1.15 / data 500 | index tile values, ticket totals |
| body | 14 / 1.5 / body | running text, ≤ 68 characters per line |
| body-s | 13 / 1.45 / body | table text cells, helper text |
| data | 13 / 1.35 / data | numeric cells, form values |
| label | 12 / 1.3 / data 500, UPPERCASE, `letter-spacing: .13em`, `--mut` | section labels, nav |
| caption | 11 / 1.4 / data, `--faint` | provenance lines, table heads (UPPERCASE, `.08em`) |

`font-variant-numeric: tabular-nums` is global. Section headings are **labels, not headings**: a 1px
`--line` rule, 12px below it the uppercase mono label. Only page titles use the display face.
Glyphs the subsets carry beyond ASCII: `· — – … × → ↗ ≥ ≤ ≈ °`. Use no others (no ✓, ▲, ↓, −).

## 3 · Grid

- 12 columns, 24px gap (16px below 1024px), max width 1320px, centred.
- Breakpoints: `<640` phone (390 is the reference), `640–1023` tablet, `≥1024` desktop (1440 reference).
- Vertical rhythm: sections are 48px apart (32px on phones), each opened by its rule + label.
- Wide content (tables, code, addresses) scrolls inside its own container; the page body never scrolls
  sideways. Tables marked `stack` turn into labelled row blocks below 640px instead.
- Header 56px: lockup (open mark, the only mark on any page) · nav · network · faucet · fast-forward ·
  account. Below 760px the nav collapses into a MENU disclosure; the account control stays visible.

## 4 · Numbers (the part that matters)

Every figure carries **unit + timestamp + n** wherever they apply. `Stat` and the table caption enforce
it; never print a bare number.

| Quantity | Format | Colour |
|---|---|---|
| DGT price | `$2.450` + unit `/M dTok`, 3 dp in every column | transacted `--signal` · posted `--accent` |
| Slice index value | `0.6244` + unit `per $1 face`, 4 dp | `--signal` |
| Money | `$1,296.00` + token symbol (`tUSDC` / `USDC` / `USDC.e`) in the label or header, 2 dp | `--fg` |
| Lots | `12 lots`; throughput in captions as `120,000 dTPM`; dTok compact only in captions (`14.4M dTok`) | `--fg` |
| Delivered | `82.00%` from bps, 2 dp | `--ok` at 100%, `--critical` below |
| Time | `4 Dec 2026 10:00 UTC`; table cells `4 Dec 10:00` with `UTC` in the header | `--fg` / `--faint` |
| Relative time | `in 42 min`, `3 h ago` — only as a secondary caption beside an absolute time | `--faint` |
| Sample count | `n = 7` after every index value and every aggregate | `--faint` |
| Missing | `—` with a `title` saying why ("no published point yet") | `--ghost` |

Decimal places are constant within a column. Nothing rounds to flatter. Nothing counts up. A value with
no observations behind it renders the em dash, never `0`.

Provenance caption (under every table and stat group): `chain 31337 · block 1,204 · 4 Dec 2026 10:02 UTC
· n = 42 series`. Chain time is the chain's clock (time travel on the local devnet moves it), not the
browser's.

## 5 · Components (`apps/web/src/components`)

| Component | Contract |
|---|---|
| `AppShell` | header (lockup, nav, `NetworkSelector`, `FaucetButton`, `FastForward`, `AccountControl`), main, footer (chain, block, theme switch, test-token notice) |
| `DataTable` | `columns` (`header`, `align`, `render`, `width`), `rows`, `rowKey`; `loading` / `error` / `empty` slots; `caption` (provenance); `mobile="stack" \| "scroll"` |
| `Stat` | `label`, `value \| null`, `unit`, `at`, `n`, `tone` (`transacted` · `posted` · `neutral` · `ok` · `critical`), `note`. Renders label / value+unit / caption |
| `StatusChip` | `tone` × `variant` (`outline` · `solid` · `dashed`); helpers map every enum below to a chip |
| `Sparkline` | inline SVG polyline of published values; `null` = gap; carried points dashed; end dot; `role="img"` with a text summary |
| `Empty` / `ErrorState` / `Loading` / `Notice` | the states in §7 |
| `TxButton` | runs a `useTx` plan; shows `Confirm in wallet…` → `Pending…`; disabled with a visible reason |
| `AmountInput` | decimal or integer text input with unit suffix, `inputMode`, exact parsing (`parseDecimal`), inline error, optional MAX |
| `Toast` | live region, bottom right (full width on phones); pending · confirmed · failed · info; explorer link; a failed transaction is an alert (announced at once) |
| `Missing` | the honest em dash; screen readers hear its reason (visually hidden) instead of "dash" |
| `ActivityNote` | one small line, `DEMO ACTIVITY` label in a dashed box, where trades and makers appear (Markets, a series page, the Overview market figures) and in the footer: on this build's networks the activity is the team's fictional demo accounts (seed script and simulator) |
| `Glossary` | the terms a page uses (DGT, dTok, lot, imbalance, grade, collateral, print, VWAP, slice, corridor, levy, cover…), one line each, under the page title; definitions in `lib/glossary.ts` |
| `ServiceNotice` | a part that needs the gateway or the keeper's dev server: "Runs with the local stack" when the build has none for the network (the static site on Fuji), "Gateway not running" with `Check again` when it does not answer; always the command (`pnpm dev`), never red |
| Wallet (`Wallet.tsx`) | public networks: connect buttons for the wallets the browser announces (Core, MetaMask), `Add Avalanche Fuji to wallet`, where test funds come from (Fuji AVAX faucet, the tUSDC Faucet), and `Switch to Fuji` in the header while the wallet is on another chain |

Every page is its own chunk, loaded on first visit behind the shell (`Loading the page…`); the shell
reads the head, liveness and settlement token from small modules, so the contract ABIs load with the
pages. Health checks of the gateway and the keeper run once and then on request: a closed port costs one
console line, and nothing local is asked while the local chain is down.

Buttons: 32px tall (40px on coarse pointers). Primary = `--accent` ground, `--bg` text. Secondary = 1px
`--line` border, `--fg` text, border turns `--accent` on hover. Destructive (cancel an order) = `--critical`
text. Disabled = `--ghost` text and a reason next to it, never a silent grey button. Focus ring: 2px
`--accent` outline, 2px offset.

Inputs: 32px, `--sunk` ground, 1px `--line` border, mono 13px, numbers right-aligned, unit inside on the
right in `--faint`. Focus: `--accent` border. Error: `--critical` border and one line below saying what to
change ("Price must be a multiple of $0.005").

Tables: head 32px, caption-style labels, 1px `--line` under the head; rows 36px (dense 32px), 1px
`--hair` between rows; numbers right-aligned in mono; text left in sans; first column flush with the
section rule. Hover = `--panel`. A clickable row also has a real link in its first cell. Colour lands on the
semantic cell only, never on a whole row. Order books list individual orders (each is takeable by id),
asks ascending, bids descending, best price nearest the spread line.

## 6 · Status chips

Chip = 20px, mono 11px uppercase `.06em`, 1px border, 2px radius, transparent ground (solid variant:
tone ground, `--bg` text). Dashed border = provisional or waiting on someone.

**Series state** (derived from chain time, the book and oracle reports — `lib/seriesState.ts`)

| State | When | Chip |
|---|---|---|
| Trading | now < start (primary orders; resale too) | accent outline |
| Delivering | start ≤ now < end (resale orders still open) | accent solid |
| Awaiting reports | now ≥ end, some unsettled seller has no report and the grace period runs | neutral dashed |
| Settling | now ≥ end, every unsettled seller can be settled (report in, or grace over) | accent dashed |
| Finalized | every seller settled; holders redeem | ok solid |
| Closed | ended without a primary trade; nothing to deliver or settle | ghost outline |

**ProviderStatus**: None `Not registered` ghost · Provisional neutral dashed · Qualified ok outline ·
Deranked critical outline · Suspended critical solid.

**SliceState**: Intake · Attested · KYB cleared · Consent precheck neutral outline · Listed accent outline ·
Matched · Consent requested · Consented · Executed accent dashed · Settled ok outline · Printed ok solid ·
Rejected · Refused · Failed execution critical outline · Withdrawn · Expired ghost outline · Refunded
neutral solid.

**IndexFlags**: Sufficient ok outline · Released accent outline · Outlier hold critical outline · Carried
neutral outline · No trades ghost outline · Low n · Few pairs · Pair / Contributor / Buyer concentration
neutral dashed. Flags render in bit order; the description is the chip's `title`.

**Transactions**: Pending accent dashed · Confirmed ok outline · Failed critical outline. **Orders**:
Primary / Resale neutral outline; own orders add `YOURS` accent outline.

## 7 · States

| State | Treatment |
|---|---|
| Loading | Layout renders at once; values show `—` in `--ghost`; caption `Reading chain 31337…`. No spinner, no shimmer |
| Empty | 1px dashed `--line` box: uppercase label (`NO SERIES LISTED`) + one sentence on what fills it and who does it ("The keeper lists hourly series; ops can list more") |
| Error | 2px `--critical` left rule: label (`COULD NOT READ THE ORDER BOOK`) + first line of the error + `Retry` |
| Not deployed | full-width notice in place of the page: "Not deployed on Avalanche Fuji (43113)", what to run, buttons to switch to networks that have a deployment |
| Service not here | a dashed box in place of the part (`ServiceNotice`): what the part does, that it runs with the local stack, `pnpm dev`; `Check again` when a configured service does not answer. Not an error: no red |
| Stale deployment / RPC down | same notice: names the RPC URL, the missing code, and the fix (`pnpm dev`) |
| Wallet | not connected → ticket shows `Connect a wallet` (or, on the local devnet, `Act as…` demo accounts); on Fuji the connect prompts offer the browser wallets, `Add Avalanche Fuji` and the faucets; wrong chain → `Switch to Fuji` in the header and the account menu (a transaction also asks the wallet to switch first) |
| Pending transaction | button `Confirm in wallet…` then `Pending…`; toast with hash and explorer link; multi-step plans say `Step 1 of 2 · Approve tUSDC` |
| Confirmed | toast `Confirmed in block 1,207`, data refetches from the new block |
| Failed | toast in `--critical` with the decoded reason in plain words ("Trading in this series has closed (TradingClosed)") and the raw first line under `Details` |

## 8 · Copy

- Plain, numerate, present tense for what the contracts do; "we are building" for anything not live.
- Never: returns · ROI · investment · yield · APY · guaranteed savings · democratise/democratize · seamless ·
  revolutionary · unlock · portfolio · position value · lock in · we operate · our exchange. `src/` and this
  file are checked by `test/copy.test.ts`.
- "Market" or the contract name, not "the exchange", in prose. Test networks say `tUSDC` and "test tokens".
- Demo accounts are fictional (SPEC §9); the consent authority is labelled **simulated** wherever it appears.

### Accessibility (WCAG 2.1 AA)

- Text contrast ≥ 4.5:1 in both themes on every ground, captions and chip labels included (`--faint`
  above); `--ghost` is for the em dash, disabled controls and borders only.
- Every control shows the 2px `--accent` focus ring, selects and text inputs included (inside a
  segmented control the ring sits inset). The account menu moves focus with the arrow keys, Home and End.
- Links inside running text are underlined; navigation, tickers and table links are not.
- Every input has a label; icon-like and repeated buttons have names that say what they act on
  ("Buy into ask #41 at $2.455", "Copy CapacityExchange address"); table action columns have a header.
- Toasts are a polite live region; a failed transaction is an alert.
- Tables stack or scroll on phones; a container that scrolls sideways takes keyboard focus while it
  overflows. Nothing is wider than 390 px.

## 9 · Wireframes (desktop 1440; phone notes below each)

The built pages against the seeded local devnet are in `docs/screenshots/` (light theme, 1440 px wide
at 2×, phones at 390 px): `overview.png`, `markets.png`, `series.png` and `series-phone.png` (the demo
buyer on a trading series), `provide.png` (Lisbon Homelab), `use.png` and `use-phone.png` (the demo buyer
in delivery, with a signed key and one Try it request), `desk.png` and `desk-slice.png` (a slice waiting
for the simulated consent authority), `index.png`, `index-key.png`, `assurance.png` (the fund's LP) and
`network.png`. `apps/web/scripts/screenshots.cjs` takes them (`SCALE=2 PLAIN=1`).

```
┌ HEADER ──────────────────────────────────────────────────────────────────────────────────────┐
│ ▬▬ exchangeof.ai  OVERVIEW MARKETS PROVIDE USE DESK INDEX ASSURANCE NETWORK   [LOCAL 31337 ▾] │
│                                                [FAUCET] [+1 H] [+1 D]   [DEMO · Indie dev ▾]  │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 9.1 Overview `#/`

```
OVERVIEW
The market for graded AI compute, settled on Avalanche.            (display-l)
Providers sell standardized throughput against collateral; buyers pay into contract escrow in the
same transaction; delivery is measured and settled on chain.        (body, ≤ 68 ch)
chain 31337 · block 1,204 · 4 Dec 2026 10:02 UTC

[BUY CAPACITY] [SELL CAPACITY] [READ THE INDEX]  Local devnet: no wallet needed, act as a demo account
DGT · dTok · LOT · IMBALANCE — one line each (Glossary)
──── INDEX · OFFICIAL VALUES ─────────────────────────────────────────────────────────────────
DGT.G1.USE.D2     DGT.G2.EUW.D2     DGT.G3.EUW.D1     DGT.G4.EUW.D0     SLICE.PTU.AZURE-OPENAI
$4.820 /M dTok    $2.460 /M dTok    No official       $0.621 /M dTok    0.6500 per $1 face
official · 4 Dec  official · 4 Dec  value yet         official · 4 Dec  official · 4 Dec
09:00–10:00 UTC · 09:00–10:00 UTC · none of 12        …                 …
2 h ago · n = 7 · 2 h ago · n = 7 · published periods
5 pairs           5 pairs           passed the tests
╱╲_╱‾╲_ (history) ‾‾╲_╱‾‾                             _╱‾╲_╱            ‾‾‾‾
latest 10:00–11:00 UTC [CARRIED][NO TRADES]                            (secondary, per tile)
──── MARKET ──────────────────────────────────────────────────────────────────────────────────
SERIES LISTED   OPEN INTEREST      NOTIONAL TRADED        PROVIDERS               ASSURANCE FUND
42              1,240 lots         $18,204.00 tUSDC       7 qualified of 9        $50,412.80 tUSDC
12 open         $2,976.00 escrowed n = 312 trades         5 data center · 2 local  levies $412.80
──── HOW IT WORKS ────────────────────────────────────────────────────────────────────────────
01 REGISTER            02 TRADE                 03 DELIVER                04 SETTLE
Provider registers,    Buyer pays notional +    Gateway routes calls,     Seller paid for what
is probed, graded,     fee into escrow; units   meters dTok, probes;      was delivered; buyers
posts collateral.      minted in the same tx.   attestors sign report.    redeem refund + imbalance.
──── WHERE TO START ──────────────────────────────────────────────────────────────────────────
ROLE                       WHAT YOU DO HERE                                PAGE          ACT AS (local)
Provider, local hardware   Register, post $25+, sell hourly lots           Provide →     Lisbon Homelab
Provider, data center      Qualify G1–G2, post 10%, sell D/W/M lots        Provide →     Brightwater DC
Buyer                      Buy lots, sign an API key, call the endpoint    Markets →     Indie developer
Holder of a commitment     Assign a slice with provider consent            Desk →        Corporate holder
Liquidity provider         Deposit into the Delivery Assurance Fund        Assurance →   Assurance LP
Protocol / risk team       Read the index feed                             Index →       —
```
The headline is the key's official value (its last sufficient period, or a released outlier hold) with
that period, its age against chain time and its n and pairs. The latest period's flags follow as
secondary information, so an empty latest period (NO TRADES) never hides the value or captions it with
`n = 0`. A key without an official value says so in words. Phone: tiles 2 per row (1 below 360 px);
stats 2 per row; steps stacked; the role table stacks.

### 9.2 Markets `#/markets`

```
MARKETS
Series                                                               (display-m)
[ALL KEYS ▾] [WINDOW: ALL H D W M Q] [OPEN | ALL]                      filters, mono segmented
TICKER                          WINDOW  DELIVERY START (UTC)  END          BEST BID  BEST ASK  LAST PRINT  VOLUME        STATE
DGT.G2.EUW.D2.H.2026-12-04T11   1 h     4 Dec 11:00           4 Dec 12:00  $2.430    $2.455    $2.450      24 lots       [TRADING]
                                                                           ($/M dTok, accent)   (signal)    $35.28
DGT.G4.EUW.D0.H.2026-12-04T09   1 h     4 Dec 09:00           4 Dec 10:00  —         —         $0.620      40 lots       [SETTLING]
chain 31337 · block 1,204 · 4 Dec 2026 10:02 UTC · n = 42 series · prices $/M dTok
```
Open = not finalized and not closed. Rows sort: Trading by start ascending, then Delivering, Awaiting
reports, Settling, then Finalized / Closed by end descending. Phone: `stack` — ticker line, state chip, then
a 2-column grid of the numbers.

### 9.3 Series `#/series/:id`

```
MARKETS / SERIES #2
DGT.G2.EUW.D2.H.2026-12-04T11  [TRADING]                                    (display-s)
G2 Workhorse · EU West (EUW) · D2 ZDR · 1 h · 4 Dec 2026 11:00–12:00 UTC · lot 10,000 dTPM = 600,000 dTok
· tick $0.005 · min order 1 lot · primary closes in 58 min
LAST PRINT $2.450 /M dTok   BEST BID $2.430   BEST ASK $2.455   VOLUME 24 lots $35.28   OPEN INTEREST 20 lots
──── ORDER BOOK ───────────────────────────────────────┬──── TICKET ─────────────────────────────
ASKS  PRICE    LOTS  SOURCE   MAKER                    │ [BUY] [SELL] [PLACE ASK] [PLACE BID]
      $2.470   10    PRIMARY  Kestrel Labs     [Buy]   │ Ask #41 · $2.455 · Brightwater DC   ▾
      $2.455    6    PRIMARY  Brightwater DC   [Buy]   │ Lots        [    2 ] of 6
─────── spread $0.025 ─────────────────────────────────│ Notional              $2.95
BIDS  $2.430    4             Atlas Robotics   [Sell]  │ Buyer fee 6.00%       $0.18
      $2.400   12             Fjord Health  [Cancel]   │ Total (max cost)      $3.13 tUSDC
                                                       │ Balance $9,940.12 · allowance $0.00
                                                       │ [Approve and buy]  2 steps
──── RECENT TRADES ────────────────────────────────────────────────────────────────────────────
TIME (UTC)   PRICE    LOTS  NOTIONAL  SOURCE   BUYER            SELLER           TX
4 Dec 10:01  $2.450   2     $2.94     PRIMARY  Indie developer  Brightwater DC   0x9c…11ab ↗
──── SETTLEMENT ───────────────────────────────────────────────────────────────────────────────
PRIMARY LOTS 24 · SELLERS SETTLED 1 of 3 · ESCROW $23.52 · BUYER POOL $4.18 · REDEEMED 0 lots
SELLER          LOTS  NOTIONAL  REPORT              DELIVERED  PAYOUT   REFUND  IMBALANCE  SLASHED  COVER   ACTION
Brightwater DC  10    $14.70    signed 12:04 UTC    100.00%    $14.26   $0.00   $0.00      $0.00    $0.00   SETTLED
Kestrel Labs    8     $11.76    signed 12:04 UTC    82.00%     …                                            [Settle]
Lisbon Homelab  6     $2.23     grace to 13:00 UTC  —          —                                            waiting
(local devnet) gateway measurement, provisional: Kestrel Labs 82.40% · availability 97.10%
YOU HOLD 2 lots · payout at finalization ≈ buyer pool × 2 / 24            [Redeem 2 lots]
```
Ticket rules: Buy needs lots ≤ remaining and allowance ≥ total (else Approve first, exact amount);
`maxCost` = the quoted total. Sell (hit a bid) offers Primary only to an eligible provider before start
(with the collateral check) and Resale to a holder before end (with `setApprovalForAll`). Place ask:
Primary (eligible provider, collateral covers the new open notional) or Resale (units held). Place bid
locks notional + the primary buyer fee. Every disabled action says why. Phone: book, then ticket, then
trades and settlement, each full width; book rows keep price · lots · action.

### 9.4 Provide `#/provide`

```
PROVIDE
Sell graded throughput
──── REGISTRY ───────────────────────────── STATUS [QUALIFIED] · G4 · EUW · D0 · ATTESTED
Kind LOCAL · entity 0x…  · model digest 0x… · registered 3 Dec 2026 09:00 UTC   [Update metadata]
(not registered) Kind (Local | Data center) · Region · Name · Model id · [Register]
──── COLLATERAL ─────────────────────────────────────────────────────────────────────────────────
DEPOSITED $80.00   REQUIRED $25.00   OPEN NOTIONAL $14.40   FREE $55.00   rule: 20% · min $25
[ amount ] [Deposit]  [ amount ] [Withdraw]
──── YOUR ASKS ──────────────── table: series · price · lots left · placed · [Cancel]
──── POSITIONS ──────────────── table: series · lots · notional · state · delivered · payout · [Settle]
──── NODE ───────────────────── tne-node commands (code block, copy) · gateway status of this provider
```

### 9.5 Use `#/use`

```
USE
Your capacity
──── HOLDINGS ───── table: series · units · window · state · rate (dTok/min) · [Redeem]; rows in the order
                   they need the holder (drawing, redeemable, settling, upcoming); finalized series with
                   nothing to redeem fold into one row "24 finalized series · 96 units · nothing to
                   redeem [Show them]"; the caption keeps the totals (n held, redeemable now)
──── API KEY ────── [Sign API key] → key (copy) · expires · "signed by your wallet, not stored"
──── QUICKSTART ─── curl / OpenAI SDK snippets with the gateway URL
──── USAGE ──────── from the gateway: requests · dTok metered · failed, per series
(Try it and Usage show a ServiceNotice where the build has no gateway, as the static site on Fuji)
```

### 9.6 Desk `#/desk`

```
DESK
Commitment slices
──── SLICES ─────── table: id · instrument · region · face · ask · mode · state chip · updated
──── SLICE #n ──── lifecycle timeline (main path left→right; exits below), corridor floor–ceiling bar
                   with the ask marked, escrow, bond, consent (authority labelled SIMULATED), role actions
                   for the connected account (seller: list / withdraw; buyer: match; operator: precheck,
                   request consent; anyone: relay consent, confirm execution, settle, expire)
```

### 9.7 Index `#/index`

```
INDEX
Compute Price Index
──── KEYS ───────── table: key · official value · official period · age · n · pairs · volume (of the
                   official period) · latest period with its flags · published; "none yet" in words
                   for a key without an official value
──── KEY DETAIL ─── official value (period, age, n) · latest period with flags · this period so far;
                    points table (period · value · VWAP · n · pairs · volume · flags) over the last
                    week, runs of three or more empty periods folded into one row; sparkline;
                    current period stats (provisional flags), feed address + AggregatorV3 snippet
──── METHODOLOGY ── thresholds (n ≥ 5 · pairs ≥ 3 · pair ≤ 40% · seller ≤ 30% · buyer ≤ 20% · band 30%)
```

### 9.8 Assurance `#/assurance`

```
ASSURANCE
Delivery Assurance Fund
FUND $50,412.80   SHARES 50,000.00 tneDAF   LEVIES $412.80   COVERED $0.00   CAP PER CLAIM $7,561.92
──── YOUR SHARE ─── balance, value · [Deposit] [Withdraw]
──── COVER LOG ──── table: time · claim (series · seller) · requested · paid · tx
```

### 9.9 Network `#/network`

```
NETWORK
Chain and contracts
──── CHAIN ──────── name · id · RPC · block · chain time · mode (single / l1 / multichain-local)
──── CONTRACTS ──── table: name · address (copy) · explorer ↗
──── L1 AND ICM ─── blockchain IDs, messenger, peer, feeds; fast-forward (local devnet)
```

Phones, every page: one column; tables `stack` unless the columns are all numbers (then `scroll`);
actions stay next to the figures they act on.
