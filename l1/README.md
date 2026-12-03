# T&E Compute L1 — an Avalanche L1 for compute settlement

**Exchange of AI matches, Avalanche settles.** The exchange contracts run unchanged on Avalanche C-Chain
(`DEPLOY_MODE=single`) or on a dedicated Avalanche L1 (`DEPLOY_MODE=l1`). This folder holds everything
needed to stand up that L1, connect it to C-Chain with Interchain Messaging (ICM), and deploy the protocol
onto it.

| | |
|---|---|
| VM | subnet-evm (EVM-equivalent; Solidity contracts deploy unchanged) |
| Chain ID | `202612` |
| Gas token | `TNEG` — gas only, allocated to participants with the NativeMinter precompile; it is not traded and has no market role |
| Settlement asset | USDC, bridged from C-Chain over ICM (`SettlementTokenHome` on C-Chain ⇄ `SettlementTokenRemote` on the L1) |
| Validators | Proof-of-Authority set: T&E plus qualified data-center providers (ACP-77 validator manager) |
| Precompiles | `txAllowList` (institutional mode), `contractDeployerAllowList`, `feeManager`, `contractNativeMinter`, `warp` (ICM) |

## Why an L1 (and why C-Chain still matters)

- **Institutional mode.** The transaction allowlist lets only KYB-cleared participants transact. The doc-20
  lifecycle already requires KYB for commitment sellers; on the L1 the network enforces it, not a web form.
  This mirrors how regulated venues use Avalanche: a permissioned execution environment whose settlement
  asset and price data interoperate with the public network.
- **Predictable cost for high-frequency metering.** Delivery is measured continuously; attestations, probes
  and settlements are many small transactions. A dedicated fee market (FeeManager) keeps them cheap and
  stable regardless of C-Chain congestion.
- **Validators with skin in the game.** Data-center providers that sell capacity can validate the chain
  that settles their obligations.
- **C-Chain is where liquidity and consumers are.** USDC lives on C-Chain; the compute price index is
  broadcast to C-Chain (`IndexBroadcaster` → ICM → `IndexMirror` → `IndexFeed`, a Chainlink
  `AggregatorV3Interface`) so any C-Chain protocol can read the price of compute without touching the L1.

```
T&E Compute L1 (202612)                         Avalanche C-Chain (43113 Fuji / 43114 Mainnet)
┌──────────────────────────────────┐   ICM    ┌──────────────────────────────────────────┐
│ CapacityExchange, Desk, Oracle,  │◄────────►│ USDC ── SettlementTokenHome (lock/release)│
│ Registry, Index, AssuranceVault  │          │ IndexMirror ── IndexFeed (AggregatorV3)  │
│ SettlementTokenRemote (USDC.e)   │          └──────────────────────────────────────────┘
│ IndexBroadcaster                 │
└──────────────────────────────────┘
```

## Files

| File | What it is |
|---|---|
| `scripts/make-genesis.mjs` | Generates a subnet-evm genesis (`--admin`, `--participants`, `--chain-id`, `--open`) |
| `genesis.local.json` | Local genesis: admin and participants are the **public** Hardhat / avalanche-cli test keys. Never use on a real network. |
| `scripts/local-l1.sh` | Creates and runs the L1 on a local Avalanche network with avalanche-cli |
| `scripts/deploy-protocol-l1.sh` | Deploys the protocol in `l1` mode across C-Chain and the L1 |

## Path A — Fuji, no infrastructure (Avalanche Builder Console)

1. Create a deployer wallet in Core, fund it on Fuji C-Chain (faucet: https://core.app/tools/testnet-faucet/),
   and move ~2 AVAX to the P-Chain (Core → "Cross-Chain transfer").
2. Generate the genesis with your address as admin:
   `node l1/scripts/make-genesis.mjs --admin 0xYOUR_ADDRESS --out l1/genesis.fuji.json`
   (add `--participants` for every wallet that must transact; add the ICM relayer address too, or use
   `--open` for a public demo network).
3. Open the Builder Console (https://build.avax.network/console) → **Create L1**: create the Subnet, create
   the chain with the **custom genesis** from step 2 (VM: subnet-evm), and **convert it to an L1** with the
   managed testnet node offered by the console; deploy and initialise the **PoA validator manager**.
4. In the console's **ICM** tools, deploy the TeleporterMessenger on the L1 (C-Chain already has it) and
   start a relayer between Fuji C-Chain and the L1. Note the L1 RPC URL and both blockchain IDs (hex).
5. Deploy the protocol (from the repository root):
   ```bash
   DEPLOY_MODE=l1 CCHAIN_RPC_URL=https://api.avax-test.network/ext/bc/C/rpc L1_RPC_URL=<L1 RPC URL> \
   CCHAIN_BLOCKCHAIN_ID=<0x…> L1_BLOCKCHAIN_ID=<0x…> DEPLOYER_KEY=<key> pnpm --filter @tne/contracts run deploy
   ```
6. Add the L1 to Core / MetaMask (chain ID 202612, symbol TNEG, the RPC URL) and open the web app
   → Network page; the L1 appears with its contracts and the ICM bridge.

## Path B — avalanche-cli (local or Fuji)

Requires avalanche-cli ≥ 1.8 (`curl -sSfL https://raw.githubusercontent.com/ava-labs/avalanche-cli/main/scripts/install.sh | sh -s`).

```bash
# local network with the public test genesis
bash l1/scripts/local-l1.sh
# Fuji: create a key, fund it (C-Chain → P-Chain), then
avalanche blockchain create tne --evm --genesis l1/genesis.fuji.json --proof-of-authority
avalanche blockchain deploy tne --fuji
```

The CLI prints the RPC URL, the blockchain ID and the validator manager address; continue at step 5 above.

## Local development without avalanche-cli

`pnpm dev:multichain` (repository root) runs two local EVM nodes — chain 31337 standing in for C-Chain and
chain 202612 standing in for the L1 — with `MockTeleporterMessenger` on both and the keeper acting as the
ICM relayer. It exercises the same contracts and message formats; the mock skips Warp signature
verification, which the real TeleporterMessenger performs.

## Operating notes

- The ICM relayer's address must be on the transaction allowlist in institutional mode.
- Validator set changes go through the validator manager (ACP-77); fee changes through FeeManager; both
  are admin actions that should sit behind a multisig before any production use.
- TRC (Türkiye) hub: production settles TR↔TR contracts in a TRY-denominated token; that is a separate
  deployment of the same contracts with a different settlement token, which this L1 supports unchanged.
