/**
 * On-disk state of the gateway, under `<dataDir>/gateway/` (default `<repo>/.tne/gateway/`):
 *
 *   receipts/<instance>/<seriesId>.jsonl          one usage receipt per routed request attempt
 *   probes/<instance>/<seriesId>.jsonl            window observations and probe outcomes per seller
 *   evidence/<instance>/<seriesId>/<seller>.json  evidence bundle (canonical JSON; keccak256 = evidenceHash)
 *   evidence/<instance>/<seriesId>/<seller>.report.json  signed DeliveryReport and submission status
 *   keys/<instance>/revocations.jsonl              buyers' signed revocations of their API keys
 *
 * `instance` identifies one deployment (chain id + a hash of its deployment record), so a redeployed
 * local chain never mixes its series ids with an earlier one's. Appends are synchronous: one write per
 * line keeps receipts ordered and durable without a database.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keccak256, stringToBytes, type Address } from 'viem';
import type { Deployment } from '@tne/sdk';

/** `<chainId>-<8 hex>` for a deployment (stable across restarts, new on every redeploy). */
export function instanceId(deployment: Deployment): string {
  const token = deployment.contracts['CapacityToken'] ?? '';
  const hash = keccak256(stringToBytes(`${deployment.chainId}|${deployment.deployedAt}|${token}`));
  return `${deployment.chainId}-${hash.slice(2, 10)}`;
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

function segment(value: string, what: string): string {
  if (!SAFE_SEGMENT.test(value) || value === '.' || value === '..') throw new Error(`unsafe ${what} for a path: ${value}`);
  return value;
}

export class DataStore {
  readonly root: string;
  readonly instance: string;

  constructor(root: string, instance: string) {
    this.root = root;
    this.instance = segment(instance, 'instance');
  }

  receiptsFile(seriesId: bigint): string {
    return join(this.root, 'receipts', this.instance, `${seriesId}.jsonl`);
  }

  probesFile(seriesId: bigint): string {
    return join(this.root, 'probes', this.instance, `${seriesId}.jsonl`);
  }

  evidenceFile(seriesId: bigint, seller: Address): string {
    return join(this.root, 'evidence', this.instance, `${seriesId}`, `${segment(seller.toLowerCase(), 'seller')}.json`);
  }

  reportFile(seriesId: bigint, seller: Address): string {
    return join(this.root, 'evidence', this.instance, `${seriesId}`, `${segment(seller.toLowerCase(), 'seller')}.report.json`);
  }

  revocationsFile(): string {
    return join(this.root, 'keys', this.instance, 'revocations.jsonl');
  }

  /** Series ids that have a receipts or probes file. */
  seriesWithData(): bigint[] {
    const ids = new Set<string>();
    for (const kind of ['receipts', 'probes']) {
      const dir = join(this.root, kind, this.instance);
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const m = /^(\d+)\.jsonl$/.exec(name);
        if (m) ids.add(m[1]!);
      }
    }
    return [...ids].map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  appendJsonl(file: string, record: object): void {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`);
  }

  /** Every complete JSON line of a JSONL file (a torn last line from a crash is skipped). */
  readJsonl(file: string): unknown[] {
    if (!existsSync(file)) return [];
    const out: unknown[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // a partial line written during a crash: ignore it
      }
    }
    return out;
  }

  /** Writes via a temporary file and rename, so readers never see a partial file. */
  writeAtomic(file: string, contents: string): void {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, contents);
    renameSync(tmp, file);
  }

  readText(file: string): string | undefined {
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  }
}
