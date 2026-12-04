# Hackathon submission: DeFi Hackathon (4Vision × Team1 Türkiye)

Rules: https://hackathon.4visiontalks.com/HACKATHON.md (read it again before submitting; dates and rules may
change). Submissions close **Sat 5 Dec 2026, 13:30 UTC (16:30 Istanbul)**. A person on the team submits the
repository link on the team's own page on 4visiontalks.com (the private link the organisers sent). Submit once;
for a mistake, contact the organisers before the deadline (Q-016). Items marked ☐ need the team.

## Block for the team page

- **Project name:** Exchange of AI
- **One sentence:** A non-custodial Avalanche market where GPU and Mac owners and data centers sell graded AI
  inference capacity for USDC, with delivery settled by contract.
- **Tracks:** `trading`, `rwa`, `infra` (tracks do not change the score, Q-006)
- **Repository:** https://github.com/mbalageyik/defi-tne-submission
- **Live demo:** https://cagancaliskan.github.io/defi-tne/
- **Demo video (at most 2:30):** ☐ public link
- **Network:** Avalanche Fuji (43113). L1 bonus: not claimed.
- **Contracts:** 14 on Fuji, all source-verified; addresses, deploy transactions and explorer links in README
  section 3.1 and `hackathon.json` → `deployments`. Main ones: CapacityExchange
  `0x1bD3069F4D4d6c695696E833a9a78785D4d031F0`, CapacityToken `0x1C067eaE8b91FD133bde3c9f89d19A74102484AF`,
  AssuranceVault `0x369aBF67c9C76323907bfB4df86bC3599796D40d`, CommitmentDesk
  `0x51747769dC6978b06cC1f911E4fBD7F11E9405FB`, ComputePriceIndex `0x69F6c74a343348B7EF01e81c547Ae212a2C76b2d`.

### Description (draft; the team approves the final text)

**Problem.** AI compute is bought in advance, by contract, but it has no standard unit and no market. The same
H100 80GB hour is published at $2.19 to $11.06 across providers (5.05×). Buyers of reserved inference have no
automatic recourse when a seller under-delivers; people and data centers with idle capacity cannot sell it
forward to strangers; companies forfeit AI commitments they will not use; and there is no transaction-based
reference price for compute.

**What we built.** A non-custodial market for AI inference capacity on Avalanche. Providers sell standardized,
graded throughput (10,000 normalized tokens per minute over an hour to a quarter, by grade, region and data
class) as ERC-1155 units. A buyer's USDC goes into contract escrow in the same transaction that mints its units.
Sellers post collateral that covers each sale's default exposure; an ERC-4626 Delivery Assurance Fund backs it.
An OpenAI-compatible gateway routes buyers' requests to sellers' nodes and meters delivery; an attestor committee
signs delivery reports, and the contract pays sellers for what they delivered and refunds buyers the rest plus
an imbalance payment. A Commitment Desk transfers unused corporate AI commitments with the provider's consent
and escrowed settlement. Every arm's-length trade is a print in an on-chain Compute Price Index with published
sufficiency flags, readable as Chainlink-compatible feeds.

**What is live and what is not.** On Fuji, 14 verified contracts: registration, collateral, orders, buys with
escrow, the Assurance Fund, the full desk lifecycle and index publication, used from the live web app. Delivery
measurement and seller settlement run on our local stack only; the settlement token is a test token (tUSDC);
the market participants on Fuji are demo accounts; desk consent is simulated; the planned Avalanche L1 is not
deployed (README section 13).

**Türkçe özet.** Exchange of AI, yapay zekâ işlem kapasitesi için Avalanche üzerinde, varlık saklamayan bir
piyasadır. Evdeki bir GPU'dan veri merkezine kadar her sağlayıcı, standart ve derecelendirilmiş kapasiteyi
(ERC-1155) USDC karşılığında satar; ödeme aynı işlemde sözleşme emanetine girer. Teslimat ölçülür, imzalanır ve
sözleşme tarafından takas edilir: teslim edilen kadar satıcıya, edilmeyen kısım ve dengesizlik ödemesi alıcıya.
Her işlem, zincir üzerindeki işlem gücü fiyat endeksine bir veri noktası olur. Fuji'de 14 doğrulanmış sözleşme
canlı; teslimat ölçümü ve satıcı takası şimdilik yalnızca yerel ortamda çalışıyor.

## How it meets the judging criteria

| Criterion (weight) | Where to look |
|---|---|
| Technical Execution & Security (25%) | `contracts/` (594 tests: unit, fuzz, invariant, integration), README section 8.1, `docs/SECURITY-REVIEW.md`, `docs/THREAT-MODEL.md`, `pnpm e2e` |
| Market Need & Problem (20%) | README section 5, `docs/PITCH.md`, `docs/BUSINESS.md` §3 |
| Avalanche Integration (20%) | README sections 2 and 3: 14 verified contracts on Fuji C-Chain, demo transactions; the L1 and ICM are designed (`l1/`, `contracts/contracts/icm`) but not deployed |
| Business Plan & Commercial Viability (10%) | `docs/BUSINESS.md` |
| UI/UX & Branding (10%) | Live demo, `apps/web`, `docs/DESIGN.md` |
| Pitching & Presentation (10%) | Demo video, `docs/DEMO-SCRIPT.md`, `docs/VOICEOVER.md`, `QA.md` |
| Innovation & Originality (5%) | Graded-throughput contract with imbalance settlement; on-chain compute index with sufficiency flags; consent-gated commitment transfers |

## Team checklist (in order)

1. ☐ Every team member has applied through https://4visiontalks.com/etkinlikler/hackathon (Luma registration
   is not an application).
2. ☐ Check the team facts in README section 14 and `hackathon.json` → `team` (names, GitHub handles, roles).
3. ☐ Run the Fuji keeper once by hand (GitHub → Actions → **Fuji keeper** → Run workflow) and check that its
   scheduled runs start: until it runs, no new series are listed and the index periods with trades stay
   unpublished (README section 13). It needs the `FUJI_DEPLOYER_KEY` secret and test AVAX on the deployer.
4. ☐ Record the video (`docs/DEMO-SCRIPT.md`: it includes a live buy on Fuji with the Snowtrace result), upload
   it publicly, and put the link in README section 1 (**Demo video** row) and `hackathon.json` →
   `links.demoVideo`.
5. ☐ Commit and push these changes; the repository stays public until results are announced (Q-013).
6. ☐ At 13:00 UTC on 5 Dec run `node scripts/check-submission.mjs` in a clone of the repository and fix every ✗.
7. ☐ Paste the block above into the team page and submit before 13:30 UTC.
8. ☐ Rehearse `QA.md` (two minutes of questions after the video).
