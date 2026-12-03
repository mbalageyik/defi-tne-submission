import { configVariable, defineConfig } from "hardhat/config";
import hardhatToolboxViem from "@nomicfoundation/hardhat-toolbox-viem";
import { createRequire } from "node:module";

// Native solc downloads are not always reachable (CI sandboxes, air-gapped builds), so compile with the
// solc-js (wasm) build pinned in package.json. Output is byte-identical to native solc 0.8.28.
const require = createRequire(import.meta.url);
const solcPath = require.resolve("solc/soljson.js");

export default defineConfig({
  plugins: [hardhatToolboxViem],
  solidity: {
    version: "0.8.28",
    path: solcPath,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    // `npx hardhat node` runs the simulated network named "node", which funds and signs for 20 accounts by
    // default; the demo seed (SPEC §9) uses #0–#27, so it serves 30 (same mnemonic and balance as before).
    node: {
      type: "edr-simulated",
      accounts: { count: 30 },
    },
    localhost: {
      type: "http",
      chainType: "l1",
      url: "http://127.0.0.1:8545",
    },
    fuji: {
      type: "http",
      chainType: "l1",
      url: configVariable("RPC_URL"),
      accounts: [configVariable("DEPLOYER_KEY")],
    },
  },
});
