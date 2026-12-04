# @tne/web: the Exchange of AI app

Vite + React + wagmi/viem, a static build (relative base, hash routes) that GitHub Pages serves as the
live demo. Pages: Overview, Markets, Series, Provide, Use, Desk, Index, Assurance and Network
(docs/SPEC.md §6, docs/DESIGN.md).

```sh
pnpm dev                              # from the repository root: chain, contracts, seed, services and this app
pnpm --filter @tne/web dev            # this app alone (Vite dev server)
pnpm --filter @tne/web build          # static build in dist/
pnpm --filter @tne/web test           # unit and component tests
pnpm --filter @tne/web typecheck
pnpm --filter @tne/web test:snapshot  # the live-demo check (below)
pnpm --filter @tne/web snapshot       # record the Demo snapshot again (below)
```

## Networks

The network selector offers **Local devnet** (31337), **Avalanche Fuji** (43113), the **Demo snapshot**
and the **T&E L1** (202612, local). A first visit opens `VITE_DEFAULT_CHAIN_ID` when the build sets it;
otherwise the dev server opens the local devnet and a production build opens **Fuji when the build
carries a Fuji deployment** (packages/sdk/deployments/43113.json), **else the Demo snapshot**. A link
can pick one: `#/markets?chain=43113`, `#/?chain=snapshot`. Build settings are documented in
`.env.example` and `src/vite-env.d.ts`.

## The Demo snapshot

A recording of a seeded local run of these contracts, replayed in the browser, so the live demo shows a
full market (series, order books, prints, settlement, index history, desk slices, the fund, provider
nodes) with no chain, gateway or keeper behind it. It is labelled as a recording everywhere it shows:

- a banner on every page: "Recorded from a local run of these contracts on <date>, block <n>. Read-only.";
- reads come from the recording: a custom EIP-1193 transport answers every JSON-RPC call the app made
  while it was recorded (`src/lib/snapshotReplay.ts`), and the gateway's GETs come from the recorded
  answers through `snapshot://gateway/…` URLs. A request the recording does not hold fails like a read
  that failed, with "Not in the demo snapshot" in the page's error state;
- the app's clock stands still at the recorded chain time, so every question that depends on "now" is
  the one that was recorded;
- nothing can be sent: transaction buttons say "This is a read-only recording. To trade, run the stack
  locally with pnpm dev.", signatures are refused with the same sentence, and the faucet is hidden;
- **View as** replaces "Act as": pick one of the seed's demo accounts (fictional names) to see its
  holdings, positions, provider record and slices, read-only;
- it has its own chain id inside the app (313370), so nothing it caches is shared with the local devnet.

Files, in `public/snapshot/` (served next to the app):

| File | What |
|---|---|
| `manifest.json` | chain id, recorded block and its hash, chain time, recording date, git commit, crawl and file sizes |
| `deployment.json` | the recorded deployment, under the snapshot's chain id |
| `rpc.json.gz` | every distinct JSON-RPC call and its answer, `[method, params, answer]`, gzip-compressed JSON |
| `http.json` | every distinct gateway (and keeper) GET and its answer, `[service, method, path, status, body]` |

### Recording it again

Record again after a change to the contracts, the seed or the data the pages read (a page that asks
something new shows "Not in the demo snapshot" until then), run the check and commit `public/snapshot/`:

```sh
pnpm --filter @tne/web snapshot            # about 15–25 minutes
pnpm --filter @tne/web test:snapshot
```

`scripts/record-snapshot.ts` starts a seeded stack (`scripts/lib/stack.ts`) in `.tne/snapshot/`, runs a
few fast-forwarded index periods (the keeper lists, publishes and settles; one pass of the market
simulator per period keeps every index key SUFFICIENT), then freezes the chain (no more blocks). It
builds the app in recording mode (`VITE_SNAPSHOT_RECORD_RPC` and `VITE_SNAPSHOT_RECORD_HTTP`: the Demo
snapshot reads through the recorder's proxies instead of the recording), serves it on 127.0.0.1 behind a
proxy that records every JSON-RPC call (batches included) and every gateway and keeper GET, and crawls
every route, every series and slice page and every index key in headless Chromium, as a visitor and as
each demo account, with the page clock fixed at the frozen chain time. The recording is deduplicated;
block answers keep only the fields the app reads and contract code only its first 32 bytes (the app
checks that code exists), and `rpc.json` is stored gzip-compressed. Options: `--periods <n>`,
`--personas all|none|<indexes>`, `--contexts <n>`, `--out <dir>`, `--dir <dir>`, `--no-compile`
(`pnpm --filter @tne/web snapshot -- --help`). It needs the Playwright library and Chromium, like
`pnpm e2e`.

### The live-demo check

`pnpm --filter @tne/web test:snapshot` builds the app as GitHub Pages does (no network settings), serves
the files with a plain static server, and visits every route on the Demo snapshot with nothing else
running. It fails on a request to any other origin (a local chain, gateway or keeper included), a
console error, an error state, a request the recording does not hold, or a page without recorded data;
it also views as a buyer and a provider and checks that their writes say they cannot run (on the
newest series, which a seeded run still trades). `SNAPSHOT_SITE_DIST=<dir>` checks an existing build
instead; `SNAPSHOT_SITE_ALL=1` also visits every route as every demo account (about 10 minutes).
