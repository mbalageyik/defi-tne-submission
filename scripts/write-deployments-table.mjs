#!/usr/bin/env node
// Writes docs/DEPLOYMENTS.md and the README deployments block from packages/sdk/deployments/*.json.
// Run after any deployment: node scripts/write-deployments-table.mjs
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const dir = join(root, "packages/sdk/deployments");
const NAMES = {
  31337: "Local devnet (Hardhat)",
  43113: "Avalanche Fuji C-Chain",
  43114: "Avalanche C-Chain",
  202612: "T&E Compute L1",
};
const EXPLORERS = { 43113: "https://testnet.snowtrace.io", 43114: "https://snowtrace.io" };

const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
const deployments = files
  .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
  .filter((d) => d.chainId !== 31337) // local addresses change on every run
  .sort((a, b) => a.chainId - b.chainId);

const link = (chainId, address, explorer) => {
  const base = explorer || EXPLORERS[chainId];
  return base ? `[\`${address}\`](${base}/address/${address})` : `\`${address}\``;
};

let md = "";
if (deployments.length === 0) {
  md += "_No public deployment recorded yet. Run the **Deploy to Fuji** GitHub Action (see README → Deploy)._\n";
} else {
  for (const d of deployments) {
    md += `### ${NAMES[d.chainId] ?? d.network} — chain ${d.chainId}\n\n`;
    md += `Deployed ${d.deployedAt} at block ${d.blockNumber} by \`${d.deployer}\` (mode \`${d.mode}\`).\n\n`;
    md += "| Contract | Address |\n|---|---|\n";
    for (const [name, addr] of Object.entries(d.contracts ?? {})) {
      if (typeof addr === "string") md += `| ${name} | ${link(d.chainId, addr, d.explorer)} |\n`;
    }
    for (const [key, addr] of Object.entries(d.feeds ?? {})) {
      md += `| IndexFeed ${key} (AggregatorV3) | ${link(d.chainId, addr, d.explorer)} |\n`;
    }
    md += "\n";
  }
}

writeFileSync(join(root, "docs/DEPLOYMENTS.md"), `# Deployments\n\n${md}`);

const readmePath = join(root, "README.md");
if (existsSync(readmePath)) {
  const readme = readFileSync(readmePath, "utf8");
  const start = "<!-- deployments:start -->";
  const end = "<!-- deployments:end -->";
  const i = readme.indexOf(start);
  const j = readme.indexOf(end);
  if (i >= 0 && j > i) {
    writeFileSync(readmePath, readme.slice(0, i + start.length) + "\n" + md + readme.slice(j));
  }
}
console.log(`deployments table: ${deployments.length} network(s)`);
