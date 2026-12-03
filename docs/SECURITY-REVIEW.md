# Security review

Internal security review of the Exchange of AI contracts, ICM contracts and off-chain services, 3 December 2026.
This is not an external audit. No external audit has been done yet; we are building toward one before any
mainnet deployment (`docs/BUSINESS.md` §6). The threat model (`docs/THREAT-MODEL.md`) cites the finding ids below.

| | |
|---|---|
| Code this report describes | commit `7b4f5fb` (every fix below included), plus the C21 fix (`baca081`) and the follow-ups marked done in section 9 |
| Code reviewed | reviewers started from commits `47573c4`, `5b18c4b` and `eb7e061`; the contract, gateway, node agent and SDK files they read are identical at `35af7e7`, the last commit before the fixes (deploy and keeper scripts changed in between; the off-chain reviewer checked those changes for key handling) |
| Fix commits | `ca68b35` `c1485e0` `4b8a88b` `dd6095c` `f8f51a8` `08db468` `7994023` `efabcae` `7f27c2c` `e864596` `550a676` `240d6d6` `7b4f5fb`; C21: `baca081` |

| Status | Critical | High | Medium | Low | Total |
|---|---:|---:|---:|---:|---:|
| Fixed, with a regression test | 3 | 2 | 9 | 13 | 27 |
| Accepted risk | – | – | – | 2 | 2 |
| Open | – | – | – | – | 0 |
| **Total** | **3** | **2** | **9** | **15** | **29** |

Five more findings were rejected after checking (section 4), and four information notes remain (section 5). No
finding is open. C21 was found while this report was written, in code added by the C3/C18 fix, and fixed after
`7b4f5fb` in `baca081`; it has not been through the skeptic check described in section 2, so its severity stays
provisional.

## 1. Scope

- **Contracts** (`contracts/contracts`): CapacityExchange, SettlementMath, CapacityToken, SettlementKeeper;
  CommitmentDesk; ComputePriceIndex, IndexFeed, DeliveryOracle, ProviderRegistry, AssuranceVault, MockUSDC; the
  libraries DGT and Roles; every interface.
- **ICM**: IcmApp, IndexBroadcaster, IndexMirror, SettlementTokenHome, SettlementTokenRemote,
  MockTeleporterMessenger, and their compatibility with Teleporter v1 (`ITeleporterMessenger`).
- **Off-chain trust boundaries**: the gateway (`services/gateway`: API-key auth, holdings, rate limits, routing,
  metering, probes, delivery accounting, the attestor); the node agent (`services/node`: keys, login, backends);
  the keeper (`services/keeper`: ICM relay, settlement, the local time-travel server, simulator key handling); the
  SDK modules that define signed messages (`packages/sdk/src/apiKey.ts`, `eip712.ts`, `nodeProtocol.ts`); and the
  scripts that wire roles and keys (`contracts/scripts/lib/deployAll.ts`, `accounts.ts`, `upkeep.ts`, `deploy.ts`,
  `fuji-keeper.ts`).
- **Intent** was judged against `docs/SPEC.md`, the interfaces and contract NatSpec, and the accepted risks T1–T16
  of `docs/THREAT-MODEL.md`.

What was not reviewed is listed in section 8.

## 2. Method

1. **Four reviewers, one per area**: exchange core; Commitment Desk; index, oracle, registry and Assurance Fund; ICM
   and off-chain trust boundaries. Each read its area in full, the code it calls and its tests, and wrote proofs of
   concept in a scratch copy of the repository, never in the shared working tree.
2. **A skeptic for every finding above info level.** The skeptic's brief was to refute the finding: show that the
   behaviour is the documented intent, that no realistic actor can reach it, or that the impact is smaller than
   stated. Findings that survived kept or changed their severity; the others are in section 4.
3. **A second lens for high and critical findings**: each was checked again from the other side (documented
   intent, and exploitability: who can do it, at what cost, for what gain).
4. **Fixes only after a failing regression test.** For the contracts, 19 assertions written against the reviewed
   interfaces and covering C1, C2, C4–C7, C9–C13 and C16–C20 failed 19 of 19 on the reviewed code; on the fixed
   code 17 pass and the other 2 stop earlier because their attack setup is now refused (`ReservedEntity`, and
   `InsufficientCollateral` on a deposit sized for the old rule). Off-chain, every test in
   `services/gateway/test/security.test.ts` and the rejection tests in `contracts/test/deployAll.security.test.ts`
   failed before their fixes. Exceptions: C8's tests call the new paged views, so they have no pre-fix run; C3 and
   C15 share their fixes with C18 and C1 and were reproduced by the reviewers' proofs of concept. C21's three tests
   failed 3 of 3 on the vault of `7b4f5fb` and pass on `baca081`.
5. **Suites after the fixes**, rerun for this report in a clean copy of `7b4f5fb`, and again after the C21 fix and
   the follow-ups of section 9 (branch head `3a16f69` plus this document):

