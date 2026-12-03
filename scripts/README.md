# Local stack scripts

`pnpm dev` runs the whole product on your machine; `pnpm e2e` runs it headless and drives the web
app through the main journeys. Both are built on one library, `scripts/lib/stack.ts`, which other
tools (a demo recorder, for example) can use as well. Linux and macOS; on Windows, run them in WSL.

## `pnpm dev`

```sh
pnpm install
pnpm dev                      # one chain (31337)
pnpm dev:multichain           # the exchange on the T&E L1 stand-in (202612), C-Chain stand-in (31337), ICM relayed by the keeper
pnpm dev --help
```

It starts, in order, and stays in the foreground until Ctrl-C:

1. the contracts compile (a no-op when nothing changed),
2. a Hardhat node per chain,
3. the deploy and the demo seed (`pnpm --filter @tne/contracts run deploy`), written to
   `.tne/dev/deployments/<chainId>.json`; the committed deployment records are not touched,
4. the gateway, the keeper with its time-travel endpoint, a provider node (`tne-node serve`) for each
   seeded provider that sells capacity (more start when others begin to sell), the market simulator
   (simulated activity by demo accounts) and the web app (Vite dev server).

Then it prints the URLs, the demo personas and what each can do, and a short tour.

| Option | Effect |
| --- | --- |
| `--multichain` | two chains, as above |
| `--backend mock\|ollama\|openai` | model backend of the provider nodes: mock (default), Ollama at `OLLAMA_URL`, or an OpenAI-compatible server at `OPENAI_BASE_URL` |
| `--no-web` | no web app |
| `--no-seed` | contracts only: no providers, market, history or desk slices |
| `--no-sim` | no market simulator |
| `--port-base <n>` | ports n to n+4 instead of the defaults (also `TNE_PORT_BASE`, or one at a time with `TNE_RPC_PORT`, `TNE_L1_RPC_PORT`, `TNE_GATEWAY_PORT`, `TNE_KEEPER_PORT`, `TNE_WEB_PORT`) |

| Service | Default port | Log |
| --- | --- | --- |
| C-Chain RPC (31337) | 8545 | `.tne/logs/chain.log` |
| T&E L1 RPC (202612, `--multichain`) | 8546 | `.tne/logs/chain-l1.log` |
| Gateway | 8787 | `.tne/logs/gateway.log` |
| Keeper and its time travel (`POST /dev/advance`) | 8788 | `.tne/logs/keeper.log` |
| Web app | 5173 | `.tne/logs/web.log` |
| Provider nodes, simulator, deploy | – | `.tne/logs/node-<n>.log`, `sim.log`, `deploy.log` |

The console shows every service's output with its name in front (the chain's RPC log stays in its
file). If a port is taken, nothing starts and the message names the port and the service. If a service
stops on its own, the others are stopped and `pnpm dev` exits non-zero with the end of that service's
log. Moved ports get their own run directory, `.tne/dev-<rpc port>/`, so two stacks can run side by side.

## `pnpm e2e`

```sh
npm install -g playwright@1.63.0 && npx playwright install --with-deps chromium   # once
pnpm e2e                      # every journey
pnpm e2e --only smoke,buyer   # some of them
pnpm e2e --help
```

It starts the stack on free ports (no market simulator unless `--sim`: the journeys check exact
balances), builds the web app against that deployment, serves the build with `vite preview`, and runs
the journeys in `apps/web/e2e` one after the other with `node:test`, the Playwright library (loaded from
the global npm root) and viem for chain assertions:

| Journey | Checks |
| --- | --- |
| `smoke` | every route for the demo personas it matters to, at 1440 and 390 px: no console error, uncaught exception, failed request or horizontal overflow |
| `assurance` | the Assurance LP deposits into the Delivery Assurance Fund and withdraws |
| `desk` | a seeded slice goes through consent and execution, signed by the simulated consent authority, and prints |
| `provider` | a new address with a browser wallet registers as a local provider, posts collateral, is qualified by the attestor and places an ask |
| `buyer` | buy a lot, sign an API key, Try it streams an answer from a provider node, fast-forward past the window, the keeper settles, redeem (or nothing to redeem after full delivery) |

Ids are read from the chain, never assumed. Everything goes to `.tne/e2e/`: `logs/` (services),
`journeys/` (each journey's output), `screenshots/` (a screenshot and the page's problems for each
failed step), `stack.json`. It exits non-zero when a journey fails; CI uploads that folder.

A journey also runs by hand against a stack that is up, through that stack's `stack.json`; for
example with `pnpm dev --no-sim` running in another terminal (the Playwright library must resolve:
`NODE_PATH="$(npm root -g)"`):

```sh
cd apps/web
TNE_STACK_FILE=../../.tne/dev/stack.json node --import tsx --test e2e/smoke.e2e.ts
```

## The library

```ts
import { start } from './lib/stack.js';

const stack = await start({ dir: '.tne/video', ports: 'random', web: 'preview', sim: true });
// stack.urls: rpc, l1Rpc?, coreRpc, gateway, gatewayWs, keeper, web
// stack.deployment, stack.deploymentFiles, stack.accounts, stack.nodes(), stack.processes()
void stack.failure.then((error) => console.error(error.report())); // a service stopped on its own
await stack.stop();
```

`start(options)` takes the run directory (`deployments/`, `data/` for the services, `stack.json`, a
lock), the log directory, the mode, fixed or random ports, `seed`, `sim`, `web` (`dev`, `preview` or
`none`), the node backend, the keeper interval, an `echo` sink for every output line, a `progress` sink
and an `AbortSignal`. It resolves once every service answers and rejects with a `StackError` that names
the service and quotes the end of its log. Each child runs in its own process group; `stop()` ends each
group (SIGTERM, then SIGKILL), and a small reaper process ends them if the caller dies first. Variables
of a developer's `.env` that point at another chain (keys, RPCs, deployment files, ports) are cleared
for the children; the rest (log level, model servers, tuning) passes through.

Tests: `pnpm run test:scripts` (unit tests and two runs of the real stack).
