# Off-chain services

Three Node 22 + TypeScript services, run with `tsx` (no build step). Shared code lives in `@tne/sdk`
(`packages/sdk/src`) and `services/shared` (environment parsing, deployments lookup, logging).

| Service | What it does | Default address | Start |
| --- | --- | --- | --- |
| [Gateway](#gateway) `services/gateway` | OpenAI-compatible API for buyers; routes jobs to connected provider nodes; meters dTok; probes nodes; builds evidence and signs delivery reports (attestor) | `http://127.0.0.1:8787` | `pnpm --filter @tne/gateway start` |
| [Node agent](#node-agent-tne-node) `services/node` | Provider CLI `tne-node`: key, registration, collateral, asks, and `serve` (connects a model backend to the gateway) | connects to `ws://127.0.0.1:8787/v1/nodes/connect` | `pnpm --filter @tne/node start <command>` |
| [Keeper](#keeper) `services/keeper` | Lists hourly series, publishes index periods, settles sellers, relays ICM messages between the two local chains; local fast-forward endpoint | `http://127.0.0.1:8788` (with `--time-travel`) | `pnpm --filter @tne/keeper start` |

For the whole local stack in one command (chain, contracts, seed data, gateway, keeper, one provider
node for each seeded provider that sells capacity, the market simulator and the web app) use the root
`pnpm dev` script (SPEC §10, `scripts/README.md`). The sections below run each service on its own.

## Before you start

1. `pnpm install` once at the repository root.
2. Deploy the contracts to the chain the services will use (`pnpm --filter @tne/contracts run deploy`, or
   `pnpm dev` for the local chain). The deploy script writes the deployments document
   `packages/sdk/deployments/<chainId>.json` (SPEC §5), which every service reads.
3. Optional: copy `.env.example` to `.env` at the repository root. Each service loads `<repo>/.env`;
   variables already set in the shell take precedence.

The gateway, the keeper and the node agent's chain commands ask the RPC for its chain id (or use
`CHAIN_ID`), load that chain's deployments document and check that the contracts they need have code
on the chain (`tne-node serve` talks only to the gateway). When they do not, they stop with a message
that says what to do, for example:

```
contracts are not deployed on chain 31337: no deployments file for it. Deploy first (`pnpm dev` does it
for the local chain, or `pnpm --filter @tne/contracts run deploy`), or set DEPLOYMENTS_FILE.
```

Exit status: `2` for an invalid setting (the message names the variable), `1` when the service cannot
start (RPC unreachable, contracts missing) or stops because the deployment disappeared (a restarted
local chain). Both the gateway and the keeper watch for the latter and exit so a supervisor can
restart them after a redeploy.

### Settings shared by all services

| Variable | Default | Meaning |
| --- | --- | --- |
| `RPC_URL` | `http://127.0.0.1:8545` | JSON-RPC endpoint of the chain (in `l1` / `multichain-local` mode: the chain of the exchange, see the keeper). |
| `CHAIN_ID` | the RPC's chain id | Expected chain id; the service refuses an RPC on another chain. |
| `DEPLOYMENTS_FILE` | `packages/sdk/deployments/<chainId>.json`, else the copy bundled into the SDK | An explicit deployments document. |
| `TNE_DATA_DIR` | `<repo>/.tne` | Local state: `gateway/` (usage receipts, evidence, reports), `node/key.json` (provider key), `keeper/` (relay queue). |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs are one line per event, values JSON-encoded. |

Local chains (31337 and 202612) use the public Hardhat test mnemonic for defaults (SPEC §9): the
attestor is dev account #1, the keeper and lister dev account #0 (Ops). These keys are public, so on
any other chain they are never used: the keeper needs `KEEPER_KEY`, the gateway signs reports only with
`ATTESTOR_KEY`, and `tne-node --dev-account` is refused.

---

## Gateway

```sh
pnpm --filter @tne/gateway start
# or: cd services/gateway && npx tsx src/index.ts
```

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `GATEWAY_PORT` | `8787` | HTTP and WebSocket port. |
| `GATEWAY_HOST` | `127.0.0.1` | Interface to listen on (`0.0.0.0` to accept remote nodes and buyers). |
| `ATTESTOR_KEY` | dev account #1 on local chains | Private key(s) of `DeliveryOracle` attestors, comma-separated: each signs the delivery reports; the first also submits them once they carry the oracle's threshold of signatures. Keys that are not active attestors are skipped with a warning. |
| `ATTESTOR_ENABLED` | `true` | `false` runs the gateway without the attestor: requests are still metered and recorded, but no evidence bundles or reports are made (the report grace then settles sellers on chain). |
| `ATTEST_INTERVAL_SECONDS` | `5` | How often ended series are checked for evidence and reports to make and submit. |
| `PROBE_INTERVAL_SECONDS` | `10` local, `60` elsewhere | How often each selling node is probed for availability and speed. |
| `TRUST_MOCK_SPEED` | `true` on the local Hardhat chain (31337) and local multichain devnets only | Judge `mock` nodes by the speed they report rather than the measured one (keeps CI and demos deterministic). Off on a deployed L1, whose chain id 202612 is also the local L1's. |
| `GATEWAY_CORS_ORIGINS` | any origin | Comma-separated list of allowed browser origins. |
| `GATEWAY_PUBLIC_URL` | none | Comma-separated URLs nodes use to reach the gateway (e.g. `https://gw.example`, behind a TLS proxy). A node signs the URL it dialed into its login, and the gateway accepts only these, so a login cannot be relayed through another server. Unset, only nodes on the same machine (loopback URLs) can log in; when set, list a loopback URL too (`http://127.0.0.1:8787`) for a node on the gateway's machine. |
| `REVOKED_KEY_NONCES` | none | API key nonces to refuse (16–64 hex characters each), comma-separated. |

### Endpoints

| Method and path | Auth | Answer |
| --- | --- | --- |
| `GET /health` | – | Status, chain id, chain time, connected nodes, attestor addresses. |
| `GET /v1/models` | – | OpenAI model list of the models connected nodes serve, each with `tne` metadata (providers, weight digests, backends, active series). |
| `POST /v1/chat/completions` | API key | OpenAI-compatible chat completion; `"stream": true` answers with server-sent events ending in `data: [DONE]`. |
| `GET /v1/usage` | API key | The buyer's entitlements (series, units, rate), usage buckets and receipts. |
| `POST /v1/keys/revoke` | buyer signature | A signed revocation (`@tne/sdk` `createKeyRevocation`): every key the buyer made for this gateway until its time is refused from then on. |
| `GET /v1/providers` | – | Connected nodes: models, measured tok/s, availability, recent probes. |
| `GET /v1/series/:id/delivery` | – | Per seller: contracted dTok, availability, traffic shortfall, provisional deliveredBps. |
| `GET /v1/evidence/:seriesId/:seller` | – | The evidence bundle, byte for byte (its keccak256 is the report's `evidenceHash`). |
| `GET /v1/evidence/:seriesId/:seller/report` | – | The signed `DeliveryReport` and whether it was submitted. |
| `GET /v1/nodes/connect` (WebSocket) | provider signature | Node agent connection (the provider key signs the gateway URL it dialed, the chain and the challenge nonce). |

### Calling the API

You need an API key and units of a series whose delivery window is open now.

**Get a key.** In the web app, open the **Use** page, connect the buyer wallet and sign: the page shows a
key `tne_<payload>.<signature>` (an EIP-191 signature over the canonical message of `@tne/sdk/apiKey`;
nothing is sent on chain). A key names the gateway it is for (the origin buyers call) and the chain, so it
is refused anywhere else; keys that name no gateway (version 1) work only on a local devnet gateway without
`GATEWAY_PUBLIC_URL`. Keys expire (30 days by default, 90 at most). The buyer revokes every key it made
until now by signing a revocation and posting it to `POST /v1/keys/revoke`; the operator can also refuse
key nonces with `REVOKED_KEY_NONCES`. For scripts on a local chain, the SDK makes one from a dev account
(here #13, a seeded buyer):

```sh
cd services/gateway
npx tsx --eval "import { createApiKey, devAccount } from '@tne/sdk'; createApiKey({ signer: devAccount(13), chainId: 31337, gateway: 'http://127.0.0.1:8787' }).then((k) => console.log(k.key))"

# revoke every key of that buyer made until now
npx tsx --eval "import { createKeyRevocation, devAccount } from '@tne/sdk'; createKeyRevocation({ signer: devAccount(13), chainId: 31337, gateway: 'http://127.0.0.1:8787' }).then((r) => fetch('http://127.0.0.1:8787/v1/keys/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r) })).then((res) => res.text()).then(console.log)"
```

**curl**

```sh
export TNE_API_KEY=tne_...            # from the Use page

curl -s http://127.0.0.1:8787/v1/models

curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $TNE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model": "mock-1", "messages": [{"role": "user", "content": "Say hello in five words."}]}'

# streaming (server-sent events)
curl -sN http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $TNE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model": "mock-1", "stream": true, "messages": [{"role": "user", "content": "Count to ten."}]}'

# what the key is entitled to and what it has used
curl -s http://127.0.0.1:8787/v1/usage -H "Authorization: Bearer $TNE_API_KEY"
```

**OpenAI SDK (Node, `npm install openai`)**

```ts
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: 'http://127.0.0.1:8787/v1', apiKey: process.env.TNE_API_KEY });

const reply = await client.chat.completions.create({
  model: 'mock-1',
  messages: [{ role: 'user', content: 'Say hello in five words.' }],
});
console.log(reply.choices[0].message.content, reply.usage);

const stream = await client.chat.completions.create({
  model: 'mock-1',
  messages: [{ role: 'user', content: 'Count to ten.' }],
  stream: true,
});
for await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta?.content ?? '');
```

**OpenAI SDK (Python, `pip install openai`)**

```python
import os
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key=os.environ["TNE_API_KEY"])
reply = client.chat.completions.create(model="mock-1", messages=[{"role": "user", "content": "Say hello."}])
print(reply.choices[0].message.content)
```

Use any model id that `GET /v1/models` lists (`mock-1` is what a mock node serves). Request headers:
`X-TNE-Series: <id>` picks the series to draw on when the buyer holds several active ones (default: the
largest holding). Response headers: `X-TNE-Series`, `X-TNE-Provider` (the seller that served the request),
`X-TNE-Receipt`, `X-TNE-DTok` (normalized dTok counted), `X-Request-Id`. The body carries the same
facts in a `tne` object (`seriesId`, `provider`, `dTok`, `receiptId`); in a stream, the last chunk
before `data: [DONE]` does.

Errors use the OpenAI shape `{"error": {"message", "type", "param", "code"}}`:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_json`, `invalid_series`, … | Malformed request (the message names the field). |
| 400 | `context_length_exceeded` | The prompt (about four characters per token) plus `max_tokens` exceed the context the series grade serves at par (G1 200,000 · G2 128,000 · G3 64,000 · G4 32,000 tokens). |
| 400 | `request_rejected` | Every provider tried refused the request itself (its backend answered HTTP 400, 413 or 422). |
| 401 | `missing_api_key`, `expired_api_key`, `revoked_api_key`, `invalid_api_key` | No key, or the key does not verify: wrong signature, made for another gateway or chain, longer than 90 days, or revoked by its buyer. |
| 403 | `no_units`, `no_active_capacity`, `series_not_active` | The buyer holds no units of a series whose window is open now. |
| 404 | `model_not_found`, `series_not_found`, … | Unknown model or series. |
| 413 | `request_too_large` | Body over the limit, or a job too large for a provider node (1 MiB). |
| 429 | `rate_limit_exceeded` | The units held allow fewer dTok per minute than requested; `Retry-After` says when to retry. Admission reserves the whole estimate, prompt plus `max_tokens` (at output weight), so a large `max_tokens` leaves less room for requests in flight at the same time. |
| 502 / 504 | `provider_failed` / `provider_timeout` | The provider failed or timed out, after the gateway tried the other sellers of the series where it could. A failed attempt counts against that seller in its delivery evidence when the seller caused it (the receipt's `excused` says why one does not), and the buyer is not charged for it. |
| 503 | `no_provider_available`, `chain_unavailable` | No connected node serves the model for this series, or the RPC is down. |

---

## Node agent (`tne-node`)

```sh
pnpm --filter @tne/node start --help
pnpm --filter @tne/node start <command> [options]
# or: cd services/node && npx tsx src/cli.ts <command> [options]
```

| Command | Does |
| --- | --- |
| `init` | Creates the provider key file `.tne/node/key.json` (unless `TNE_PROVIDER_KEY` is set) and prints the address. |
| `register --kind local\|datacenter --region USE\|EUW\|TRC --name <n> --model <m>` | Registers the provider in `ProviderRegistry` (status Provisional until the attestor qualifies the endpoint). |
| `collateral deposit\|withdraw <usd>` | Moves seller collateral (approves the settlement token when needed). |
| `ask --series <id> --price <usd per M dTok> --lots <n>` | Places a primary ask on a series that has not started. |
| `status [--json]` | Registry status, balances, collateral, open asks and positions. |
| `serve --backend ollama\|openai\|mock` | Connects to the gateway and serves jobs and probes from the backend. Reconnects with backoff. |

Global options: `--rpc <url>`, `--chain-id <id>`, `--deployments <file>`, `--key-file <path>`,
`--dev-account <index>` (a Hardhat dev account, local chains only), `--log-level <level>`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `TNE_PROVIDER_KEY` | key file | Provider private key (instead of `.tne/node/key.json`). |
| `TNE_GATEWAY_URL` | `ws://127.0.0.1:8787/v1/nodes/connect` | Gateway WebSocket (`--gateway`). |
| `TNE_BACKEND` | – | `ollama`, `openai` or `mock` (`--backend`). |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama server (`--url`). |
| `OPENAI_BASE_URL` | `http://127.0.0.1:8000` | OpenAI-compatible server, with or without `/v1` (`--url`). |
| `OPENAI_API_KEY` | – | Bearer token for that server, if it needs one (`--api-key`). |

`serve` also takes `--model <ids>` (comma-separated; default: every model the backend lists),
`--max-concurrency <n>` (default 4), and for the mock backend `--tok-per-sec <n>` (default 120) and
`--mock-fail-every <n>`. A gateway on another machine is dialed over `wss://` only (buyers' prompts and the
answers cross that link); `--allow-insecure-gateway` allows plain `ws://` on a private network, and the gateway
must then list that URL in `GATEWAY_PUBLIC_URL`.

### Quickstart on a local chain

With a local chain, the contracts, the seed data and the gateway running, a seeded provider can serve
straight away:

```sh
pnpm --filter @tne/node start serve --backend mock --dev-account 4
```

Dev accounts #4–#10 are the seeded providers. The gateway routes a buyer's request only to sellers in
the series the buyer holds, so a node earns traffic once its provider has sold into an active series.

### Onboarding on a test network

```sh
pnpm --filter @tne/node start init                       # prints the provider address
# fund the address with gas and test USDC, then:
pnpm --filter @tne/node start register --kind local --region EUW --name "My homelab" --model llama3.1:8b --backend ollama
pnpm --filter @tne/node start status                     # wait for the attestor to qualify the endpoint
pnpm --filter @tne/node start collateral deposit 500
pnpm --filter @tne/node start ask --series 42 --price 2.45 --lots 2
pnpm --filter @tne/node start serve --backend ollama --gateway wss://<gateway host>/v1/nodes/connect
```

### Backends

**Mock** (deterministic text at a fixed speed; for CI and demos):

```sh
pnpm --filter @tne/node start serve --backend mock --tok-per-sec 120
```

**Ollama** (`/api/chat` streaming; the weights digest comes from `/api/tags`):

```sh
ollama pull llama3.1:8b
ollama serve                                              # listens on 127.0.0.1:11434
pnpm --filter @tne/node start serve --backend ollama --model llama3.1:8b
```

**vLLM** (OpenAI-compatible server):

```sh
vllm serve Qwen/Qwen2.5-7B-Instruct --port 8000
pnpm --filter @tne/node start serve --backend openai --url http://127.0.0.1:8000 --model Qwen/Qwen2.5-7B-Instruct
```

**llama.cpp** (`llama-server`, OpenAI-compatible):

```sh
llama-server -m ./models/llama-3.1-8b-instruct-q4_k_m.gguf --port 8080
pnpm --filter @tne/node start serve --backend openai --url http://127.0.0.1:8080
```

LM Studio and other OpenAI-compatible servers work the same way with `--backend openai`. The node asks
for `stream_options.include_usage`; when a server sends no token counts, the node estimates them from
the text length and logs a warning.

---

## Keeper

```sh
pnpm --filter @tne/keeper start                    # the loop
pnpm --filter @tne/keeper start --time-travel      # plus the local fast-forward endpoint on :8788
pnpm --filter @tne/keeper start --once             # one pass, print what it did, exit (1 if a stage failed)
```

Each tick (every `KEEPER_INTERVAL_SECONDS`, and at once again while a stage has more work) runs four
stages, each isolated from the others (SPEC §5.3):

1. **List**: keeps the next `KEEPER_LIST_AHEAD` hourly series listed for each key of `KEEPER_LIST_KEYS`
   (needs a key with `LISTER_ROLE`; the role is checked again every 5 minutes).
2. **Publish**: publishes every ended, unpublished period of every index key the `ComputePriceIndex`
   knows, in order, and after each one calls `IndexBroadcaster.broadcast` when the deployment has a
   broadcaster (paused for 5 minutes at a time while the broadcaster refuses the keeper or has no
   mirror set).
3. **Settle**: settles the sellers of ended series, through `SettlementKeeper.checkUpkeep` /
   `performUpkeep` when it is deployed, otherwise with `CapacityExchange.settleSeller` (a seller is due
   once its delivery report is in or the report grace has passed).
4. **Relay** (`multichain-local` only): delivers `MessageSent` events of each `MockTeleporterMessenger`
   to the messenger of the other chain.

Answers that mean "not yet" (a period that has not ended on chain, a report still in its grace) and
races with other senders (a series or point created by someone else first) are expected and logged at
debug level. Other failures are retried per action with exponential backoff (15 s doubling to 15 min)
and reported in the tick summary.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `KEEPER_KEY` | dev account #0 on local chains; required elsewhere | Sends publish, settle, upkeep, broadcast and relay transactions. |
| `LISTER_KEY` | dev account #0 on local chains; none elsewhere | Lists series (`LISTER_ROLE`); without it listing is off. |
| `KEEPER_INTERVAL_SECONDS` | `15` | Seconds between ticks (1–3600). |
| `KEEPER_LIST_KEYS` | `DGT.G1.USE.D2,DGT.G2.EUW.D2,DGT.G3.EUW.D1,DGT.G4.EUW.D0` | Index keys whose hourly series stay listed. |
| `KEEPER_LIST_AHEAD` | `3` | Hourly series kept listed ahead per key (0 turns listing off). |
| `KEEPER_SETTLE_VIA` | `auto` | `upkeep`, `direct`, or `auto` (upkeep when `SettlementKeeper` is deployed). |
| `KEEPER_UPKEEP_MAX_ITEMS` | `20` | Settlements per `performUpkeep`. |
| `KEEPER_MAX_PUBLISH_PER_TICK` | `200` | Index points published per tick, over all keys. |
| `KEEPER_MAX_SETTLE_PER_TICK` | `100` | Settlements per tick. |
| `KEEPER_BROADCAST` | `true` | Broadcast each published point when an `IndexBroadcaster` is deployed. |
| `KEEPER_RELAY` | `true` | Relay ICM messages in `multichain-local` mode. |
| `KEEPER_DEV_PORT` | `8788` | Port of the `--time-travel` endpoint. |
| `PEER_RPC_URL` | `:8545` for chain 31337, `:8546` for chain 202612 | `multichain-local`: RPC of the other local chain. |
| `PEER_DEPLOYMENTS_FILE` | `packages/sdk/deployments/<peer chainId>.json` | `multichain-local`: deployments document of the other chain. |

### Fast-forward (`--time-travel`)

For the web app's **Fast-forward** button and the demo script. It listens on `127.0.0.1` only, answers
any origin (CORS), and refuses to start unless every chain it drives is a local devnet (31337 or 202612).

```sh
# move chain time forward one hour (both chains in multichain-local mode), then run a keeper tick
curl -s -X POST http://127.0.0.1:8788/dev/advance -H 'Content-Type: application/json' -d '{"seconds": 3600}'

# the same, answering only after the tick, with what it listed, published and settled
curl -s -X POST http://127.0.0.1:8788/dev/advance -H 'Content-Type: application/json' -d '{"seconds": 3600, "wait": true}'

curl -s http://127.0.0.1:8788/dev/time      # latest block time per chain, the keeper's estimate, distance from the wall clock
curl -s http://127.0.0.1:8788/dev/status    # ticks, totals, last tick, listing / broadcast state
```

`seconds` is a whole number from 1 to 31,536,000 (365 days). Each advance is `evm_increaseTime` +
`evm_mine` on every chain; advances sent together are applied one after the other. Errors answer
`{"error": {"code", "message"}}` with 400 (invalid body), 404, 405 or 502 (a chain refused).

### Chains and ICM (`multichain-local`)

In `multichain-local` mode the exchange lives on chain 202612 (the T&E L1) and chain 31337 stands in
for C-Chain, each with a `MockTeleporterMessenger`. Point `RPC_URL` at either chain: the keeper finds
the exchange's chain, checks that the two deployments name each other as ICM peers, and relays messages
in each direction whose destination messenger grants it `RELAYER_ROLE`, oldest first. The relay queue
and scan position are kept in `<TNE_DATA_DIR>/keeper/` so a restart neither skips nor repeats work; a
message whose delivery keeps failing is retried with backoff and, after 5 attempts, logged as an error
and set aside with its last error in that state file (`/dev/status` counts the messages still queued). On Fuji and on a real L1 we are building toward the standard ICM relayer
instead; the keeper relays only between local chains.

---

## Simulator

```sh
pnpm --filter @tne/keeper sim             # the loop, beside the keeper (pnpm dev starts it)
pnpm --filter @tne/keeper sim --once      # one pass, print its summary, exit (1 if an action failed)
```

The demo deployments stay alive with **simulated market activity** by the fictional demo accounts of SPEC §9:
without it, a seeded local devnet (whose clock runs about two days ahead of the wall clock) and Fuji (where
the seed cannot move the clock) would publish NO_TRADES for every index period after the seed. Every trade the
simulator makes is between demo accounts and is disclosed as simulated wherever it is shown. It runs as its own
process next to the keeper: the keeper lists the hourly series, publishes and settles; the simulator trades.

In every index period, for each key of `SIM_KEYS`, it:

1. finds the next listed hourly series that starts at least 2 minutes ahead (10 minutes off local devnets);
2. reads every print already recorded in the period (the `PrintRecorded` logs, anyone's: a judge's trades
   count), and plans the trades that make the period's point **SUFFICIENT**: at least 5 prints (5–7 on local
   devnets), at least 3 buyer–seller pairs, no buyer above 20%, no seller above 30% and no pair above 40% of the
   volume, with the least-loaded demo buyer taking lots from the least-loaded eligible demo provider;
3. places one ask per chosen provider at its price for the period (a resting ask at that price is reused) and
   sends the purchases;
4. keeps two demo asks above and two demo bids below the price on each of the next two hourly series
   (`SIM_DEPTH`), and once a period cancels the demo accounts' orders that can no longer fill.

Prices follow a seeded random walk per key around $4.80 (G1.USE.D2), $2.45 (G2.EUW.D2), $1.15 (G3.EUW.D1) and
$0.62 (G4.EUW.D0) per M dTok, anchored on the index's own last value, mean-reverting, within ±25% of those
levels and at most 20% from the previous official value (so the 30% outlier hold never trips), on the tick;
each provider prices within two ticks of the period's level. Demo accounts are topped up as they need it: tUSDC
from the MockUSDC faucet, seller collateral, and gas from Ops (#0). In `multichain-local` mode the settlement
token is USDC bridged over ICM, which has no faucet: the buyers trade on what the seed bridged to them, and a
buyer that runs out is reported (bridge more with the seed, or restart the stack).

**Time.** It polls the time the next block will carry (the pending block), so both a fast-forward of the
keeper's dev server and the wall clock move it into the next period: a pass at every new period, another every
`SIM_RECHECK_SECONDS` (someone else's print can break a limit), and a retry 15 s after a pass that left work
undone (for example, the keeper had not listed the series yet). A fast-forward that skips periods leaves those
without trades (they publish CARRIED).

**Restarts and parallel runs.** What a pass does is decided from the chain alone: a second pass in the same
period (a restart, a second simulator) finds the period SUFFICIENT and sends nothing. When others' prints in a
period are too large to dilute (16 trades of up to 64 lots), it leaves that period alone, which then publishes
with its concentration flags. One line per period:

```
period 499019 (2026-12-05T11:00Z, simulated demo activity) · G1.USE.D2 +10 trades n 10 SUFFICIENT @ 4.885 · G2.EUW.D2 +10 trades n 10 SUFFICIENT @ 2.45 · G3.EUW.D1 +8 trades n 8 SUFFICIENT @ 1.154 · G4.EUW.D0 +7 trades n 7 SUFFICIENT @ 0.603 · 8 depth orders · 8 stale orders cancelled · 68 tx, 16,960,575 gas, 0.01696 ETH
```

**Accounts.** On local devnets the public test mnemonic (#0–#27). Elsewhere the demo accounts are derived from
`SIM_KEY` (else `DEPLOYER_KEY`) exactly as the deploy and seed scripts derive them, so it must be the key the
deployment was seeded with; with any other key the demo providers are not registered there and their keys are
skipped (the simulator says so at start).

**Delivery of simulated positions.** The gateway probes every seller of an active series, and a seller with no
connected node is measured unavailable: its sales would be reported at 0% delivery when the series ends (the
imbalance comes out of its collateral, then the Assurance Fund). `pnpm dev` starts a mock node for every
provider with a local key that sells (`scripts/lib/providers.ts`), the demo providers the simulator trades as
included. Running the simulator on its own, connect one per demo provider
(`pnpm --filter @tne/node start serve --backend mock --dev-account <n>`, providers #4–#10 and #18–#21). Series
that a fast-forward skips are never observed and settle by the report grace as full delivery.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `RPC_URL`, `CHAIN_ID`, `DEPLOYMENTS_FILE`, `PEER_RPC_URL`, `PEER_DEPLOYMENTS_FILE` | as for the keeper | The chain and its deployments document; in `multichain-local` mode it trades on the chain of the exchange (the T&E L1). |
| `SIM_KEY` | `DEPLOYER_KEY`; the test mnemonic on local devnets | Root key of the demo accounts (required off local devnets). |
| `SIM_SEED` | `tne-demo` | Seed of the price walk, the lot sizes and the order of the participants. |
| `SIM_KEYS` | the four DGT keys | Comma-separated index key labels to keep active, e.g. `DGT.G2.EUW.D2,DGT.G4.EUW.D0`. |
| `SIM_LOTS` | `2` on local devnets, `1` elsewhere | Lots per trade (varied by up to half either way on local devnets). |
| `SIM_INTERVAL_SECONDS` | `3` on local devnets, `30` elsewhere | How often chain time is polled. |
| `SIM_RECHECK_SECONDS` | `60` | A full pass at least this often within a period. |
| `SIM_DEPTH` | `true` on local devnets, `false` elsewhere | Resting demo asks and bids on the next two hourly series. |
| `LOG_LEVEL` | `info` | `debug` also logs the passes that had nothing to do. |

### Fuji: the keeper's activity step

The hourly Fuji keeper (`.github/workflows/fuji-keeper.yml`, `pnpm --filter @tne/contracts keeper:fuji`) runs the
same engine once per run when `KEEPER_ACTIVITY=1` (or `--activity`), as the demo accounts derived from
`FUJI_DEPLOYER_KEY`, with the fewest transactions that keep each key SUFFICIENT: one lot per trade, five trades
per key (seven for G2.EUW.D2, which has four eligible providers), one ask per provider, no resting orders. The
workflow runs at :07 and :37, so a delayed or skipped scheduled run still leaves one run in every period; the
second run of a period finds it SUFFICIENT and sends nothing.

| Variable | Default | Meaning |
| --- | --- | --- |
| `KEEPER_ACTIVITY` | off | `1` turns the step on (the workflow sets it). |
| `KEEPER_ACTIVITY_KEYS` | `DGT.G1.USE.D2,DGT.G2.EUW.D2` (`all` for the four DGT keys) | Keys to keep active; fewer keys cost proportionally less. |
| `KEEPER_ACTIVITY_LOTS` | `1` | Lots per trade (gas does not depend on it; tUSDC comes from the faucet). |
| `KEEPER_ACTIVITY_MIN_AVAX` | `0.05` | Below this (and below five runs at the current gas price), the step is skipped with a warning. |
| `KEEPER_ACTIVITY_SEED` | `tne-fuji` | Seed of the price walk. |

**Cost.** Each run prints its transactions, gas and AVAX, and what a day costs at the current gas price.
Measured over 19 hourly index periods on a local chain with Fuji's chain id and the default two keys: about
9.3 million gas per period (31–32 transactions: the trades and asks of the activity, and the keeper's own
publishing, listing and settlement), 225 million a day: **about 0.23 AVAX a day at 1 nAVAX per gas, 1.1 AVAX
at 5 nAVAX, 5.6 AVAX at 25 nAVAX**. One key costs about 5.1 million gas per period, the keeper without the
activity step about 1 million, and a run with nothing due (the second run of a period) costs nothing. The
full gas table and the current Fuji gas price: `docs/DEPLOYMENTS.md`. Keep the deployer funded for a few days
at that rate (the Fuji faucet: https://core.app/tools/testnet-faucet/).

---

## Tests and type checks

```sh
pnpm --filter "./services/*" test         # node:test via tsx, all three services
pnpm --filter @tne/gateway test           # one service
pnpm --filter "./services/*" typecheck
```

The tests run against in-memory chains, scripted nodes and local HTTP servers on random ports; they
need no chain, no model server and no network.
