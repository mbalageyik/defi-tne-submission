# Judges' questions: short answers

Two minutes per team. These are the answers the team rehearses; every fact here is in the README or the docs
it links. Status as of 4 Dec 2026.

**1. Which parts of the demo run on real contracts and which on mock data?**
Real on Fuji: provider registration and qualification, collateral, asks, bids, primary buys with escrow,
Assurance Fund deposits, the full Commitment Desk lifecycle and index publication: 14 verified contracts and the
transactions in README section 3.2. Mocked or simulated: tUSDC stands in for USDC, the market participants are
fictional demo accounts run by our seed script, desk consent is signed by a simulated authority, the attestor is
one key, and delivery measurement plus seller settlement run on our local stack only (README section 13).

**2. What is the biggest security risk, and how did you handle it?**
Key concentration: on the testnet one Ops key holds the admin and governor roles and the attestor is a single
key, so a stolen key could fabricate delivery reports or prints and draw on the Fund. Hard caps on every
parameter and a per-claim cover cap bound the damage; a multisig, a timelock and an M-of-N attestor set come
before any mainnet. The worst contract bug the internal review found, a provider self-dealing to drain the Fund,
is fixed: collateral now holds each fill's full default exposure (review C1, with regression tests).

**3. Who uses this first, and how do they solve the problem today?**
A buyer that needs reserved inference for a known window at a known price, and a GPU, Mac or data-center owner
that wants to sell idle capacity forward. Today buyers sign provider contracts with no standard unit and no
automatic recourse; small providers have no way to sell to strangers.

**4. Why Avalanche? What would you lose on another EVM chain?**
Today the contracts run on C-Chain and would run on any EVM chain; we use C-Chain for its USDC, Core and fast
finality. Our design adds an Avalanche L1 for the venue (KYB-allowlisted senders, its own fee market) linked to
C-Chain over ICM, which is Avalanche-specific; that part runs on a local devnet and is not deployed.

**5. Why your own L1 instead of C-Chain?**
Not claimed for this submission: no L1 is running. The reason in our design is permissioned, KYB-cleared
participants and a fee market for frequent delivery attestations.

**6. How does it make money?**
Success-only fees: 6% from the buyer and 3% of delivered notional from the seller on primary trades, 0.5% each
side on resale, 8–10% of face value on completed desk transfers; later, measurement SaaS and index data
licensing. 0.4% of each side funds the Assurance Fund.

**7. What existed before kickoff, and what did you build this week?**
Before kickoff: the idea, market research, the brand and a 2026 web prototype of the off-chain business, none of
which runs here (the logo files are the only reuse). Built this week: every contract, the SDK, the gateway,
the node agent, the keeper, the web app, the tests and the Fuji deployment.

**8. Will you keep building after the hackathon, and how much time can the team give it?**
Yes: the plan is the Fuji pilot of `docs/BUSINESS.md` §6 from December 2026. The hours per week each founder
can give are answered by the team in person.

**9. What do you want to achieve in the next 3 months, and what do you need for it?**
Dec 2026 – Feb 2027: three local and two data-center providers selling to five pilot buyers on Fuji, with 30
consecutive SUFFICIENT daily index points. We need those pilot providers and buyers, a public gateway host, and
then funding for an external audit (planned Mar – May 2027).
