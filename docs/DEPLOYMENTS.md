# Deployments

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

Every contract above was source-verified on Routescan/Snowtrace on 4 Dec 2026. Deploy transactions, roles and
verification status: README section 3.1 and `hackathon.json` → `deployments`.

## Deploy to Fuji (one click)

This deployment of Exchange of AI is on Avalanche Fuji C-Chain, a test network: every balance below is
test AVAX, the settlement token is the mintable test token tUSDC, and the demo accounts, providers and
trades are simulated and fictional.

1. **Fund the deployer.** Send Fuji C-Chain test AVAX to the deployer
   [`0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4`](https://testnet.snowtrace.io/address/0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4)
   (how much: [Test AVAX needed](#test-avax-needed)).
2. **Key.** The repository secret `FUJI_DEPLOYER_KEY` holds the deployer's private key (Settings → Secrets
   and variables → Actions). Optional repository variable: `FUJI_RPC_URL` (default: the public Fuji RPC).
3. **Run it.** Actions → **Deploy to Fuji** → Run workflow on `main`, with *seed* on and *force* off.

What the run does, in order:

| Step | What happens |
|---|---|
| Preflight | Reads the deployer's balance and the gas price (base fee and priority fee) and writes them to the job summary. Sends nothing. Stops the run with the amount needed, the amount held and the address to fund when the wallet cannot pay for the deploy and the seed. |
| Deploy | 36 transactions: 14 contracts (tUSDC, registry, capacity token, oracle, index, Assurance Fund vault, exchange, desk, settlement keeper, five index feeds) and their roles. Skipped when `packages/sdk/deployments/43113.json` already records a deployment and *force* is off. |
| Record | Commits `packages/sdk/deployments/43113.json`, `contracts/deployments/fuji.json`, the generated SDK index, the README address table and the table at the top of this page. |
| Seed | `seed -- --live`: funds the demo accounts with test AVAX for gas and with tUSDC, registers and qualifies the demo providers, takes five desk slices to Printed and opens the next hourly and daily markets with resting orders (simulated demo activity). |

The **Pages** workflow then publishes the web app, which opens on Fuji once the record is on `main`, and the
**Fuji keeper** starts at its next run (`:07` or `:37`).

### Running it again

Every run is safe to repeat; nothing that was paid for is sent twice.

- **The seed failed** (for example out of test AVAX): the record is already committed. Top up and run the
  workflow again: the deploy step is skipped and the seed skips the steps it finished.
- **The deploy stopped half-way** (out of test AVAX, an RPC failure): the run commits its journal,
  `contracts/deployments/fuji.journal.json`. Run the workflow again: it resumes, reusing every contract and
  setting the first attempt paid for, and deletes the journal when it records the deployment. To start
  over instead, delete the journal file first.
- **force** deploys a new set of contracts and replaces the record (the old contracts stay on chain,
  unused).
- The keeper sends from the same key, so a deploy run first waits for a keeper run in progress, and keeper
  runs that start while a deploy runs skip.
- Each run also keeps its deployment files as a workflow artifact (`fuji-deployment-…`), in case a commit
  could not be pushed.

From a terminal, the same steps are:

```bash
export RPC_URL=https://api.avax-test.network/ext/bc/C/rpc DEPLOYER_KEY=…   # never commit the key
SEED=true pnpm --filter @tne/contracts run deploy -- --preflight             # reads only
pnpm --filter @tne/contracts run deploy                                       # deploy (resumes a journal)
pnpm --filter @tne/contracts seed -- --live                                   # seed
```

## Test AVAX needed

Gas, measured by running exactly these steps (single mode, `INDEX_PERIOD=3600`, `REPORT_GRACE=3600`,
`seed -- --live`, then the keeper for 19 hourly index periods) on a local node with Fuji's chain id, so
the scripts took their live-network paths:

| Step | Gas | Transactions |
|---|---:|---:|
| Deploy | 26.2 million | 36 |
| Live seed, burned | 35.7 million | 263 (112 by the deployer, 151 by demo accounts) |
| Live seed, held by the deployer when it starts | 136.2 million | gas money for 25 demo accounts (121.2 million) and its own reserve (15 million) |
| Keeper, one hourly index period, two activity keys (default) | 9.0 to 9.3 million | 31 to 32 |
| Keeper, one key / four keys | 5.1 / 17.3 million | 20 / 54 |
| Keeper, activity off (publish five keys, list four series) | about 1 million | 9 |
| Keeper run with nothing due (the second run of a period) | 0 | 0 |

The seed's gas money is not all burned: what the demo accounts do not use in the seed (about 93 million
gas worth) pays for their first hours of keeper activity.

In test AVAX, at a gas price of:

| | ~0 nAVAX (Fuji, 31 Oct 2026) | 1 nAVAX | 5 nAVAX | 25 nAVAX |
|---|---:|---:|---:|---:|
| Deployer must hold to start (preflight: deploy + seed, 1.25× margin) | < 0.001 | 0.26 | 1.3 | 6.4 |
| Burned by deploy + seed | < 0.001 | 0.06 | 0.31 | 1.5 |
| Keeper per day, two activity keys (225 million gas) | < 0.001 | 0.23 | 1.1 | 5.6 |
| Keeper per day, one key / activity off | < 0.001 | 0.12 / 0.025 | 0.61 / 0.13 | 3.1 / 0.63 |

The scripts budget with the RPC's `maxFeePerGas` (1.2 × base fee + priority fee): the first row assumes
the base fee is the gas price. **Gas price on Fuji:** the C-Chain minimum gas price is voted by validators
since the Helicon upgrade (ACP-283, active on Fuji since 28 Jul 2026). The newest public Fuji reading we
found, the testnet.snowtrace.io gas tracker indexed on 31 Oct 2026, showed about 0 nAVAX; Mainnet's
voted minimum was 7.5 nAVAX from 10 Nov 2026. The preflight and every keeper run print the live value.

At 1 nAVAX per gas, going live needs at least **0.26 AVAX** at the deployer, plus **0.23 AVAX per keeper
day**.

### Top up

Send Fuji C-Chain test AVAX to `0xE7ad3169A3432e7FF4eD85F9b863A8b4F148f8b4` (Core wallet or any faucet
that pays C-Chain; the Builder Console faucet gives 0.5 AVAX a day). The keeper sends gas from there to the
demo accounts as they need it, so the deployer is the only wallet to fund. Each keeper run's job summary
shows the deployer's balance, what a day costs at the current gas price and how many days the balance
lasts; below 0.2 AVAX its log asks for a top-up.

## The Fuji keeper

`.github/workflows/fuji-keeper.yml` runs `pnpm --filter @tne/contracts keeper:fuji` at `:07` and `:37`
every hour. Each run publishes ended index periods, settles ended series, lists the next hourly series and
tomorrow's daily series, and makes the demo accounts trade so the current period of each activity key ends
SUFFICIENT (simulated demo activity, disclosed in the app). The second run of a period finds nothing to do
and sends no transaction.

It starts by itself once `main` records a Fuji deployment; before that (or without the
`FUJI_DEPLOYER_KEY` secret) each run ends with a notice. Repository variables (Settings → Secrets and
variables → Actions → Variables):

| Variable | Default | |
|---|---|---|
| `FUJI_KEEPER_ENABLED` | on | `false` switches the scheduled runs off (Actions → Fuji keeper → Run workflow still runs one). Delete it, or set anything else, to switch them on again. |
| `FUJI_KEEPER_ACTIVITY` | `1` | `0` stops the simulated trading; publishing, listing and settling go on. |
| `FUJI_KEEPER_ACTIVITY_KEYS` | `DGT.G1.USE.D2,DGT.G2.EUW.D2` | The keys kept SUFFICIENT: `DGT.G1.USE.D2` alone halves the cost, `all` keeps the four DGT keys. |
| `FUJI_KEEPER_ACTIVITY_MIN_AVAX` | `0.05` | Below this deployer balance (or five runs at the current gas price) the trading step is skipped with a warning; the rest of the keeper still runs. |
| `FUJI_KEEPER_ACTIVITY_LOTS` | `1` | Lots per trade (gas does not depend on it). |
| `FUJI_KEEPER_DEPTH_ORDERS` | `2` | Resting demo asks and bids per side on the next hourly series of each activity key, so a visitor can buy (or sell) on the live site. `0` places none. The demo sellers' primary asks are cancelled once their series starts. Run workflow takes it as the `depth_orders` input. |
| `FUJI_KEEPER_DEPTH_SERIES` | `2` | How many of the next hourly series get those resting orders. |

Run workflow also takes `rpc_url`, a Fuji RPC for that run only. On 5 Dec 2026 the activity step failed on the public Avalanche RPC ("Invalid parameters were provided to the RPC method") and read without error from `https://avalanche-fuji-c-chain-rpc.publicnode.com`; the repository variable `FUJI_RPC_URL` sets it for every run.

To stop the keeper altogether, set `FUJI_KEEPER_ENABLED` to `false` (or disable the workflow under
Actions → Fuji keeper → ⋯ → Disable workflow).
