<p align="center"><img src="apps/web/public/brand/lockup-solid.svg" alt="Exchange of AI" height="56"></p>

# Exchange of AI — the market for AI compute, settled on Avalanche

> **Continuing this work?** Start with [docs/HANDOFF.md](docs/HANDOFF.md): the project's state, the founder's remaining steps and the engineering work left, in priority order.

**Exchange of AI matches, Avalanche settles.** A non-custodial market where anyone — a person with a GPU or
a Mac, or a data center — sells standardized, graded AI inference throughput for USDC; delivery is measured
and settled by contract; every trade becomes a print in an on-chain reference price for compute.

*Company: T&E (Token and Exchange) — we build the price of compute.* Built for the Avalanche DeFi Hackathon
(4Vision × team1 Türkiye), December 2026. Testnet software; not audited.

| | |
|---|---|
| Live demo | https://cagancaliskan.github.io/defi-tne/ |
| Video (2:30) | recorded with `pnpm demo:video` from the shot list in `docs/DEMO-SCRIPT.md`; voice-over (English, Turkish) in `docs/VOICEOVER.md` |
| Contracts | [Deployments](#deployments) · `docs/DEPLOYMENTS.md` |
| Docs | [Spec](docs/SPEC.md) · [Pitch](docs/PITCH.md) · [Business plan](docs/BUSINESS.md) · [Design](docs/DESIGN.md) · [L1 on Fuji](docs/L1.md) · [L1 design](l1/README.md) · [Threat model](docs/THREAT-MODEL.md) · [Submission](docs/SUBMISSION.md) |

## The problem
- AI capacity is bought in advance, by contract — but the same H100 80GB hour is published at **$2.19 to
  $11.06** across providers (5.05×). There is no standard unit to compare or trade.
- Buyers of reserved inference have **no recourse** when a seller under-delivers or substitutes a cheaper model.
- People and data centers with idle capacity **cannot sell it forward** to strangers: no counterparty, no collateral market.
- Companies **forfeit AI commitments** they will not use (estimated $5.5–8.1B a year of committed capacity goes unused; estimate).
- There is **no transaction-based reference price** for compute; listed futures (announced Oct 2026, pending regulatory review) will settle against somebody's series.

## The solution
| Piece | What it does | On-chain |
|---|---|---|
| **DGT capacity contract** | 10,000 dTPM (normalized tokens per minute) of grade G1–G4 throughput, hub USE/EUW/TRC, data class D0–D3, over an hour → quarter | `CapacityToken` (ERC-1155, one id per series) |
| **Exchange** | Order book; buyer's USDC goes to escrow in the same transaction that mints units (DvP); sellers post collateral (20% local / 10% data-center) | `CapacityExchange` |
| **Measured delivery** | OpenAI-compatible gateway routes requests to sellers' nodes (`tne-node`: Ollama, vLLM, llama.cpp), meters tokens, probes availability; attestor committee signs results | `DeliveryOracle` (M-of-N EIP-712) |
| **Imbalance settlement** | Sellers are paid for what they delivered; buyers get the rest back **plus** `S × (max(0, P_spot − P_k) + A)` from seller collateral, then from the fund | `CapacityExchange.settleSeller`, `SettlementKeeper` (Chainlink Automation API) |
| **Delivery Assurance Fund** | 0.4% levy on both sides of every trade; covers what collateral cannot | `AssuranceVault` (ERC-4626) |
| **Commitment Desk** | Consent-gated transfer of unused corporate AI commitments, full lifecycle intake → printed, escrow refunded on any exit | `CommitmentDesk` (ERC-721 title) |
| **Compute Price Index** | Arm's-length prints → periodic points with IOSCO Principle 7 sufficiency flags, outlier holds, carry-forward | `ComputePriceIndex`, `IndexFeed` (AggregatorV3Interface) |
| **Avalanche L1 + ICM** | Venue on the T&E Compute L1 (allowlisted participants), USDC bridged from C-Chain, index broadcast to C-Chain | `l1/`, `SettlementTokenHome/Remote`, `IndexBroadcaster` → `IndexMirror` |

**Who it is for:** local GPU/Mac owners · data-center providers · AI buyers (startups, enterprises,
researchers, individual developers) · companies with unused AI commitments · liquidity providers
underwriting delivery · DeFi protocols that need a price for compute.

## How a trade flows
```mermaid
sequenceDiagram
  participant P as Provider (tne-node)
  participant X as CapacityExchange
  participant B as Buyer
  participant G as Gateway + attestor
  participant O as DeliveryOracle
  P->>X: placeAsk(series, price, lots) — collateral reserved
  B->>X: buy(ask, lots) — USDC → escrow, ERC-1155 units → buyer (one tx)
  B->>G: POST /v1/chat/completions (API key = wallet signature)
  G->>P: route job over WebSocket, meter dTok, probe availability
  G->>O: submitReport(series, seller, deliveredBps) — EIP-712, M-of-N
  X->>P: settleSeller → paid for delivered notional (− 3%)
  X->>B: buyer pool ← refund + imbalance (collateral, then Assurance Fund) → redeem
```

## Quickstart (local, no wallet needed)
Prerequisites: Node 22, pnpm 10.

```bash
pnpm install
```
```bash
pnpm build
```
```bash
pnpm test
```
```bash
pnpm dev
```
`pnpm dev` starts a local chain, deploys and seeds the protocol (providers, buyers, history, a settled
series, desk slices), the gateway, a mock provider node, the keeper and the web app at
http://127.0.0.1:5173. Use the **demo-account switcher** (top right) to act as a provider, a buyer, an LP,
ops or the (simulated) consent authority; **Fast-forward** on the Network page moves chain time.

```bash
pnpm e2e
```
runs the whole flow headless (buy → API call → delivery report → settle → redeem; desk slice to Printed).

## Sell capacity from your own machine
```bash
ollama pull qwen2.5:7b
pnpm --filter @tne/node start -- register --kind local --region EUW --name "My homelab" --model qwen2.5:7b
pnpm --filter @tne/node start -- collateral deposit 50
pnpm --filter @tne/node start -- serve --backend ollama --model qwen2.5:7b
```
See `services/README.md` for vLLM / llama.cpp / any OpenAI-compatible backend.

## Use capacity you bought
Generate an API key on the **Use** page (a wallet signature, never stored), then:
```bash
curl http://127.0.0.1:8787/v1/chat/completions -H "Authorization: Bearer $TNE_KEY" -H "Content-Type: application/json" -d '{"model":"auto","messages":[{"role":"user","content":"Hello"}]}'
```

## Deploy
- **Fuji (one click):** add the repository secret `FUJI_DEPLOYER_KEY` (a Fuji-funded key), then run the
  **Deploy to Fuji** action. Addresses are committed to `packages/sdk/deployments/43113.json`,
  `docs/DEPLOYMENTS.md` and the table below; the **Pages** action publishes the live demo.
- **From a terminal:** `RPC_URL=https://api.avax-test.network/ext/bc/C/rpc DEPLOYER_KEY=… pnpm --filter @tne/contracts run deploy`
- **Avalanche L1 (Fuji):** create it with `docs/L1.md`, then run the **Deploy to our Avalanche L1** action
  (every contract on the L1, single-chain mode). The two-chain design over ICM (`DEPLOY_MODE=l1`) is in
  `l1/README.md`; `pnpm dev:multichain` runs it locally.

## Deployments
<!-- deployments:start -->
### Avalanche Fuji C-Chain — chain 43113

Deployed 2026-12-04T05:43:09.902Z at block 62065932 by [`0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4`](https://testnet.snowtrace.io/address/0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4) (mode `single`).

| Contract | Address |
|---|---|
| USDC | [`0x05bED18a10212912672EF77Ecb8841CBc06Cda47`](https://testnet.snowtrace.io/address/0x05bED18a10212912672EF77Ecb8841CBc06Cda47) |
| ProviderRegistry | [`0x7D4B44Cdf5696Bdb94999f9A3Fe5eAE4e802bC2c`](https://testnet.snowtrace.io/address/0x7D4B44Cdf5696Bdb94999f9A3Fe5eAE4e802bC2c) |
| CapacityToken | [`0x1C067eaE8b91FD133bde3c9f89d19A74102484AF`](https://testnet.snowtrace.io/address/0x1C067eaE8b91FD133bde3c9f89d19A74102484AF) |
| DeliveryOracle | [`0xc8D9FA4C7f7F6e0323F3D684f0E939b868405FF0`](https://testnet.snowtrace.io/address/0xc8D9FA4C7f7F6e0323F3D684f0E939b868405FF0) |
| ComputePriceIndex | [`0x69F6c74a343348B7EF01e81c547Ae212a2C76b2d`](https://testnet.snowtrace.io/address/0x69F6c74a343348B7EF01e81c547Ae212a2C76b2d) |
| AssuranceVault | [`0x369aBF67c9C76323907bfB4df86bC3599796D40d`](https://testnet.snowtrace.io/address/0x369aBF67c9C76323907bfB4df86bC3599796D40d) |
| CapacityExchange | [`0x1bD3069F4D4d6c695696E833a9a78785D4d031F0`](https://testnet.snowtrace.io/address/0x1bD3069F4D4d6c695696E833a9a78785D4d031F0) |
| CommitmentDesk | [`0x51747769dC6978b06cC1f911E4fBD7F11E9405FB`](https://testnet.snowtrace.io/address/0x51747769dC6978b06cC1f911E4fBD7F11E9405FB) |
| SettlementKeeper | [`0xC38731D0DB59C78c79A5660F775E667a4f65F9F6`](https://testnet.snowtrace.io/address/0xC38731D0DB59C78c79A5660F775E667a4f65F9F6) |
| IndexFeed DGT.G1.USE.D2 (AggregatorV3) | [`0xB8bA4952A74B0b89dDc75600E784665693561A37`](https://testnet.snowtrace.io/address/0xB8bA4952A74B0b89dDc75600E784665693561A37) |
| IndexFeed DGT.G2.EUW.D2 (AggregatorV3) | [`0x73989BA6F26f75C8bd94A70C98a32aCb9d048dE6`](https://testnet.snowtrace.io/address/0x73989BA6F26f75C8bd94A70C98a32aCb9d048dE6) |
| IndexFeed DGT.G3.EUW.D1 (AggregatorV3) | [`0xb9704eBA962aDF94E77CAbF08E8f91e369Ba6132`](https://testnet.snowtrace.io/address/0xb9704eBA962aDF94E77CAbF08E8f91e369Ba6132) |
| IndexFeed DGT.G4.EUW.D0 (AggregatorV3) | [`0xa8835C9e5eC714aE53489c22A052889f1274F471`](https://testnet.snowtrace.io/address/0xa8835C9e5eC714aE53489c22A052889f1274F471) |
| IndexFeed SLICE.PTU.AZURE-OPENAI (AggregatorV3) | [`0x2A347041A30190766873Ccc09076438A6d2CAE03`](https://testnet.snowtrace.io/address/0x2A347041A30190766873Ccc09076438A6d2CAE03) |

<!-- deployments:end -->

## Repository
| Path | Contents |
|---|---|
| `contracts/` | Solidity 0.8.28 + OpenZeppelin 5 (Hardhat 3); tests: unit, fuzz, invariant (Solidity) and lifecycle (TypeScript); deploy, seed and keeper scripts |
| `packages/sdk/` | Shared TypeScript: ABIs, deployments, rulebook math, dTok normalization, EIP-712, API keys |
| `services/gateway/` | OpenAI-compatible gateway, metering, probes, attestor |
| `services/node/` | `tne-node` provider agent (Ollama, OpenAI-compatible servers, mock) |
| `services/keeper/` | Series listing, index publication, settlement, ICM relay (local) |
| `apps/web/` | dApp (Vite + React + wagmi/viem) |
| `l1/` | T&E Compute L1 genesis, scripts and guide |
| `docs/` | Spec, pitch, business plan, design system, threat model, submission |
| `previous/` | Earlier T&E research and product work this project builds on |

## Rulebook in one table
| | |
|---|---|
| Price | USDC per million dTok |
| Lot | 10,000 dTPM over the window (H lot at $3.00 = $1.80; 30-day lot = $1,296) |
| Fees | Primary 6% buyer + 3% seller on delivered notional; resale 0.5% each side; 0.4% each side to the Assurance Fund |
| Collateral | the largest of 20% local / 10% data-center of open notional, the minimum $25 / $5,000, and the open default exposure (each fill: `lots × lotDTok × (max(0, R − P) + A) / 1e6` at the reference price R) |
| Imbalance | `A = max(15% × P_spot, $0.25)`, `IP = max(0, P_spot − P_k) + A`, `Pay = S/1e6 × IP` |
| Index sufficiency | n ≥ 5, pairs ≥ 3, pair ≤ 40%, seller ≤ 30%, buyer ≤ 20%; outlier hold ±30% |

## License
MIT — see `LICENSE`.
