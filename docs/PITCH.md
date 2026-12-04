# Exchange of AI — pitch

**Exchange of AI matches, Avalanche settles.** · Company sentence: *We build the price of compute.*

## One line
We are building a non-custodial market for AI compute on Avalanche: anyone with a GPU, a Mac or a data
center sells standardized, graded inference throughput for USDC; delivery is measured and settled by
contract; every trade becomes a print in an on-chain reference price for compute.

## Thirty words
AI capacity is bought in advance, by contract, with no standard unit, no recourse and no reference price.
Exchange of AI standardizes it, escrows payment on Avalanche, measures delivery, and settles shortfalls automatically.

## One hundred words
AI compute is now bought the way power is — in advance, by contract — but it trades like nothing: the
same H100 hour is published at $2.19 to $11.06 across providers (5.05×), unused enterprise commitments
expire, and a person with an idle GPU has no credible way to sell it. Exchange of AI defines a standard
contract (graded throughput by region and data class), sells it as an ERC-1155 token for USDC in one
atomic transaction, routes the buyer's OpenAI-compatible requests to the seller's node, and settles
delivery on Avalanche: sellers are paid for what they delivered, buyers are refunded plus an imbalance
payment for what they did not receive.

## The problem (who has it)
- **Buyers** need reserved, region- and data-class-specific inference throughput at a known price, and
  have no recourse when a seller under-delivers or quietly substitutes a cheaper model.
- **Providers** — from a homelab with one RTX 4090 to a neocloud — cannot sell forward capacity to
  strangers: no standard unit, no trusted counterparty, no collateral market.
- **Companies with unused AI commitments** forfeit them; provider terms forbid simply handing them on.
  The economic pool of committed capacity that goes unused is estimated at $5.5–8.1B a year (estimate,
  2026), of which about $0.5–1.5B is transferable under today's terms (estimate).
- **Everyone** prices compute without a transaction-based reference: published series are largely built
  from providers' own list prices. CME announced H100/B200 rental index futures on 5 Oct 2026, pending
  regulatory review — listed contracts will settle against somebody's price series.

## What we built (testnet)
1. **DGT contract**: 10,000 dTPM (normalized tokens per minute) of grade G throughput, hub R, data class D,
   over window W (hour → quarter). One ERC-1155 id per series.
2. **Atomic DvP** in USDC: payment → contract escrow, units → buyer, same transaction. Sellers post
   collateral (20% local / 10% data-center of open notional).
3. **Measured delivery**: an OpenAI-compatible gateway routes requests to sellers' nodes (`tne-node` with
   Ollama, vLLM, llama.cpp), meters normalized tokens, probes availability against grade floors; an
   attestor committee signs EIP-712 delivery reports.
4. **Imbalance settlement** (doc 04 §6.2): undelivered notional back to buyers plus
   `S × (max(0, P_spot − P_k) + A)` from seller collateral, then from the ERC-4626 Delivery Assurance Fund.
5. **Commitment Desk**: consent-gated transfer of corporate AI commitments (ERC-721 slices), the full
   intake → printed lifecycle, escrow refunded on every exit.
6. **Compute Price Index**: arm's-length prints, IOSCO Principle 7 sufficiency flags, outlier holds,
   Chainlink-compatible feeds; broadcasting from the T&E L1 to C-Chain over ICM runs on a local devnet.

Deployed: the contracts above on Avalanche Fuji C-Chain, source-verified (README section 3). Not deployed:
the L1 and ICM, and a public gateway (delivery measurement and settlement run on the local stack).

## Why Avalanche
- **C-Chain** for USDC liquidity, wallets (Core), explorers (Snowtrace) and composability: the index is
  readable by any C-Chain protocol through an `AggregatorV3Interface` feed.
- **An Avalanche L1** for the venue (designed, not deployed yet): allowlisted participants (KYB-cleared), a
  fee market tuned for high-frequency delivery attestations, validators drawn from the providers whose
  obligations it settles.
- **ICM** would connect them: USDC bridged in, index points broadcast out (local devnet today). The same pattern regulated venues
  use — a permissioned execution environment interoperating with a public network.

## Why now
- Inference became the majority of AI infrastructure spend in 2026 (estimate) and is bought through
  long commitments; specific SKU prices now move up as well as down.
- 1 Feb 2027: Azure reservations for services covered by savings plans become non-exchangeable except
  for one final exchange (Microsoft policy) — a dated reason for holders to act.
- Listed-contract venues and the US regulator (CFTC request for comment, Aug 2026) have started to treat
  compute as a commodity; whoever publishes trustworthy transaction prices sets the vocabulary.

## Business
Success-only fees on settled flow (DGT: 6% buyer + 3% seller of delivered notional, 0.8% of it funding the
Assurance Fund; Desk: 8–10% of face), the Register (measurement SaaS) and, later, index data licensing.
See `docs/BUSINESS.md`.

## Team commitment
Two founders, Istanbul. The off-chain product (register, desk, transfer flow) was built over 2026; this
hackathon put settlement, collateral and the index on-chain. After the hackathon: Fuji L1 pilot with
three local and two data-center providers, audit, then a mainnet C-Chain launch of the index feed.
