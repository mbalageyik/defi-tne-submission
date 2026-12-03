# Hackathon submission — Avalanche DeFi Hackathon (4Vision × team1 Türkiye)

Deadline: **Sat 5 Dec 2026, 16:30**. Fields below are ready to paste; items marked ☐ need the owner.

## Project
- **Name:** Exchange of AI
- **Tagline:** Exchange of AI matches, Avalanche settles.
- **Category:** DeFi — RWA (AI compute capacity and commitments) · market infrastructure

## Description

**Problem.** AI compute is bought like power — in advance, by contract — but it trades like nothing. The
same H100 80GB hour is published at $2.19 to $11.06 across providers (5.05×). Buyers of reserved
inference capacity have no standard unit and no recourse when a seller under-delivers or substitutes a
cheaper model. People and data centers with idle capacity cannot sell it forward to strangers. Companies
forfeit AI commitments they will not use, and there is no transaction-based reference price for compute.

**Solution.** Exchange of AI is a non-custodial market for AI inference capacity on Avalanche. Providers —
a homelab GPU, a Mac, or a data center — sell standardized, graded throughput (10,000 normalized tokens
per minute over an hour, day, week, month or quarter; by grade, region and data class) as ERC-1155 tokens.
Buyers pay USDC into a contract escrow in the same transaction that mints their units (delivery versus
payment). An OpenAI-compatible gateway routes buyers' requests to sellers' nodes, meters delivery and
probes availability; an attestor committee signs EIP-712 delivery reports. The contract pays sellers for
what they delivered and pays buyers back the rest plus an imbalance payment from seller collateral, backed
by an ERC-4626 Delivery Assurance Fund. A Commitment Desk transfers unused corporate AI commitments with
provider consent and escrowed settlement. Every arm's-length trade becomes a print in an on-chain Compute
Price Index with IOSCO-style sufficiency flags, readable through Chainlink-compatible feeds and broadcast
from the T&E Compute L1 to C-Chain over ICM.

**Target users.** Personal and local GPU owners; data-center and neocloud providers; AI buyers (startups,
enterprise teams, researchers, individual developers); companies holding unused AI commitments; liquidity
providers underwriting delivery risk; DeFi protocols and risk teams that need a price for compute.

**Türkçe özet.** Exchange of AI, yapay zekâ işlem kapasitesi için Avalanche üzerinde, varlık saklamayan bir
piyasadır. Evdeki bir GPU'dan veri merkezine kadar her sağlayıcı, standart ve derecelendirilmiş kapasiteyi
(ERC-1155) USDC karşılığında satar; ödeme aynı işlemde sözleşme emanetine girer. Teslimat ölçülür,
imzalanır ve sözleşme tarafından otomatik olarak takas edilir: teslim edilen kadar satıcıya, edilmeyen kısım
ve dengesizlik ödemesi alıcıya. Her işlem, zincir üzerindeki işlem gücü fiyat endeksine bir veri noktası olur.

## Links
- **GitHub (public):** https://github.com/cagancaliskan/defi-tne ☐ make the repository public
- **Live demo:** https://cagancaliskan.github.io/defi-tne/ ☐ enable Pages (Settings → Pages → Source: GitHub Actions) and run **Deploy to Fuji**
- **Video (≤ 2:30):** ☐ run `pnpm demo:video` (writes `.tne/video/exchange-of-ai-demo.mp4`: 1920×1080, H.264, captioned, silent), record the voice-over in `docs/VOICEOVER.md` (English; Turkish there too), add it with the ffmpeg command there, upload, paste the link here
- **Contracts and explorer links:** `docs/DEPLOYMENTS.md` (filled automatically by the Deploy to Fuji action)

## How it meets the judging criteria
| Criterion | Where to look |
|---|---|
| Technical execution | `contracts/` (Solidity 0.8.28, OpenZeppelin 5, unit + fuzz + invariant tests), `services/` (gateway, node agent, keeper), `pnpm e2e` |
| Market need and problem | `docs/PITCH.md`, `docs/BUSINESS.md` §3 |
| Avalanche integration | C-Chain deployment (Fuji), Core wallet, Snowtrace, ICM (`contracts/contracts/icm`), L1 genesis + precompiles (`l1/`) |
| Business plan | `docs/BUSINESS.md` |
| UI/UX and branding | `apps/web`, `docs/DESIGN.md`, `docs/screenshots/` |
| Pitching and presentation | `docs/PITCH.md`, `docs/DEMO-SCRIPT.md` |
| Innovation and originality | Graded-throughput contract with imbalance settlement; IOSCO-flagged on-chain compute index; consent-gated commitment transfers |
| L1 deployment | `docs/L1.md`: our Avalanche L1 on Fuji from the Builder Console, the protocol deployed onto it in single-chain mode by the **Deploy to our Avalanche L1** action; the two-chain design over ICM (`DEPLOY_MODE=l1`, `l1/README.md`) runs locally with `pnpm dev:multichain` |
| Commitment after the hackathon | `docs/BUSINESS.md` §6 and §8 |

## Owner checklist (in order)
1. ☐ Create a Fuji wallet in Core, get test AVAX (https://core.app/tools/testnet-faucet/).
2. ☐ Repository → Settings → Secrets and variables → Actions → add secret `FUJI_DEPLOYER_KEY`.
3. ☐ Actions → **Deploy to Fuji** → Run workflow (seed: on). Addresses land in `docs/DEPLOYMENTS.md` and the README.
4. ☐ Settings → Pages → Source: **GitHub Actions**; Actions → **Pages (live demo)** → Run workflow.
5. ☐ Our Avalanche L1 on Fuji: create it with `docs/L1.md` (Builder Console, about 30 min), run **Deploy to our Avalanche L1** with the values that page lists, then **Pages (live demo)** again. The Fuji keeper starts by itself once the Fuji record is on main (`FUJI_KEEPER_ENABLED=false` switches it off).
6. ☐ Record or upload the video; make the repository public; paste the fields above into the form.
