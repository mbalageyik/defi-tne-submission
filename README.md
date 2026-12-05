<p align="center"><img src="apps/web/public/brand/lockup-solid.svg" alt="Exchange of AI" height="56"></p>

# Exchange of AI

**A non-custodial market on Avalanche where GPU and Mac owners and data centers sell standardized, graded AI inference capacity for USDC to AI buyers, with delivery measured and settled by contract.**

Company: T&E (Token and Exchange). Testnet software, not audited. Continuing the work? Start with
[docs/HANDOFF.md](docs/HANDOFF.md).

---

## 1. At a glance

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Challenge / track** | Trading & Liquidity (`trading`), Real-World Assets (`rwa`), DeFi Infrastructure & Risk (`infra`) |
| **Short description** | AI compute is bought in advance by contract, with no standard unit, no recourse when a seller under-delivers and no transaction-based price. We built an order-book market for graded inference capacity (ERC-1155) with delivery-versus-payment escrow, seller collateral, an ERC-4626 assurance fund, a consent-gated desk for unused corporate AI commitments and an on-chain compute price index, deployed and source-verified on Avalanche Fuji. |
| **Repository** | https://github.com/mbalageyik/defi-tne-submission (fork of [Zireaelst/defi-hackathon-template](https://github.com/Zireaelst/defi-hackathon-template)) |
| **Live demo** | https://cagancaliskan.github.io/defi-tne/ (reads and writes the Fuji contracts below; connect Core or MetaMask on Fuji) |
| **Demo video** | Not recorded yet: the team adds the public link here and in `hackathon.json` → `links.demoVideo` before submitting (script: [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md)) |
| **Pitch deck** | N/A (the pitch text is [docs/PITCH.md](docs/PITCH.md)) |
| **Network** | Avalanche Fuji (43113) |
| **L1 bonus claimed** | No. An L1 design and deploy workflow exist, but no L1 is running (section 3.3) |
| **Tech stack** | Solidity 0.8.28, OpenZeppelin 5, Hardhat 3, TypeScript, viem, wagmi, React 19, Vite 7, Hono |
| **Team** | Çağan Çalışkan, Mehmet Buğra Alageyik ([Team](#14-team)) |
| **Status** | Partially working: trading, collateral, the assurance fund, the commitment desk and the index run on Fuji; delivery measurement and seller settlement run on the local stack only (section 13) |

## 2. Event partner technologies

**Partner(s) of this event:** Avalanche (main). DT Cloud and Boundless (supporters).

**Did you use the partner's products?** Avalanche: yes (Fuji C-Chain, Snowtrace/Routescan verification, Core
wallet support, the Builder Console guide for the planned L1). DT Cloud and Boundless: no; nothing in the
product needed them.

**What Avalanche does in this product:** the C-Chain contracts are the venue. They hold buyers' USDC in escrow
in the same transaction that mints capacity units (delivery versus payment), hold seller collateral and the
Delivery Assurance Fund, pay sellers and refund buyers at settlement, run the Commitment Desk escrow, and
record every arm's-length trade as a print in the Compute Price Index, which other C-Chain contracts read
through `AggregatorV3Interface` feeds. A buy, its collateral check and its index print happen in one
transaction.

**What you would lose on another EVM chain:** today, little beyond Fuji's fast finality and the C-Chain
ecosystem (Core, Snowtrace, USDC on C-Chain): the contracts are standard EVM. What we design for and have not
deployed yet is an Avalanche L1 for the venue (permissioned, KYB-cleared senders and its own fee market) that
talks to C-Chain over ICM: the code (`contracts/contracts/icm`, `l1/`) runs on a local two-chain devnet only.

| Partner | Product | What it does in your project | How central is it? |
|---|---|---|---|
| Avalanche | C-Chain (Fuji) | Hosts all 14 contracts: escrow, collateral, settlement, fund, desk, index and feeds | Core (the project does not work without it) |
| Avalanche | Snowtrace / Routescan | Source verification of every contract; explorer links from the app's Network page | Supporting |
| Avalanche | Core wallet | The app offers Core first and can add the Fuji network to it | Supporting |
| Avalanche | ICM (Teleporter) and Avalanche L1 (Subnet-EVM) | Two-chain design: USDC bridged to the L1, index points broadcast to C-Chain. Local devnet only, with a mock messenger | Minor (not deployed) |
| Avalanche | Builder Console | Step-by-step L1 creation guide for the team ([docs/L1.md](docs/L1.md)); not run yet | Minor (not deployed) |

**Bonus tasks attempted:** None. The L1 bonus is not claimed: no L1 is running.

## 3. Onchain deployments

All 14 contracts were deployed on Avalanche Fuji on 4 Dec 2026 between 05:38 and 05:43 UTC by
`0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4`, after kickoff, and their sources are verified on Routescan
(Snowtrace). Each address has code; each deploy transaction succeeded and created exactly that address.

### 3.1 Contracts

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

The table above is generated from `packages/sdk/deployments/43113.json` by `scripts/write-deployments-table.mjs`.
Purpose, deploy transaction and source verification of each contract:

| Network | Contract / purpose | Address | Explorer link | Verified source |
|---|---|---|---|---|
| Avalanche Fuji | MockUSDC (tUSDC): test settlement token, 6 decimals, public faucet | `0x05bED18a10212912672EF77Ecb8841CBc06Cda47` | [deploy tx](https://testnet.snowtrace.io/tx/0x32decba1b1a815e0ebf5f8081e10cf8ef70e9d765eeaeeda8e9913336651b8c8) | Yes |
| Avalanche Fuji | ProviderRegistry: providers, grades, regions, data classes, entities | `0x7D4B44Cdf5696Bdb94999f9A3Fe5eAE4e802bC2c` | [deploy tx](https://testnet.snowtrace.io/tx/0x505566c687188c1b4dc5a5c98ac2d724c82e03d11a427cd8d5fa34a13c5140af) | Yes |
| Avalanche Fuji | CapacityToken: ERC-1155 capacity units, one id per series | `0x1C067eaE8b91FD133bde3c9f89d19A74102484AF` | [deploy tx](https://testnet.snowtrace.io/tx/0xdcd580f36af9f02104126877dd0f1f3a8934834794cf97b603f22cdca6da9819) | Yes |
| Avalanche Fuji | DeliveryOracle: M-of-N EIP-712 delivery reports | `0xc8D9FA4C7f7F6e0323F3D684f0E939b868405FF0` | [deploy tx](https://testnet.snowtrace.io/tx/0x8ff0c71f106ba5edfb1831ef427db63a6525d30fb8272adc5f937669dfb779e9) | Yes |
| Avalanche Fuji | ComputePriceIndex: prints, hourly points, sufficiency and hold flags | `0x69F6c74a343348B7EF01e81c547Ae212a2C76b2d` | [deploy tx](https://testnet.snowtrace.io/tx/0x831d76f6951f16e4f2196cfb6d3a92115be090be66036a972d0f620a38c78c30) | Yes |
| Avalanche Fuji | AssuranceVault: ERC-4626 Delivery Assurance Fund | `0x369aBF67c9C76323907bfB4df86bC3599796D40d` | [deploy tx](https://testnet.snowtrace.io/tx/0xc0b60fceedfda3bd6c944639f80202fcabef86e9be214c2537e3a63b3454ec99) | Yes |
| Avalanche Fuji | CapacityExchange: order book, DvP escrow, collateral, settlement | `0x1bD3069F4D4d6c695696E833a9a78785D4d031F0` | [deploy tx](https://testnet.snowtrace.io/tx/0x804dd01d2f60364c0ab3b8cf5448a01ea253b9d07f2b0ee4da99db05acd82325) | Yes |
| Avalanche Fuji | CommitmentDesk: consent-gated transfer of AI commitments (ERC-721 slices) | `0x51747769dC6978b06cC1f911E4fBD7F11E9405FB` | [deploy tx](https://testnet.snowtrace.io/tx/0xb280101609bb23ae9f0cf6ecbbb2cebbab5df9036e5c4a7b59f7f237d9cc9479) | Yes |
| Avalanche Fuji | SettlementKeeper: Chainlink Automation-compatible settlement upkeep | `0xC38731D0DB59C78c79A5660F775E667a4f65F9F6` | [deploy tx](https://testnet.snowtrace.io/tx/0x070d9ee8380540ff8b5067f4ee6c46d060d9dd3b8a8925d4e3386b0a81fb9d43) | Yes |
| Avalanche Fuji | IndexFeed DGT.G1.USE.D2: AggregatorV3 view of one index key | `0xB8bA4952A74B0b89dDc75600E784665693561A37` | [deploy tx](https://testnet.snowtrace.io/tx/0x4cd18a75b75484286f25f31a07f128532423d70abb7330e1b57b1cc80111b704) | Yes |
| Avalanche Fuji | IndexFeed DGT.G2.EUW.D2 | `0x73989BA6F26f75C8bd94A70C98a32aCb9d048dE6` | [deploy tx](https://testnet.snowtrace.io/tx/0xa1f7ae8216c6ebc7555eeaa6ae44597ac69d0973138e3bbb7c3f46bf2476d953) | Yes |
| Avalanche Fuji | IndexFeed DGT.G3.EUW.D1 | `0xb9704eBA962aDF94E77CAbF08E8f91e369Ba6132` | [deploy tx](https://testnet.snowtrace.io/tx/0x7d3065783d1aafd49befa24790464640db2b9d921a6d5489ac8356b9ee79b267) | Yes |
| Avalanche Fuji | IndexFeed DGT.G4.EUW.D0 | `0xa8835C9e5eC714aE53489c22A052889f1274F471` | [deploy tx](https://testnet.snowtrace.io/tx/0x720e5707f2e8657f4223ae06dcf6b862fce8405f05cac5161b7d90cc00827fed) | Yes |
| Avalanche Fuji | IndexFeed SLICE.PTU.AZURE-OPENAI | `0x2A347041A30190766873Ccc09076438A6d2CAE03` | [deploy tx](https://testnet.snowtrace.io/tx/0x34c41c4e6b23b1929b4d93c643bdb3a2e580f72c40c76a3117ea9543f78666f5) | Yes |

### 3.2 Transactions the demo shows

All succeeded on Fuji on 4 Dec 2026. The accounts are fictional demo accounts run by the seed script
(section 13); the transactions are real.

| What happens | Network | Explorer link |
|---|---|---|
| A demo provider registers in the ProviderRegistry | Avalanche Fuji | [0xf41828bd…](https://testnet.snowtrace.io/tx/0xf41828bd988e08e0f618017add5c236bda176a9d1b98c03564678b1bb981660e) |
| The demo attestor qualifies that provider (grade, region, data class) | Avalanche Fuji | [0xec8fec8f…](https://testnet.snowtrace.io/tx/0xec8fec8fb266020528809ce96cee6f0a91072d022c8c52a1d145d625f02561d6) |
| The provider deposits 8,000 tUSDC of collateral into CapacityExchange | Avalanche Fuji | [0xc6f4c6fd…](https://testnet.snowtrace.io/tx/0xc6f4c6fd565cd4560783a1f8d947b97e2c0d1a33a8880666bf83a54b1419a6ab) |
| The provider places ask #1: 8 lots of series 1 at $4.825 per million dTok | Avalanche Fuji | [0x9306d91b…](https://testnet.snowtrace.io/tx/0x9306d91b9fe6fecfee84350b677a015d33a185f1726590102f7ed9020830515c) |
| A demo buyer buys 2 lots from ask #1: $5.79 notional plus the 6% buyer fee into escrow, units minted, in one transaction | Avalanche Fuji | [0x8a914327…](https://testnet.snowtrace.io/tx/0x8a914327c210da582bbbd42077731c0dbbdd21b8b5ac87d9317b9b6983aa4ba3) |
| A demo buyer places a bid with its tUSDC locked | Avalanche Fuji | [0xb49badd0…](https://testnet.snowtrace.io/tx/0xb49badd00d366fdd498be19569b7c10dbc3acf65b7f25e8ea2fe41380ecc9905) |
| A demo liquidity provider deposits 50,000 tUSDC into the Delivery Assurance Fund (ERC-4626) | Avalanche Fuji | [0xd4432a6a…](https://testnet.snowtrace.io/tx/0xd4432a6a544e12567aa1ef8b07802cee7a588f26435241f9158ac4d67c45283d) |
| Desk slice 7 (20 PTU of a corporate AI commitment): intake, title minted to the holder | Avalanche Fuji | [0x11db9b18…](https://testnet.snowtrace.io/tx/0x11db9b1817fc0363837e544f23ed01e459a3109426acd51121791cb0c7cd0dc0) |
| Slice 7 listed at 15,600 tUSDC | Avalanche Fuji | [0xf02b8748…](https://testnet.snowtrace.io/tx/0xf02b8748a57fe60ee2c4010d331f5c2dce9f2a2e1d9f7ad9f16194625c007e08) |
| A demo buyer matches slice 7: 15,600 tUSDC into desk escrow | Avalanche Fuji | [0x002f1a79…](https://testnet.snowtrace.io/tx/0x002f1a7920dfc4166752c0cee65d3a1941f558a9b75215319e34be633b8f022a) |
| The (simulated) consent authority's signed consent for slice 7 is submitted | Avalanche Fuji | [0xca404ca7…](https://testnet.snowtrace.io/tx/0xca404ca75ba9dcb9eace650bc41647f97e163e4e0731f108eb6d031a44b8a51a) |
| Execution of the slice 7 transfer is confirmed | Avalanche Fuji | [0xc62cc889…](https://testnet.snowtrace.io/tx/0xc62cc8894689e860258ff20da29686a7cbafbfd5b85a6927ab9e58d17a3c2230) |
| Slice 7 settles: escrow paid out, the trade printed to the index | Avalanche Fuji | [0x91fac71b…](https://testnet.snowtrace.io/tx/0x91fac71bd69b62b28c4d22281380aa9f317d3e1166941e01fea3a81ce0abc7d2) |
| An index period is published (empty point: no prints in that hour) | Avalanche Fuji | [0x36306f59…](https://testnet.snowtrace.io/tx/0x36306f5983e51fe55207f3aab321a2c6bd7915d49f8b9ea5d4227a8d150c04c0) |

### 3.3 Own Avalanche L1

N/A: we run on C-Chain (Fuji). The planned "T&E Compute L1" (Subnet-EVM, chain id 20261205, gas token TNEG)
is documented in [docs/L1.md](docs/L1.md) and `l1/README.md`, with a GitHub Action that deploys the protocol
onto it, but it has not been created, so no L1 bonus is claimed.

## 4. Built at the event

- **First commit of the project:** 3 Dec 2026, 08:26:59 UTC (11:26 Istanbul), after kickoff ("Scaffold
  Exchange of AI on Avalanche"). The commits dated 30 Nov 2026 and earlier in this repository's history are
  the hackathon template's own commits (Zireaelst/defi-hackathon-template), which this repository is a fork of;
  they hold no project code.
- **How this repository's history was put together:** this is a GitHub fork of the official template. The
  project history was merged into it with `git merge --allow-unrelated-histories` from
  [github.com/mbalageyik/defi_tne](https://github.com/mbalageyik/defi_tne), so both the template commits and
  the project commits are kept as they are (no rebase, no squash). mbalageyik/defi_tne is a copy of the team's
  working repository [github.com/cagancaliskan/defi-tne](https://github.com/cagancaliskan/defi-tne).
- **Earlier work, and one history rewrite we declare:** the working repository's first commit (3 Dec 2026,
  07:34 UTC, "Add previous T&E work under previous/") added a `previous/` folder with the founders' earlier
  research, logo files and a web prototype of the off-chain business, all made before the event. When the
  history was copied to mbalageyik/defi_tne, GitHub push protection blocked it because files inside
  `previous/` looked like secrets (sample payment-provider fixtures and a token string). With the owner's
  consent the `previous/` folder was removed from every commit of that copy. As a result that copy, and this
  repository, do not contain the `previous/` commit or the merge commit that joined it ("Merge the hackathon
  build: Atlas redesign, Fuji and L1 readiness, demo video, handoff"); the other commits have new hashes but
  the same content, authors and dates. The unmodified history, including `previous/`, is still in
  github.com/cagancaliskan/defi-tne. Nothing from `previous/` runs in this project: the only files taken over
  are the logo files (`apps/web/public/brand/*.svg` and `apps/web/public/favicon.ico`). All contracts were
  written and deployed after kickoff.
- **Open-source libraries / starter kits:** [OpenZeppelin Contracts 5.6.1](https://github.com/OpenZeppelin/openzeppelin-contracts),
  [Hardhat 3](https://hardhat.org) with `hardhat-toolbox-viem`, [solc-js 0.8.28](https://github.com/ethereum/solc-js),
  [viem](https://viem.sh), [wagmi](https://wagmi.sh), [TanStack Query](https://tanstack.com/query),
  [React 19](https://react.dev), [React Router](https://reactrouter.com), [Vite 7](https://vite.dev),
  [Tailwind CSS 4](https://tailwindcss.com), [Hono](https://hono.dev) and [ws](https://github.com/websockets/ws)
  (gateway), [tsx](https://tsx.is), [Playwright](https://playwright.dev) (end-to-end tests and the demo video),
  Fontsource fonts (Funnel Display, Funnel Sans, Spline Sans Mono). No starter kit.
- **How you used AI:** Claude Code (Anthropic's Claude models) wrote most of the code, tests and documents
  under the team's direction (145 of the 148 project commits as of 4 Dec 2026 carry the Claude author identity), ran the
  internal security review as separate reviewer, skeptic and fixer sessions (`docs/SECURITY-REVIEW.md`), and
  prepared this submission: the template files, this README, `hackathon.json` and the source verification of
  the Fuji contracts.

---

## 5. Problem

AI capacity is bought in advance, by contract, but it has no standard unit and no market:

- **Buyers of reserved inference** (startups, enterprise AI teams, researchers, individual developers) sign
  provider contracts priced per GPU-hour or per token. The same H100 80GB hour is published at $2.19 to $11.06
  across providers (5.05×). When a seller under-delivers or quietly serves a cheaper model, the buyer's only
  recourse is a support ticket or a legal claim.
- **People and data centers with idle capacity** (a homelab GPU, a Mac, a neocloud) cannot sell it forward
  to strangers: there is no standard contract, no trusted counterparty and no collateral market, so they sell
  through a sales team or not at all.
- **Companies with AI commitments they will not use** forfeit them: provider terms forbid simply handing them
  on, and there is no process to transfer them with the provider's consent (estimated $5.5–8.1B a year of
  committed capacity goes unused; estimate, see `docs/BUSINESS.md` §3).
- **There is no transaction-based reference price for compute:** published series are built largely from
  providers' list prices.

The first user we design for is a buyer that needs reserved, region- and data-class-specific inference for a
known hour or month at a known price, and a local or data-center provider that wants to sell that capacity
with a small bond instead of a sales team.

## 6. Solution

A standard contract (DGT: 10,000 normalized tokens per minute of a grade G1–G4, hub USE/EUW/TRC and data
class D0–D3 over an hour, day, week, month or quarter), traded on an order book on Avalanche and settled by
contract.

1. **A provider** registers in `ProviderRegistry`, an attestor qualifies its grade after probes, it deposits
   collateral (the largest of 20% local / 10% data-center of open notional, a minimum, and its open default
   exposure) and places asks on a series.
2. **A buyer** calls `buy`: its USDC (plus the buyer fee) moves into contract escrow and the ERC-1155 units
   are minted to it in the same transaction (delivery versus payment). `maxCost` bounds what it pays.
3. **During the window** the buyer signs an API key with its wallet and calls an OpenAI-compatible gateway;
   the gateway routes requests to the sellers' nodes (`tne-node` with Ollama, vLLM, llama.cpp), meters
   normalized tokens and probes availability.
4. **After the window** an attestor committee signs EIP-712 delivery reports to `DeliveryOracle`;
   `settleSeller` pays each seller for what it delivered (minus 3%) and moves the rest to the buyer pool plus
   an imbalance payment `S × (max(0, P_spot − P_k) + A)` from the seller's collateral, then from the
   `AssuranceVault` (ERC-4626, funded by a 0.4% levy on each side and by LP deposits). Holders `redeem`.
5. **Every arm's-length trade** is a print in `ComputePriceIndex`; hourly points carry IOSCO Principle 7-style
   sufficiency flags (n ≥ 5, pairs ≥ 3, pair ≤ 40%, seller ≤ 30%, buyer ≤ 20%), outlier and drift holds and
   carry-forward, and `IndexFeed` serves each key as a Chainlink `AggregatorV3Interface` feed.
6. **The Commitment Desk** transfers a slice of an unused corporate AI commitment (ERC-721 title): intake,
   document attestation, KYB, listing, match with escrow, the provider's signed consent, execution, settlement;
   the buyer's escrow is refunded on any exit.

**What makes it different:** delivery is a measured, collateralized obligation settled by contract (a
shortfall pays the buyer automatically, with an imbalance payment), and the market's own trades produce a
reference price with published sufficiency flags instead of a list-price survey.

**Business model:** success-only fees on settled flow: primary trades 6% from the buyer and 3% of delivered
notional from the seller; resale 0.5% each side; 0.4% of each side goes to the Assurance Fund; Desk 8–10% of
face value on completed transfers only; later, measurement SaaS for AI spend and index data licensing
(`docs/BUSINESS.md`).

## 7. Demo

Screenshots of the product (these show the earlier UI design; the live demo uses the current "Atlas" design):

![Overview](docs/screenshots/overview-desktop.png)
![Markets](docs/screenshots/markets-desktop.png)
![Series](docs/screenshots/series-desktop.png)

**How to try it (live, Fuji, about two minutes):**

1. Open https://cagancaliskan.github.io/defi-tne/ and connect Core or MetaMask; the app offers to add Fuji.
2. Get test AVAX for gas from https://core.app/tools/testnet-faucet/ (or https://build.avax.network/console/primary-network/faucet).
3. Click **Faucet** next to the Network selector: it mints test tUSDC (no value) to your wallet.
4. **Assurance** → deposit tUSDC into the Delivery Assurance Fund (**Approve and deposit**) → see your shares
   and the transaction on Snowtrace.
5. **Markets** → pick a series with resting asks → **Approve and buy** → your units and the escrowed amount
   appear on the series page. Primary sales close when a series' window starts; new series appear when the
   Fuji keeper lists them (section 13).
6. **Wallet** lists everything the connected wallet holds: tUSDC, gas, capacity units with the time left in
   their delivery window and an estimate in tUSDC, Assurance Fund shares and a provider's collateral.
   **Deposit** shows the wallet's address and the faucets, **Withdraw** sends tUSDC to another address, and
   **Trade** on a unit opens its series on the Sell ticket.
7. **Desk**, **Index** and **Network** show the commitment desk lifecycle, the index points and every
   contract with its explorer link.

**Local, the whole flow including delivery and settlement** (Node 22, pnpm 10): `pnpm install && pnpm build && pnpm dev`,
then open http://127.0.0.1:5173 and use the demo-account switcher (top right); `pnpm e2e` runs buy → API call
→ delivery report → settle → redeem headless.

## 8. Architecture

```mermaid
flowchart LR
    User([Buyer / provider / LP / desk party]) --> Web[Web app<br/>React + wagmi, GitHub Pages]
    Web --> Wallet[Core / MetaMask]
    Wallet --> Contracts[(Fuji C-Chain:<br/>CapacityExchange, CapacityToken,<br/>ProviderRegistry, DeliveryOracle,<br/>AssuranceVault, CommitmentDesk,<br/>ComputePriceIndex, IndexFeed x5,<br/>SettlementKeeper, MockUSDC)]
    Buyer([Buyer's app]) -->|OpenAI-compatible API,<br/>wallet-signed key| Gateway[Gateway + attestor<br/>local stack]
    Gateway -->|jobs over WebSocket| Node[tne-node<br/>Ollama / vLLM / llama.cpp]
    Gateway -->|EIP-712 delivery reports| Contracts
    Keeper[Keeper: list series, publish index,<br/>settle; GitHub Actions on Fuji] --> Contracts
    Contracts --> Feed[IndexFeed: AggregatorV3<br/>for other protocols]
    Contracts -. planned: ICM .-> L1[(T&E Compute L1<br/>not deployed)]
```

**Components**

| Component | Responsibility | Tech |
|---|---|---|
| `contracts/` | Escrow, collateral, settlement, fund, desk, index, feeds, ICM pieces | Solidity 0.8.28, OpenZeppelin 5, Hardhat 3 |
| `packages/sdk` (`@tne/sdk`) | ABIs, deployment records, rulebook math, dTok normalization, EIP-712 types, API keys | TypeScript, viem |
| `services/gateway` | OpenAI-compatible API, routing, metering, probes, evidence, attestor | TypeScript, Hono, ws, viem |
| `services/node` (`tne-node`) | Provider agent: key, registration, collateral, asks, `serve` against a model backend | TypeScript, ws, viem |
| `services/keeper` | Series listing, index publication, settlement, ICM relay (local), market simulator | TypeScript, viem |
| `contracts/scripts/fuji-keeper.ts` + `.github/workflows/fuji-keeper.yml` | The keeper on Fuji, scheduled twice an hour | GitHub Actions |
| `apps/web` | dApp: markets, series, provide, use, wallet, desk, index, assurance, network | React 19, Vite 7, wagmi 2, Tailwind 4 |
| `l1/` | L1 genesis, scripts and guide | Subnet-EVM |

**Key flows:** when a buyer calls `CapacityExchange.buy(askId, lots, maxCost)`, the contract checks the
series is open, re-checks the seller's eligibility and collateral against the fill's default exposure at the
key's reference price, pulls notional plus fee in USDC into escrow, mints the units through `CapacityToken`,
books fees and the Fund levy, and records the print in `ComputePriceIndex`, all in one transaction. After the
window, `settleSeller(series, seller)` reads the final `DeliveryOracle` report, pays the seller for the
delivered share, and credits the buyer pool with the undelivered notional plus the imbalance, taking it from
the seller's collateral first and `AssuranceVault.cover` second.

**Design decisions:** (1) collateral covers each fill's full default exposure at a reference price, so a
self-dealing seller cannot drain the Fund (review C1/C15); (2) the index is built only from the market's own
arm's-length prints with published sufficiency flags, and a key without an index value uses a
governance-set reference price; (3) delivery is measured off chain by a gateway and attested by an M-of-N
committee, since inference cannot be measured on chain.

### 8.1 Security and risks

Internal review (not an external audit): `docs/SECURITY-REVIEW.md` (29 findings, 27 fixed with a regression
test, 2 accepted, 0 open) and `docs/THREAT-MODEL.md`. Tests named below are in `contracts/test/`.

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Reentrancy | Yes: ERC-1155/ERC-721 receiver hooks and token transfers | `nonReentrant` on every external entry that moves value, checks-effects-interactions, SafeERC20 | `CapacityExchange.t.sol` `test_reentrancyFromTheMintHookIsBlocked`; `CapacityToken.t.sol` `test_mint_reentryFromReceiverHookIsBlocked`; `AssuranceVault.t.sol` `test_reentrancy_everyTokenPathIsGuarded` |
| Oracle manipulation / stale prices | Yes: the index and the attestor's spot price set imbalance payments | No spot DEX price is used. Index points need n ≥ 5, pairs ≥ 3 and concentration limits; ±30% outlier hold and a 50% drift hold over 24 periods; thin periods carry the last official value with a CARRIED flag; a single print never sets a delivery report's spot (S1). Keys without an index value use a governance reference price (a trusted input, see access control). There is no Chainlink or Pyth feed for compute capacity, which is why the index exists | `SecurityRegressionsIndex.t.sol` `test_F16_aWalkOf29PercentPerPeriodIsHeld`; `IndexFeed.t.sol` `test_latestRoundData_carriedPointServesTheOfficialValue`; `services/gateway/test/security.test.ts` "F1: a single print never sets the spot of a delivery report" |
| Liquidation / insolvency / bad debt | Yes: seller default and Fund cover | Collateral holds each fill's default exposure at the reference price; the Fund covers only a spot rise above it, with a per-claim cap (governance bounds: at most 50% of the fund and $10M); two-step LP exits so LPs cannot leave ahead of a known claim; invariant: balances ≥ obligations | `SecurityRegressionsExchange.t.sol` `test_F1_tickPriceSelfDeal_needsTheWholeImbalanceAsCollateral`; `SecurityRegressionsVault.t.sol` `test_F18_fastLpCannotEscapeAKnownClaim`; `ExchangeInvariants.t.sol` `invariant_booksBalance` |
| Access control (admin, upgrade, pause) | Yes | OpenZeppelin AccessControl roles; hard caps on every parameter; pause stops only new risk (cancels, withdrawals of free collateral, settlement, redemption, refunds stay open); no upgradeable proxies. Accepted testnet risk: one Ops key holds admin and governor roles on Fuji (review C20); multisig + timelock before mainnet | `CapacityExchange.t.sol` `test_pause_blocksOnlyNewRisk`, `test_pause_needsThePauserRole`; `AssuranceVault.t.sol` `test_cover_revertsForNonCoverRole`; `SecurityRegressionsVault.t.sol` `test_F20_capAbsoluteIsBounded` |
| Decimals and rounding | Yes: 6-decimal USDC, dTok units, pro-rata redemption | Floor division wherever value leaves; bid locks give the last fill the rounding dust; ERC-4626 shares use a decimals offset of 6 | `CapacityExchange.t.sol` `test_bidLock_finalFillTakesTheRoundingDust`; `AssuranceVault.t.sol` `testFuzz_solvencyAndBookkeeping`; `ExchangeInvariants.t.sol` `invariant_booksBalance` |
| Front-running / MEV | Yes: resting orders and desk matches | Orders are taken by id at their price; `maxCost` bounds the taker; no on-chain matching engine to sandwich; desk delisting and backing out of a match are separate calls, so a front-run match makes a delisting revert | `CapacityExchange.t.sol` `test_buy_reverts` (SlippageExceeded); `SecurityRegressionsDesk.t.sol` `test_F9_delistingAfterAFrontRunMatchReverts` |
| Funds sent to a wrong address from the web app | Yes: Wallet → Withdraw sends tUSDC with an ERC-20 `transfer` from the user's own wallet (no contract of ours holds it) | The form refuses a malformed address, the zero address, the wallet itself and every protocol contract (a plain transfer there is credited to no one), an amount of zero or above the balance, and more than 6 decimals; the wallet shows the transaction for confirmation before it is sent | `apps/web/test/walletPage.test.tsx` "refuses a bad, zero, own or contract address", "refuses no amount, zero, too many decimals and more than the balance", "plans one transfer of the settlement token" |
| First-depositor / share inflation (vaults) | Yes: `AssuranceVault` is ERC-4626 | OpenZeppelin virtual shares with `_decimalsOffset() = 6` | `AssuranceVault.t.sol` `test_inflationAttackIsUnprofitable` |

**Static analysis:** Slither not run. Tests: 594 contract tests (544 Solidity unit, fuzz and invariant, 50
TypeScript integration), all passing on 4 Dec 2026.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | Solidity 0.8.28, OpenZeppelin 5.6.1, Hardhat 3 (Solidity and node:test tests) | Audited building blocks (ERC-1155, ERC-721, ERC-4626, AccessControl, EIP-712); fuzz and invariant tests in Solidity |
| Frontend | React 19, Vite 7, wagmi 2, viem, TanStack Query, Tailwind 4, HashRouter on GitHub Pages | Static site that reads and writes the contracts directly; no backend needed for the live demo |
| Backend / indexing | Node 22 + TypeScript services (gateway, node agent, keeper); no indexer: the app reads contract views | The gateway and node agent carry inference traffic, which cannot run on chain |
| Oracles / data | Own `ComputePriceIndex` + `IndexFeed` (AggregatorV3); M-of-N attestor `DeliveryOracle` | No oracle publishes a price or a delivery outcome for compute capacity |
| AI / ML | N/A in the protocol logic; providers serve open-weight models through Ollama, vLLM or llama.cpp | The product sells inference capacity; it does not make decisions with a model |
| Blockchain | Avalanche Fuji C-Chain (43113); Subnet-EVM L1 and ICM designed, local only | See section 2 |

## 10. AI and agents

N/A: the product has no AI agent that takes decisions or sends transactions. AI models are what providers
sell (served by their own nodes); the gateway meters them and never acts on their output. How AI tools were
used to build the project is in section 4.

## 11. Getting started

**Prerequisites:** Node.js 22+, pnpm 10, and for Fuji a wallet with test AVAX from
https://build.avax.network/console/primary-network/faucet. For the e2e journeys and the demo video:
Playwright Chromium and ffmpeg.

```bash
git clone https://github.com/mbalageyik/defi-tne-submission.git
cd defi-tne-submission
cp .env.example .env   # optional; every variable has a default for the local stack
pnpm install
pnpm build
pnpm dev               # local chain, contracts + seed, gateway, provider nodes, keeper, web app on http://127.0.0.1:5173
```

**Environment variables** (the full list with comments is `.env.example`; values stay in your own `.env`):

| Variable | Required | What it is for |
|---|---|---|
| `RPC_URL` | Only to deploy off the local chain | RPC of the chain to deploy to (Fuji: `https://api.avax-test.network/ext/bc/C/rpc`) |
| `DEPLOYER_KEY` | Only to deploy off the local chain | Funded Fuji-only deployer key; demo accounts derive from it |
| `DEPLOY_MODE` | No | `single` (default), `l1` or `multichain-local` |
| `ATTESTOR_KEY` | No (local default: dev account #1) | Key(s) the gateway signs delivery reports with |
| `KEEPER_KEY`, `LISTER_KEY` | No (local default: dev account #0) | Keeper transactions and series listing |
| `GATEWAY_PUBLIC_URL` | Only for a public gateway | URLs nodes and buyers use to reach the gateway |
| `OLLAMA_URL`, `OPENAI_BASE_URL`, `OPENAI_API_KEY` | Only for a real model backend | The provider's local model server |

**Tests:** `pnpm test` runs every suite: contracts (594: unit, fuzz, invariant, integration), SDK (264),
gateway, node agent, keeper, web and scripts. `pnpm e2e` runs five browser journeys on a fresh local stack.
`node scripts/check-submission.mjs` runs the hackathon's submission check.

## 12. Project structure

```text
.
├── contracts/        Solidity contracts, tests (unit, fuzz, invariant, lifecycle), deploy, seed and keeper scripts
├── packages/sdk/     @tne/sdk: ABIs, deployment records (deployments/43113.json), rulebook math, EIP-712, API keys
├── services/         gateway (OpenAI-compatible API + attestor), node (tne-node provider agent), keeper
├── apps/web/         dApp (Vite + React + wagmi), deployed to GitHub Pages
├── l1/               T&E Compute L1 genesis, scripts and guide (not deployed)
├── scripts/          local stack (pnpm dev), e2e runner, demo-video recorder, deployments table, submission check
├── docs/             spec, design system, threat model, security review, business plan, pitch, demo script, Q&A
├── hackathon.json    facts for the jury and the judge tool
└── QA.md             short answers to the judges' standard questions
```

## 13. What works, what does not

| Feature | Status | Notes |
|---|---|---|
| Provider registration, qualification, collateral, asks and bids on Fuji | ✅ Working | Transactions in section 3.2 |
| Primary buy with DvP escrow and fees on Fuji | ✅ Working | Section 3.2; the keeper lists the next hourly series and keeps resting demo asks on them, so a visitor can buy with tUSDC from the faucet |
| Delivery Assurance Fund deposits and two-step exits on Fuji | ✅ Working | Deposit in section 3.2 |
| Commitment Desk full lifecycle on Fuji | ✅ Working | Slice 7, intake to settled, in section 3.2; consent is signed by a simulated authority |
| Contract source verification | ✅ Working | All 14 on Routescan/Snowtrace |
| Live web app on Fuji | 🟡 Partial | Reads and writes the Fuji contracts; the Use page (API keys, usage) needs a gateway, and none runs publicly |
| Wallet page (balances, estimates, deposit, withdraw, trade) | ✅ Working | Reads the same contracts as the other pages; a withdrawal is one tUSDC `transfer` from the user's wallet, checked on the local stack. Units of a finalized series are valued at their redemption payout, open ones at the best bid, else the last print, labelled as estimates |
| Compute Price Index on Fuji | 🟡 Partial | Prints are recorded and every ended period is published by the keeper (40 periods on 5 Dec 11:09 UTC); most are empty (n = 0). The 5 Dec 11:00 UTC period of DGT.G1.USE.D2 and DGT.G2.EUW.D2 holds simulated demo prints (n 5 and 7, SUFFICIENT) and publishes once it ends |
| Fuji keeper (listing new series, publishing index periods, settling) | 🟡 Partial | GitHub Actions, scheduled at :07 and :37, but GitHub skips many scheduled runs, so it is also run by hand. Its activity step fails on the public Avalanche RPC and runs on publicnode (`rpc_url` input, `docs/DEPLOYMENTS.md`); the 5 Dec 11:16 UTC run made 12 simulated demo trades and placed 16 resting demo orders |
| Gateway metering, provider node, attestor reports, seller settlement, redemption | 🧪 Local only | Runs end to end on the local stack (`pnpm dev`, `pnpm e2e`); no delivery report or seller settlement exists on Fuji yet |
| Settlement token | 🧪 Mocked | MockUSDC (tUSDC) with a public faucet stands in for USDC |
| Market participants on Fuji | 🧪 Mocked | Fictional demo accounts derived from the deployer key; their real transactions were sent by the seed script (simulated activity) |
| Attestor committee | 🧪 Mocked | One key (threshold 1) on Fuji; M-of-N is implemented and tested |
| Demo snapshot mode of the web app | 🧪 Mocked | A read-only recording of a seeded local run, labelled in the app |
| Avalanche L1 and ICM (bridge, index broadcast) | ❌ Not deployed | Code and tests run on a local two-chain devnet with a mock Teleporter messenger |
| External audit | ❌ Not started | Internal review only |

**Known limitations:** one Ops key holds admin and governor roles on Fuji (accepted testnet risk, review
C20); reference prices of the four DGT keys were set by governance; tap targets and some layouts below 390 px
need work (`docs/HANDOFF.md` P1).

**Next steps:** run the Fuji keeper on a dependable schedule and a public gateway with real provider nodes so delivery and settlement
happen on Fuji; then the pilot in `docs/BUSINESS.md` §6 (three local and two data-center providers, five
buyers, 30 consecutive SUFFICIENT daily index points), an external audit, and the T&E Compute L1 on Fuji.

## 14. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| Çağan Çalışkan | Co-founder | [@cagancaliskan](https://github.com/cagancaliskan) | Given at the event |
| Mehmet Buğra Alageyik | Co-founder | [@mbalageyik](https://github.com/mbalageyik) | Given at the event |

**After the hackathon:** the team plans the Fuji pilot of `docs/BUSINESS.md` §6 (Dec 2026 – Feb 2027), an
external audit and the L1 (Mar – May 2027). The time the team can give is answered in person ([QA.md](QA.md)).

## 15. Anything else

- Answers to the judges' standard questions: [QA.md](QA.md).
- Rulebook in one table:

| | |
|---|---|
| Price | USDC per million dTok |
| Lot | 10,000 dTPM over the window (H lot at $3.00 = $1.80; 30-day lot = $1,296) |
| Fees | Primary 6% buyer + 3% seller on delivered notional; resale 0.5% each side; 0.4% each side to the Assurance Fund |
| Collateral | the largest of 20% local / 10% data-center of open notional, the minimum $25 / $5,000, and the open default exposure (each fill: `lots × lotDTok × (max(0, R − P) + A) / 1e6` at the reference price R) |
| Imbalance | `A = max(15% × P_spot, $0.25)`, `IP = max(0, P_spot − P_k) + A`, `Pay = S/1e6 × IP` |
| Index sufficiency | n ≥ 5, pairs ≥ 3, pair ≤ 40%, seller ≤ 30%, buyer ≤ 20%; outlier hold ±30% |

- More: [Spec](docs/SPEC.md) · [Pitch](docs/PITCH.md) · [Business plan](docs/BUSINESS.md) · [Design](docs/DESIGN.md) ·
  [Deployments and keeper](docs/DEPLOYMENTS.md) · [L1 plan](docs/L1.md) · [Threat model](docs/THREAT-MODEL.md) ·
  [Security review](docs/SECURITY-REVIEW.md) · [Submission text](docs/SUBMISSION.md)

## 16. License

MIT, see [LICENSE](LICENSE).

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Uses the DeFi Hackathon template's README layout, `hackathon.json` and submission check, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
