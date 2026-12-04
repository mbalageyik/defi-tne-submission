# Exchange of AI — Atlas, the design system of the web app (apps/web)

Normative for every screen of the app. Atlas is the direction the founder picked: a light "day" page with
ink type, one signal colour (chart magenta) for the primary action and for live/now, dark "night"
instrument panels for dense data, and a cartographic language (sheets with ink rules, a map of the North
Atlantic, route lines, dimension lines, legends, provenance set like a map's edition line).

The mockup is a picture, not the product. Where the mockup and the product's real behaviour disagree, the
product wins. Where this file and a component disagree, fix the component; where this file is silent, take
the closest rule here and say so in your report.

- Tokens in code: `apps/web/src/styles/atlas.css` (CSS and the Tailwind v4 theme) and
  `apps/web/src/components/atlas/tokens.ts` (charts, tests). `test/atlasTokens.test.ts` keeps them equal,
  checks every contrast ratio in §2.1 and rejects utilities the theme does not generate (§10.2).
- Class recipes (buttons, fields, labels, segmented controls, tabs, panels): `apps/web/src/components/atlas/classes.ts`.
- Who owns which file: §10.1. What to build first and what to fall back to: §10.5.
- This is revision 2: the spec review's blockers and majors are applied; §11 logs every review item, what
  changed and what was rejected, and why.

---

## 1 · Principles

**The brief, in the founder's words.** "Devlet sistemi gibi durmadan sempatik, sexy ve yine de profesyonel ve
kullanışlı": it must not look like a government system; likable, attractive, and still professional and
usable. An earlier round was rejected as AI slop. On Atlas: "atlas iyi. onu kullan. yazı bug'ları var footer
kısmında vs onları düzelt" — use Atlas, and fix its text bugs, in the footer and everywhere else.

1. **Real data, or a label that says it is not.** Every figure is a read of the chain (or of the gateway or
   the keeper) and carries its provenance. Anything else is marked *demo* or *simulated* next to it.
   tUSDC is a test token with no value; the activity on our networks comes from fictional demo accounts.
2. **One signal.** Magenta means the primary action of the view and live/now. Nothing else (§2.2).
3. **A map, not a dashboard.** Sections are sheets laid on paper and opened by an ink rule. Dense data sits in
   night instrument panels. There is no grid of equal white cards, anywhere.
4. **Density where it earns it.** The trading screens are as dense as a terminal (the Buy button above the
   fold at 1440 × 900); the explanation sheets breathe.
5. **Motion carries data.** Flows are prints travelling into the index, a ping is a provider delivering now,
   a rolling digit is a value that changed on a new block. Nothing moves for decoration, and reduced motion
   stops all of it (§2.8).
6. **Text is never broken.** No clipped descender, no overlap, no orphan arrow, no truncation without a way
   to the full value (§6). The founder found these in the mockup; none may ship.
7. **Say it plainly** (§8): what the section shows, in numbers, with units.

### 1.1 What we removed, and why

| Removed | Why |
|---|---|
| The mirrored giant footer wordmark and its reflection | The most template-like element of the mockup; its clipping cut the g of "exchangeof.ai" |
| World clocks in the footer | They showed the browser's time (19:39 UTC) on a page frozen at 00:30 UTC; all time is chain time (§6.2) |
| The kit's "MID 4.798" tag on the depth chart, the "132" hover tag and dotted line | Default 21st.dev chart chrome; the mid price sits in the axis band as a labelled tick |
| "+" marks on grid lines, the cursor block after a headline | Fashionable grid tropes with no information |
| The navbar that shrinks to a floating pill | A kit fingerprint (resizable navbar); the header stays put and gains a hairline when scrolled |
| Five equal stat cells | Reads as a template; a StatStrip has one lead figure and compact neighbours |
| Three-up trust rows ("Escrow, not a promise" …), every "X, not Y" | A pattern of machine-written copy; we show the mechanism with real numbers instead |
| Three-word headlines ("Backed. Metered. Settled.") | Same; headlines say what the sheet shows |
| A gallery of white cards each holding a different chart type; radial rings | A chart-kit showcase; rings make the outer series look longer. Two or three charts that answer real questions, each with a caption |
| Magenta on shortfalls (Kestrel 82%, Lisbon 40%) | Magenta is the Buy colour; a shortfall is caution (ochre) |
| Counting up from zero on load | It shows wrong numbers for half a second; values roll only when they change |
| Pill-shaped status chips | Status is a dot and a word (StatusDot) |
| "How it works" as equal step cards | The real timeline of one series, stations at their real times (TimeRail) |
| The old government look: uppercase mono everywhere, 2 px boxes, amber prices | Mono is for keys, codes and small labels only; prices are ink; form labels are sentence case |
| Glows, gradients behind text, glass blur on content, emoji, stock 3D, icon tiles | AI-slop markers; Atlas uses hairlines, ink and one colour |
| The index board floating over the hero with a drop shadow ("headline, two buttons, floating card") | The board is a map inset: a neatline and corner ticks on the graticule, no shadow (§2.7) |
| 10 px and 16 px rounded white cards | The generic SaaS dashboard the critique named; panels have 4 px corners, controls 6 px (§2.5) |
| The mockup's magenta `#C8106F` | It sat close to Uniswap's pink (ΔE00 11.9) and to our down red for deuteranopes; the signal is now a violet magenta `#B3168F` (§2.1) |
| The landing skeleton: hero, market figures, proof, five-station "how it works", six roles | It made four options read as one template; below the hero the Overview follows one real series from listing to settlement (§4.1) |
| "One lot, from listing to settlement." and every headline shared with the other options | A template headline; a sheet title states the real numbers of what it shows |
| Magenta flows for every provider, always moving | Magenta means live: only flows of providers that printed in the current period or are delivering now move (§2.2.1) |

---

## 2 · Tokens

### 2.1 Colour

Use **role** classes in components (`text-fg-3`, `bg-surface`, `border-edge`, `stroke-live-mark`): a role reads
the right value on the day page and inside a night panel (§2.2.6). Use **palette** names only for things that
never change ground (the map dots, a night panel's own background). Never write a hex literal in a
component: take it from `tokens.ts` (`PALETTE`, `DAY`, `NIGHT`, `roleVar`).

**Day page (palette)** — contrast measured against paper `#F3F5F5` / paper-2 `#EAEEEE` / card `#FFFFFF`

| Tailwind | Hex | Role | Contrast (paper / paper-2 / card) |
|---|---|---|---|
| `paper` | `#F3F5F5` | the page ground | — |
| `paper-2` | `#EAEEEE` | insets: segmented controls, code, quiet notes | — |
| `card` | `#FFFFFF` | panels: the ticket, forms, menus | — |
| `ink` | `#0B1519` | text, figures, data-center symbols, ink rules | 16.90 / 15.82 / 18.49 |
| `ink-2` | `#3F5058` | secondary text, ledes | 7.68 / 7.19 / 8.40 |
| `ink-3` | `#5A6A71` | labels, captions, axis text (AA at 11 px) | 5.14 / 4.81 / 5.62 |
| `line` | `#DDE3E5` | hairlines between rows and cells (decorative) | 1.19 / 1.11 / 1.30 |
| `line-2` | `#C7D0D3` | dividers, the fill of light ribbons (always with an `edge` outline), disabled edges (decorative) | 1.43 / 1.34 / 1.57 |
| `line-3` | `#74858C` | control edges: inputs, secondary buttons, checkboxes (3:1) | 3.50 / 3.28 / 3.83 |
| `magenta` | `#B3168F` | the signal: primary button fill, live text | 5.60 / 5.24 / 6.13; white on it 6.13 |
| `magenta-deep` | `#9A1279` | primary button hover and pressed | white on it 7.67 |
| `magenta-bright` | `#C42AA0` | live marks on paper: flows, now lines, pings (marks only, not text) | 4.58 / 4.29 / 5.02; 3.26 on the land dots |
| `magenta-wash` | `#F8E6F3` | behind the hour in progress, a live row | ink 15.50, ink-3 4.71, magenta 5.14; magenta-bright on it 4.21 |
| `green` | `#0B7A4B` | up, bids | 4.92 / 4.61 / 5.39 |
| `red` | `#C2352B` | down, asks, failure, destructive | 5.00 / 4.68 / 5.47 |
| `green-wash` / `red-wash` | `#E3F2EA` / `#FBE9E7` | behind up and down cells, depth areas | green on its wash 4.66, red 4.67 |
| `ochre` | `#6B4500` | caution text: shortfall, at risk, waiting (1.55:1 darker than `red`: told apart in grayscale) | 7.75 / 7.25 / 8.48 |
| `ochre-mark` | `#B7791F` | caution marks: shortfall bars, hatches, the caution diamond | 3.33 / 3.11 / 3.64 |
| `ochre-wash` | `#FBF1DE` | behind caution notes | ochre on it 7.57, ink-3 5.02 |
| `dot`, `dot-hub`, `dot-halo` | `#C9D2D5`, `#93A5AB`, `#6A7F87` | the map's land, hub density, the halo around providers (texture: never behind text or a mark; marks are knocked out onto paper, §3.3) | 1.40, 2.34, 3.84 on paper |

**Night instrument panels (palette)** — measured against night `#0A1316` / night-2 `#111D21` / night-3 `#18262B`

| Tailwind | Hex | Role | Contrast (night / night-2 / night-3) |
|---|---|---|---|
| `night` | `#0A1316` | night bands (the footer) | — |
| `night-2` | `#111D21` | night panels (index board, chart, book, console) | — |
| `night-3` | `#18262B` | raised parts inside a panel: hover rows, inputs | — |
| `night-line` | `#213037` | hairlines (decorative) | 1.38 / 1.26 / 1.14 |
| `night-line-2` | `#2E4149` | gridlines (decorative; the future route uses `edge`, dashed) | 1.76 / 1.61 / 1.46 |
| `night-line-3` | `#5F737B` | control edges and volume bars (3:1) | 3.78 / 3.46 / 3.13 |
| `night-ink` | `#EEF3F4` | text, figures | 16.79 / 15.36 / 13.89 |
| `night-ink-2` | `#A7B6BB` | secondary text | 8.99 / 8.23 / 7.44 |
| `night-ink-3` | `#7F9096` | labels, axis text | 5.67 / 5.18 / 4.69 |
| `magenta-night` | `#F06AD6` | live text and marks on night | 6.92 / 6.33 / 5.73 |
| `magenta-night-wash` | `#28182A` | behind live rows on night | night-ink-3 5.05, magenta-night 6.17 |
| (primary on night) | `#C42AA0` (`magenta-bright`) | primary button fill on night; white on it 5.02 | 3.75 / 3.43 / 3.10 |
| `green-night` | `#4CD39A` | up, bids, hollow up candles | 9.92 / 9.08 / 8.21 |
| `red-night` | `#FF7468` | down, asks, filled down candles | 7.11 / 6.51 / 5.88 |
| `ochre-night` | `#F2B84B` | caution on night | 10.50 / 9.61 / 8.69 |
| `green-night-wash`, `red-night-wash`, `ochre-night-wash` | `#122A24`, `#3A1C1C`, `#2A2416` | depth bars and up, down, caution cells on night | night-ink-3 4.58, 4.65, 4.65 |

**Ground-aware roles** (Tailwind colours; CSS variables `--a-<role>`; `tokens.ts` `DAY`, `NIGHT`)

| Role | Day | Night | Use |
|---|---|---|---|
| `ground` | paper | night | the ground a subtree sits on |
| `surface` | card | night-2 | panels on that ground |
| `inset` | paper-2 | night-3 | wells: segmented controls, code, inputs on night |
| `fg`, `fg-2`, `fg-3` | ink, ink-2, ink-3 | night-ink, -2, -3 | text: primary, secondary, labels and captions |
| `rule`, `rule-2` | line, line-2 | night-line, night-line-2 | hairlines and dividers (decorative: never the only boundary of a mark) |
| `edge` | line-3 | night-line-3 | the boundary of any control, a selected segment, the outline of a light mark, the future part of a route (dashed); at least 3:1 |
| `focus` | ink | night-ink | the focus ring |
| `primary`, `primary-hover`, `on-primary` | magenta, magenta-deep, white | magenta-bright, magenta, white | the primary button only |
| `live`, `live-mark`, `live-wash` | magenta, magenta-bright, magenta-wash | magenta-night (both), magenta-night-wash | live/now: text, marks, background |
| `up`, `down` (+ `-wash`) | green, red | green-night, red-night | changes with a triangle; bids and asks; candles |
| `caution`, `caution-mark`, `caution-wash` | ochre, ochre-mark, ochre-wash | ochre-night | shortfall, at risk, waiting on someone |
| `grade-1` … `grade-4` | `#0B1519` `#344952` `#55707A` `#738A92` | night-ink, -2, -3, night-line-3 | charts split by grade (G1 darkest by day); all ≥ 3:1 on ground and surface |

Promised ratios (tested in `test/atlasTokens.test.ts`): every text role at least 4.5:1 on ground, surface
and inset of its side; every mark and edge at least 3:1 on them; white on the primary fill at least 4.5:1 at
rest and on hover, on both sides; `fg`, `fg-2` and `fg-3` at least 4.5:1 on every wash, day and night (so a
DepthBar row can carry fg-3 text); `live-mark` at least 3:1 on `live-wash`; caution text a luminance step of
at least 1.5 from `down`.

**Colour vision.** Magenta, red, green and ochre have nearly the same luminance, so hue alone would carry
them. Three rules keep them apart without hue:
- The signal is a violet magenta: against `red` it is ΔE00 39.6 for deuteranopes and 11.3 for tritanopes
  (the mockup's `#C8106F`: 18.6 and 3.6), and ΔE00 19.0 from Uniswap's `#FF007A` (11.9 before).
- Caution text is a clear step darker than red (1.55:1), and caution has its own shape: the StatusDot is a
  diamond, a shortfall bar is hatched, and the word is always there.
- Up and down carry triangles and signs, bids and asks their words and their place around the spread line.
- The four grade greys are only 1.4 to 1.6:1 apart: where two grades share a chart, label them directly.

### 2.2 Fixed semantics

These meanings never change between pages. A reviewer rejects any use outside them.

1. **Magenta = the primary action and live/now.** One primary (magenta) button per view: Buy in the ticket,
   "Buy compute" on the Overview, Register on Provide, Sign an API key on Use, Deposit on Assurance.
   Live/now: the live dot of the network status, the "now" marker on a TimeRail, the hour in progress, prints
   flowing into the index, a provider delivering right now. **Never** magenta: shortfalls, errors, selected
   rows, the current nav item, links, headings, ordinary chart series, focus rings, decoration.
   **Live is a data state.** A map flow is magenta and moves only when its provider printed in the current
   (provisional) index period or is delivering now; every other flow is `fg-3`, dashed and still.
   *Delivering now* means a seller of a series whose delivery window contains the current chain time, with
   its node connected at the gateway (`useGatewayProviders`); without a gateway nothing is delivering and the
   legend says so. On the Demo snapshot, or while the head is stale, nothing is live: no animation, marks in
   ink, and the legend and NetworkStatus say "at the recorded time".
2. **Caution (ochre) = shortfall, at risk, waiting.** Delivered below 100%, collateral below what is
   required, a maker who can fill less than it offers, an exit window about to close, a report grace
   running, an outlier or drift hold. Always with words ("82.00% delivered · 18% short"), and drawn as a
   diamond (StatusDot) or a hatch (bars, ribbons), never as a plain coloured fill alone.
3. **Green and red = up and down, bids and asks.** Every change carries a triangle (▲ up, ▼ down, drawn as
   SVG by `Delta`) and a sign; colour is never the only carrier. Bids are green and asks red, always with the
   words Bid and Ask and their place above or below the spread line. Red also marks a failure and a
   destructive action (Cancel, Revoke), with the word.
4. **Buy and Sell are never confusable.** Buy is the magenta primary button. Sell is ink. Place ask and Place
   bid are secondary. The take buttons inside the order book are secondary outline buttons whose text is the
   verb ("Buy", "Sell"). Magenta and red never sit next to each other as the only difference.
5. **Selected and current are ink.** The current nav item (2 px ink underline), the selected segment or tab
   (the surface fill with a 1 px `edge` border and weight 600, `SEGMENT_ITEM`; or a 2 px `fg` underline,
   `TAB_ITEM`: an indicator of at least 3:1, since a fill alone is 1.17:1 on the inset), the order picked in
   the book (ink left rule). Never magenta.
6. **Day page versus night panels.** The page is day. A night panel (`night` class, `NIGHT_PANEL` recipe)
   holds dense instruments: the index board, price and depth charts, the order book on the series page, code
   and the Try it console, the footer. Everything inside a night panel uses roles,
   so the same component draws correctly on both grounds. There is no dark theme for the whole page.
7. **Ink figures.** Prices and money are ink (fg). The old split of posted prices in blue and transacted
   prices in amber is gone: in Atlas a price says what it is in its label ("Best ask", "Last print").
8. **A dot says its word.** A status is a dot and a word (StatusDot). Only two dense places may use dots
   without words, and only with a legend in the same panel that names every dot: the IndexBoard rows
   (filled = official, hollow = carried) and the map's rings.

### 2.3 Type

Three self-hosted variable faces (`@fontsource-variable`, latin and latin-ext cuts, `font-display: swap`; the
build preloads the three latin cuts, about 72 KB):

| Face | Tailwind | Use | Never |
|---|---|---|---|
| Funnel Display (300–800) | `font-display`, `type-display`, `type-figure` | headings, big figures, the lockup | body text, labels |
| Funnel Sans (300–800) | `font-sans` (default) | UI, body, tables, numbers in tables | — |
| Spline Sans Mono (300–700) | `font-mono`, `type-label`, `type-key` | keys and tickers (also as the h1 of the series and key pages: the ticker is the page's name), addresses, hashes, code, 11 px caps labels for figures, columns and sheets, chart ticks | other headlines, running text, form labels, prices in figures |

Funnel's digits are tabular by default (all 0.575 em in Display, 0.55 em in Sans); `body` also sets
`font-variant-numeric: tabular-nums`. Never switch figures to proportional (`pnum`).

**Scale** (Tailwind `text-*` sets size, line height, tracking and weight together; set the face with
`font-display` or `type-display`):

| Token | Size, 390 → 1440 | Line height | Tracking | Weight | Face | Use |
|---|---|---|---|---|---|---|
| `text-hero` | 44 → 92 px | 1.02 | −0.04 em | 600 | Display | the Overview headline, once |
| `text-h1` | 34 → 56 px | 1.04 | −0.035 em | 600 | Display | page titles (one h1 per page) |
| `text-h2` | 28 → 44 px | 1.06 | −0.03 em | 600 | Display | sheet titles |
| `text-h3` | 22 px | 1.15 | −0.02 em | 600 | Display | panel titles, station names |
| `text-fig-xl` | 40 → 56 px | 1.04 | −0.03 em | 600 | Display | the lead figure of a page |
| `text-fig-l` | 32 px | 1.08 | −0.025 em | 600 | Display | settlement totals, the ticket total |
| `text-fig-m` | 24 px | 1.12 | −0.02 em | 600 | Display | stat cells, index board values |
| `text-fig-s` | 18 px | 1.2 | −0.01 em | 600 | Display | figures inside tables and rows |
| `text-lede` | 17 → 19 px | 1.55 | 0 | 400 | Sans | the paragraph under a title, ≤ 62 ch |
| `text-body` | 15 px | 1.55 | 0 | 400 | Sans | running text (the default) |
| `text-ui` | 14 px | 1.4 | 0 | 400–600 | Sans | controls, table cells, menus |
| `text-caption` | 13 px | 1.45 | 0 | 400 | Sans | notes, provenance, helper text |
| `text-label` + `type-label` | 11 px | 16 px | 0.08 em, caps | 500 | Mono | labels above figures, column heads, sheet labels |
| `text-key` | 14 px | 1.4 | −0.005 em | 400–500 | Mono | keys and tickers inline |
| `text-key-md` | 22 → 28 px | 1.2 | −0.02 em | 500 | Mono | an index key as a title (KeyDecoder `md`, the key page) |
| `text-key-xl` | 26 → 44 px | 1.15 | −0.03 em | 500 | Mono | the ticker title of a series (KeyDecoder `xl`) |
| `text-code` | 13 px | 1.6 | 0 | 400 | Mono | code blocks |
| `type-region` | 11 px | 16 px | 0.32 em, caps | 600 | Sans | region names on the map (US EAST) |

Minimums: labels 11 px, captions 13 px, body 15 px (never below 14 px on a phone), code 13 px, SVG text 11 px
at its rendered size. Weights: 400 and 500 for text, 600 for headings, figures and buttons; 300 never; 700
only inside the lockup. Uppercase only through `type-label` and `type-region` (the DOM text stays in sentence
case). Sentence case everywhere else, buttons and **form labels** included: a field's label is Funnel Sans
500 at 14 px in `fg-2` (`FIELD_LABEL`), never the mono caps label, so the form-heavy pages (Provide, Use,
Desk, Assurance) do not turn back into the old uppercase-mono look. `type-label` stays for the labels of
figures, columns, sheets and charts.

**Glyphs.** The three faces carry ASCII, Latin-1 letters and `· — – … × ° − § « » • ± ‘ ’ “ ”`, but **not**
`→ ↗ ← ↑ ↓ ≥ ≤ ≈ ≠ ▲ ▼ ■ □ ● ○ ✓`. Arrows, external-link marks, triangles and legend symbols are inline SVG
(`Arrow`, `LinkArrow`, `ExternalMark`, `Tri`, `Symbol` in `components/atlas/icons.tsx`); write "at least",
"at most", "about" instead of ≥ ≤ ≈.

**Characters in source files.** `test/copy.test.ts` keeps UI source, comments included, to ASCII plus
`· — – … × °` and the minus sign: the glyphs the faces carry (no arrows or comparison signs; a comment writes
`->` or `>=`). Everything else is written so a reviewer can see it:
- U+2212 minus: `MINUS` from `tokens.ts` (formatters such as `deltaParts` already use it), `'\u2212'`, or the
  sign itself (the test allows it: unlike a no-break space, it is visible in review).
- U+00A0 no-break space (§6.5): `NBSP` from `tokens.ts`, or `'\u00a0'`. Never pasted: it is invisible.
- Accented names: from the SDK where they live there (`REGION_INFO` gives "Türkiye"), else escaped
  (`'T\u00fcrkiye'`). The rendered page may of course show them; only the source stays ASCII-safe.

**Metrics.** Funnel: ascent 1.00 em, descent 0.25 em (content box 1.25 em); glyphs reach 0.94 em above the
baseline (Å) and 0.21 em below (g). Spline Sans Mono: content box 1.20 em; glyphs 0.96 em above, 0.23 em
below. These numbers drive the clipping rules of §6.1.

### 2.4 Space, grid and breakpoints

- **Spacing**: multiples of 4 px (Tailwind's default scale: `p-1` = 4 px … `p-24` = 96 px). Inside
  components 4, 8, 12, 16, 24; between blocks 24, 32, 48; between sheets 96 (desktop), 72 (tablet), 56
  (phone).
- **Page column**: `max-w-page` = 1312 px, centred. Gutters: 20 px below 768, 32 px from 768, 40 px from
  1024, 64 px from 1440. Wide content (maps, night bands) may run full-bleed; text never does.
- **Grid**: 12 columns, gap 24 px (16 px below 1024). From 1024 a sheet header puts its label in columns 1–3,
  the title and dek in 4–9 (4–12 without an aside) and the aside in 10–12; below 1024 the three stack (label,
  title, dek, aside). This is the one SheetHeader layout (§3.3). Content below spans 1–12.
- **Breakpoints** (min-width): `sm` 640, `md` 768, `lg` 1024, `xl` 1280, `2xl` 1440 (`BREAKPOINTS` in
  `tokens.ts`). Design and check every page at the **reference widths 390, 768, 1024 and 1440**:

| Width | What changes |
|---|---|
| 390 (phone) | one column; header 56 px: the lockup (the mark alone below 360 px), the account button (at most 120 px, the name with an ellipsis and its title) and an icon-only Menu button (44 × 44); the chain strip moves into the menu; tables stack or scroll inside their box; the map becomes two hub insets with numbered markers (§4.1); every control 44 px tall |
| 768 (tablet) | header 64 px with Menu; the chain strip visible, NetworkStatus in its short form, wrapping to a second row rather than overflowing; two columns where a page has a form beside its explanation; the map above the index board |
| 1024 (laptop) | the main nav in the header (Overview reached by the lockup); the series ticket column beside the page from the top (7 / 5); the hero still stacked: headline, map, board |
| 1280 | the hero composition with the board on the map (it needs about 1,280 px, §4.1); the series page 8 / 4; NetworkStatus in its full form |
| 1440 (desktop) | the full composition; all nav items (Overview too); 64 px gutters |

- **Header**: 64 px (56 px below 768), sticky; the chain strip, 36 px, from 768 (§3.2).
- **Sticky stack**: only the header sticks (`sticky top-0`); the chain strip and the SnapshotBanner scroll
  away with the page. `--a-header` (atlas.css) holds the header's height, 64 or 56 px. Sticky parts sit
  under it: the Markets filter bar at `top-(--a-header)`, the series ticket at
  `top-[calc(var(--a-header)+16px)]`. `html` has `scroll-padding-top` of the header plus 12 px, so focus and
  anchors never land under the header (WCAG 2.4.11).

### 2.5 Radii

Square-ish, like a drawing. The theme has no larger radius: `rounded-lg` and up generate nothing, and the
token test rejects them (§10.2).

| Token | Value | Use |
|---|---|---|
| `rounded-xs` | 2 px | bars, heat cells, label plates, candle bodies, depth bars |
| `rounded-sm` | 4 px | panels (day and night: `PANEL`, `NIGHT_PANEL`), insets, code blocks, segmented items, the index board |
| `rounded-md` | 6 px | controls: buttons, inputs, selects, the segmented well, menus, toasts |
| `rounded-full` | — | only status dots and map symbols |

Figure frames and the hero board are square-cornered in spirit: their edition line sits in corner brackets
(`Provenance`), the board on the map gets a neatline. No pills: a word in a rounded box is not how Atlas
shows status.

### 2.6 Borders and rules

- **Sheet rule**: 1 px ink (`border-fg`) across the content column at the top of every sheet.
- **Hairlines**: 1 px `rule` between rows, around day panels and between stat cells.
- **Control edges**: 1 px `edge` (3:1) on inputs and secondary buttons; `down` when invalid.
- **Night panels**: 1 px `night-line` around, `rule` inside.
- **Focus**: 2 px `focus` outline, 2 px offset, on every focusable element (atlas.css sets it globally); inside
  a segmented control the ring sits inset (`outline-offset: -2px`).
- **Dashed**: only for "provisional" (a carried index value, an approximate map position, the hour in
  progress outline). Never decorative.

### 2.7 Elevation

Flat. One shadow exists: `shadow-pop`, for things that pop over the page (menus, popovers, toasts).
Nothing on the page floats. The index board on the hero map is drawn as a **map inset**: its night panel
plus a 1 px ink neatline 4 px outside it (`outline outline-1 outline-offset-[3px] outline-ink`), corner
ticks, and its edges on the graticule; no drop shadow.

The sticky header gains `bg-paper/90 backdrop-blur-sm` and a bottom hairline once the page has scrolled; that
is the only blur in the app.

### 2.8 Motion

| Token | Duration | Easing | Use |
|---|---|---|---|
| micro | 120 ms | `ease-atlas` | hover and pressed colours |
| ui | 200 ms | `ease-atlas` | menus, tabs, disclosure panels |
| panel | 320 ms | `ease-atlas` | a figure that changed rolls its digits (`animate-tick`) |
| reveal | 600 ms | `ease-atlas` | the Overview headline, once per load, word by word (`animate-rise`, 60 ms stagger) |
| flow | 1.5 s loop | linear | dashes travelling along a flow (`animate-flow`: dash `1 5`, offset −30) |
| ping | 2.4 s loop | `ease-atlas` | a provider delivering now (`animate-ping`) |
| live | 2 s loop | ease-in-out | the live dot (`animate-live`) |

`ease-atlas` = `cubic-bezier(0.22, 1, 0.36, 1)`; `ease-move` = `cubic-bezier(0.65, 0, 0.35, 1)` for things
that travel. Only `transform`, `opacity` and `stroke-dashoffset` animate.

What moves and why: flows of live providers only (prints of the current period, or delivering now:
§2.2.1), pings (delivering now), the live dot (fresh chain data), a rolling figure (a value changed on a new
block; never on first render), the TimeRail's now marker (it advances with chain time, without animation),
the headline reveal (once). Nothing else: no parallax, no hover lifts, no shimmer, no spinners, no number
counting up from zero. On the Demo snapshot nothing loops: the recording is still.

**Reduced motion** (`prefers-reduced-motion: reduce`): atlas.css stops every CSS animation and transition
globally; components use `motion-safe:` for loops; SMIL particles (`<animateMotion>`) and any JS-driven motion
check `prefersReducedMotion()` from `tokens.ts` and are not rendered. The still state must carry the same
information (the flows are still drawn, the delivering providers keep a static ring).

---

## 3 · Components

All shared components keep their current exports and props, so pages keep compiling while they migrate; a
prop may be added, never removed or renamed. "Atlas look" says what changes. Shared tests that assert
behaviour stay green; tests that assert old classes or copy are updated by the owner (§10.1).

### 3.1 Recipes (`components/atlas/classes.ts`)

- `cx(...parts)` — join class names (no merging: put a `className` prop last).
- `buttonClass(variant, size, block)` — `primary` (magenta, one per view), `ink` (strong second action: Sell,
  Connect wallet), `secondary` (outline: Place ask, Copy, Retry, take buttons), `ghost` (menu items, quiet row
  actions), `danger` (outline red text: Cancel, Revoke). Sizes `sm` 32 px, `md` 40 px, `lg` 52 px; every size
  is 44 px below 768 px and on coarse pointers. Disabled buttons are `inset` with `fg-3` text **and** a visible
  reason next to them (TxButton does this).
- `FIELD`, `FIELD_NUMBER` — inputs and selects (40 px; 44 on phones and on touch screens, `pointer-coarse`;
  `edge` border, red when `aria-invalid`, numbers right-aligned, 6 px corners).
- `FIELD_LABEL` — a form field's label: sentence case, Funnel Sans 500, 14 px, `fg-2`, 6 px above the field.
  Every `<label>` of every form uses it (AmountInput, TextField, SelectField, LotStepper, the register form).
- `LABEL` — `type-label text-fg-3`: the label of a figure, a column, a chart or a sheet; never of a field.
- `SEGMENT` + `SEGMENT_ITEM` — every segmented control (Window, Which series, Key lifetime, Backend, Which
  slices, chart ranges, the ticket's tabs): an inset well of items, 36 px (on phones and touch screens 44 px
  items in a 48 px well). The selected look comes from the ARIA state, so it cannot drift from what a screen
  reader hears: use `aria-pressed` in a toggle group (`role="group"` with a name), `role="tab"` with
  `aria-selected` in a `role="tablist"`, `role="radio"` with `aria-checked`, or a native radio inside the
  label (`has-checked`).
  Selected: surface fill, 1 px `edge` border (3.28:1 on the inset by day, 3.13 at night), weight 600, `fg`;
  the others `fg-2`. The focus ring sits inside the item. Arrow keys move between tabs in a tablist.
- `TAB_LIST` + `TAB_ITEM` — underlined tabs that switch a whole panel (Quickstart's "Language"): the selected
  tab has a 2 px `fg` underline and weight 600. Never magenta.
- `PANEL` — day panel (4 px corners, hairline). `NIGHT_PANEL` — night panel (adds the `night` scope). `INSET`
  — an inset well (4 px corners).

### 3.2 The shell (shell team)

**AppShell** (`AppShell.tsx`, export `AppShell`, `NAV`) — keep `NAV` (titles read it) and the landmarks: a
`header`, one `nav` labelled "Main" visible at a time, `main#main` (tabIndex −1), the `footer`. The nav's link
names are exactly the `NAV` labels (the demo-video director clicks them by exact name).

- *Skip link*: "Skip to content", the first focusable element, visible on focus. The app runs under a
  HashRouter, so `href="#main"` would navigate to a route called "main" (Not found): the link's `onClick`
  calls `preventDefault()` and moves focus to `main#main`; it never sets the hash.
- *Header* (sticky; 64 px, 56 px below 768; §2.4 sticky stack): lockup (link to `/`, label "Exchange of AI,
  overview"); the main nav from 1024 px: Markets, Index, Wallet and "More" (revision: a panel in two groups, Buy and sell capacity: Use, Provide, Desk; The protocol: Assurance, Network; each page with its symbol and one line on what it is for; it opens on hover with a mouse, on click or Enter otherwise, and a click right after the hover keeps it open) (Overview is
  the lockup; from 1440 it also shows as the first item); then the account control (AccountControl, or
  ViewAsControl on the Demo snapshot). Nav items: Funnel Sans 500 14 px `fg-2`; current: `fg` with a 2 px ink
  underline 10 px below the text (`aria-current="page"` from NavLink). Below 1024: a Menu button opens a
  sheet under the header with the nav (48 px rows, 17 px) and the chain-strip tools (NetworkStatus in its
  full form, the selector, Faucet, Fast-forward).
- *How the header fits* (measured with the real faces: at 390 the lockup, "Connect wallet" and a worded Menu
  need 373 px of 350): below 768 the Menu button is icon-only (44 × 44, `aria-label="Menu"`, the three-bar
  mark); the account button is at most 120 px wide, its name cut with an ellipsis and given in full as its
  `title`; below 360 px the lockup drops to the mark (the link keeps its label). Nothing in the header wraps
  or overflows at 320 px.
- *Chain strip* (from 768; 36 px; a hairline under it): left, the **NetworkSelector** (compact select, the
  label "Network") and **NetworkStatus**; right, SwitchNetworkButton, the Faucet and the **Fast-forward**
  group (+1 h, +1 d). Its full line is about 1,000 px, so below 1280 NetworkStatus takes its short form
  ("block 969 · 10:04 UTC", the full sentence as its `title` and in the menu), and the strip wraps to a second
  row rather than overflow. The e2e journeys click the group named /Fast-forward/ at 1440: it is visible
  there, never inside a menu.
- *SnapshotBanner* under the strip (unchanged role `note`, label "Demo snapshot", sentence from
  `snapshotBannerText`): an inset band with an ink dot, the label "Demo snapshot" (type-label) and the
  sentence; the caption on a second line. It scrolls with the page.
- *PageLoading* (App.tsx, while a route's chunk loads): keep the words "Loading the page…" and its
  `aria-busy="true"` (the snapshot recorder waits for both to go); one caption line where the page will be,
  no spinner.
- Do: keep the header calm (no shadow, no pill). Don't: put magenta on the current nav item.

**Footer** (`Footer.tsx`) — a night band, the last thing on every page:

- the lockup (small) and one sentence: "Exchange of AI: a market for graded AI compute that we are building
  on Avalanche."
- the deployment line **quotes `MODE_TEXT[mode]`** (`lib/networkInfo.ts`) for the selected network's
  deployment: "Single chain: every contract on this network, no ICM" / "T&E Compute L1 with C-Chain over ICM"
  / "Two local chains standing in for C-Chain and the L1, linked by a mock ICM messenger". It writes no claim
  of its own, so it can never claim an L1 on a single chain.
- three link columns: Market (Markets, Index, Desk), Take part (Provide, Use, Assurance), Reference ("Index
  and methodology" → `/index`, "Network and contracts" → `/network`). One link per route: RouteEffects
  scrolls to the top on every navigation, so two links to `/index` would land in the same place. On phones
  the columns stack and every link is a 44 px row.
- the chain line through NetworkStatus (`footer` variant): "Reading chain {id}…" while the head is unknown
  (keep these exact words: the snapshot recorder and the e2e helpers wait for them to disappear), then "chain
  31337 · block 969 · chain time 5 Dec 2026 10:04 UTC", or "the RPC at … is not answering";
- the disclosures, unchanged sentences: "{network} is a test network …; tUSDC and every balance here are test
  tokens with no value." and the activity disclosure followed by "Demo account names are fictional."
- **Removed**: the theme switch (Atlas has one light theme; `lib/theme.ts` and its test stay), world clocks,
  the giant wordmark.

**Logo** (`Logo({ title })`) — the open mark (bars 9 / 16 / 11) and the wordmark "exchangeof.ai" set live in
Funnel Display 600 19 px (17 px on phones), ".ai" in `fg-3`; `role="img"` with `aria-label={title}`. No
outlined SVG text (it cannot follow the fonts). A `markOnly` prop (added) draws the mark alone (below 360 px).

**NetworkSelector**, **AccountControl**, **ViewAsControl / ViewAsPrompt**, **Wallet** (`WalletButtons`,
`AddNetworkButton`, `TestFunds`, `SwitchNetworkButton`, `browserWallets`, `shortNetworkName`, `chainOf`),
**FastForward**, **FaucetButton** — behaviour unchanged. Keep: `data-testid="account-menu"` on the account
button; the menu roles (`menu`, `menuitem`, `menuitemradio` whose name starts with the account name), groups
named after the role groups and "Browser wallet"; arrow keys, Home and End; "Act as…", "Connect wallet",
"View as…", "Stop viewing as …"; the label "Network" on the selector. Atlas look: menus are `PANEL` +
`shadow-pop`, 8 px padding, 40 px items (44 on phones) with the meta (`#13 · buyer`) in mono 11 px `fg-3`;
the account button is `ink` when nothing is connected, `secondary` with a StatusDot when connected.
**The account button's text** is two elements: a prefix in `type-label` ("Demo ·" when acting as a demo
account, "View ·" when viewing as one on the snapshot; uppercase by CSS, so `innerText` reads "VIEW ·", which
the snapshot recorder waits for) and the account name in its own element whose text is exactly the name
(`getByTestId('account-menu').getByText(name, { exact: true })` must find it, visible, at 390 px too: an
ellipsis and a `title` are allowed, `display: none` is not).

**Page** and **PageHeader** (new, `components/Page.tsx`) — the frame of every page:

```ts
Page({ children, wide? }): the column (max-w-page, gutters, 40 px top padding, 96 px bottom)
PageHeader({ kicker, title, lede?, glossary?: GlossaryKey[], aside?, crumbs?: { to, label }[] })
```

`kicker` or `crumbs` in type-label (crumbs keep `nav aria-label="Breadcrumb"`), the h1 in `text-h1`
(balanced, at most 2 lines at 1440), the lede in `text-lede fg-2` (≤ 62 ch), the Glossary under it, and on
the right (from 1024) `aside`: usually the page's provenance line.

**Stat** (`Stat(props)`, `statCaption`) — label (type-label), value (`type-figure`, which never wraps and is
never cut: no ellipsis inside a number, the cell grows or its unit moves under it; `size` `xl` → fig-xl,
`l` → fig-l, `m` → fig-m; add `xl`), unit after the value in `text-ui fg-3`, note in caption `fg-2`,
provenance caption in caption `fg-3`. No border of its own (StatStrip draws the rules). `tone`: `transacted`
and `posted` now render ink (§2.2.7); `ok` → `fg`; `critical` → `down`; add `caution` and `live`.
`value: null` keeps the Missing em dash with its reason; `Missing` uses `sr-only`, not the legacy
`visually-hidden` class (Delta and IndexBoard render it).

**StatusChip** (`StatusChip`, `ChipList`; chips from `lib/chips.ts`) — renders as a StatusDot (§3.3): the
chip's tone maps to a dot (accent → ink filled, ok → ink filled, critical → `down`, neutral → `fg-3`, ghost →
hollow `rule-2`), variant `dashed` → hollow dot (provisional), `solid` → filled; label in sentence case
`text-ui`; the description stays the `title`. Shortfall-type flags (Low n, Few pairs, concentrations,
Outlier and Drift hold) use `caution`. `lib/chips.ts` keeps its mappings; StatusChip owns the drawing.

**DataTable** (`DataTable`, `Column`, `TableRow`, `syncScrollFocus`, `useFocusWhenScrolling`) — keep every
prop, the `stack` / `stack2` / `scroll` phone layouts, `data-label`, the state rows ("Reading the chain…",
error, empty) and `label` as the table's accessible name. Atlas look: head row in type-label `fg-3` with a 1 px
`rule` under it; rows 40 px (`dense` 32 px) in `text-ui`, hairline `rule` between rows; numbers right-aligned
in Funnel Sans tabular (not mono); keys, hashes and addresses mono; hover `inset`; the caption under the table
in caption `fg-3`. A table inside a night panel takes the night roles automatically.

**Sparkline** (`Sparkline`, `sparkSegments`) — 1.25 px `fg-3` stroke (`fg-2` on night), carried segments
dashed, gaps open, the last point a 2.25 px dot in `live-mark` only when it is the current period (else
`fg`). Keep `role="img"` and the summary.

**TxButton** (`TxButton(props)`) — uses `buttonClass` (`primary` → primary, `secondary` → secondary,
`danger` → danger; add `variant="ink"` for Sell); keeps "Confirm in wallet…", "Pending…", "Switch network in
wallet…", the reason next to a disabled button (the snapshot's read-only sentence included), "Step 1 of 2 ·
Approve tUSDC", `aria-busy` only while busy. The label stays exactly what the page passes ("Buy", "Approve and buy", …: the e2e journeys match
them).

**AmountInput**, **TextField**, **SelectField** — keep labels (`<label for>`), hints, errors
(`aria-describedby`, `aria-invalid`), `inputMode`, the MAX button (rename its text to "Max"). `FIELD` /
`FIELD_NUMBER` look, the label in `FIELD_LABEL` (its DOM text unchanged: "Price", "Ask", "Deposit · tUSDC");
the unit inside the field on the right in `text-caption fg-3`; the error line in `down` with the word, the
hint in `fg-3`. A select that the e2e journeys drive stays a native `<select>` whose option values are the
ids ("Ask", "Bid", "Series", "Model": §4.11).

**Toast** (`ToastProvider`, `useToasts`, `ToastRegion`, `placeToast`, `autoDismisses`) — bottom right, 360 px,
`PANEL` + `shadow-pop`; a StatusDot for the kind (pending: `live` pulsing; confirmed: `up`; failed: `down`;
note: `fg-3`); full width above the bottom edge on phones. Keep the polite region and `role="alert"` for
failures, the explorer link with ExternalMark.

**States** (`Empty`, `ErrorState`, `Loading`, `Notice`) — §5. `Loading` keeps "Reading chain {id}…".

**CodeBlock**, **CopyButton** (`copyText`, `copyLabel`) — code blocks are night insets (`night bg-night-3
rounded-md`), `text-code`, horizontal scroll inside the block (`overflow-x-auto`, focusable while it
overflows), the label in type-label and the Copy button (secondary sm) in the head row. Keep "Copied" and
"Select and copy", and `aria-label="Copy {what}"`.

**Glossary** (`Glossary({ terms })`) — a definition list labelled "Terms on this page": terms in type-label
`fg`, meanings in caption `fg-2`, laid out in 2–4 columns with hairlines between; on phones a `<details>`
"Terms on this page" (closed) whose content stays in the DOM.

**ConnectPrompt**, **ServiceNotice** (`serviceNoticeLabel`), **ProtocolGate**, **ActivityNote**, **Value**
(`Missing`, `Price`, `Account`) — behaviour and words unchanged; Atlas looks in §5. `ActivityNote`: a StatusDot
(hollow, `fg-3`) + the label "Demo activity" (type-label) + the sentence in caption. `Price` renders ink
`text-fig-s`/inherit (no posted/transacted colours).

**NetworkStatus** (new, `components/NetworkStatus.tsx`, shell) — one line used by the chain strip, the phone
menu and the footer:

```ts
NetworkStatus({ chainId, variant?: 'strip' | 'footer' | 'menu' })
```

reads `useHead`, `useProtocol`, `useGatewayStatus`, `useKeeperService`, `isSnapshotChain`. A StatusDot: live
(magenta, `animate-live`) while blocks arrive; ink "recorded" on the snapshot (nothing pulses there); `down`
"not answering" when the RPC fails; then the words. Chain time only (`useHead().data.now`), labelled "chain
time". `strip` below 1280 shows the short form ("block 969 · 10:04 UTC") with the full sentence as its
`title`; `menu` and `footer` always show the full sentence ("Local devnet · block 969 · 5 Dec 2026 10:04 UTC
chain time · gateway up · keeper up"); on the snapshot the network name says Avalanche and the block is the
recorded one.

### 3.3 Atlas primitives (`components/atlas/`, visuals team)

Presentational: props in, no chain reads. Each has `className?`, works on day and night grounds through
roles, meets §6 and §7, and has a test of its geometry or its accessible text.

**StatusDot** — `{ tone: 'live' | 'ink' | 'muted' | 'up' | 'down' | 'caution'; label: ReactNode; hollow?;
pulse?; title?; size?: 'sm' | 'md' }`. A 6 px dot (8 px `md`) and the word, `gap-1.5`, `whitespace-nowrap`.
`caution` is drawn as a small diamond (a warning sign's shape), so a shortfall differs from a failure in
shape as well as colour. Status is never a dot alone (§2.2.8 names the two exceptions).

**Delta** — `{ value: number | null; digits?: number; size?; className? }` (percent). Uses `deltaParts`: an
SVG triangle (`Tri`, aria-hidden), the signed text, `text-up`/`text-down`/`text-fg-3`; screen readers hear
`words` ("up 0.31%"). `null` → Missing ("no earlier value").

**Icons** — `Arrow` (→ for links and CTAs), `ExternalMark` (↗), `Tri` (▲▼), `Mark` (the three bars),
`Symbol` (`'dc' | 'local' | 'buyer' | 'desk' | 'lp' | 'feed'`, the map and role symbols): SVG,
`currentColor`, 1 em, aria-hidden. A link that ends with an arrow wraps its last word and the arrow in one
`whitespace-nowrap` span (`<LinkArrow>` helper) so the arrow never ends up alone on a line.

**SheetHeader** — `{ sheet: number; label: string; title: ReactNode; id: string; dek?; aside?; level?: 2 | 3 }`.
The 1 px ink rule, then, from 1024, "Sheet 2 · Market" (type-label `fg-3`) in columns 1–3 beside the title
(`text-h2` display, `id` for the section's `aria-labelledby`) and the dek (`text-lede fg-2`, at most 60 ch) in
columns 4–9, the aside (caption `fg-3`, right-aligned: provenance or a link) in 10–12; below 1024 they stack.
Every top-level section of every page opens with one; numbering restarts on each page.

**StatStrip** — `{ children: Stat[]; lead?: boolean; label?: string }`. A row of cells between two hairlines,
1 px rules between cells; with `lead`, the first cell spans two columns (pass `size="xl"` to it) and the rest
share the remaining width. 1440: lead + up to 5; 1024: lead + 4 then wrap; phone: lead full width, then 2 per
row. Never five equal cells.

**IndexBoard** — the Compute Price Index as a night instrument:

```ts
IndexBoard({ rows: BoardRow[]; title?: string; caption: ReactNode; now?: string; footer?: ReactNode;
  ports?: { row: number; side: 'l' | 'r' }[]; variant?: 'hero' | 'compact' | 'wide'; loading?: boolean })
BoardRow = { label: string; name: string; href: string; value: string | null; unit: string; delta: number | null;
  status: 'sufficient' | 'carried' | 'none'; note?: string; spark?: (number | null)[]; live?: boolean }
```

On the hero the board is a **map inset** (§2.7): a neatline 4 px outside the panel, corner ticks, its edges
on the graticule, no drop shadow (`outline-ink` neatline is in the component; the corner ticks and the
graticule alignment are the visuals team's open task, §10.5). Header: "Compute Price Index" (type-label) +
caption ("Official values · hourly"), a live dot and the chain time on the right (an ink dot and "recorded"
on the snapshot). Rows 66 px (hero), 60 (compact), wide adds period, n, pairs and volume columns: status dot
(filled = official value from a sufficient period, hollow = carried), key (mono 12) over name (caption
`fg-3`), sparkline, value (`text-fig-m`) with Delta under it. Each row is a link to the key page; its name
reads "DGT.G1.USE.D2, G1 Frontier US East D2 ZDR, $4.805 per M dTok, up 0.31%, sufficient". Footer: the dot
legend and "Methodology" with Arrow. `ports` expose row centres for flows (hero). Missing values are em dashes
with reasons, never `$0.000`.

**DotMap**, **HeroMap**, **Locator** — the map (§4.1 has the layouts):

```ts
DotMap({ width, height, view: MapView; hubs?: Glow[]; glows?: Glow[]; masks?: Rect[]; pitch?; radius?;
  graticule?: boolean | 'lines'; label?: string; children? })
HeroMap({ providers: MapProvider[]; board: ReactNode /* an IndexBoard: HeroMap gives it its ports */;
  boardRows: string[] /* key labels, in board order */; caption: ReactNode; legendNote?: ReactNode;
  variant?: 'auto' | 'desktop' | 'tablet' | 'phone'; children /* the headline column */;
  recorded?: boolean /* to add (§10.5): the snapshot or a stale head, nothing live */ })
MapProvider = { id: string; name: string; kind: 'dc' | 'local'; grade: number; key: string | null;
  place: Place /* lib/geo.ts parsePlace */; status: 'active' | 'at-risk' | 'idle'; delivering: boolean;
  hardware?: string; live?: boolean /* to add (§10.5): printed this period or delivering now */ }
Locator({ place: Place | null; label: string; sub?: string; width?: number; height?: number; kind? })
```

- Land: precomputed dots (`assets/atlas/`, run-length encoded rows, ≤ 40 KB gzip for every map asset),
  Mercator, the North Atlantic from 95° W to 35° E and 25° N to 66° N (US East, EU West and Türkiye). One SVG
  `<path>` per dot tone, never one node per dot. Graticule every 10° as hairlines with degree labels on the
  neatline (mono 11 `fg-3`); a scale bar ("1,000 km at 50° N"); "Mercator" in the caption.
- Providers: square ink symbol for data centers, ink ring on paper for GPU or Mac at home; a magenta ping
  ring when delivering now; a caution ring when at risk (deranked, suspended, under-collateralised); an
  approximate position (hub centre) draws a dashed ring and its label ends with "approx.". Every symbol and
  its rings sit on a paper knockout (an 11.5 px disc drawn before the flows), so no mark sits on the land
  dots (a caution ring there would be 2.37:1).
- Labels: name (Funnel Sans 600 13) over a sub-line (mono 11 `fg-3`: "H100 · G2 · Frankfurt") on a **plate**
  (paper fill, 4 × 2 px padding, `rounded-xs`, no transparency); placed by `placeLabels` (lib/geo.ts): no
  label touches another label, a symbol, a flow, the board or the headline column; if no slot is free within
  28 px, a leader line runs to a free slot; if none exists, the label drops its sub-line, then moves into the
  numbered list (phone treatment).
- Flows: one per provider whose key is on the board, a curve from the symbol to the board port of that key,
  over a 4 px paper casing that knocks the land dots out (no glow, no halo). A **live** flow (§2.2.1: the
  provider printed in the current period or is delivering now) is 1.35 px `magenta-bright` dashed `1 5`,
  `motion-safe:animate-flow`, with two SMIL particles only when motion is allowed; every other flow is
  `fg-3`, dashed `2 4`, still. Nothing is live on the snapshot or with a stale head (`MapProvider.live` and
  `HeroMap.recorded`, props the visuals team adds, §10.5). Flows are routed around label plates, and **never enter the headline
  column's box**: they run below it and turn up to the port.
- Map text is never scaled: compute the projection for the rendered width (ResizeObserver) instead of
  scaling a fixed viewBox, so 11 px stays 11 px. Degree labels sit on paper plates drawn over the land.
- Layouts: desktop only from 1280 px and only when the board fits beside the lede and between the hubs
  (about 1,280 px with the real headline); below that the tablet composition (headline, map, board). Phone:
  **two inset maps**, US East and EU West (and Türkiye when it has providers), each about 350 × 200 with its
  own numbered markers on plates, then the numbered list (one crop of both hubs put five US East providers in
  28 × 13 px).
- Accessibility: the SVG is `role="img"` with a one-sentence summary ("Map of the providers: 5 in US East, 6
  in EU West; their prints flow into the Compute Price Index"); the provider list is also a real list (§4.1).

**CandleChart** — offer a range only when it adds candles (the seeded chain prints in about nine hours, so
3D and 1W often add one candle: hide them then); the crosshair and dated readout come after a static 24H
chart works (§10.5). `{ candles: { t: number; o: number; h: number; l: number; c: number; v?: number }[];
unit: string; reference?: { value: number; label: string }; ranges?: string[]; range?: string; onRange?;
height?: number; now?: number; timeText: (t) => string; valueText: (v) => string; emptyText?: string }`. Drawn
in a night panel. Up candles hollow (1.5 px `up` stroke), down candles filled `down` (both ≥ 6:1 on night-2);
wick 1 px; body ≥ 1 px tall; width 60% of the slot. Volume bars in the bottom 20% in `night-line-3`. The
reference (the key's official index value) is a dashed `fg-2` line with a plate at the right edge ("index
$4.820"); the last price sits on a plate on the price axis. Default readout above the plot shows the latest
candle; hover or arrow keys (the chart is focusable) move a crosshair and the readout shows that candle with
its date ("4 Dec 08:00 UTC · O 4.780 H 4.790 L 4.780 C 4.780 · 17 lots"). Ticks: time every 6 or 24 h, at
least 64 px apart; price 4–5 ticks on the right; a tick label under a plate is hidden. Empty: a centred plate
"No prints in this range".

**DepthChart** — `{ bids: { price: number; lots: number }[]; asks: …; unit: string; mid?: number | null;
height?: number; priceText: (v) => string }`. Stepped cumulative areas: bids `up` stroke over `up-wash`, asks
`down` over `down-wash`; the mid price is a dashed `fg-3` line labelled in the axis band ("mid $4.818"), and the
spread is a dimension line between best bid and best ask ("spread $0.015"). No floating MID tag. One side empty:
draw the other and say "No resting asks" in the empty half.

**HourBars** — `{ bars: { t: number; value: number }[]; now: number; valueText; unit: string; height?: number }`.
One bar per hour of chain time (`rounded-xs` top), `grade-2` fill; the hour in progress has a `live-mark`
1.5 px outline over `live-wash`; the highest bar carries a value plate; x labels every 6 h (mono 11) with the
day at midnight. Caption required (what one bar is).

**StepLine** — `{ points: { t: number; value: number | null; carried?: boolean }[]; unit; valueText; timeText;
height? }`: an index history as a step line (carried steps dashed, gaps open, the latest point marked), for
the key page and the board's wide variant.

**SettlementFlow** — the settlement of one finished series as a flow (desktop ≥ 1024) or as bars (below):

```ts
SettlementFlow({ title: string; buyers: { id: string; name: string; notional: number; lots: number }[];
  sellers: { id: string; name: string; notional: number; deliveredBps: number; payout: number; sellerFee: number;
    refund: number; imbalance: number; slashed: number; cover: number }[];
  links: { buyer: string; seller: string; notional: number }[]; moneyText: (v: number) => string })
```

Columns "Paid into escrow" (buyers), "Delivered, as metered" (sellers), "Where the money went" (paid to
sellers after the fee; back to buyers). Paid and delivered ribbons are light fills (`inset`, `line-2`)
outlined 1 px in `edge` (3.5:1), the undelivered part a `caution-mark` hatch over `caution-wash`, the
imbalance from collateral solid `caution-mark`, Assurance Fund cover dashed `caution`; seller labels say
"82.00% delivered · 18% short" in `caution`. Totals in `text-fig-l` ink. No magenta. `role="img"` with the
full sentence of the flow (who paid what, who delivered what, what went back). The page builds the props
from **all** of the series' trades (`useSeriesDetail` holds only the newest 50).

**KeyDecoder** — `{ ticker: string; as?: 'h1' | 'p' | 'span'; size?: 'xl' | 'md'; annotate?: boolean;
aside?: ReactNode; rows?: 1 | 2 }`, and `KeyText({ text })` for keys inside tables and prose (wraps only at
dots, no annotations; `<wbr>` elements only, never U+200B or a soft hyphen, so the ticker stays one string for
`hasText` and copy). `xl` sets `text-key-xl`, `md` `text-key-md`. `rows={1}` (added for the series header)
keeps one annotation row: meanings that do not fit are dropped in the order product (DGT), window letter,
data class, and stay in the hidden sentence. A
series ticker or key (parsed with `parseTicker` / `parseKeyLabel` from the SDK) set in mono, each segment
annotated like a dimension on a drawing: a bracket under it and its meaning ("Graded throughput", "G1
Frontier", "US East hub", "Zero data retention", "One-hour window", "5 Dec, 11:00–12:00 UTC") on two
alternating rows, measured so that no two meanings overlap (else they fall back to the list). The text of the
element is the plain ticker (so an h1's name is the ticker); the annotations are aria-hidden and a visually
hidden sentence gives the decoded terms. Wraps only at dots (§6.5). Below 640: no brackets; the ticker wraps
at dots and a two-column list of segment → meaning follows.

**TimeRail** — `{ stations: { key: string; label: string; at: number; until?: number; detail?: ReactNode }[];
now: number; timeText: (t) => string; variant?: 'full' | 'compact' | 'vertical'; label: string }`. A route:
4 px line (3 px `compact`), the past part solid `fg`, the future part 2 px `edge` dashed `5 4` (3.5:1, and
told apart from the past without colour); stations as 14 px rings, future rings in `edge` (passed: filled);
`compact` is at most 56 px tall (the series header's budget); phase
labels above (type-label), times below (mono 11); gaps longer than 6 h drawn as a break (two slanted ticks).
"Now" is a 1.5 px `live-mark` line with a dot and a plate "Now · 10:04 UTC" in `live`; the plate flips side
near the ends and drops below the line rather than touch a phase label. `compact` is one line (the series
header); `vertical` is the phone layout (stations stacked, now as a row between them). Semantics: an ordered
list labelled `label`, the current station `aria-current="step"`, the SVG aria-hidden. Time is chain time.

**LotTicket** — the pieces of a lot-based ticket, composed by the trading team's `Ticket.tsx`:
`LotStepper({ id, label = 'Lots', value, onChange, min, max?, error?, hint?, unitText })` (label in
`FIELD_LABEL`) — a text input with
`inputMode="numeric"` and the exact label "Lots", a − and a + button ("One lot fewer", "One lot more", 44 px)
and "Max"; `TicketSummary({ rows: { label, value, note?, strong? }[] })` — a definition list, figures
right-aligned, the total row `text-fig-l` above a hairline; `TicketNote` — caption lines (balance after,
allowance, collateral).

**Book parts** — `DepthBar({ side: 'bid' | 'ask'; share: number })` (a bar behind a row, `up-wash` or
`down-wash`, from the price side, width = share of the deepest level) and `SidePrice({ side; children })` (the
price in `up` or `down` with a visually hidden "bid" or "ask"). The trading team builds the order book rows
with them.

**LabelPlate**, **Figure** — `LabelPlate` draws text on a solid backing inside SVG (pad 4 × 2, `rounded-xs`,
paper or `surface` fill), sized by `textWidth` (below).

**Text measurement** (`components/atlas/text.ts`, `useMeasure.ts`) — plates, collision boxes, tick thinning
and the KeyDecoder's rows need widths before drawing. `textWidth` measures with a canvas in the real face; a
width measured before the face has loaded (`document.fonts.check` false) is never cached and never smaller
than the per-face estimate, which errs wide. `useFontsReady()` changes when the fonts are ready and again on
every `loadingdone` (a latin-ext cut can arrive late): every text layout lists it as a dependency. Unit
tests use the estimate. `Figure({ label, title, caption,
provenance, children })`: the frame of every chart — label (type-label), title (`text-h3`), the chart, a
caption that says what the chart shows (required) and the provenance line.

**RollingFigure** — `{ value: string; className? }`: renders the value; when it changes after mount, the
changed characters roll in (`animate-tick`, 320 ms); nothing rolls on first render or under reduced motion.

### 3.4 Patterns

- **Sheet**: `<section aria-labelledby>` + SheetHeader + content. One per top-level section.
- **Night panel**: `NIGHT_PANEL` with 20–24 px padding; its own header row (type-label + caption + optional
  controls on the right); content uses roles.
- **Provenance line**: `provenanceText(...)` from `lib/format.ts` in caption `fg-3`; on the Overview map and in
  figure frames it sits in corner brackets (four 8 px L-shaped hairlines), like a map's edition line.
- **Legend**: symbol + word, `text-caption fg-2`, inline under the thing it explains.
- **Disclosure**: `<details>` with a `summary` in `text-ui fg` and a chevron (SVG); content `fg-2`.
- **Forms**: a `PANEL` with 24 px padding, fields in a 2-column grid from 768, the primary action at the
  bottom left, the reason or the step count next to it.

### 3.5 Do and don't

| Do | Don't |
|---|---|
| Use roles (`text-fg-2`, `border-edge`) so a part works on day and night | Hard-code `#5A6A71` or `text-ink-3` inside something that can sit in a night panel |
| One magenta button per view, the main action | Magenta for links, tabs, the selected row, a shortfall or a heading |
| A StatusDot with a word for every status | A coloured pill, or a dot with no word |
| A Delta (triangle + sign + words) for every change | Green or red text alone |
| Caution for shortfall and at risk | Red for a shortfall (red is down and failure) |
| SheetHeader for each top-level section, Figure with a caption for each chart | A row of equal white cards with a chart in each |
| Em dash with a reason for a missing value | `$0.000`, `NaN`, an empty cell |
| Plates under every label on the map and on charts | Text straight on dots, lines or flows |
| Keep labels, button words and table names of §4.11 | Rename "Lots", "Buy", "Trade ticket" or the Fast-forward group |
| Chain time from `lib/clock.ts` | `new Date()` for anything shown |
| `SEGMENT_ITEM` with `aria-pressed` / `aria-selected`; `FIELD_LABEL` on form labels | A selected segment shown by a fill alone or in magenta; mono caps labels on fields |
| `MINUS`, `NBSP` and escapes in source | Pasting U+2212 or an invisible no-break space |
| One element tree restyled by CSS for every width | A hidden desktop table plus a phone list of the same rows |

---

## 4 · Pages

Every page: `Page` + `PageHeader` (h1, one per page) + sheets. Data comes from the hooks named below; no page
fetches on its own. Every page keeps every form, transaction, table, disclosure and hint it has today; the
lists of names to keep are in §4.11.

### 4.1 Overview `/` (overview group)

Three parts after the hero, not the template's five: the market now, one real series from listing to
settlement, and where to start. No sheet repeats a pattern of the other options (no proof row, no
five-equal-steps band, no roles grid of cards).

*Hero (no sheet label).* Data: `useProviders` (with `hardware` from the metadata, §10.1), `useIndexTiles`,
`useHead`, `useGatewayProviders` (which nodes are connected), the current period's prints (which providers
are live, §2.2.1).

- Text column: kicker (type-label "Exchange of AI · a market for AI compute on Avalanche"), the headline in
  `text-hero` (two lines at 1440: "Compute from anywhere. Priced in one place."), the lede (three lines; it
  names the three hubs, US East, EU West and Türkiye, so "anywhere" does not overclaim), the ways in as a pair
  of tiles (group "Ways in"; revision): "Buy compute" (primary, `/markets`, the lowest official value under
  it, "from $0.615 /M dTok") and "Sell capacity" (outlined, `/provide`: data centers sell too, "GPU or data
  center" under it), each with an arrow, then "Read the
  index" (LinkArrow, `/index`) — the network note (the current sentence: local devnet / Demo snapshot / test
  network) and, right after it, the Glossary (dgt, dtok, lot, imbalance) as one closed `<details>` line
  "Terms on this page" whose content stays in the DOM (the hint test reads "DGT" right after the note).
- Desktop (from 1280, when the board fits): the map full-bleed behind the first screen (about 760 px tall at
  1440), the text column over its north-west part where the land dots are masked away. The IndexBoard
  (`hero` variant) is a map inset in the Atlantic, its edges on the graticule (§2.7); flows end at its ports
  (US East from the left, EU West and Türkiye from the right) and never cross the text column (§3.3).
  Bottom left: the provenance in corner brackets ("Chain 31337 · block 969 · 5 Dec 2026 10:04 UTC ·
  providers at the cities in their metadata; approx. where only the hub is known · Mercator"; on the Demo
  snapshot it starts with the Avalanche network and the recorded block, so a judge sees both in the first
  screen); bottom: the legend drawn with `Symbol` SVGs (data center, GPU or Mac at home, approximate, a live
  flow, a flow of an earlier period) and the scale bar.
- Tablet and laptop below 1280: the headline block on paper first; the map below it, full width, 440 px
  (480 from 1024), with labels and flows ending at its bottom edge; the board below the map.
- Phone (below 768): headline (44 px), lede, the two tiles side by side, the network note and the glossary
  line; then **two inset maps**, US East and EU West (Türkiye when it has providers), each with its own
  numbered markers on plates, no name labels, no flows; under them the numbered list (symbol, name, city,
  grade, StatusDot "delivering now" / "idle" / "at risk"); then the board (`compact`).
- States: loading — the map draws at once (static land), the provider layer and the board rows show em dashes
  and "Reading chain {id}…"; error — ErrorState in the board's place; not deployed — ProtocolGate's notice in
  place of the board and the providers (the land stays); snapshot — frozen chain time, nothing animates.
- The headline reveal runs once per load and only with motion allowed. No count-up.

*Sheet 1 · Market.* Data: `useMarket`, `useFund`, `useProviders`, `useTokenSymbol`, plus the overview loaders
(`lib/overview.ts`): prints by hour of chain time and the busiest book.
- StatStrip with a lead: Notional traded (lead, n trades), Open interest (lots, escrow), Series listed
  (open), Providers (qualified of all; data center · local), Assurance Fund.
- ActivityNote right under the strip (a test checks it comes after the fund figure).
- Two figures side by side (stacked below 1024), each with a caption: **Prints by hour** (HourBars: notional
  per hour of chain time over the last 24 h, the hour in progress outlined) and **Busiest book now**
  (DepthChart of the open series with the most resting lots, a link "Open series #n" with LinkArrow). Figure
  frames: no card, the frame's corner brackets only.

*Sheet 2 · One series, start to finish.* The story of **one real finalized series**, told at its real block
times: the latest finalized series with a shortfall, else the latest finalized one (the dek says which rule
picked it: "The latest series that settled short"). Data: `useMarket` to pick it; its trades, sellers,
reports and settlement from a new loader in `lib/overview.ts` that reads **all** of its trades (not the 50
newest of `useSeriesDetail`).
- Title: the data headline, for example "Series #18: 82% delivered, $45.10 back to buyers". Never a slogan,
  never "One lot, from listing to settlement.".
- A TimeRail (`full`; `vertical` on phones) at the series' real times, each station carrying its real event:
  Listed (block time, by the keeper); Sold ("6 lots to Atlas Robotics at $0.621", one line per buyer, at most
  three, then "and n more"); Delivered ("14.4M dTok metered, 82.00% of what was sold"); Reported (the
  attestors' report); Settled. Each event links to its transaction on the explorer (`explorerUrl(chainId,
  'tx', hash)` from the SDK: Snowtrace on Fuji; no link on the local devnet).
- The SettlementFlow is the last station's figure: who paid what, who delivered what, where the money went.
- Nothing settled yet: an Empty well "Nothing has settled yet" saying the keeper settles series after their
  report window, in place of the sheet's body.

*Sheet 3 · Start here.* The role table (DataTable "Where to start": role with its map Symbol, what you do,
page link with LinkArrow, Act as / View as button on demo chains) beside a night code card "Call it like
OpenAI" (`quickstart()` from `lib/use.ts` with the configured gateway; a placeholder
`https://<your-gateway>/v1` where the build has none: never 127.0.0.1 off the local devnet). This sheet is a
table and a code card, not a grid of role cards.

### 4.2 Markets `/markets` (trading group)

PageHeader: kicker "Markets", h1 "Series", lede, Glossary (dgt, lot, price, primary). Data: `useMarket`,
`useTokenSymbol`.

- Filter bar (sticky at `top-(--a-header)` from 1024, a paper band with a hairline under it): Key (native
  select labelled "Key"), Window (`SEGMENT` toggle group named "Window": All H D W M Q), Which series
  (`SEGMENT` toggle group: Open / All). `filterRows` semantics unchanged.
- ActivityNote, then the series as a **timetable**: rows grouped by delivery start under group rows ("Delivering
  now" with a live dot; "Starts 11:00 UTC · in 55 min"; "Settling"; "Finalized"); columns: series (its plain name as the link, SeriesLabel; the code in the tooltip; was a mono ticker link,
  `KeyText`), window, start, end, best bid (`up`), best ask (`down`), last print (ink, Delta against the
  previous print when known), volume (lots · $), state (StatusDot). Dense: 40 px rows.
- No horizontal overflow at any reference width: today's table is 27 px too wide at 1024. Drop the end
  column below 1280 (the window and start say it), let the ticker wrap at its dots, and keep `min-w-0` on the
  grid children.
- Phone: `stack2` blocks — the series' plain name with its state dot, then start, bid, ask, last, volume in two
  columns.
- States: DataTable's reading row; ErrorState "Could not read the series" + Retry; Empty "No series listed"
  (who lists them) or "No series match" with "show all N"; ProtocolGate.

**Markets layout (revision).** The page is laid out like a trading app's market list:
1. The PageHeader, its h1 still "Series".
2. One **Highlights** panel (region "Highlights", three parts split by hairlines inside a single panel, not
   a grid of cards): Most traded (open series by notional traded), Biggest moves (change of the last print
   against the one before), Starting next.
3. A compact h2 with the open count.
4. The filter bar: the Key select in words, the window buttons in words.
5. The timetable. Its columns: Series (logo, name, the grade and window under it), Last price with its
   change, Best bid, Best ask, Volume, State and a Trade or View button per row. Start and end are left out
   because the name's sub line and the group rows say them. On phones each row is a block: the series full
   width, then the figures two by two, then Trade.

**What a series delivers.** Every series shows its performance where people choose it (rules in
`lib/performance.ts`, parts in `components/markets/Performance.tsx`):
- **Markets** has a Performance column (from 1024 px) with two meters. Speed is the grade's floor ("min 60
  tok/s"), or, while the series delivers and the gateway answers, the median of its sellers' last probes
  ("84 tok/s measured", live colour); it is on a log scale from 20 to 500 tok/s. Quality is the grade's
  capability floor ("quality 42+"), against 60. The tooltip gives the full guarantee.
- **The series page** has the panel "What you get" under the terminal. It lists the grade's guarantees:
  speed, first token, quality, tool calls, context and availability, from @tne/sdk GRADE_SPECS, the
  rulebook sellers are qualified and settled against. The gateway's measurement sits beside speed and
  availability while the series delivers, labelled "measured now".

A floor is a guarantee, and a shortfall is paid back with an imbalance payment. A measurement is the latest
probes, never a promise.

**Series logos** (`components/atlas/SeriesMark.tsx`). Like a pair's coin mark, a series' logo is a disc in
its grade's ink (`grade-1` darkest to `grade-4`) with the grade's sky glyph in white: Nova a four-point star,
Pulsar a core with rings, Comet a head with its tail, Spark a burst. A small tab carries the window's letter.
The logo is decorative (aria-hidden), because the name beside it says the same. `SeriesLabel mark` sets it
before the name in Markets, Use, Wallet, and next to the series page's h1.

### 4.3 Series `/series/:id` (trading group)

Data: `useSeriesDetail`, `useNames`, `useTokenSymbol`, `useChainNow`, `useGatewayDelivery` and
`useGatewayStatus` (settlement), the key's prints for candles (`lib/candles.ts`, new).

**The gate.** At 1440 × 900 the bottom of the ticket's Buy button is at most 860 px from the top of the
viewport, 900 px with the Demo snapshot banner (§10.4 measures it by script). Today's app, with a one-line h1,
puts it at 949 px; the first blueprint put it near 1,050. So the ticket no longer waits for the header.

- *Layout from 1280*: two columns, 8 / 4. The **ticket column starts at the top of the page content**, level
  with the breadcrumb, and is sticky at `top-[calc(var(--a-header)+16px)]`; the header, the strip, the chart,
  the book and depth, trades and settlement fill the left 8 columns. 1024 to 1279: the same at 7 / 5. 768 to
  1023: one column, the ticket right after the h1 line. Phone: h1 line, ticket, StatStrip, the decoded key as
  a list, the TimeRail `vertical`, book, depth, chart, trades, settlement.
- *DOM order* (one DOM per content; the layouts move it with CSS grid only): breadcrumb and h1 line, ticket,
  the decoded key and rail, StatStrip, ActivityNote, price chart, order book, depth, trades, settlement, what
  settlement would pay. On phones CSS `order` may put the chart after the depth chart.
- *Header: at most two lines plus one annotation row.* Breadcrumb "Markets / Series #34" (nav "Breadcrumb");
  the h1 line: the series' name as the h1 ("Nova Flare · US East", §6.10), then the window, data terms and
  what the grade is for, and a closed "Contract code" disclosure holding the KeyDecoder; beside the h1, where it fits
  (else right under it), the phase StatusDot and the countdown in chain time ("primary closes in 55 min");
  one annotation row under the ticker (`rows={1}`; the other meanings in the hidden sentence); the TimeRail
  `compact` (at most 56 px): Trading until start · Delivery start–end · Reports by end + grace · Settlement,
  now marked; the terms in one caption line (lot = dTPM = dTok, tick, min order).
- *StatStrip* (one row, `text-fig-m`, no `xl` lead): Last print (lead, Delta), Best bid, Best ask, Spread,
  Volume, Open interest. Then the series' **ActivityNote** (the disclosure test reads "Demo activity" before
  "Order book" before "Recent trades").
- *Price chart* (night panel, Figure with a caption): CandleChart of the key's hourly prints, the official
  index value as the reference line; ranges 24H / 3D / 1W shown only when they add candles (§3.3).
- *Order book* (night panel titled "Order book") beside the DepthChart: asks above the spread line (best
  nearest), bids below; tables keep the names "Asks" and "Bids" and the visually hidden "Action" head; per
  row: id, SidePrice, lots ("2 of 6" in caution when the maker's collateral covers less, "not fillable" with
  its reason), source word, maker (name, "you" mark), action (Buy / Sell secondary sm whose aria-label names
  the order, "Buy into ask #41 at $2.455", or Cancel `danger` for own orders); DepthBar behind each row (fg-3
  text is AA on every wash); the spread line ("spread $0.015 · 12 lots offered · 4 lots bid · $/M dTok"). A
  sparse book stays compact: no tall empty panel.
- *Ticket* (`PANEL`, region "Trade ticket"), in this order: the tabs Buy / Sell / Place ask / Place bid
  (`SEGMENT` with `role="tab"` items in a tablist "Ticket"); the order select (native, labelled exactly "Ask"
  or "Bid", option values the order ids); for Place ask / Place bid the Source radios (legend "Source") and
  Price (AmountInput "Price"); **LotStepper** "Lots" with "of 6" and Max, the dTok equivalent under it ("=
  600,000 dTok for 11:00–12:00 UTC"); **Total (max cost)** (or the tab's own total: Locked total, You
  receive); the **TxButton** (primary for Buy, ink for Sell, secondary for Place ask / Place bid; labels
  exactly as today). After the button: the rest of TicketSummary (Notional, Fillable now, Buyer fee 6.00%,
  seller fee, exposure and collateral rows), the "Primary prices: at least $…" caption and TicketNote
  (balance, balance after, units held). Wallet states as today (connect, act as Indie developer or Brightwater
  DC, View as on the snapshot, wallet on another chain), in place of the button.
- *Allowance*: shown only when it decides the next step ("Approve $3.07 first"). An unlimited allowance is
  never a neutral fact: it reads in caution, "unlimited approval to CapacityExchange · you can revoke it in
  your wallet".
- *Recent trades* (DataTable "Recent trades"), *Settlement* (StatStrip of the book's settlement figures,
  sellers table "Sellers" with Settle actions, the provisional gateway measurement, the holder line with
  "Redeem N lots"), and **What settlement would pay** (new, `lib/scenarios.ts`): payout to sellers and back to
  holders at 100%, 80% and 0% delivery from the contract's imbalance rule, as split bars (ink delivered,
  caution short, hatched) with the formula in a caption.
- States: no such series (Empty), not found on this chain (Empty), error (ErrorState + Retry), loading (h1
  "Series #34" + "Reading chain {id}…"), paused (banner, role status, "Paused"), snapshot (read-only reasons).

**Trade screen layout (revision, modelled on a trading terminal, kept quiet).** The page now reads top
to bottom:
1. **Top bar** (`SeriesBar`): the series' name as the h1 (§6.10) with grade, window and data terms under
   it, and the "Contract code" disclosure. Then the last print large, in the up or down colour of its
   change. Then compact figures in the group "Series figures": best bid, best ask, spread, volume, open
   interest, and the state with its countdown.
2. The ActivityNote.
3. **The terminal**:
   - from 1280 px three columns: the price chart, the order book in its compact form (price, lots and
     Buy/Sell; the order id, source and maker in the row's tooltip; the table names "Asks" and "Bids" and
     the action names stay), and the Trade ticket, sticky;
   - from 1024 px the chart and the book stacked beside the ticket;
   - on phones one column, the ticket first.
4. Then "Recent trades", "Timeline and depth" (the TimeRail and the depth chart), Settlement (region
   "Settlement", always visible) and the outcomes.

The rules above for the ticket, the book's names and the gate still hold.

### 4.4 Index `/index` and `/index/:label` (index-network group)

Index — PageHeader "Compute Price Index" (lede = `LEDE`, glossary print, vwap, sample, carried). Data:
`useIndexKeys`.
- Sheet 1 · Keys: IndexBoard `wide` (or KeysTable restyled to it; keep the table name "Index keys"): official
  value, its period and age, n, pairs, volume, the latest period's flags as StatusDots, StepLine sparkline; each
  row links to its key page. From 1024 px the sheet sits 32 px under the page header (not the 96 px between
  sheets), so the first key rows reach the first screen.
- Sheet 2 · Current period: ProvisionalTable ("Current period, provisional").
- Sheet 3 · Methodology: the thresholds as a ruled list with their numbers; the flag legend as StatusDots.
- Sheet 4 · Feeds: FeedsTable ("Feeds") and the Solidity reader (CodeBlock).

Key page — breadcrumb "Index / DGT.G2.EUW.D2"; h1 KeyDecoder of the key (`md`); StatStrip: Official value
(lead), Latest period (with its flags), This period so far. Sheet History: StepLine (carried dashed, gaps open)
and the "Published points" table (scroll on phones; runs of empty periods folded). Sheet Current period ·
provisional (kv). Sheet Excluded prints ("Excluded prints"). Sheet Feed (address with CopyButton and explorer
link, description, decimals, latestRoundData or "reverts NoData()", the reader). States as today (No such
key, error, loading, no feed, no official value yet in words).

**Quick trade on a key page.** A DGT key's page has a "Quick trade" panel beside its header, sticky from
1024 px.
- A Buy | Sell toggle (group "Side") and the series to trade: the key's open series, the soonest one with an
  order on that side first.
- The best ask or bid with its lots, "Lots to trade" with Max, what you pay or receive, the fee, and your
  balance or the lots you hold.
- The action "Buy now" or "Sell now" (or "Approve and …"), with the same rules as the series ticket
  (`planBuy` / `planSell`).
- **Advanced**, which opens that series' full trade screen on the same side (`/series/:id?side=buy|sell`).

**Index as a market list (revision).** The page opens with the panel "Index prices" (`IndexMarket`):
- one row per key, with its logo and its name in the words of its series (§6.10, `@tne/sdk` keyLabelName);
- the index price (the official value) with its change, the last print, a trend line of the recent periods,
  the volume behind the value, the state, and the open series of the key;
- a **Trade** button that opens Markets filtered to the key (`/markets?key=DGT.G1.USE.D2`); slice keys open
  the Desk.

The detailed night board ("Index keys": n, pairs, flags) follows as sheet 1.

Key names are now one system with series names. `DGT.G1.USE.D2` reads "Nova · US East" with "G1 Frontier ·
Zero retention" under it, the key of every "Nova …" series in US East. This holds wherever a key appears:
- the Index board, the Overview board and the key page, which has the name as h1 with the code in an "Index
  key" disclosure;
- KeyLink, with the code in its tooltip.

The feed and contract tables keep the code (`KeyLink code`): they are for integrators. A board row's link is
named by the key's name ("Nova · US East, $4.805 /M dTok, …").

### 4.5 Network `/network` (index-network group)

PageHeader "Chain and contracts"; the lede follows the deployment mode (no L1 claim on a single chain). Data:
`useProtocol`, `useNetworkLive`, `CHAINS`, `rpcUrlOf`, `MODE_TEXT`, `contractRows`, `feedRows`, `L1_FACTS`,
`PRECOMPILES`, `useKeeperTime`, `useKeeperStatus`. Works without a market deployment.
- Sheet 1 · Chain: two key-value columns (network, chain id, RPC, explorer, block, chain time; deployment mode,
  deployed, deployer, index period, add to wallet) and a **deployment diagram** drawn from the record: one
  chain box for `single`; L1 box and C-Chain box joined by an ICM line for `l1` (exchange, escrow and
  settlement on the L1; USDC and the feeds on C-Chain, as SPEC states), two local chains for
  `multichain-local`.
- Sheet 2 · Contracts ("Contracts": name, role, address with copy and explorer, code StatusDot).
- Sheet 3 · Index feeds ("Index feeds"). Sheet 4 · T&E Compute L1 (L1Panel: precompiles "Precompiles", add
  network). Sheet 5 · ICM (IcmPanel; "Single chain: no ICM" stays). Sheet 6 · Local devnet (DevnetPanel with
  its own group, "Chain time controls", so the chain strip's /Fast-forward/ group stays the only one on the
  page), local chains only.
- Phone: key-value lists stack (label over value); addresses wrap anywhere, each with its copy button.

### 4.6 Provide `/provide` (provide-use group)

PageHeader "Sell graded throughput" (lede and glossary as today). Data: `useProviderConsole`,
`useTokenSymbol`, the gateway hooks (`useGatewayProviders`, `measurementOf`).
- Sheet 1 · Registry — left: the record (status StatusDot and what it means, grade, class, track, what it may
  sell, history) or the RegisterForm (`PANEL`, region "Register as a provider"); right (from 1024): **your
  node on the map**, a Locator of where the Hardware field (or the record's metadata) places the node, updated
  as the form is filled in ("Lisbon · EU West hub", "approx." when only the hub is known).
- Sheet 2 · Collateral (StatStrip: deposited, required, open notional, default exposure, free; the rule in a
  caption; Deposit and Withdraw forms; the "to fill your asks" status line in caution when short).
- Sheet 3 · Your asks ("Your asks"), Sheet 4 · Positions ("Your positions": outcome per series, delivered %
  in caution when short, Settle).
- Sheet 5 · Node (`SEGMENT` toggle group "Backend", the three CodeBlocks), Sheet 6 · Gateway measurement
  ("Your connected nodes", "Your seats in delivery") when an account is connected.
- Forms: labels in `FIELD_LABEL` with their exact words ("Delivery hub", "Data class applied for", "Name
  buyers see", "Entity (operator or company)", "Model id", "Weights digest (sha256, optional)", "Backend",
  "Hardware (optional)", "Deposit · tUSDC", "Withdraw · tUSDC"); one magenta button per view: Register, or
  Deposit once registered.
- Phone: the locator moves under the record or form (full width, 200 px tall); forms one column with full-width
  buttons; StatStrip lead (Free) then two per row; asks and positions as `stack2` blocks with their actions;
  code blocks scroll inside their box.
- States: not connected (ConnectPrompt: Lisbon Homelab, Brightwater DC), reading, error, not registered (form),
  registered, snapshot (View as), wallet on another chain.

**Provide as a seller desk (revision).** For a registered provider the page opens like a trading app's
account screen:
1. **"Seller summary" panel.** On the left the name and registry status, its kind, hub and hardware, and
   "May sell" in the series' own words: the logos and "Pulsar · Comet · Spark series in EU West, data terms
   up to …". In the middle free collateral as the lead figure, with deposited, backs open sales, open notional
   and paid to you. On the right the group "Seller actions": Deposit collateral (the page's magenta), Withdraw
   collateral and Place an ask, which goes to Markets. These buttons are named apart from the form's
   "Deposit" so the e2e selectors stay unique.
2. **"Your trading" panel.** Tabs Open orders | Positions over the "Your asks" and "Your positions" tables;
   both stay in the DOM.
3. Then Collateral, Registry (the record and the map), Node and Gateway measurement, each under a compact h2.
   The region names the video uses stay: Registry, Collateral, Gateway measurement.

Before registration the Registry form comes first, as before.

### 4.7 Use `/use` (provide-use group)

PageHeader "Your capacity". Data: `useHoldings`, `useNames`, `useTokenSymbol`, `useHeldKey`, `keyBinding`,
`checkApiKey`, `useGatewayUsage`, `useGatewayModels`, `quickstart`.
- Sheet 1 · Holdings ("Holdings" table in the order the holder needs it; the fold row with "Show them";
  "Redeem" per row; "nothing to redeem").
- Sheet 2 · API key (left, `PANEL`: lifetimes as a `SEGMENT` toggle group "Key lifetime", "Sign an API key"
  (the primary button of the page), the key shown once as one text node `tne_…`, "Copy key", "Revoke keys",
  "Or use a key you saved") beside Quickstart (right, night code card; `TAB_LIST` "Language": curl, OpenAI SDK
  · JS, OpenAI SDK · Python; the configured gateway URL or the placeholder, never 127.0.0.1 on Fuji or the
  snapshot).
- Sheet 3 · Try it (night console: Model, Series, Prompt, Send; the streamed answer; "served by …", "metered
  … dTok" line). Sheet 4 · Usage ("Entitlements", "Usage per series", "Recent requests").
- Not connected: Holdings shows ConnectPrompt (Indie developer, Atlas Robotics) and Quickstart stays.
  ServiceNotice wherever the gateway is not part of the build or not running.
- Phone: holdings as blocks (ticker wrapping at dots, state dot, units, window, what the holder can do now, a
  full-width Redeem); the API key panel before Quickstart; the key wraps anywhere (`break-code`) with Copy key
  under it; the Try it console full width with the answer in a scrolling box; usage tables stack.

**Use as an account head (revision).** For a connected wallet the page opens with the panel "Capacity
summary":
- the throughput its units draw now as the lead figure, with the series in delivery and the API key's
  state ("active · expires in 29 d", "none signed in this tab");
- redeemable now, settling, upcoming (with the next start) and units held;
- a row of actions (group "Capacity actions"): **Redeem all** (ink; one redeem per finalized series with a
  payout, run in order), and API key, Try it and Buy more.

Holdings (inside a panel), API key, Try it and Usage follow under compact headings (`SectionHead`). Their
region names stay for the e2e journeys and the video. "Sign an API key" stays the page's one magenta.

### 4.8 Desk `/desk` and `/desk/:id` (desk-assurance group)

Desk — PageHeader "Commitment slices" (glossary slice, ptu, corridor, consent). Data: `useDesk`, `useNames`,
`useTokenSymbol`.
- Paused banner; ConnectPrompt (Corporate holder, Fjord Health, the consent desk) when not connected.
- Sheet 1 · Slices ("Slices"; segmented "Which slices": All / Open; "Show N older"; the hidden-intake note).
- Held for you (when claimable): "Payments held for you" with Claim.
- Sheet 2 · Open a slice (IntakePanel "Open a slice") beside Desk rules and KYB ("KYB").

Phone: slices as blocks (instrument, state dot, face, ask, hub); intake and KYB forms one column under the
list; the slice page puts Actions right after the StatStrip (what the account can do now comes first), then
lifecycle (vertical), corridor, consent.

States (Desk): not deployed ("No Commitment Desk here", with the networks that have one); not connected
(ConnectPrompt: Corporate holder, Fjord Health, the consent desk); reading ("Reading chain {id}…" in the
slices table); error (ErrorState "Could not read the desk" + Retry); no slices (Empty: who opens one and
how); snapshot (View as; every action read-only with the snapshot's reason); paused (the caution banner).
States (slice page): no such slice (Empty "No such slice" with a link back to the desk); loading (h1 "Slice
#3" + "Reading chain {id}…"); error with Retry; snapshot read-only.

Slice — breadcrumb "Desk / Slice #3"; h1 "Slice #3" with its state StatusDot; terms line; StatStrip: Face value,
Ask, Escrow, Bond, Slice index. Sheet Lifecycle: the main path as a route line (states as stations, entry times
and actors, exits below; "Lifecycle" and "Exits taken" lists); the authority-changed banner in caution; Sheet
Price corridor (CorridorBar: floor to ceiling band, the ask marker, outside the corridor in caution) beside
Consent (kv; "Simulated" StatusDot on the local devnet); Sheet Actions (SliceActions by role; every action
keeps its label: "Sign as the authority (simulated)", "Relay consent", "Relay execution", "Settle and print",
"Execution evidence (text)" …).

### 4.9 Assurance `/assurance` (desk-assurance group)

PageHeader "Delivery Assurance Fund" (glossary imbalance, levy, cover, exit). Data: `useVault`, `useNames`,
`useTokenSymbol`, `capText`.
- StatStrip: Fund assets (lead), Shares (share price note), Levies received, Cover paid, Cap per claim.
- Sheet 1 · Your share: YourShare (Deposit form "Deposit · tUSDC"; the exit region "Exit and withdraw":
  "Request an exit" / "Request a new exit", the exit lines "Exit requested: your window opens …", "Your exit
  window opens …", "Your exit window is open until …", Withdraw form and button) with a TimeRail of the exit
  (requested → window opens → window closes, now marked; caution while it is about to close).
- Sheet 2 · The cap (capText in mono, the explanation) beside Levies by source ("Levies by source").
- Sheet 3 · Cover log ("Cover log").
- Phone: StatStrip lead (Fund assets) then two per row; Your share first after the strip, its forms one column,
  the exit TimeRail vertical; levies and cover log stack.
- Words: none of the words §8 bans, anywhere on this page (a test checks it); the share price is a fact,
  never a promise; "Deposit · tUSDC" / "Withdraw · tUSDC" labels in `FIELD_LABEL`; Deposit is the page's primary.
- States: not deployed (ProtocolGate's notice); not connected (ConnectPrompt with the Assurance demo
  accounts; the fund's figures still show); reading ("Reading chain {id}…"); error (ErrorState + Retry);
  nothing deposited yet (Empty in Your share: what a deposit does and the exit rules); exit requested,
  window open, window about to close (caution), window passed; snapshot (View as, read-only).

### 4.10 Not found `*` (desk-assurance group)

PageHeader kicker "Off the map", h1 "No page at this address"; one sentence; links "Overview" and "Markets"
with Arrows (LinkArrow); a small DotMap crop with no providers as the illustration. `titleFor` keeps "Not
found · Exchange of AI".

### 4.11 Names to keep (the e2e journeys and the unit tests select by them)

| Selector | Name or label | Where |
|---|---|---|
| region | "Trade ticket" | Series ticket |
| tab | "Buy", "Place ask" (with "Sell", "Place bid") | Series ticket |
| button | "Redeem", /^Show them$/, /copied/i, /^(Approve and buy\|Buy)$/, /^(Approve and place ask\|Place ask)$/, /^Sign (an )?API key$/, /^Send$/, /Faucet/, /^Register$/, /^(Approve and deposit\|Deposit)$/, /^Request (a new )?exit$/, /^Withdraw$/, "Sign as the authority (simulated)", "Relay consent", "Relay execution", /^Settle and print$/ | Use, Series, header, Provide, Assurance, Slice |
| group | /Fast-forward/ with a button /1 h/ | the chain strip at 1440 |
| combobox | "Series" (exact) | Use, Try it |
| menuitem / menuitemradio | /Browser wallet/; "^{account name}" | the account menu |
| test id | `account-menu` | the account button (the only test id) |
| heading | level 1, on every page | PageHeader |
| row / link | a table row with the link named by the series' full plain name (`seriesName(...).full`) | Use, Holdings, Markets |
| label | "Lots", "Price", "Ask" (exact); /^Withdraw/, /^Deposit/, /^Entity/, /Execution evidence/, "Name buyers see", "Model id" | Ticket, Provide, Assurance, Slice |
| text | /served by/, /nothing to redeem/, /metered/, /^tne_…/ (the key as one text node), /^Your exit window opens /, /^Your exit window is open until /, /^Primary prices: at least \$/, /^Exit requested: your window opens /, /Printed/ | Use, Ticket, Assurance, Slice |
| caption | "Reading chain {id}…" | every loading state and the footer |
| text | "Loading the page…" with `aria-busy="true"` on its box | PageLoading (the recorder waits for both to go) |
| text | the account name as its own element, exact text, visible at every width (ellipsis and `title` allowed) | the account button (`actAs` waits for `getByTestId('account-menu').getByText(name, { exact: true })`, also at 390 px) |
| text | "View ·" / "Demo ·" prefix in its own `type-label` element, so `innerText` reads "VIEW ·" | the account button (the snapshot recorder waits for "VIEW ·") |
| select | "Ask", "Bid" (ticket), "Series", "Model" (Try it) stay native `<select>` elements whose option values are the order id or series id | `selectOption(String(id))` in the buyer journey |
| link | nav "Main" links named exactly by `NAV` ("Markets", "Index", …) | the demo-video director clicks them by exact name |
| tablist / region / group | "Assets"; "Estimated total value", "Assets", "Deposit", "Withdraw"; "Wallet actions" | Wallet |
| link | "Trade {full plain name}" to `/series/:id?side=sell` | Wallet, Assets |

**One DOM per content.** The e2e journeys take `.first()` of the series link by its plain name and `getByRole('row')` and
wait for it to be visible, so a responsive layout never renders a hidden duplicate (a desktop table plus a
phone list, one of them `display: none`): it is one element tree restyled by CSS (DataTable's `stack` and
`stack2`, grid placement, `order`). The same holds for the account name, the ticket and the order book.

Exports of page modules the tests import (keep them, with their behaviour): `OverviewPage`, `Tile`,
`shortDemoName`; `MarketsPage`, `filterRows`; `SeriesPage`, `parseSeriesId`, `countdownText`, `initialTicketMode`; `ProvidePage`,
`PROVIDE_DEMO_ACCOUNTS`, `nodeForm`; `UsePage`, `USE_DEMO_ACCOUNTS`; `WalletPage`, `WALLET_DEMO_ACCOUNTS`; `DeskPage`, `SlicePage`, `sliceCorridor`,
`DESK_DEMO_ACCOUNTS`; `IndexPage`, `IndexKeyPage`, `sparkPoints`, `safeDecode`; `AssurancePage`,
`ASSURANCE_DEMO_ACCOUNTS`; `NetworkPage`, `paramsText`; `NotFoundPage`.

### 4.12 Wallet `/wallet` (provide-use group)

Modelled on the assets screen of a crypto trading app, kept quiet: two panels and nothing else. PageHeader kicker
"Wallet", h1 "Your assets", a one-line lede (no glossary). Data: `useHoldings`, `useVault`,
`useProviderConsole`, `useMarket` (best bid and last print per series), `useNativeBalance` (not read on the
Demo snapshot), `useTokenSymbol`, `useChainNow`. Rules in `lib/wallet.ts`, parts in
`components/wallet/Assets.tsx` and `Transfer.tsx`. The market is non-custodial, so the page never speaks of a
balance held for the user: Deposit is the wallet's own address, Withdraw an ERC-20 transfer from it.
- **Total panel** (`PANEL`, region "Estimated total value"): the label, the total in `text-fig-xl` with the
  token, one caption line of its parts (Available, Capacity units, Assurance Fund, Collateral when non-zero)
  and the estimate's basis with the time of the read. On the right the group "Wallet actions": **Deposit**
  (the page's one magenta), Withdraw, Trade (to `/markets`). Deposit and Withdraw open their panel right under
  it (`aria-expanded`).
- Deposit panel (region "Deposit"): the address with "Copy address", the network, on test networks the Faucet
  and the Fuji AVAX faucet; links to Provide (collateral) and Assurance (fund shares).
- Withdraw panel (region "Withdraw"): "To address" (mono), "Amount · tUSDC" with Max, the reason by the
  button, TxButton "Withdraw" (ink). `checkSend` refuses a malformed, zero, own or protocol-contract address
  and an amount of zero, above the balance or with more than 6 decimals.
- **Assets panel** (`PANEL`, region "Assets"): h2 "Assets" and a link to Markets; a `TAB_LIST` "Assets" with
  All, Tokens, Capacity units (each with its count; arrow keys move between them); one DataTable: Asset (name
  and a sub line), Amount, Value · tUSDC (with its basis: "at best bid", "at last print", "redemption payout",
  "at the share price"; the em dash with its reason otherwise), Status, and a text action (Withdraw, Faucet,
  Manage or Deposit, **Trade** to `/series/:id?side=sell`, Redeem). Token rows: tUSDC, gas, fund shares,
  collateral (registered providers or a non-zero deposit). Unit rows: the series' plain name (SeriesLabel), "Delivering · series
  #12", the units, and as status the time left ("ends in 42 min", a 2 px live bar only while delivering, the
  dTok left). Finished series with nothing to redeem fold behind "Show N finished series".
- Not connected: ConnectPrompt with the seed accounts 13, 11, 9, 5, 16. Phone: panels 20 px padding, the
  actions wrap under the total, the table `stack2`.

---

## 5 · States

| State | Treatment | Words |
|---|---|---|
| Route loading | PageLoading (App.tsx) while a page's chunk loads: one caption where the page will be, `aria-busy="true"` on its box | "Loading the page…" (exactly) |
| Loading | The layout renders at once; figures show the em dash (Missing, reason "reading the chain"); charts draw their frame and axes; one caption per block | "Reading chain {id}…" (exactly; nothing else may contain "Reading chain"). No spinner, no shimmer, no `aria-busy` outside a running transaction and PageLoading |
| Empty | An inset well (`INSET`, 20 px padding): label (type-label) + one sentence on what fills it and who does it | "No series listed. The keeper lists hourly series ahead of time on a running stack; …" |
| Error | `role="alert"`; a 2 px `down` rule on the left, the label, the first line of the explained error (`explainError`), Retry (secondary sm) | "Could not read the order book" |
| Not connected | ConnectPrompt in the panel that needs the wallet: one sentence, the browser wallets, on the local devnet the seed accounts that fit the page, on Fuji "Add Avalanche Fuji to wallet" and where test funds come from | "Connect a wallet to …" |
| Wallet on another chain | SwitchNetworkButton in the chain strip (primary only while it blocks a send), the account menu line, the ticket line | "Switch to Fuji" |
| Demo snapshot (read-only) | the SnapshotBanner on every page; TxButtons disabled with the read-only sentence; ViewAsPrompt instead of ConnectPrompt; the clock frozen at the recorded chain time | "Read-only recording" |
| View as | The account button reads "View · {name}" (the prefix a `type-label` element, so it renders "VIEW ·"; the name its own element); pages show that account's holdings and positions; nothing can be signed | "Stop viewing as {name}" |
| Not deployed / RPC down / stale | ProtocolGate's Notice (full width in the page, or inline): kicker "Network", the title, what to run, the networks that have a deployment as buttons | "Not deployed on …", "Cannot reach …", "Contracts not found on …" |
| Service not running | ServiceNotice (inset, no red): what the part does, that it runs with the local stack, `pnpm dev`, Check again | "Runs with the local stack", "Gateway not running" |
| Paused | A caution banner (`caution-wash`, caution StatusDot), `role="status"` | "Paused" + what still works |
| Pending transaction | The button reads "Confirm in wallet…" then "Pending…"; a pending toast (live dot) | "Step 1 of 2 · Approve tUSDC" |
| Confirmed / failed | Confirmed toast (up dot, "Confirmed in block …", explorer link); failed toast `role="alert"` (down dot, decoded reason, Details) | — |

---

## 6 · Text rules (the founder's text-bug list, as rules)

Every item is a review gate: a page that breaks one does not ship. Check at 390, 768, 1024 and 1440, at 200%
zoom, and with long real values (the longest ticker, an 11-provider map, a 42-character address).

### 6.1 Clipped glyphs

- Never clip text: no `overflow: hidden` / `clip`, `mask-image`, `clip-path` or `background-clip: text` on an
  element whose own text has a line height below **1.2** (either face). Funnel's g
  reaches 0.21 em below the baseline and Å 0.94 em above it; at line height 1.0 the line box ends 0.125 em
  below the baseline, so a clipping box cuts the g (this is how "exchangeof.ai" lost its descender).
- When an effect needs a clipping box (a reveal, a ticker roll), give the box `padding-block: 0.15em 0.25em`
  and pull it back with the same negative margin, so the glyphs have room.
- Display type stacked at line height 1.02–1.06 is fine without clipping; never below 1.0.
- `truncate` (ellipsis) is allowed only where §6.6 allows it, and never on display type.
- Check every heading and figure with "gjpqy" and with an accented capital ("Ångström").

### 6.2 Clocks

- Every "now", countdown, age and "local time" comes from the app's chain clock (`lib/clock.ts`:
  `useChainNow`, `observeHead`), which is frozen on the Demo snapshot. `Date.now()` is for key lifetimes only,
  never for display.
- Times say UTC and, where it matters, "chain time". No world clocks. A local time on the map (if shown) is
  derived from chain time and the hub's UTC offset and labelled so ("01:30 local · chain time").

### 6.3 Overlap

- Nothing overlaps: labels, axis ticks, value tags, tooltips, the TimeRail's now plate, map labels, flows.
- Maps: `placeLabels` (lib/geo.ts) is the only way to place labels; flows avoid plates (§3.3).
- Charts: tick labels at least 8 px apart (thin them); a value tag hides the axis label it covers; a tooltip
  or readout never covers the point it describes (flip at the edges); the latest-value plate and the
  reference plate stack, never overlap.
- Absolutely positioned text inside a box that can shrink is forbidden; use grid or flex.
- Widths for plates and collision tests come from `textWidth` and are laid out again whenever the fonts
  change (`useFontsReady`, §3.3): a layout measured in a fallback face would spill off its plates once
  Funnel and Spline arrive. The dev server does not preload the fonts, so check overlap there too.

### 6.4 Text over texture

- No text on the dot pattern, on chart lines or on a flow without a solid backing: a label plate (paper or
  surface fill, 4 × 2 px, `rounded-xs`) or a masked dot-free area (the hero text column masks the land).
- A halo stroke (`paint-order: stroke`) alone is not a backing.

### 6.5 Orphans and broken wraps

- Headings `text-wrap: balance` (atlas.css sets it for h1–h3); paragraphs `text-wrap: pretty`.
- An arrow, dash or single word never sits alone on a line: arrows are SVG inside a `whitespace-nowrap` span
  with the last word (`LinkArrow`); " · " separators and dashes are glued to the word before them with a
  no-break space (`NBSP` from `tokens.ts`, or a `whitespace-nowrap` span) when a line could end on them.
- Keys and tickers wrap **only at their dots**: each segment in a `whitespace-nowrap` span, a `<wbr>` after
  each dot (KeyDecoder and a `KeyText` helper for tables do this). Never at the hyphens of a date, and never
  through U+200B or a soft hyphen: the ticker must stay one string for `hasText` matching and for copying.
- A figure never wraps (`type-figure` is `nowrap`); its unit may move to the next line as a whole.

### 6.6 Truncation

- No key, address, hash or name is truncated without a way to the full value: a `title` with the full value
  **and** a CopyButton next to it (addresses), or a link to the page that shows it.
- Prefer wrapping (`break-code` for addresses and hashes in prose and key-value lists) to truncating.
- A middle ellipsis (`0x62ef…92f4`) is allowed in dense tables only, with the full value as `title` and the
  copy button or explorer link in the same row.
- Never an ellipsis inside a number.

### 6.7 Code samples

- The base URL is the configured gateway (`liveGatewayBase`, `appEnv.gatewayUrl`); off the local devnet,
  where the build has none, a clear placeholder (`https://<your-gateway>/v1`). Never 127.0.0.1 or localhost on
  Fuji or the Demo snapshot.
- Code blocks scroll inside their box (`overflow-x-auto`, `max-w-full`, `min-w-0` on the grid or flex child
  that holds them) and take keyboard focus while they overflow; the page never scrolls sideways.

### 6.8 Words, placeholders and units

- Never print `undefined`, `NaN`, `null`, `[object Object]`, `Infinity`, lorem or TODO: a missing value is the
  em dash with its reason (Missing). Formatters reject non-finite numbers.
- Units, one form each:

| Quantity | Figure | Table head / label | Prose |
|---|---|---|---|
| DGT price | `$4.805` + unit `/M dTok` | "Price · $/M dTok" | "$4.805 /M dTok" (the glossary alone spells "per million dTok") |
| Slice index | `0.6500` + `per $1 face` (Desk and Index pages) | "Value · per $1 face" | same |
| Money | `$1,316.06` + the token as unit (`tUSDC`) | "Escrow · tUSDC", cells `$1,316.06` | "$1,316.06 in tUSDC"; never "1,316.06 USDC" without the $ |
| Lots | `3 lots`, `1 lot` | "Lots" | plural-correct (`noun`, `plural`) |
| Throughput | `600,000 dTok`, compact `14.4M dTok` in captions | "dTok" | — |
| Delivered | `82.00%` (from bps) | "Delivered" | "82.00% delivered · 18% short"; whole percents in prose ("82% delivered") |
| Percent, everywhere | no space before `%`: `6.00%`, `82.00%`, `18%` | "Buyer fee 6.00%" | the same |
| Change | `+0.31%`, `−0.16%` (U+2212, `MINUS`) with a triangle | — | "up 0.31%" |
| Time | `5 Dec 2026 10:04 UTC`; cells `5 Dec 10:04` | "Start (UTC)" | relative ("in 55 min") only next to an absolute time or as a countdown |

- One casing per term: dTok, tUSDC, DGT, Compute Price Index, Delivery Assurance Fund (the Assurance Fund in
  short), Demo snapshot, View as, Act as, Local devnet, Avalanche Fuji, C-Chain, T&E Compute L1, Interchain
  Messaging (ICM), G1 Frontier, G2 Workhorse, G3 Efficient, G4 Utility, US East, EU West, D2 ZDR.

### 6.9 Phone

- No horizontal overflow at 390 px (the e2e smoke test measures it): `min-w-0` on flex and grid children,
  tables stack or scroll inside their box, long strings `break-code`.
- Tap targets at least 44 px (`buttonClass` and `FIELD` do it below 768 px).
- Body text at least 14 px (we use 15); labels at least 11 px at AA contrast.

### 6.10 Series names

People read a series by its name, never by its contract code. The names come from the night sky:
- **Grade** as a body, brightest first: Nova (G1 Frontier), Pulsar (G2 Workhorse), Comet (G3 Efficient),
  Spark (G4 Utility).
- **Window** as an event of its length: Flare (an hour), Orbit (a day), Transit (a week), Eclipse (a
  month), Epoch (a quarter).

`@tne/sdk` `seriesName(terms)` builds a name from the series' own terms only:
- the sky name ("Pulsar Flare") and the hub ("EU West");
- the rulebook grade ("G2 Workhorse");
- the window in UTC ("6 Dec, 14:00–15:00 UTC");
- the data terms in words ("Zero retention", "No training", "Open data", "Resident, zero retention").

Its `full` form carries every term, so it is unique per series. It names the links (`aria-label`) and the
selectors of the e2e journeys and the video. Never a model or vendor name.

`SeriesLabel` (`components/atlas/SeriesLabel.tsx`) sets it:
- the name on the first line;
- the grade, the window and the data terms under it;
- the contract code (`DGT.G2.EUW.D2.H.2026-12-06T14`) and what the grade is for, in the tooltip.

The series page has the name as its h1, the grade's purpose in a caption, and the code in its "Contract
code" disclosure. Index keys keep their codes on the Index pages. The Markets filter reads them in words
("Pulsar (G2 Workhorse) · EU West · Zero retention"), and its window buttons say Hour, Day, Week, Month,
Quarter.

---

## 7 · Accessibility (WCAG 2.2 AA)

- **Contrast**: text 4.5:1, large text (24 px, or 19 px semibold) 3:1, marks, control edges and focus 3:1 —
  the ratios of §2.1, tested. Information is never carried by colour alone (triangles, words, positions,
  dashes, hatches).
- **Focus**: every control shows the 2 px focus ring; nothing removes it. Focus order follows reading order
  (the DOM order of §4.3 and §4.11, never a hidden duplicate). Menus move with the arrow keys, Home and End;
  Escape closes them and focus goes back to the button. A focused element is never hidden under the sticky
  header (`scroll-padding-top`, §2.4).
- **Selection**: segmented controls and tabs expose their state (`aria-pressed`, `aria-selected`,
  `aria-checked`) and show it with an indicator of at least 3:1 (§3.1); tabs in a tablist move with the arrow
  keys.
- **Landmarks and headings**: `header`, `nav` "Main", `main#main`, `footer`, a skip link; one h1 per page; each
  sheet an h2 (SheetHeader) with `aria-labelledby` on its section; panel titles h3.
- **Names**: every input has a label; icon and repeated buttons name their object ("Buy into ask #41 at
  $2.455", "Copy CapacityExchange address", "One lot more"); table action columns have a (visually hidden)
  head.
- **Live regions**: toasts are a polite region, a failure is an alert. Countdowns, live dots and rolling
  figures are not announced.
- **Charts and the map**: `role="img"` with a summary sentence; the data behind them is also on the page as
  text or a table (the book, the trades, the provider list, the published points). A crosshair is reachable by
  keyboard where a chart has one.
- **Tables**: `th scope="col"`, the provenance as the caption; the stacked phone layout keeps each cell's
  label (`data-label`); a table that scrolls sideways is focusable while it overflows.
- **Motion**: §2.8; nothing flashes more than three times a second.
- **Zoom and reflow**: usable at 200% and at 320 px wide without loss.
- **Language**: `lang="en"`; numbers and units are read as text, not as images.

---

## 8 · Copy

- Plain, numerate, present tense for what the contracts do; "we are building" for anything not live. Never
  "we operate".
- Never: returns · ROI · investment · yield · APY · guaranteed savings · democratise/democratize · seamless ·
  revolutionary · unlock · portfolio · position value · lock in · we operate · our exchange. `src/` and this
  file are checked by `test/copy.test.ts`, which also rejects "the exchange", "an exchange" and "exchanges"
  as common nouns: say "market" or the contract's name (CapacityExchange).
- No "X, not Y" constructions, no three-word slogans, no rhetorical questions, no exclamation marks.
- Headings say what the sheet shows ("What one series pays its sellers"), not a slogan. Captions say what a
  chart shows and what one mark is.
- Buttons are verbs with their object, in sentence case, and keep the exact words the e2e journeys use (§4.11).
- Demo accounts are fictional (SPEC §9); simulated activity and the simulated consent authority are labelled
  wherever they appear; tUSDC is a test token with no value.
- No AI model names in product copy (the app, captions, pitch and business documents). Exception: the AI tools
  used to build the project are named in README section 4 and `hackathon.json` → `aiTools`, because the
  hackathon rules require that disclosure (HACKATHON.md Q-004).

---

## 9 · Performance

| Budget | Limit | Today |
|---|---|---|
| Initial JS (the shell and the first route, gzip) | 260 KB | the shell (entry and its static imports) 243 KB; with the Overview 336 KB: its chunk 31 KB, the map 20 KB, the ABIs and market reads 20 KB |
| A route's own chunk (gzip) | 60 KB | Overview 31.7 KB, Series 23.1 KB, Desk 22.1 KB, Provide 13.3 KB |
| CSS (gzip) | 30 KB | 14 KB |
| Fonts on the first screen | the three latin cuts, about 72 KB, preloaded | — |
| Map assets (gzip, all of them) | 40 KB | 13.5 KB (`assets/atlas/land.ts`) |
| Largest Contentful Paint (static build, cable) | 2.0 s | — |
| Cumulative Layout Shift | 0.05 | — |
| Interaction to Next Paint | 200 ms | — |

- Keep route code-splitting (App.tsx `lazy` pages). Map data and the map components load with the Overview
  (and the Provide locator) only, by dynamic import.
- No chart, animation or icon library: charts are small SVG components, motion is CSS (§2.8), icons are inline
  SVG. A new npm dependency needs the design lead's agreement and a line in its report.
- The map is one `<path>` per dot tone; geometry is memoized on the provider list and the width, not
  recomputed on every block. Animate only `transform`, `opacity` and `stroke-dashoffset`.
- Reserve space for data (fixed row heights, chart frames) so nothing jumps when it arrives.

---

## 10 · Working in the codebase

### 10.1 Owners

| Team | Owns | Tests |
|---|---|---|
| Design lead | `docs/DESIGN.md`, `src/styles/atlas.css` (the shell edits it once, for the final integration step), `components/atlas/tokens.ts`, `components/atlas/classes.ts`, `vite.config.ts`, `index.html`, `src/main.tsx`, `package.json` | `atlasTokens` |
| Shell | `App.tsx` (layout parts: PageLoading, RouteEffects; the routes stay), every shared component directly in `components/*.tsx`, the new `components/Page.tsx` and `components/NetworkStatus.tsx`; deleting the legacy sheets and `public/fonts/` at the end | `shell`, `wallet`, `snapshotUi`, `copy`; the shared blocks of `components` (Stat, StatusChip and values, States, DataTable, Sparkline, the "titles every route" test), `a11y` (accessible names except the order-book test, announcements, keyboard scrolling), `hints` (glossary, words on buttons and in captions), `disclosure` (the footer and ActivityNote tests), `pageParts` (code blocks and the connect prompt), `pages` (the clipboard test); it watches the lib tests (`lib`, `tx`, `errors`, `services`, `demoAccounts`, `devtools`, `logs`, `shellAbi`, `snapshot`, `l1Network`) and `snapshotSite.e2e.ts` |
| Visuals | `components/atlas/**` (except tokens.ts and classes.ts), `lib/geo.ts`, `assets/atlas/**`, `scripts/atlas-map.ts` | `atlasGeo`, `atlasCharts`, `atlasParts` |
| Overview | `pages/Overview.tsx`, `components/overview/*`, `lib/overview.ts`; one additive change in `lib/market.ts` (`ProviderRecord.hardware`) | Overview blocks of `headline` (Overview index tile), `hints` (Overview first screen), `disclosure` (under the Overview figures); new `overview` |
| Trading | `pages/Markets.tsx`, `pages/Series.tsx`, `components/series/*`, `components/markets/*`, `lib/candles.ts`, `lib/scenarios.ts`, `lib/ticket.ts`, `lib/book.ts`, `lib/seriesState.ts`, `lib/market.ts` (except that field) | `ticket`, `market`, the series blocks of `components` (Settlement, OrderBook and Trades, Ticket, the Markets and series page helpers), `a11y` (the order-book naming test, "order book takes"), `disclosure` (Markets and series); new `candles`, `scenarios` |
| Index and network | `pages/IndexPage.tsx`, `pages/Network.tsx`, `components/cpi/*`, `components/network/*`, `lib/indexData.ts`, `lib/headline.ts`, `lib/networkInfo.ts` | `indexData`, `headline` (periodRef, indexHeadline, historyRows), `network` (contracts and feeds, the T&E Compute L1, loadNetworkLive, keeper dev server), `pageParts` (index keys, network panels), `pages` (Index, Network and their helpers) |
| Provide and use | `pages/Provide.tsx`, `pages/Use.tsx`, `components/provide/*`, `components/use/*`, `lib/provide.ts`, `lib/use.ts`, `lib/gateway.ts` | `provide`, `use`, their blocks of `pageParts` and `pages` |
| Desk and assurance | `pages/Desk.tsx`, `pages/Assurance.tsx`, `pages/NotFound.tsx`, `components/desk/*`, `components/assurance/*`, `lib/desk.ts`, `lib/consent.ts`, `lib/assurance.ts` | `desk`, `network` (fund shares, fund plans, fund exits, loadVault), their blocks of `pageParts` and `pages`, the not-found test of `components` |

A test file with several owners: edit only your `describe` blocks, re-read the file right before each edit,
keep the edit minimal, and put new tests in a new file. Any other change outside your files goes into your
report.

### 10.2 Tailwind and tokens

- Utilities first, in the JSX. Colours only from the theme (§2.1): Tailwind's default palette is removed, and
  an arbitrary colour (`text-[#…]`) is not allowed. Arbitrary sizes (`h-[52px]`) only inside charts and maps.
- Roles for anything that can sit on night (`text-fg-2`, `border-edge`, `bg-surface`); `night` on a panel's
  root (or `NIGHT_PANEL`) switches its subtree; the `night:` variant styles something only inside one.
- Type: `text-*` sizes with `font-display` / `type-display` / `type-figure` / `type-label` / `type-key` /
  `type-region`; widths `max-w-page`, `max-w-prose`; motion `animate-flow`, `animate-ping`, `animate-live`,
  `animate-rise`, `animate-tick`, always behind `motion-safe:`.
- SVG: `fill-fg-3`, `stroke-live-mark` and friends, or `roleVar('fg-3')` / `var(--color-ink-3)` in attributes
  (every palette and role variable is always defined). Hex values for canvas and tests from `tokens.ts`.
- Responsive: mobile first (`md:`, `lg:`, `2xl:`); `max-md:` for phone-only fixes; `pointer-coarse:` for
  touch targets on tablets.
- Sticky parts: `sticky top-(--a-header)` (§2.4), never a hard-coded 64 px.
- **Only what the theme generates.** Tailwind's default type scale, shadows, radii and palette are removed, so
  `text-sm`, `text-xs`, `shadow-md`, `rounded-lg`, `bg-gray-100` and the like compile to nothing and fail
  silently; bare `rounded` reads a `--radius` the theme does not define.
  `test/atlasTokens.test.ts` scans every string literal under `src/` and fails on them. Use `text-ui`,
  `text-caption`, `shadow-pop`, `rounded-sm`, `rounded-md` and the role colours instead.

### 10.3 The legacy layer (removed)

The pre-Atlas stylesheets (`tokens.css`, `base.css`, `components.css`, `pages.css`), the bridge layer that
pointed their variables at Atlas values and `public/fonts/` were deleted at the final integration, once no
page or shared component used a legacy class or variable. `atlas.css` keeps, in `@layer atlas`, the element
defaults the pages were built and reviewed on (any utility on an element beats them):

- `body`: tabular figures by font-variant and by `font-feature-settings: 'tnum'` (so `ch`, the unit of
  `max-w-prose` and of the 60ch measures, is the width of a tabular figure), `text-rendering:
  optimizeLegibility`, `overflow-x: hidden`;
- `p { max-width: 68ch }`: running text keeps a reading measure; a paragraph that may run wider says so with
  `max-w-none`;
- links: the underline 3 px below the text, 1 px thick in running text (`p`, `li`, `dd`); colour and the
  underline itself come from utilities;
- `code`, `kbd`, `samp`, `pre` in the mono face at `text-code`; `pre` scrolls sideways inside its box;
- `button` shows the pointer, a disabled one the not-allowed cursor; `::selection` inverts fg and ground.

Headings have no weight of their own (Tailwind's preflight resets them): the type scale sets it (`text-h1`
… `text-h3` carry 600), or a utility does. Page-specific rules never go into `atlas.css`; use utilities.

### 10.4 Done means

1. `pnpm --filter @tne/web typecheck`, `test` and `build` pass.
2. Screenshots at 1440 × 900, 1024 × 768, 768 × 1024 and 390 × 844, full page and first screen, read by eye and
   zoomed on text details; every rule of §6 checked. Also run the text audit
   (`scratchpad/redesign/tools/text-audit.cjs <route> <width>`, §10.6) on every route you own at 390, 768,
   1024 and 1440: it reports text cut by its box, overlapping labels in maps and charts, and sideways overflow.
3. The names of §4.11 are intact; the e2e smoke expectations hold (a level-1 heading, no horizontal overflow,
   no console error).
4. **The series gate**: at 1440 × 900 the bottom of the ticket's Buy button is at most 860 px from the top (900
   with the Demo snapshot banner), measured by script on a series in trading, as a visitor and acting as a
   buyer.
5. No banned word, no glyph the fonts lack (`test/copy.test.ts` allows `· — – … × °` and the minus sign beyond
   ASCII), no utility outside the theme.
6. Your report lists your files, decisions, screenshots, test results and anything you need from another team.

### 10.5 Build order, cut list and fallbacks

Every primitive of §3.3 exists as a working first version (the visuals team's gallery is at `#/__atlas` in
development builds). What is still open, by priority; a page never waits for a P1 or P2 item: it ships its
fallback and switches when the item lands.

| Priority | Open item (owner) | Fallback until it lands |
|---|---|---|
| P0 | Page and PageHeader, NetworkStatus (shell, first hour) | none: every page needs them |
| P0 | Stat without its legacy border and truncation, `size="xl"`, `Missing` on `sr-only` (shell) | StatStrip cells show the legacy Stat |
| P0 | `FIELD_LABEL` on every form label; `SEGMENT` / `TAB_ITEM` on every segmented control and tab row (shell components, then each page) | none: these are class strings |
| P1 | HeroMap: live flows only (`MapProvider.live`, `HeroMap.recorded`), flows kept out of the headline column, two phone insets, the board's corner ticks (visuals) | Overview passes every provider as it is today; on the snapshot it renders `variant="tablet"` so nothing moves over the text |
| P1 | KeyDecoder `rows={1}` (visuals) | the series header uses `annotate={false}` and one caption line of the decoded terms |
| P1 | The 11-provider no-overlap test at 1280 and 1440 with long names (visuals) | the overview team's screenshots and the text audit |
| P2 | CandleChart crosshair, dated readout and ranges (visuals) | a static 24H chart with the latest candle's readout |
| P2 | Locator on Provide and Not found, leader lines, particles, RollingFigure | Provide shows the place in words ("Lisbon · EU West hub"); Not found uses a DotMap crop; no particles; values change without rolling |
| P2 | Suggestions: a 64 × 40 Locator in the series terms line; where a key's prints came from on the index key page | left out |

### 10.6 The text audit

`/tmp/claude-0/-home-user-defi-tne/1a43c85d-9696-54da-bb51-4575df63504d/scratchpad/redesign/tools/text-audit.cjs`
(Playwright, against the shared dev server): for each element whose overflow is not visible, it checks that
its text's range rects sit inside its box; it checks that no two SVG `text` boxes of a map or chart
intersect, and that the page does not scroll sideways. It prints what it finds and exits 1 if it finds
anything. It is a tool for checking, not a unit test.

---

## 11 · Review log

Revision 2 applies the spec review of revision 1 (the critic's two blockers, nine majors and seven minors)
and the check of the visuals team's primitives against it. What changed, what was decided, and what was
rejected:

| Review item | Severity | What we did |
|---|---|---|
| Buy cannot sit above the fold at 1440 × 900 (measured: 949 px with today's one-line h1) | blocker | Applied (§4.3): from 1280 the ticket column starts at the top of the page content, sticky; the header is two lines plus one annotation row, the compact rail at most 56 px (TimeRail changed), the strip one row in fig-m; the ticket puts Lots, Total and the button first; phone order ticket first; a measured gate in §10.4 |
| The spec asks for U+2212 and U+00A0 in source, the copy test rejects them | blocker | Decided for the reviewer's option B (§2.3): source stays ASCII-safe; `MINUS` and `NBSP` in `tokens.ts` (or escapes), accented names from the SDK or escaped. `copy.test.ts` is unchanged, so no team's file turns the suite red; the visuals' files already follow this. Option A (allow the characters) was rejected because a pasted no-break space is invisible in review |
| §4.11 misses names the e2e journeys, the recorder and the video director use | major | Applied: the account name element, the "VIEW ·" prefix, native selects with id values, "Loading the page…" with aria-busy, exact nav names, one DOM per content |
| The header and the chain strip overflow at 390 and 768 | major | Applied (§2.4, §3.2): icon-only Menu, a 120 px account button with ellipsis and title, the mark alone below 360, NetworkStatus short form below 1280, the strip wraps; the sticky stack and `--a-header` (atlas.css) |
| The selected segment is 1.17:1, and there is no shared recipe | major | Applied: `SEGMENT`, `SEGMENT_ITEM`, `TAB_LIST`, `TAB_ITEM` in classes.ts, the state from ARIA attributes, a 1 px edge (3.28:1) or a 2 px fg underline; tested |
| Chart and map marks below 3:1 | major | Applied: ribbons outlined in `edge` (SettlementFlow changed), the future route dashed in `edge` (TimeRail changed), paper knockouts under map symbols and a paper casing under flows (HeroMap changed), `green-night-wash` darkened to `#122A24` (night-ink-3 4.58); every pair tested |
| Red and caution, magenta and red, are told apart by hue only; the magenta is close to Uniswap's pink | major | Applied both parts: caution text darkened to `#6B4500` (1.55:1 from red) and a caution diamond in StatusDot; the signal moved toward violet (`#B3168F`, bright `#C42AA0`, night `#F06AD6`): ΔE00 19.0 from `#FF007A`, deutan 39.6 from red. The founder picked Atlas for its language, not for the exact hue; the critique asked for the Uniswap likeness to be fixed |
| The Overview keeps the template skeleton, a floating shadowed board and 10/16 px cards | major | Applied: Sheets 2 and 3 merged into one real series told at its real times with the Sankey as its last station and a data headline; the headline "One lot, from listing to settlement." banned; the board is a map inset (no shadow, neatline); radii 2 / 4 / 6 px (atlas.css, classes.ts, tested) |
| Magenta flows are not tied to live data | major | Applied to the spec (§2.2.1, §3.3); the halo was replaced by a paper casing now; the per-provider live state and the recorded mode are the visuals team's P1 (§10.5) |
| The hero does not fit at 1024; flows cross the text column; the phone hub map is crowded | major | Applied: the board on the map only from 1280 (the visuals team already built it so), flows kept out of the text column and two phone insets are P1 tasks; the no-overlap test at 1280 and 1440 |
| No build order or cut list | major | Applied (§10.5), against what exists now: every primitive has a first version, so the list holds the open items with a fallback for each |
| Missing placements (Overview glossary, series ActivityNote, footer on phones, Desk and Assurance states, PageLoading) | minor | Applied in §4.1, §4.3, §3.2, §4.8, §4.9, §5 |
| Inconsistencies (percent form, footer vs MODE_TEXT, key-md, mono headings, dots alone, SheetHeader, legend glyphs) | minor | Applied: "82.00%" without a space everywhere; the footer quotes `MODE_TEXT`; `text-key-md` added (KeyDecoder uses it); the ticker exception to the mono rule; §2.2.8; one SheetHeader layout; legend symbols drawn with `Symbol` |
| The skip link and duplicate footer links under HashRouter | minor | Applied: the skip link moves focus without touching the hash; one `/index` link in the footer. The `?sheet=` parameter was rejected: more code for a link nobody needs twice |
| "allowance unlimited" shown as a neutral fact | minor | Applied (§4.3): caution words, or the allowance only when it decides the next step |
| Mono caps form labels; fields 40 px on touch tablets | minor | Applied: `FIELD_LABEL` (sentence case, 14 px, 500); `pointer-coarse:h-11` on `FIELD`; LotStepper uses it |
| Text measured before the fonts load | minor | Applied in code: `textWidth` never caches or under-sizes a fallback measurement; `useFontsReady` follows `loadingdone` |
| SettlementFlow from the 50 newest trades; the shortfall pick unstated | minor | Applied: built from all trades by an overview loader; the dek states the rule |

Suggestions: adopted — explorer links on every event of the Overview's series story; the Avalanche network
and recorded block in the snapshot's first screen; the text audit (§10.6); the theme-utility test;
`<wbr>` only in keys; labelling grades directly; "Sell capacity" instead of "Sell your GPU's capacity"; a
lede that names the three hubs. Deferred to P2 (§10.5) — a Locator in the series terms line, the cities a
key's prints came from on the key page.

Also found while checking the primitives, and fixed: the map's degree labels were drawn under the land dots
(they now sit on plates above them); the collateral ribbon was 55% transparent (now solid); the vertical
rail drew a stray dash after its last station.

Final integration (round 3): the legacy stylesheets, their bridge and `public/fonts/` are gone, and the element
defaults the pages were reviewed on live in `atlas.css` (§10.3), checked element by element against the pages
before the removal; the copy test allows only the glyphs the faces carry (§2.3); the footer quotes
`MODE_TEXT` from `lib/modeText.ts`, and the Overview reads the gateway through `lib/gatewayQueries.ts` and its
code card through `lib/quickstart.ts`, so neither the shell nor the Overview loads the other pages' code (§9).