| Suite | Result at `7b4f5fb` | After C21 and the follow-ups |
|---|---|---|
| Contracts, Solidity (`cd contracts && npx hardhat test solidity`) | 537 passing, 0 failing; includes the 43 tests in `contracts/test/SecurityRegressions*.t.sol` | 541 passing, 0 failing; 46 security regression tests (C21's 3 added); a fuzz sequence that released an index hold in its publication second is pinned as a test |
| Contracts, node:test (`npx hardhat test nodejs`) | 24 passing, including the 4 in `deployAll.security.test.ts`. The suites "seed (SPEC §9) on a fresh deployment" and "multichain-local deployment and seed" stop in setup at seed step 2 with `InsufficientCollateral(60000000, 119275676)`: the demo seed's local provider posts $60 against the new default-exposure requirement of $119.28 (C1; section 9) | 34 passing, 0 failing: both seed suites run to the SPEC §9 end state, the simulator and the Fuji keeper activity included |
| Gateway (`services/gateway`) | 83 of 83, including the 19 in `test/security.test.ts` | 83 of 83 |
| Node agent (`services/node`) | 40 of 40 | not affected by these commits (no node agent or node protocol change) |
| SDK `apiKey` and `nodeProtocol` tests | 24 of 24 | 24 of 24 (whole SDK suite 242 of 242) |
| Keeper (`services/keeper`) | – | 127 of 127, including the market-activity rules on plain data |

CapacityExchange's runtime bytecode is 23,952 bytes (limit 24,576).

Reviewers, skeptics and fixers were separate AI-assisted sessions directed by the team, each working from the code,
the documents and its own brief.

## 3. Findings

C1–C21 are contract findings: C*n* is "finding *n*" in the contract NatSpec and the `test_F<n>_` prefix in
`contracts/test/SecurityRegressions*.t.sol`. S1–S8 are gateway, node agent, SDK and deploy-script findings: S*n* is
the `F<n>:` suite in `services/gateway/test/security.test.ts` (S6 and S7 are tested in
`contracts/test/deployAll.security.test.ts`). Contract paths are under `contracts/contracts/`. Severities are the
reviewer's, confirmed or adjusted by the skeptic. The appendix lists every regression test by name.

### 3.1 Contracts

| ID | Severity | Title | Location | Status | Regression test |
|---|---|---|---|---|---|
| C1 | Critical | A provider and a second wallet it controls could drain the Assurance Fund by defaulting on a self-dealt primary trade | `exchange/CapacityExchange.sol` (`_newFill`, `_requiredOf`) | Fixed | `test_F1_tickPriceSelfDeal_needsTheWholeImbalanceAsCollateral`, `testFuzz_F1_selfDealtDefaultNeverDrawsCover` and 5 more |
| C2 | Critical | A seller could redirect its buyers' refunds to itself by minting tick-priced units of the same series | `exchange/CapacityExchange.sol` (primary pricing, `redeem`) | Fixed | `test_F2_cheapPrimaryUnitsAreRefused`, `test_F2_honestBuyerOfADefaultingSellerIsMadeWhole` |
| C3 | Medium | An LP could sandwich the permissionless, one-shot `settleSeller` (redeem, settle, deposit again) to shrink buyers' cover | `vault/AssuranceVault.sol` (`withdraw`, `redeem`) | Fixed | `test_F3_lpCannotRedeemSettleAndRedepositAtomically` and 1 more |
| C4 | Low | A seller could withdraw excess collateral after a final 0% report and before settlement, leaving the difference to the Fund | `exchange/CapacityExchange.sol` (`withdrawCollateral`) | Fixed (residual accepted, section 6) | `test_F4_withdrawingAfterAFailureReportLeavesTheImbalanceBehind` |
| C5 | Low | `buy` filled primary asks of a maker whose collateral had been slashed below the requirement | `exchange/CapacityExchange.sol` (`buy`) | Fixed | `test_F5_buyIsRefusedWhileTheMakerIsUnderCollateralised` |
| C6 | Low | `setParams` left the adder floor and the minimum collateral unbounded and allowed a report grace of 0 | `exchange/CapacityExchange.sol` (`_setParams`) | Fixed | `test_F6_adderFloorMinimumCollateralAndGraceAreBounded`, `test_setParams_enforcesEveryBound` and 1 more |
| C7 | Low | A treasury address the settlement token refuses halted every trade and settlement | `exchange/CapacityExchange.sol` (`_payFees`) | Fixed | `test_F7_blockedTreasuryAccruesAndIsSweptLater` |
| C8 | Low | `activeOrderIds` could be bloated with refundable dust bids until the view exceeds RPC gas caps | `exchange/CapacityExchange.sol` (`activeOrderIds`) | Fixed (clients still to adopt, section 9) | `test_F8_activeOrderIdsInPages`, `test_F8_aPageIsCheapWhateverTheBookSize` |
| C9 | Medium | Desk `withdraw` had no expected-state guard: a match ordered before the seller's delisting turned it into a bond payment to the matcher | `desk/CommitmentDesk.sol` (`withdraw`) | Fixed | `test_F9_delistingAfterAFrontRunMatchReverts` and 1 more |
| C10 | Medium | Desk push payments tied the two sides together: a blocklisted seller froze the buyer's escrow, and a blocklisted buyer froze the seller's bond | `desk/CommitmentDesk.sol` (payments) | Fixed | `test_F10_refusalRefundsTheBuyerWhenTheSellerIsBlocked` and 2 more |
| C11 | Low | The governor could complete any in-flight assignment without the provider by swapping the consent authority | `desk/CommitmentDesk.sol` (`setConsentAuthority`, `submitConsent`, `confirmExecution`) | Fixed | `test_F11_rotatedAuthorityCannotApproveAnInFlightSlice` and 3 more |
| C12 | Low | Buyers could fund slices that could no longer progress, released only by an unbounded, seller-chosen `transferBy` | `desk/CommitmentDesk.sol` (`matchSlice`, `list`) | Fixed | `test_F12_noMatchWithoutTheListingAuthority` and 2 more |
| C13 | Low | The stolen-inventory floor trusted any official value, however old or thin, and nothing could override it | `desk/CommitmentDesk.sol` (`list`) | Fixed | `test_F13_floorAppliesOnlyToAFreshOfficialValue` and 2 more |
| C14 | Low | Anyone can open desk slices in bulk, and the web Desk page reads every slice one call at a time | `desk/CommitmentDesk.sol` (`intake`) | Accepted risk | – |
| C15 | Critical | Same root cause as C1, found from the Fund side: cover was not tied to the claim's notional, collateral was | `vault/AssuranceVault.sol` (`cover`), `exchange/CapacityExchange.sol` | Fixed (with C1) | `test_F15_selfDealAtTheTickIsRefused`, plus the C1 tests |
| C16 | Medium | The outlier band only limited the step per period: the official index value could be walked 29% per period without limit, and the hold then protected the walked value | `index/ComputePriceIndex.sol` (`publish`) | Fixed | `test_F16_aWalkOf29PercentPerPeriodIsHeld` and 2 more |
| C17 | Medium | Provider `entityId` was self-declared, unverified and immutable: identities could be split to pass the concentration tests or merged into another entity to trip them | `registry/ProviderRegistry.sol` (`register`, `entityOf`) | Fixed (residual accepted, section 6) | `test_F17_anAddressEntityCannotBeClaimed` and 2 more |
| C18 | Medium | LPs could withdraw between a final deficient report and `settleSeller`, leaving the claim to slower LPs and shrinking buyers' cover | `vault/AssuranceVault.sol` (`withdraw`, `redeem`) | Fixed | `test_F18_fastLpCannotEscapeAKnownClaim` and 2 more |
| C19 | Low | A hold released in the same second as its broadcast never reached the C-Chain mirror | `index/ComputePriceIndex.sol` (`releaseHold`) | Fixed | `test_F19_releaseInTheBroadcastSecondIsRefusedAndOneSecondLaterPropagates` |
| C20 | Low | One administrator key can drain the Fund, fabricate index prints and fabricate delivery reports | role administration, every contract | Accepted risk, hardened | `test_F20_capAbsoluteIsBounded`, `test_F20_unitsMintedOutsideATradeCannotDrawOnThePool` |
| C21 | Medium (provisional) | Any account could cancel another LP's pending exit by sending it one share, so an LP could be kept from withdrawing for as long as the sender repeated it | `vault/AssuranceVault.sol` (`_update`, `requestExit`, `maxRedeem`) | Fixed (`baca081`) | `test_F21_sharesSentToAnLpNeverCancelItsExit` and 2 more |

### 3.2 Gateway, node agent, SDK and deploy scripts

| ID | Severity | Title | Location | Status | Regression test |
|---|---|---|---|---|---|
| S1 | Medium | The attestor's spot fell back to the last print, so one print set the imbalance price for every report of a key without an official value | `services/gateway/src/attestor.ts` (`chooseSpot`) | Fixed | "F1: a single print never sets the spot of a delivery report" (2 tests) |
| S2 | High | Buyer-provoked request failures were booked as the seller's traffic shortfall, so the attestor signed 0% delivery for a seller that delivered | `services/gateway/src/server.ts`, `metering.ts`, `delivery.ts` | Fixed (residual accepted, section 6) | "F2: buyers cannot book a shortfall against a seller that delivered" (6 tests) |
| S3 | High | A seller's node controlled its own measurement: probes passed on self-reported token counts and unbounded reported usage locked buyers out, so the attestor signed full delivery | `services/gateway/src/nodes.ts`, `probes.ts`, `metering.ts` | Fixed (residual accepted, section 6) | "F3: the gateway measures what a node delivered instead of believing it" (6 tests) |
| S4 | Medium | Cached holdings let one unit entitle several wallets at once | `services/gateway/src/auth.ts` | Fixed | "F4: a transferred unit stops entitling its previous holder at once" (1 test) |
| S5 | Low | Node login signed only a nonce, so a server the provider was pointed at could log in as that provider at the real gateway | `packages/sdk/src/nodeProtocol.ts`, `services/gateway/src/nodes.ts` | Fixed | "F5: a node login is bound to the gateway the node dialed and its chain" (1 test) |
| S6 | Low | `l1` deploys used `CCHAIN_BLOCKCHAIN_ID` / `L1_BLOCKCHAIN_ID` unchecked; a wrong id would strand bridged USDC | `contracts/scripts/lib/deployAll.ts` | Fixed | "deployAll in l1 mode takes the ICM blockchain IDs from the chains" (3 tests) |
| S7 | Low | The oracle attestor key, held by the gateway at threshold 1, also received ATTESTOR_ROLE on the registry and the desk | `contracts/scripts/lib/deployAll.ts` | Fixed as a deploy option; the demo deploy keeps one key (section 6) | "deployAll can keep the oracle attestors apart from the registry and desk attestors" (1 test) |
| S8 | Low | API keys were not bound to a chain, deployment or origin, and the buyer could not revoke them | `packages/sdk/src/apiKey.ts`, `services/gateway/src/auth.ts` | Fixed | "F8: API keys name their gateway and chain, buyers can revoke them, and live at most 90 days" (3 tests) |

### 3.3 What each fix does

- **C1, C15.** Every primary trade needs a reference price R for its index key: the index value, else a value
  governance sets with `setReferencePrice` (without either, `NoReferencePrice`). A primary price below 70% of R
  reverts `PriceBelowReference`, at `placeAsk` and again at every primary fill. Each primary fill adds its default
  exposure at R, ⌈lots × lotDTok × (max(0, R − P) + max(α·R, A_floor) + 1) / 1e6⌉, to the seller's requirement:
  required = max(minimum, rate × open notional, open exposure). A total default reported at spot = R is then paid
  from collateral alone; the Fund covers only a spot above R. Before the fix the self-dealing pair kept $7,561.02
  for $63.16 spent at the tick, and $10,440.00 for $9,374.40 at a fair $0.62. A per-claim notional cap on the vault
  was not added: with exposure collateral the cover at spot = R is 0, so it would only cut honest buyers' cover.
- **C2.** The same 70% floor refuses tick-priced mints, including through a wallet's own bid, and exposure
  collateral pays the imbalance cheap units add. Before the fix the honest buyer redeemed $2.77 of its $147.00
  notional; after it, $169.05 (notional plus its imbalance), and the attacking pair loses money. Per-seller pools
  were not built: they would change the one-id-per-series model of the SPEC.
- **C3, C18.** Fund exits are two-step: `requestExit`, then `withdraw` or `redeem` inside [request + cooldown,
  request + cooldown + window) (defaults 1 day and 2 days; governance bounds 1 h – 30 d each). Outside the window
  `maxWithdraw` and `maxRedeem` are 0. Inside it they cover only the shares held at the request, less those that
  left the account since, so shares received later wait a full cooldown under a request of their own (C21).
- **C4.** Fixed at the root cause: the requirement includes the default exposure of unsettled positions, so after a
  failure report a seller can withdraw only down to an amount that pays the whole imbalance at R (before: the Fund
  paid $37.80; after: $0).
- **C5.** `buy` of a primary ask adds the fill's exposure to the maker and re-tests its collateral; it reverts
  `InsufficientCollateral` until the maker tops up.
- **C6.** New hard bounds: adder floor ≤ $10/M dTok, report grace ≥ 1 h, minimum collateral ≤ $1,000 (Local) and
  ≤ $100,000 (DataCenter). The deploy script's default grace is 3,600 s.
- **C7.** A fee transfer the token refuses is kept (`TreasuryFeeAccrued`); anyone can call `sweepTreasury()` to pay
  it to the current treasury. `treasuryAccrued()` is part of the tested solvency invariant.
- **C8.** New bounded views `activeOrderCount(seriesId)` and `activeOrderIdsPage(seriesId, offset, limit)`;
  `activeOrderIds` stays because it is in the normative interface.
- **C9.** `withdraw` delists from Listed only; the new `withdrawAfterMatch` backs out from Matched only. A delisting
  that lands after a match reverts `InvalidState` and moves nothing.
- **C10.** Every desk payment (refund, bond, proceeds, fees) uses `trySafeTransfer`; a refused amount is credited to
  `claimable[to]` (`PaymentHeld`) and that account claims it with `claim()`, so the issuer's blocklist still applies
  to it alone.
- **C11.** The consent authority is recorded at listing (`sliceAuthority`). Consent and execution must be signed by
  it while it is still the instrument's authority. A rotation or removal blocks in-flight slices instead of letting
  a new key approve them; Listed, Matched and ConsentRequested slices can then be expired at once (full refund,
  bond to the seller), Consented ones through `failExecution`.
- **C12.** `matchSlice` requires the listing authority to be unchanged and the seller to be KYB-cleared still;
  `transferBy` is at most 180 days after listing.
- **C13.** The floor is a governance parameter (`setStolenInventoryFloor`: at most 40%, 0 switches it off; reference
  age 1–365 days, default 90) and applies only while the official value is younger than that age.
- **C16.** A sufficient point inside the 30% band is also held (`OUTLIER_HOLD | CARRIED`) when its VWAP is more than
  50% from the point 24 periods back, or from the drift anchor if that is later; each release moves the anchor
  (`driftAnchorPeriod`). The proof-of-concept walk is now held at its second step.
- **C17.** A declared entity counts in `entityOf` only after an attestor confirms it (`qualify`, or the new
  `confirmEntity`, which can also link wallets of one operator); until then a provider is its own address entity.
  Address-like entity ids revert `ReservedEntity`.
- **C19.** `releaseHold` reverts `ReleaseTooSoon` in the second the held point was published, so every released
  version carries a strictly newer `publishedAt`.
- **C20.** Accepted for the testnet (section 6). Hardening: `MAX_CAP_ABSOLUTE` = $10,000,000 per claim; `redeem`
  never pays for more lots than a series sold and has not yet redeemed (`InsufficientRemaining`). Not done: pinning
  COVER_ROLE and LEVY_ROLE to the exchange, a timelock.
- **S1.** `chooseSpot` uses the key's official index value, else the seller's own VWAP (the imbalance is then the
  adder alone); the last-print branch and its RPC read are removed.
- **S2.** Before routing, a job larger than a node frame gets 413 and a request beyond the grade's context at par
  gets 400 `context_length_exceeded`. Admission reserves the whole estimate (prompt + max_tokens × R_out). Nodes
  report backend refusals (HTTP 400/413/422) as `rejected`. A failure counts against a seller only when the seller
  caused it, and each buyer's counted failures are capped at its entitlement so far; failures that are not the
  seller's are charged to the buyer.
- **S3.** Usage is the node's report bounded by what the gateway saw; a report no honest backend can produce is a
  protocol failure of the seller. Probes are ordinary jobs with random prompts and lengths; one passes only if it
  was streamed (at least 2 chunks and 32 tokens) and the gateway's own timing meets the grade's speed floor. Mock
  speeds are trusted by default only on chain 31337 and in `multichain-local` mode.
- **S4.** The balance of the series a request draws on is read afresh on every completion; an RPC failure there
  answers 503 `chain_unavailable`.
- **S5.** Node protocol 2: the login text names the gateway origin and the chain; the gateway accepts only its own
  public origins (or loopback ones when none is set); the node agent refuses plain `ws://` to a remote gateway
  unless started with `--allow-insecure-gateway`.
- **S6.** In `l1` mode the blockchain IDs are read from each chain's Warp precompile; an environment value that
  differs stops the deploy before any transaction. An existing settlement token must have code and 6 decimals.
- **S7.** New deploy options `registryAttestors` and `deskAttestors` keep registry and desk ATTESTOR_ROLE off the
  oracle signer. The demo deploy still uses one key (SPEC §9 #1).
- **S8.** Version 2 keys name the gateway origin and the chain in the signed text; version 1 keys are accepted only
  by a local-chain gateway without a public URL. Buyers revoke their keys with a signed message
  (`POST /v1/keys/revoke`); keys live at most 90 days; issue times in the future are refused.
- **C21.** Before the fix, shares arriving at an address cancelled its pending request, so anyone holding a few
  shares (a deposit of 0.000001 USDC mints about a million) could cancel any LP's request at the cost of gas, once
  per request (10 of 10 in the proof of concept), and an LP that did this to others after requesting its own exit
  could leave first while they stayed exposed to claims. Now `requestExit` records the shares it covers (the
  caller's balance, readable as `exitSharesOf`); every share that leaves the account (transfer, withdraw, redeem)
  lowers that amount, and shares that arrive (deposit, mint, transfer) neither join nor cancel the request.
  `maxRedeem` inside the window is the covered amount, so a window still lets out at most the shares held when it
  was requested, and shares moved to an address that requested earlier still cannot leave through its window
  (the C18 property, now `test_F18_windowClosesAndReceivedSharesWaitForANewRequest`). `ExitCancelled` is gone.

## 4. Rejected findings

- **"A failed seller can withdraw its free collateral before `settleSeller` and push the rest of its imbalance onto
  the Fund"** (medium, index and Fund area). Rejected as reported: only collateral above the documented requirement
  could leave, and the Fund paying imbalance beyond required collateral is the designed first-loss-after-collateral
  model. The underlying gap, a requirement below the imbalance at the reference price, was confirmed separately as
  C4 and fixed.
- **"IndexFeed serves carried or held values with a fresh `updatedAt` and `answeredInRound = roundId`"** (low).
  Documented in the IndexFeed NatSpec and pinned by `test_latestRoundData_carriedPointServesTheOfficialValue`; it
  matches Chainlink OCR feeds, where `updatedAt` is the publication time. Consumers read the index flags for
  staleness of trades, and no contract here uses IndexFeed for value decisions.
- **"Vault claim ids are not namespaced by caller, so a second COVER_ROLE holder could block a series from
  settling"** (low). Only the exchange holds COVER_ROLE and it settles each (series, seller) once; a collision needs
  a redeployed token, oracle and exchange on the old vault plus a second COVER_ROLE grant, which no script or
  document describes. Kept as a note for any future migration (section 6).
- **"A hold released in the second it was published never reaches the C-Chain mirror"** (low, ICM area). Judged
  unreachable there: `releaseHold` is governor-only, Hardhat never reuses a block timestamp, the seed releases before
  it broadcasts and nothing releases automatically. The index-area review kept the same mechanism as C19, and it was
  fixed because the fix is one check.
- **"Chain 202612 counts as a local devnet, so development defaults apply on the real L1"** (low). No harm follows:
  `l1` deploys require `DEPLOYER_KEY`; the public development accounts hold no gas, roles or funds on the L1 and are
  off its allowlist; the gateway drops a development attestor that is not on the oracle; and mock-speed trust added
  nothing beyond the self-reported usage issue (S3). The S3 fix also turned the mock-speed default off on 202612.

## 5. Information notes

All four are open; none moves funds.

- **Ticker uniqueness** (`exchange/CapacityToken.sol`). Duplicate series are keyed on the exact `start`, but tickers
  label H series by the hour, D by the day, W by ISO week and M/Q by month or quarter. A LISTER can list H series at
  10:00 and 10:30 that share one ticker, so off-chain ticker-to-id resolution can pick the wrong window. The NatSpec
  statement that a ticker always resolves to a single id does not hold for starts not aligned to the label.
- **`clearKyb` restores a revoked clearance** (`desk/CommitmentDesk.sol`). It is a step for one slice but sets the
  seller's account-wide KYB flag, which also lets the account buy and list, so a revocation with
  `setKyb(account, false)` is silently undone when a later slice of that account is cleared. It takes two privileged
  steps: a process hazard, not an unprivileged bypass.
- **History broadcasts** (`icm/IndexBroadcaster.sol`). `broadcastPeriod` is permissionless and accepts any
  published period once per destination epoch, with no relayer fee, so an outsider can make the relayer deliver the
  whole history of every key (again after each `setDestination`), and fresh points queue behind it. The NatSpec
  statement that a public broadcast cannot flood the relayer is too strong.
- **Keeper time-travel endpoint** (`services/keeper/src/devServer.ts`, local devnets only). `/dev/advance` parses
  any body as JSON and allows any origin, so a web page open in a developer's browser can send a cross-origin
  `text/plain` POST that fast-forwards the local chain.

## 6. Accepted risks

Accepted for the testnet. Each is bounded on chain or recorded in the threat model.

| Risk | Rationale and bounds | Threat model |
|---|---|---|
| C14: anyone can open desk slices in bulk | Intake stays permissionless because a corporate seller opens a slice before KYB (`clearKyb` follows attestation), and the seed and the web intake flow depend on it. No funds are at risk; the pauser can stop intakes and attestors or operators can reject. The real fix is in clients: read slices in pages, show Intake rows to staff only. | – |
| C20: one administrator key | Section 7. The key can grant itself COVER_ROLE and draw up to the cover cap per fresh claim id; grant itself MINTER_ROLE and redeem minted units ahead of real holders (the total paid stays within the pool, but holders who redeem later can find it empty); record prints; and, as DeliveryOracle governor, choose the attestors who decide settlements. Hard caps bound parameters, not role grants. Before mainnet: multisig with a timelock. | T20 |
| The attested spot price is not bounded on chain | Settlement uses the report's `spotPrice` as the attestor quorum signs it. The gateway attestor uses the official index value, else the seller's VWAP (S1), but a colluding or compromised quorum could sign a high spot and draw up to the cover cap per claim. Accepted under T3 (attestors are trusted for delivery outcomes). Proposed hardening: clamp the spot to the official index value when there is one, else to the VWAP or the outlier band. | T3 |
| The Fund pays a spot rise above the reference (C1, C15) | Exposure collateral covers a total default at the reference price R of the fill. If the index rises before the report, the Fund covers (spot − R) × undelivered dTok beyond collateral, up to the per-claim cap. Moving the index is bounded by the sufficiency tests, confirmed entities (C17), the 30% band per period and the 50% drift hold (C16). | T17 |
| Free collateral after a failure report (C4) | Collateral above the requirement stays withdrawable after a failure report, so only a spot rise above R can fall on the Fund. Locking it would need a per-seller list of ended, unsettled positions (gas and contract size). | T17 |
| One buyer pool per series (C2) | Units of a series share one pool pro rata (one ERC-1155 id per series, normative). A buyer who pays far above R shares the pool with buyers who paid less; the 70% floor and exposure collateral bound the cross-subsidy. | T17 |
| Exit windows requested before a claim is known (C3, C18) | An LP that requested its exit earlier can leave inside its own window. Governance must keep the cooldown above the report grace plus settlement latency (more than 3 days on mainnet). | T18 |
| Entities of one operator (C17) | One operator qualifying several wallets under different declared entities is caught only by the attestor's off-chain checks (KYB on the L1). A key's first sufficient index point has no outlier test (documented); it also sets the reference price R for that key. | T5 |
| Single-seller refusals (S2) | In a single-seller series a node can refuse (HTTP 400/413/422) requests it does not want to serve without a counted failure; the refusals are in the evidence. | T2b |
| Probe answers are timed, not graded (S3) | A node that streams plausible text quickly for every short job can pass probes; its buyers' failures still count. | T2 |
| The demo deploy uses one attestor key (S7) | SPEC §9 #1: one key is the oracle attestor at threshold 1 and the registry and desk attestor. The deploy library can split them; production should run threshold ≥ 2 with co-signers on other hosts. | T11 |
| Vault claim ids are not namespaced by caller | Harmless with one COVER_ROLE holder (rejected finding, section 4); a note for any future migration to a new exchange on the same vault. | – |

## 7. Administrator and role powers

Centralization disclosure. In every deployment made by `contracts/scripts/deploy.ts` the deployer key is "Ops"
(SPEC §9 #0) and holds DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE on every contract, plus LISTER_ROLE, both PAUSER_ROLEs,
KYB_ROLE and OPERATOR_ROLE. On a chain with `DEPLOYER_KEY` (Fuji), every other demo key — the attestor, the consent
authority, the treasury, the demo providers and buyers — is derived from that one secret. The testnet deployment is
therefore operated by one party, its delivery reports are signed 1-of-1, and its index values come from simulated
demo trading (disclosed in the app); they are not market prices.

| Power | Contract and function | Role | Holder in the demo deploy | Bounds |
|---|---|---|---|---|
| Grant and revoke every role below | every contract (AccessControl) | DEFAULT_ADMIN_ROLE | Ops | none on chain (C20) |
| Pause new trading | CapacityExchange `pause` (placeAsk, placeBid, buy, sell) | PAUSER_ROLE | Ops | never blocks cancels, collateral deposits and withdrawals, settlement or redemption |
| Pause new desk risk | CommitmentDesk `pause` (intake, list, matchSlice) | PAUSER_ROLE | Ops | never blocks consent, execution, settlement, withdrawals, expiries, claims or refunds |
| Exchange parameters | CapacityExchange `setParams` | GOVERNOR_ROLE | Ops | fees ≤ 10%, resale fee ≤ primary buyer fee, levy ≤ resale and seller fees; collateral 5–100%; α ≤ 50%; adder floor ≤ $10/M dTok; minimum collateral ≤ $1,000 Local, ≤ $100,000 DataCenter; report grace 1 h – 30 d |
| Reference price of a key without an index value | CapacityExchange `setReferencePrice` | GOVERNOR_ROLE | Ops | none; ignored once the index has a value for the key. Too high blocks primary trading on the key; too low weakens the C1 protection for it |
| Treasury address | CapacityExchange and CommitmentDesk `setTreasury` | GOVERNOR_ROLE | Ops | non-zero |
| Fund cover caps | AssuranceVault `setCaps` | GOVERNOR_ROLE | Ops | ≤ 50% of the fund and ≤ $10,000,000 per claim |
| Fund exit timing | AssuranceVault `setExitParams` | GOVERNOR_ROLE | Ops | cooldown and window 1 h – 30 d each; pending windows keep theirs |
| Draw cover | AssuranceVault `cover` | COVER_ROLE | CapacityExchange | min(request, cap, balance), once per claim id |
| Pay levies | AssuranceVault `depositLevy` | LEVY_ROLE | CapacityExchange | pulls from the caller only |
| Rotate attestors, set the threshold | DeliveryOracle `setAttestor`, `setThreshold` | GOVERNOR_ROLE | Ops; attestor set = Attestor 1 (#1, the gateway's key), threshold 1 | 1 ≤ threshold ≤ active attestors; a final report cannot be replaced |
| Qualify, derank, suspend providers; confirm entities | ProviderRegistry `qualify`, `derank`, `suspend`, `confirmEntity` | ATTESTOR_ROLE | Attestor 1 (unless `registryAttestors` is set) | suspension never touches open positions |
| Reinstate providers | ProviderRegistry `reinstate` | GOVERNOR_ROLE | Ops | back to Provisional only |
| Record prints | ComputePriceIndex `recordPrint` | RECORDER_ROLE | CapacityExchange, CommitmentDesk | related-entity prints excluded |
| Release held index points | ComputePriceIndex `releaseHold` | GOVERNOR_ROLE | Ops | held points only; not in the second of publication |
| Labels | ComputePriceIndex `setLabel`, IndexMirror `setLabel` | GOVERNOR_ROLE (index also RECORDER_ROLE) | Ops | display only |
| List series | CapacityToken `createSeries` | LISTER_ROLE | Ops | valid terms, future start, no duplicate |
| Mint and burn units | CapacityToken `mint`, `burn` | MINTER_ROLE | CapacityExchange | redemption pays at most a series' sold lots (C20) |
| Token metadata URI | CapacityToken `setBaseURI` | GOVERNOR_ROLE | Ops | – |
| Set consent authorities | CommitmentDesk `setConsentAuthority` | GOVERNOR_ROLE | Ops; demo authority = simulated key #2 | a change blocks in-flight slices (refundable at once) and never signs for them (C11) |
| Desk parameters | CommitmentDesk `setDeskParams`, `setStolenInventoryFloor` | GOVERNOR_ROLE | Ops | bond ≤ $100,000; execution window 1 h – 90 d; floor ≤ 40%, reference age 1–365 d |
| Attest or reject slices | CommitmentDesk `attest`, `reject` | ATTESTOR_ROLE | Attestor 1 (unless `deskAttestors` is set) | before listing only |
| KYB | CommitmentDesk `clearKyb`, `setKyb` | KYB_ROLE | Ops | see the `clearKyb` note (section 5) |
| Consent precheck and request; rejections | CommitmentDesk `precheckConsent`, `requestConsent`, `reject` | OPERATOR_ROLE | Ops | precheck and reject before listing; request after a match |
| ICM destination of index points | IndexBroadcaster `setDestination` | GOVERNOR_ROLE | Ops | opens a new epoch (history may be sent again) |
| Bridge peer | SettlementTokenHome `setRemote` | GOVERNOR_ROLE | Ops | only while nothing is locked |
| Bridged USDC | SettlementTokenRemote | – | – | no role can mint, burn or move balances |
| Deliver ICM messages (local mock only) | MockTeleporterMessenger `deliver` | RELAYER_ROLE | deployer and keeper | local chains; no Warp verification (T13) |
| Test token | MockUSDC `mint` (`faucet` is open to anyone) | MINTER_ROLE | deployer | test networks only |
| L1 allowlists, fees, native minting | subnet-evm precompiles | precompile admin | genesis admin | should be a multisig (T15) |

No contract has an administrator withdrawal or rescue function, and no role can pause cancels, free-collateral
withdrawals, settlement, redemption, desk exits or claims. The paths by which these keys can move user funds are the
role grants above: COVER_ROLE (the Fund), the attestor set (settlement outcomes) and MINTER_ROLE (units of a series).
The SettlementKeeper contract holds no funds and no roles.

## 8. Out of scope and limits

- No formal verification. No external audit yet; we are building toward one (`docs/BUSINESS.md` §6).
- Not reviewed: the web app (`apps/web`) beyond the reads that findings depend on; the developer tooling in
  `scripts/` and the end-to-end runners; the demo seed and market-activity logic beyond key handling; CI workflows
  and the handling of their secrets; the L1 genesis and precompile configuration beyond what the deploy scripts use.
- Third-party code is trusted as published: OpenZeppelin Contracts 5.6.1, the Teleporter messenger and its relayer,
  Warp signature verification, Hardhat, viem and the Node runtime. ICM was checked for interface compatibility with
  Teleporter v1, not against a live relayer.
- Economic parameters (fee levels, collateral rates, cover caps, index thresholds) were checked for their bounds,
  not calibrated.
- Operational security (key storage, host hardening, monitoring) and legal or regulatory questions.
- Delivery measurement is probabilistic by design (T1, T2): the review checked that the gateway measures what it can
  observe, not that a provider runs the model it claims.

## 9. Follow-ups

Changes the fixes require outside the reviewed code, and open review items, as listed at `7b4f5fb`; items done since
are marked done. None is a high or critical finding.

- **Contracts**: an on-chain bound on the attested spot price (section 6). C21 is fixed (`baca081`).
- **Demo seed and scripts** (`contracts/scripts`): still open: pass separate registry and desk attestor keys in
  `deploy.ts` for non-local deploys (S7). Done: the seed's local providers post $150 (Lisbon Homelab's 33 D lots
  need $119.28; Ostrava's open-market asks $112.80 if all are taken); the end-to-end assertions now expect
  collateral to pay the 82% and 40% imbalances and the Fund to pay nothing; the market activity
  (`lib/activity.ts`, `lib/activityRunner.ts`) tops collateral up for the default exposure of the fills it plans,
  keeps prices above 70% of the exchange's reference price and inside the drift band, and skips a key without a
  reference price; the seed's simulated attestor no longer uses the last print (S1).
- **Web app and SDK**: done: the SDK's `collateralRequired` (`packages/sdk/src/dgt.ts`) has the exposure term and
  `fillExposure` sizes a fill as the exchange does, checked against the contract by `SdkParity.t.sol` and
  `packages/sdk/test/parity.test.ts`; the web app's trade ticket uses it (C1, C5). Done in the web app: a Request exit step
  and the exit window on the Assurance page (C3, C18, C21); the desk's "Back out of the match (bond to buyer)" calls
  `withdrawAfterMatch` (C9); `claimable(account)` with a Claim action (C10); the C12 checks and the 180-day
  `transferBy` cap in the match planner and listing form; the stolen-inventory minimum ask from the desk's floor
  parameters (C13); slices and active orders read in pages (C8, C14); the exposure term where the ticket and the
  Provide page compute required collateral (C1, C5); version 2 API keys bound to the chain and gateway, with
  revocation (S8).
- **Services and scripts**: done: the node agent (`services/node/src/orders.ts`) and the provider scan
  (`scripts/lib/providers.ts`) read active orders in pages (C8), and `tne-node ask` runs the exchange's collateral
  test, open exposure included, before it places an ask. Still unpaged, on demo books only: the market-activity
  runner (`contracts/scripts/lib/activityRunner.ts`) and the web app's e2e helpers. Done: the Fuji keeper
  co-signs a report only when its spot follows the S1 rule: an index spot must be one
  of the key's 48 newest published values, a VWAP spot the seller's position VWAP (whether the key had an index
  value at the moment the gateway priced the report cannot be read from the chain).
- **Documentation**: done: `docs/SPEC.md` §3, §4.1, §4.3–§4.6 and §9 describe the reviewed contracts and the
  seed's end state.

## Appendix: regression tests by finding

Solidity tests are in `contracts/test/`; run one file with `cd contracts && npx hardhat test solidity test/<file>`.
Gateway tests run with `pnpm --filter @tne/gateway test`.

| ID | Tests |
|---|---|
| C1 | `SecurityRegressionsExchange.t.sol`: `test_F1_tickPricedAskIsRefusedAgainstTheReference`, `test_F1_noReferencePriceNoPrimaryTrade`, `test_F1_tickPriceSelfDeal_needsTheWholeImbalanceAsCollateral`, `test_F1_fairPriceSelfDealIsNotProfitable`, `test_F1_repeatedClaimsDoNotDrainTheFund`, `test_F1_parallelClaimsNeedCollateralForEachPosition`, `testFuzz_F1_selfDealtDefaultNeverDrawsCover` |
| C2 | `SecurityRegressionsExchange.t.sol`: `test_F2_cheapPrimaryUnitsAreRefused`, `test_F2_honestBuyerOfADefaultingSellerIsMadeWhole` |
| C3 | `SecurityRegressionsVault.t.sol`: `test_F3_lpCannotRedeemSettleAndRedepositAtomically`, `test_F3_requestAfterTheReportStillBearsTheClaim` |
| C4 | `SecurityRegressionsExchange.t.sol`: `test_F4_withdrawingAfterAFailureReportLeavesTheImbalanceBehind` |
| C5 | `SecurityRegressionsExchange.t.sol`: `test_F5_buyIsRefusedWhileTheMakerIsUnderCollateralised` |
| C6 | `SecurityRegressionsExchange.t.sol`: `test_F6_adderFloorMinimumCollateralAndGraceAreBounded`; `CapacityExchange.t.sol`: `test_setParams_enforcesEveryBound`, `test_setParams_acceptsTheBoundaries` |
| C7 | `SecurityRegressionsExchange.t.sol` (`SecurityRegressionsTreasuryTest`): `test_F7_blockedTreasuryAccruesAndIsSweptLater` |
| C8 | `SecurityRegressionsExchange.t.sol`: `test_F8_activeOrderIdsInPages`, `test_F8_aPageIsCheapWhateverTheBookSize` |
| C9 | `SecurityRegressionsDesk.t.sol`: `test_F9_delistingAfterAFrontRunMatchReverts`, `test_F9_backingOutOfAMatchIsItsOwnCall` |
| C10 | `SecurityRegressionsDesk.t.sol` (`SecurityRegressionsDeskBlocklistTest`): `test_F10_refusalRefundsTheBuyerWhenTheSellerIsBlocked`, `test_F10_settleCompletesWhenTheSellerIsBlocked`, `test_F10_sellerExitsWhenTheBuyerIsBlocked` |
| C11 | `SecurityRegressionsDesk.t.sol`: `test_F11_rotatedAuthorityCannotApproveAnInFlightSlice`, `test_F11_removalBlocksAndRestoringTheSameKeyReopens`; `CommitmentDesk.t.sol`: `test_submitConsent_aRotationBlocksSlicesListedUnderTheOldAuthority`, `test_submitConsent_slicesListedAfterARotationFollowTheNewAuthority` |
| C12 | `SecurityRegressionsDesk.t.sol`: `test_F12_noMatchWithoutTheListingAuthority`, `test_F12_noMatchWhileTheSellersKybIsRevoked`, `test_F12_transferByIsAtMostSixMonthsOut` |
| C13 | `SecurityRegressionsDesk.t.sol`: `test_F13_floorAppliesOnlyToAFreshOfficialValue`, `test_F13_governanceCanSwitchTheFloorOff`, `test_F13_floorParamsAreBounded` |
| C14 | none (accepted risk) |
| C15 | `SecurityRegressionsExchange.t.sol`: `test_F15_selfDealAtTheTickIsRefused`, plus the C1 tests |
| C16 | `SecurityRegressionsIndex.t.sol`: `test_F16_aWalkOf29PercentPerPeriodIsHeld`, `test_F16_slowWalkIsHeldOnceTheCumulativeDriftPassesTheBand`, `test_F16_releaseConfirmsANewLevelAndTheReferenceMovesOn` |
| C17 | `SecurityRegressionsIndex.t.sol`: `test_F17_anAddressEntityCannotBeClaimed`, `test_F17_anUnqualifiedRegistrantKeepsItsOwnEntity`, `test_F17_attestorLinkedWalletsCountAsOneSeller` |
| C18 | `SecurityRegressionsVault.t.sol`: `test_F18_fastLpCannotEscapeAKnownClaim`, `test_F18_windowClosesAndReceivedSharesWaitForANewRequest`, `test_F18_exitParamsAreBounded` |
| C19 | `SecurityRegressionsIndex.t.sol`: `test_F19_releaseInTheBroadcastSecondIsRefusedAndOneSecondLaterPropagates` |
| C20 | `SecurityRegressionsVault.t.sol`: `test_F20_capAbsoluteIsBounded`; `SecurityRegressionsExchange.t.sol`: `test_F20_unitsMintedOutsideATradeCannotDrawOnThePool` |
| C21 | `SecurityRegressionsVault.t.sol`: `test_F21_sharesSentToAnLpNeverCancelItsExit`, `test_F21_aRequestCoversOnlyTheSharesHeldWhenItWasMade`, `testFuzz_F21_aWindowLetsOutTheRequestedSharesLessThoseThatLeft` |
| S1 | `services/gateway/test/security.test.ts` › "F1: a single print never sets the spot of a delivery report" (2 tests); `services/gateway/test/units.test.ts` › "spot price, probe speed and phases" |
| S2 | `services/gateway/test/security.test.ts` › "F2: buyers cannot book a shortfall against a seller that delivered" (6 tests); `services/node/test/client.test.ts` › "a request the backend refuses (HTTP 400) is reported as rejected; other failures are not" |
| S3 | `services/gateway/test/security.test.ts` › "F3: the gateway measures what a node delivered instead of believing it" (6 tests); `services/gateway/test/units.test.ts` › "usage a node reports is billed at most at what the gateway observed; impossible reports are flagged" |
| S4 | `services/gateway/test/security.test.ts` › "F4: a transferred unit stops entitling its previous holder at once" |
| S5 | `services/gateway/test/security.test.ts` › "F5: a node login is bound to the gateway the node dialed and its chain"; `services/gateway/test/gateway.test.ts` › "refuses a login signed for another gateway or another chain"; `packages/sdk/test/nodeProtocol.test.ts` › "login message is the exact SPEC text, names the gateway and chain, and verifies only for them" |
| S6 | `contracts/test/deployAll.security.test.ts` › "deployAll in l1 mode takes the ICM blockchain IDs from the chains" (3 tests) |
| S7 | `contracts/test/deployAll.security.test.ts` › "deployAll can keep the oracle attestors apart from the registry and desk attestors" |
| S8 | `services/gateway/test/security.test.ts` › "F8: API keys name their gateway and chain, buyers can revoke them, and live at most 90 days" (3 tests); `packages/sdk/test/apiKey.test.ts` › "bound keys (v2) and revocations" (4 tests) |
