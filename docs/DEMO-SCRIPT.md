# Demo video — 2 min 30 s script and shot list

Recording options:
- **Automated** (`pnpm demo:video`): starts the seeded local stack (no market simulator), drives the web app
  with Playwright through the shots below with a cursor and lower-third captions (local devnet, demo data,
  test tokens), cuts out every wait and writes `.tne/video/exchange-of-ai-demo.mp4` (H.264, 1920×1080,
  30 fps, at most 2:30) with a still per chapter in `.tne/video/chapters/`, the captions as SubRip and
  YouTube chapters. Each shot starts on its time code below. Use it as is, or as the picture track under
  the voice-over of `docs/VOICEOVER.md` (English and Turkish, with the ffmpeg command that adds it).
  Options and requirements: `scripts/README.md`.
- **Manual**: `pnpm dev`, open http://127.0.0.1:5173, use the demo-account switcher (top right) to change roles.

| Time | Screen | Voice-over (≈ 150 words / min) |
|---|---|---|
| 0:00–0:12 | Overview: index tiles (value · unit · timestamp · n) | "AI compute is bought like power — in advance, by contract — but it trades like nothing. The same H100 hour is published at $2.19 to $11.06. Exchange of AI is the market for it, settled on Avalanche." |
| 0:12–0:32 | Provide → Lisbon Homelab (local, G4, EUW): registry status Qualified, $25 minimum collateral; Node panel: `tne-node serve --backend ollama` connected, measured tok/s | "Anyone with a GPU or a Mac can sell. This homelab runs an open-weight model behind our node agent. Its weights digest is on-chain, the gateway probes its speed, and it posts a small collateral instead of hiring a sales team." |
| 0:32–0:55 | Markets → `DGT.G4.EUW.D0.H.…` → buy 2 lots as *Indie developer*: approve, buy; tx confirmed; balances change | "A lot is ten thousand normalized tokens per minute for the hour. One transaction moves the buyer's USDC into contract escrow and mints the capacity token — delivery versus payment." |
| 0:55–1:15 | Use → sign API key → "Try it": streamed answer; usage shows dTok metered | "The buyer signs an API key with their wallet and calls an OpenAI-compatible endpoint. Requests route to the sellers of that series; every token is metered." |
| 1:15–1:42 | Fast-forward ▸ window ends → Series settlement panel: reports (100% · 82% · 40%), Settle → seller payouts, refunds, imbalance from collateral (Cover column $0 here: collateral holds each sale's default exposure at the reference price); the Fund pays on the seed's `DGT.G3.EUW.D1.H` hour of Ostrava (step 2b: 0% delivered after the key traded 20% higher, imbalance $72.00 = collateral $40.00 + Cover $32.00; Assurance page: cover paid $32.00, 1 claim; simulated); Redeem | "When the hour ends, an attestor committee signs what each seller delivered. The contract pays sellers for delivered capacity and pays buyers back the rest — plus an imbalance payment from the seller's collateral, and from the Delivery Assurance Fund when collateral runs out." |
| 1:42–2:01 | Desk → slice `PTU.AZURE-OPENAI`: lifecycle timeline intake → printed; corridor; consent signed by the (simulated) authority; title NFT to buyer | "Companies with AI commitments they won't use can transfer a slice — only with the provider's signed consent. The buyer's money waits in escrow and is refunded on any exit." |
| 2:01–2:15 | Index → `DGT.G2.EUW.D2`: hourly points with n, pairs, flags SUFFICIENT / CARRIED / OUTLIER_HOLD; feed snippet | "Every arm's-length trade is a print. The index publishes only when there is enough independent data, flags when there isn't, and any protocol can read it as a Chainlink-compatible feed." |
| 2:15–2:30 | Network → Fuji contracts on Snowtrace (verified source); T&E Compute L1 shown as planned | "The contracts are live and verified on Avalanche Fuji. Next we are building a dedicated Avalanche L1 for the venue, linked to C-Chain by Interchain Messaging. Exchange of AI matches, Avalanche settles." |

What the hackathon rules ask of the video (HACKATHON.md, Procedure step 5), and how this script meets them:

- **At most 2:30**, opening with the problem in one sentence: the Overview shot.
- **One complete moment, live: a real user action, the transaction, the result on the explorer.** The
  automated recording runs on a local devnet, which has no explorer. Record the Buy shot (0:32–0:55) by hand on
  the live site instead: https://cagancaliskan.github.io/defi-tne/ with Core on Fuji, **Faucet** for tUSDC,
  then **Approve and buy** on a series with resting asks, then open the transaction on testnet.snowtrace.io.
  Primary sales close when a series' window starts, so record while a listed series is still upcoming (the Fuji
  keeper lists new ones; README section 13).
- **Say concretely what Avalanche does**: the Network shot (escrow, collateral, Fund, desk and index are C-Chain
  contracts, verified on Snowtrace).
- **Say what is real and what is mocked**: say on screen or in the narration that the Use, Settle and Desk
  shots run on the local devnet with demo accounts, test tokens and a simulated consent authority, and that the
  L1 is planned, not deployed (README section 13).

Checklist before recording: seed loaded (`pnpm dev` prints the summary), gateway shows ≥ 2 connected nodes,
Fuji addresses present on the Network page if recording against Fuji.
