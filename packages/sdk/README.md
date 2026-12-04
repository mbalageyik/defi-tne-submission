# @tne/sdk

Shared TypeScript for the Exchange of AI services (Node 22, run with `tsx`) and the web app (Vite 7).
The package is consumed as source: there is no build step. Everything under `src/` is browser-safe
(only `viem` and relative imports, no Node APIs); Node-only code lives in `scripts/`.

```ts
import { abis, getDeployment, seriesTicker, notional, normalizeUsage, verifyApiKey } from '@tne/sdk';
import { imbalance } from '@tne/sdk/dgt'; // every module is also a subpath export
```

Add `"@tne/sdk": "workspace:*"` to the consumer's dependencies. Consumers typecheck the source with
their own compiler options: use `moduleResolution` `Bundler` or `NodeNext` with `resolveJsonModule`
enabled (the deployments index imports JSON with `with { type: 'json' }`).

## Modules

| Module | Contents |
|---|---|
| `abis` | Generated `as const` ABIs of the 15 contracts the services and the web app call, `abis`, `abiSources` |
| `deployments` | SPEC §5 deployment schema and validator, `getDeployment`, `requireDeployment`, `listDeployments`, `contractAddress`, `feedAddress` |
| `chains` | viem chains `localhost` (31337), `avalancheFuji` (43113), `tneL1Local` (202612), `withRpcUrl`, `explorerUrl` |
| `dgt` | Mirror of `DGT.sol`: grade/region/data-class/window codes, ticks, minimum lots, lot and notional math, VWAP, imbalance, index keys and labels, window labels and tickers, fees, settlement preview, desk corridor and settlement, index flags |
| `dtok` | dTok normalization of metered token usage (`normalizeUsage`, `usageFromOpenAI`, `mixBand`), exact to 1/100,000 dTok |
| `grades` | Grade specs (DCI and speed floors), probe checks, `isEligible` mirroring `ProviderRegistry.isEligible` |
| `eip712` | DeliveryReport, Consent and Execution typed data: domains, digests, sign, recover, verify; `evidenceHash` |
| `apiKey` | Wallet-signed gateway API keys: `createApiKey`, `parseApiKey`, `verifyApiKey`, `apiKeyFromAuthorization` |
| `format` | Amount, price, dTok, dTPM, bps, time and address formatting with units; `parseUsd`, `parsePrice` |
| `roles` | `Roles.sol` role ids and `roleName` |
| `devAccounts` | Hardhat test-mnemonic accounts with their SPEC §9 demo roles; `devAccountForChain` gives one only on local chains |
| `readiness` | `selectDeployment` (file on disk, else bundled, else a message naming the fix) and `assertDeploymentLive` / `checkDeploymentLiveness` (chain id and contract code at the deployment's addresses) |
| `tx` | `chainForDeployment`, `revertErrorName` / `revertErrorArgs` (decoded custom errors), `TxError` and `toTxError` (one-line write failures) |
| `clock` | `ChainClock`: chain-time estimate from the latest block, read at most once a second, monotonic |
| `nodeProtocol` | Gateway ↔ node WebSocket protocol: message types, validators, login message, close codes |
| `sse` | Server-sent events: `encodeSseEvent`, `encodeSseComment`, `readSseStream` |
| `providerMetadata` | ProviderRegistry `metadataURI` encoding (`data:application/json,…`), `providerEntityId`, `modelDigest` |

Units follow SPEC §3: settlement-token amounts in 6-decimal base units (`1_000_000n` = $1), prices in
base units per 1,000,000 dTok (`3_000_000n` = $3.00 /M dTok), one lot = 10,000 dTPM over the window
(`lotDTok = 10,000 × window minutes`). uint8/16/32 values are `number`, uint64 and wider are `bigint`,
as viem decodes them.

## Generated files

```bash
pnpm --filter @tne/contracts build        # Hardhat artifacts
pnpm --filter @tne/sdk gen                # both generators below
pnpm --filter @tne/sdk gen:abis           # src/abis.ts from contracts/artifacts
pnpm --filter @tne/sdk gen:deployments    # src/deployments/index.ts from deployments/*.json
```

- `src/abis.ts`: the implementation artifact of each contract when it has been compiled; otherwise a
  fallback built from its interface artifact, the OpenZeppelin pieces it inherits and the signatures
  SPEC §4 names. The file header lists which contracts are fallbacks. Pass `--check` to fail when the
  file is out of date, `--build` to compile the contracts first.
- `src/deployments/index.ts`: one static JSON import per `deployments/<chainId>.json`, after validating
  each file against the schema. Regenerate whenever a deployment file is added or removed (content
  changes need no regeneration) and commit the JSON files together with the index. The deploy script
  can run `pnpm --filter @tne/sdk gen:deployments` or call `generateDeploymentsIndex()` from
  `scripts/gen-deployments.ts`. `--check` fails when the index is out of date.

## Tests

```bash
pnpm --filter @tne/sdk test        # node:test via tsx (test/*.test.ts)
pnpm --filter @tne/sdk typecheck   # tsconfig.json (src, scripts, tests) and tsconfig.src.json (src, NodeNext, no Node types)
```

`test/parity.test.ts` and `contracts/test/SdkParity.t.sol` assert the same literal vectors (lot and
notional math, imbalance, ticks, minimum lots, window lengths, index keys, roles, index flags, EIP-712
type hashes, digests and signatures), so a change on either side fails one of them.
`test/solidity-sources.test.ts` reads the Solidity interfaces and libraries and checks every enum,
constant, role and EIP-712 type string the SDK mirrors.
