# contracts/

Solidity 0.8.28 (optimizer on, 200 runs, EVM `cancun`) with OpenZeppelin Contracts 5.6.1, built and tested
with Hardhat 3. The protocol is specified in `docs/SPEC.md`; the security review is `docs/SECURITY-REVIEW.md`.

| Folder | Contracts |
|---|---|
| `contracts/exchange` | `CapacityExchange` (order book, escrow, collateral, settlement), `CapacityToken` (ERC-1155, one id per series), `lib/SettlementMath` |
| `contracts/registry` | `ProviderRegistry` (providers, grades, entities) |
| `contracts/oracle` | `DeliveryOracle` (M-of-N EIP-712 delivery reports) |
| `contracts/index` | `ComputePriceIndex` (prints, periodic points, flags), `IndexFeed` (`AggregatorV3Interface` view of one key) |
| `contracts/vault` | `AssuranceVault` (ERC-4626 Delivery Assurance Fund) |
| `contracts/desk` | `CommitmentDesk` (ERC-721 slices of corporate AI commitments, consent-gated) |
| `contracts/keeper` | `SettlementKeeper` (Chainlink Automation-compatible upkeep) |
| `contracts/icm` | ICM pieces for the two-chain design (`IndexBroadcaster`, `IndexMirror`, `SettlementTokenHome/Remote`); not deployed on Fuji |
| `contracts/mocks` | `MockUSDC` (tUSDC, the test settlement token on Fuji) |

## Build and test

```bash
pnpm install --frozen-lockfile        # from the repository root
pnpm --filter @tne/contracts build    # hardhat build
pnpm --filter @tne/contracts test     # Solidity unit, fuzz and invariant tests + TypeScript integration tests
```

## Deploy and verify (Fuji)

```bash
export RPC_URL=https://api.avax-test.network/ext/bc/C/rpc DEPLOYER_KEY=…   # Fuji-only key; never commit it
pnpm --filter @tne/contracts run deploy -- --preflight                      # reads only
pnpm --filter @tne/contracts run deploy
pnpm --filter @tne/contracts seed -- --live
```

The Fuji deployment of 4 Dec 2026 is verified on Routescan/Snowtrace (standard-JSON input of this build,
solc `v0.8.28+commit.7893614a`). Every address, deploy transaction and verification is listed in README
section 3.1 and `hackathon.json` → `deployments`.
