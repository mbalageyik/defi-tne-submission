#!/usr/bin/env node
// Generates a subnet-evm genesis for the T&E Compute L1.
//
//   node l1/scripts/make-genesis.mjs --admin 0xYourAddress [--participants 0xA,0xB] [--chain-id 202612] \
//        [--open] [--out l1/genesis.fuji.json]
//
// --open disables the transaction allowlist (anyone may transact) — use it for a public demo network.
// By default the L1 runs in "institutional mode": only allowlisted (KYB-cleared) addresses can send
// transactions, only the admin can deploy contracts, and the admin manages fees and gas allocation.
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a);
const admin = opt("admin");
if (!admin || !isAddress(admin)) {
  console.error("usage: make-genesis.mjs --admin <0x address> [--participants a,b] [--chain-id 202612] [--open] [--out file]");
  process.exit(1);
}
const participants = (opt("participants", "") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
for (const p of participants) if (!isAddress(p)) throw new Error(`bad participant address ${p}`);
const chainId = Number(opt("chain-id", "202612"));
const out = opt("out", "l1/genesis.json");
const open = flag("open");

// 1,000,000 TNEG to the admin for gas distribution; 1,000 TNEG to each participant.
const wei = (n) => "0x" + (BigInt(n) * 10n ** 18n).toString(16);
const alloc = { [admin.toLowerCase().slice(2)]: { balance: wei(1_000_000) } };
for (const p of participants) alloc[p.toLowerCase().slice(2)] = { balance: wei(1_000) };

const gasLimit = 15_000_000;
const genesis = {
  config: {
    chainId,
    homesteadBlock: 0,
    eip150Block: 0,
    eip155Block: 0,
    eip158Block: 0,
    byzantiumBlock: 0,
    constantinopleBlock: 0,
    petersburgBlock: 0,
    istanbulBlock: 0,
    muirGlacierBlock: 0,
    subnetEVMTimestamp: 0,
    durangoTimestamp: 0,
    feeConfig: {
      gasLimit,
      targetBlockRate: 2,
      minBaseFee: 1_000_000_000, // 1 nTNEG: gas is an allocation on this network, not a revenue line
      targetGas: 60_000_000,
      baseFeeChangeDenominator: 36,
      minBlockGasCost: 0,
      maxBlockGasCost: 1_000_000,
      blockGasCostStep: 200_000,
    },
    allowFeeRecipients: false,
    // Interchain Messaging (ICM / Teleporter) between this L1 and C-Chain.
    warpConfig: { blockTimestamp: 0, quorumNumerator: 67, requirePrimaryNetworkSigners: true },
    // Only the admin (T&E operations multisig) deploys contracts.
    contractDeployerAllowListConfig: { blockTimestamp: 0, adminAddresses: [admin] },
    // Governance sets the fee schedule without a network upgrade.
    feeManagerConfig: { blockTimestamp: 0, adminAddresses: [admin] },
    // Gas (TNEG) is allocated to KYB-cleared participants; it has no market role.
    contractNativeMinterConfig: { blockTimestamp: 0, adminAddresses: [admin] },
    ...(open
      ? {}
      : {
          // Institutional mode: only KYB-cleared participants (and the ICM relayer) can transact.
          txAllowListConfig: { blockTimestamp: 0, adminAddresses: [admin], enabledAddresses: participants },
        }),
  },
  alloc,
  nonce: "0x0",
  timestamp: "0x0",
  extraData: "0x",
  gasLimit: "0x" + gasLimit.toString(16),
  difficulty: "0x0",
  mixHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
  coinbase: "0x0000000000000000000000000000000000000000",
  number: "0x0",
  gasUsed: "0x0",
  parentHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
};

writeFileSync(out, JSON.stringify(genesis, null, 2) + "\n");
console.log(`wrote ${out}: chainId ${chainId}, admin ${admin}, ${participants.length} participants, ${open ? "open" : "allowlisted"} transactions`);
