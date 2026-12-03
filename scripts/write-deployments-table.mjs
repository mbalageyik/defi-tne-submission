#!/usr/bin/env node
// Writes the deployments block of docs/DEPLOYMENTS.md and of the README (between
// <!-- deployments:start --> and <!-- deployments:end -->) from packages/sdk/deployments/*.json.
// Run after any deployment: node scripts/write-deployments-table.mjs
//
// Every public deployment gets a heading, who deployed it when, and its contracts and index feeds with
// explorer links when the record names an explorer. A record that describes its own chain (our Avalanche
// L1 on Fuji, recorded by the deploy-l1 workflow) also gets the chain: gas token, RPC, the Avalanche
// subnet and blockchain IDs with links to their P-Chain records, and what to enter to add it to a wallet.
// Local devnets (31337, 202612) are left out: their addresses change on every run.
//
// Options:
//   --dir <dir>        records to read (default packages/sdk/deployments)
//   --docs <file>      file whose block is rewritten (default docs/DEPLOYMENTS.md); one without the markers
//                      is written whole: a title and the block
//   --readme <file>    README whose block is rewritten (default README.md); "none" skips it
//   --print            print the block instead of writing anything
// Relative paths are taken from the current directory.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const START = "<!-- deployments:start -->";
const END = "<!-- deployments:end -->";

const NAMES = {
  31337: "Local devnet (Hardhat)",
  43113: "Avalanche Fuji C-Chain",
  43114: "Avalanche C-Chain",
  202612: "T&E Compute L1",
};
const EXPLORERS = { 43113: "https://testnet.snowtrace.io", 43114: "https://snowtrace.io" };
/** Local devnets: their addresses change on every run. */
const LOCAL = new Set([31337, 202612]);
/** P-Chain records of an Avalanche L1, as the Builder Console links them. */
const P_CHAIN = {
  fuji: { subnet: "https://explorer-test.avax.network/subnets/", chain: "https://build.avax.network/explorer/fuji/p-chain/chain/" },
  mainnet: { subnet: "https://explorer.avax.network/subnets/", chain: "https://build.avax.network/explorer/mainnet/p-chain/chain/" },
};

function parseArgs(argv) {
  const opts = { dir: join(root, "packages/sdk/deployments"), docs: join(root, "docs/DEPLOYMENTS.md"), readme: join(root, "README.md"), print: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--dir") opts.dir = resolve(value());
    else if (a === "--docs") opts.docs = resolve(value());
    else if (a === "--readme") {
      const v = value();
      opts.readme = v === "none" ? null : resolve(v);
    } else if (a === "--print") opts.print = true;
    else throw new Error(`unknown argument ${a} (use --dir, --docs, --readme, --print)`);
  }
  return opts;
}

/** The public deployment records in `dir`, ascending by chain id. */
export function readRecords(dir) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)) : [];
  return files
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
    .filter((d) => !LOCAL.has(d.chainId))
    .sort((a, b) => a.chainId - b.chainId);
}

const code = (v) => `\`${v}\``;
const baseOf = (d) => (d.explorer || EXPLORERS[d.chainId] || "").replace(/\/+$/, "");
const addressCell = (d, address) => {
  const base = baseOf(d);
  return base ? `[${code(address)}](${base}/address/${address})` : code(address);
};

/** The heading of a record: our name for chains we know, else the chain's own name, else its network. */
const titleOf = (d) => NAMES[d.chainId] ?? d.chain?.name ?? d.network;

/** Lines about the chain of a record that describes it (our Avalanche L1). */
function chainLines(d) {
  const c = d.chain;
  if (!c) return [];
  const av = c.avalanche ?? {};
  const links = P_CHAIN[av.network ?? "fuji"] ?? P_CHAIN.fuji;
  const rpc = (c.rpcUrls ?? []).find((u) => /^https?:\/\//.test(u));
  const where = av.network === "mainnet" ? "Avalanche Mainnet" : "Avalanche Fuji (test network)";
  const symbol = c.nativeCurrency?.symbol ?? "?";
  const rows = [
    ["Network", `Avalanche L1 on ${where}, EVM chain id ${code(d.chainId)}`],
    ["Gas token", `${code(symbol)}${c.testnet === false ? "" : " (test token, no value)"}`],
    ...(rpc ? [["RPC", code(rpc)]] : []),
    ...(av.subnetId ? [["Subnet ID", `[${code(av.subnetId)}](${links.subnet}${av.subnetId})`]] : []),
    ...(av.blockchainId ? [["Blockchain ID", `[${code(av.blockchainId)}](${links.chain}${av.blockchainId})`]] : []),
    ["Explorer", d.explorer ? d.explorer : "none yet: contracts are listed below without links"],
    ...(c.multicall3 ? [["Multicall3", code(c.multicall3)]] : []),
  ];
  return [
    "| Chain | |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    `Add it to a wallet: network name ${code(c.name)}, chain id ${code(d.chainId)}, currency symbol ${code(symbol)}${rpc ? `, RPC ${code(rpc)}` : ""}.`,
    "",
  ];
}

/** The generated block (Markdown, ending with a newline). */
export function renderBlock(records) {
  if (records.length === 0) {
    return "_No public deployment recorded yet. Run the **Deploy to Fuji** GitHub Action (see README → Deploy)._\n";
  }
  const lines = [];
  for (const d of records) {
    lines.push(`### ${titleOf(d)} — chain ${d.chainId}`, "");
    lines.push(`Deployed ${d.deployedAt} at block ${d.blockNumber} by ${addressCell(d, d.deployer)} (mode ${code(d.mode)}).`, "");
    lines.push(...chainLines(d));
    lines.push("| Contract | Address |", "|---|---|");
    for (const [name, address] of Object.entries(d.contracts ?? {})) {
      if (typeof address === "string") lines.push(`| ${name} | ${addressCell(d, address)} |`);
    }
    for (const [key, address] of Object.entries(d.feeds ?? {})) {
      lines.push(`| IndexFeed ${key} (AggregatorV3) | ${addressCell(d, address)} |`);
    }
    lines.push("");
  }
  // a blank line before the end marker, as the README has always had
  return `${lines.join("\n")}\n`;
}

/** `text` with the block between the markers replaced by `block`; null when it has no markers. */
export function replaceBlock(text, block) {
  const i = text.indexOf(START);
  const j = text.indexOf(END);
  if (i < 0 || j < i) return null;
  return `${text.slice(0, i + START.length)}\n${block}${text.slice(j)}`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const records = readRecords(opts.dir);
  const block = renderBlock(records);
  if (opts.print) {
    process.stdout.write(block);
    return;
  }
  const docs = existsSync(opts.docs) ? replaceBlock(readFileSync(opts.docs, "utf8"), block) : null;
  mkdirSync(dirname(opts.docs), { recursive: true });
  writeFileSync(opts.docs, docs ?? `# Deployments\n\n${START}\n${block}${END}\n`);
  if (opts.readme && existsSync(opts.readme)) {
    const readme = replaceBlock(readFileSync(opts.readme, "utf8"), block);
    if (readme !== null) writeFileSync(opts.readme, readme);
  }
  console.log(`deployments table: ${records.length} network(s)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`write-deployments-table: ${error.message}`);
    process.exitCode = 1;
  }
}
