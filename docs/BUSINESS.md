# Exchange of AI — business plan (hackathon edition, 3 Dec 2026)

> Claims rule: we say "we are building" / "we have built". Nothing here is live on a mainnet. Figures marked
> *estimate* are derived from the T&E research corpus (doc 02 §2) and are not verified market data; figures
> marked *plan* come from the T&E financial model v2.1 (14 Sep 2026, Scenario A) and are not results.

## 1. What we sell, to whom

| Customer | Pays for | How we charge |
|---|---|---|
| Buyer of capacity | Reserved, graded, region- and class-specific throughput with automatic recourse | 6% of notional on primary trades (0.4% of it to the Assurance Fund) |
| Provider (local or data-center) | A credible counterparty, a standard unit, collateral that is returned when it delivers | 3% of **delivered** notional (success-only; 0.4% to the Fund) |
| Holder of an unused AI commitment | Recovering value from capacity it will not consume, with provider consent | Desk 10% / RFQ 8% / Posted 8% + 2% buyer — success-only, nothing on refused, expired or failed transfers |
| Secondary traders | Liquidity before and during the window | 0.5% each side on resale |
| Companies managing AI spend | Measurement (the Register): what is committed, what will lapse, when | SaaS from $3,500 / month (T&E plan) |
| Price-data users (procurement, risk, venues, DeFi) | A transaction-based reference price with disclosed sufficiency | Feed and data licensing once sufficiency holds |

## 2. Unit economics (from the deployed rulebook)

**Data-center sale, 100 M-window G2 lots at $3.00 / M dTok** (1 lot = 10,000 dTPM × 43,200 min = 432 M dTok):

| Line | Amount |
|---|---|
| Notional (100 × $1,296) | $129,600.00 |
| Buyer pays (notional + 6%) | $137,376.00 |
| Seller collateral locked during the window (10%) | $12,960.00 |
| At 100% delivery — seller receives (− 3%) | $125,712.00 |
| Venue fees net of levy | $10,627.20 (8.2%) |
| Delivery Assurance Fund levy (0.4% + 0.4%) | $1,036.80 |
| At 82% delivery — buyers receive back | $23,328.00 undelivered + $3,499.20 imbalance (7,776 M dTok × $0.45 adder) from collateral |

**Local provider, one RTX-class node qualified G4, 2 H lots every hour at $0.62 / M dTok:** H lot =
600,000 dTok → $0.372; 48 lots a day → $17.86 / day before the 3% seller fee; minimum collateral $25.
A Mac or GPU owner sells real capacity with a $25 bond instead of a sales team.

## 3. Market (estimates, lead with the smaller number)

| Layer | Figure | Status |
|---|---|---|
| Committed AI capacity transferable under today's terms | $0.5–1.5B / year | estimate (doc 02 §2.3) — "the number that binds" |
| Committed AI capacity that goes unused | $5.5–8.1B / year | estimate (doc 02 §2.2) |
| Inference economy, 2026 | ~$85B | corpus figure (doc 06 §3) |
| H100 80GB hourly price dispersion across providers | $2.19–$11.06 (5.05×) | published prices |
| Cloud spend wasted, 2026 | 29% | Flexera 2026 (provisioning waste, not forfeited commitments) |

The DeFi design adds a supply side the fiat plan did not have: **local open-weight capacity** (personal
GPUs and Macs running DeepSeek, Qwen, GLM, Kimi, gpt-oss, Gemma), sold at G3–G4 under the Attested
verification track (weights digest + TEE quote), with small collateral and an assurance backstop.

## 4. What going on-chain changes (versus the fiat plan of record)

| Fiat plan (2026 corpus) | On Avalanche |
|---|---|
| "No escrow": cash had to move buyer → seller at execution through a licensed processor, because a balance held in T&E's name is money transmission | The **contract** escrows; T&E never holds funds, keys or capacity. Refunds and imbalance payments are automatic, not claims |
| Delivery Assurance Fund on T&E's balance sheet | An ERC-4626 fund anyone can underwrite; levies and cover are public |
| Reference price published by an administrator from private records | Every print, flag and publication is on-chain and reproducible; feeds are Chainlink-compatible |
| Standardized venue (Layer 2·2) planned for year 3 | Deployed on Avalanche Fuji (testnet) on 4 Dec 2026, for local and data-center capacity alike |
| KYB enforced by onboarding forms | Planned: the L1 transaction allowlist (the L1 is not deployed yet; on Fuji, KYB is a desk-level clearance by the attestor) |

## 5. Plan (T&E model v2.1, Scenario A — plan, not results)

| USD | Year 1 | Year 2 | Year 3 | Year 4 |
|---|---|---|---|---|
| Total revenue | 335,868 | 2,103,426 | 8,398,857 | 24,191,381 |
| Gross margin | 67.5% | 73.5% | 80.4% | 83.4% |
| EBITDA | (592,051) | (1,824,997) | (871,799) | 7,433,722 |

First sustained EBITDA-positive month: M33 (plan). The model predates the on-chain venue and carries no
revenue for local capacity; the on-chain design removes the payment-processor cost line and brings the
standardized venue forward. We will re-run the model with the testnet pilot's measured fill rates before
quoting a revised plan.

## 6. Go-to-market
1. **Dec 2026 – Feb 2027 — Fuji pilot.** Three local providers (open-weight models via `tne-node`) and two
   data-center providers sell H/D lots to five pilot buyers; testnet index published hourly; node agent
   open-sourced. Success metric: 30 consecutive daily index points flagged SUFFICIENT.
2. **Mar – May 2027 — audit and L1.** External audit of the contracts; T&E Compute L1 on Fuji with PoA
   validators (T&E + two data-center providers); USDC bridged over ICM; index mirrored to C-Chain.
3. **Jun 2027 — mainnet.** Index feed and Commitment Desk on C-Chain mainnet; venue on the L1 with
   KYB-cleared participants. Turkey is the beachhead for commitment holders (in-person access, existing
   Azure/AWS/GCP commitments); EUW is the first hub for data-center sellers.
4. **H2 2027 — price data.** License the index once sufficiency has held for a full quarter.

## 7. Risks and how they are handled
| Risk | Handling |
|---|---|
| Model substitution by sellers | Attested track (weights digest + TEE quote) for open weights; statistical probes for closed models; deranking and suspension on-chain |
| Oracle / attestor collusion | M-of-N EIP-712 committee, evidence hashes on-chain, independent attestors before mainnet; reports are per seller and bounded by collateral and the cover cap |
| Index manipulation (wash trades) | Related-entity exclusion, pair ≤ 40%, seller ≤ 30%, buyer ≤ 20%, outlier hold ±30%, carry-forward on thin data |
| Regulatory classification of forward capacity contracts | Physically delivered service contracts, no leverage, no margin; a KYB allowlist on the planned L1; TRC book in a TRY token; counsel review before mainnet |
| Provider terms forbid assignment | The Desk only executes with the provider's signed consent; refused or failed transfers refund in full |

## 8. Commitment after the hackathon
The founders have been working on T&E through 2026 (research and an off-chain prototype); the code in this
repository was written during the hackathon. The pilot in §6.1 starts the week after the hackathon; the
testnet deployment, the hourly keeper and the open-source node agent stay up and public.
