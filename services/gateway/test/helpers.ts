/**
 * Test harness: an in-memory ChainView (series, balances, positions, registry, oracle with real
 * EIP-712 signature checks) and a gateway on a random port with real node agents connected over
 * WebSocket (the node agent's client and mock backend from services/node).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keccak256, stringToBytes, type Address, type Hex, type LocalAccount } from 'viem';
import {
  DeliveryWindow,
  ProviderStatus,
  TxError,
  deliveryOracleDomain,
  recoverDeliveryReportSigner,
  seriesFromTerms,
  type DeliveryReport,
  type Series,
} from '@tne/sdk';
import { silentLogger } from '../../shared/log.js';
import { MockBackend, type MockBackendOptions } from '../../node/src/backends/mock.js';
import { NodeClient } from '../../node/src/client.js';
import { Attestor } from '../src/attestor.js';
import { Authenticator, gatewayKeyExpectation, revocationLog, type AuthenticatorOptions } from '../src/auth.js';
import type { ChainView, PositionInfo, ProviderInfo, SpotInputs } from '../src/chain.js';
import { DeliveryLedger } from '../src/delivery.js';
import { Market } from '../src/market.js';
import { Meter } from '../src/metering.js';
import { Prober } from '../src/probes.js';
import { NodeRegistry, Router } from '../src/router.js';
import { createGateway, type Gateway, type GatewayConfig } from '../src/server.js';
import { DataStore } from '../src/storage.js';

/** An hour boundary: series windows in tests start here. */
export const T0 = 1_800_000_000n;

const qualified = (grade: number, region = 1, dataClass = 2): ProviderInfo => ({
  kind: 1,
  status: ProviderStatus.Qualified,
  track: 0,
  grade,
  region,
  dataClass,
  entityId: keccak256(stringToBytes('entity')),
  modelDigest: keccak256(stringToBytes('model')),
  metadataURI: '',
});

export class FakeChain implements ChainView {
  readonly chainId: number = 31337;
  readonly oracle: Address = '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707';
  time = T0 + 600n;
  threshold = 1;
  readonly attestors = new Set<string>();
  readonly series = new Map<bigint, Series>();
  readonly balances = new Map<string, bigint>();
  readonly sellers = new Map<bigint, Address[]>();
  readonly positions = new Map<string, PositionInfo>();
  readonly providers = new Map<string, ProviderInfo>();
  readonly reports = new Map<string, { report: DeliveryReport; signatures: readonly Hex[] }>();
  spot: SpotInputs = { indexValue: 0n };
  /** RPC calls by method, for cache tests. */
  readonly calls = new Map<string, number>();
  /** Custom errors the next submitReport calls revert with, in order (e.g. 'WindowNotEnded'). */
  readonly submitErrors: string[] = [];
  /** submitReport calls, reverted ones included. */
  submissions = 0;

  private count(method: string): void {
    this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
  }

  /** Adds an hourly G<grade> EUW D2 series starting at `start`; gives its id. */
  addSeries(start: bigint, grade = 2): bigint {
    const id = BigInt(this.series.size + 1);
    this.series.set(id, seriesFromTerms(grade, 1, 2, DeliveryWindow.H, start, start + 3_600n));
    this.sellers.set(id, []);
    return id;
  }

  /** A seller with `lots` in a series (registered and qualified). */
  addPosition(seriesId: bigint, seller: Address, lots: bigint, notional = lots * 1_000_000n): void {
    this.sellers.get(seriesId)!.push(seller);
    this.positions.set(`${seriesId}:${seller.toLowerCase()}`, { lots, notional, settled: false });
    this.register(seller, this.series.get(seriesId)!.grade);
  }

  register(provider: Address, grade = 2): void {
    if (!this.providers.has(provider.toLowerCase())) this.providers.set(provider.toLowerCase(), qualified(grade));
  }

  setBalance(owner: Address, seriesId: bigint, lots: bigint): void {
    this.balances.set(`${owner.toLowerCase()}:${seriesId}`, lots);
  }

  async now(): Promise<bigint> {
    return this.time;
  }

  peekNow(): bigint {
    return this.time;
  }

  async seriesCount(): Promise<bigint> {
    this.count('seriesCount');
    return BigInt(this.series.size);
  }

  async getSeries(seriesId: bigint): Promise<Series> {
    this.count('getSeries');
    const s = this.series.get(seriesId);
    if (!s) throw new Error(`no series ${seriesId}`);
    return s;
  }

  async balancesOf(owner: Address, seriesIds: readonly bigint[]): Promise<readonly bigint[]> {
    this.count('balancesOf');
    return seriesIds.map((id) => this.balances.get(`${owner.toLowerCase()}:${id}`) ?? 0n);
  }

  async sellersOf(seriesId: bigint): Promise<readonly Address[]> {
    this.count('sellersOf');
    return this.sellers.get(seriesId) ?? [];
  }

  async positionOf(seriesId: bigint, seller: Address): Promise<PositionInfo> {
    return this.positions.get(`${seriesId}:${seller.toLowerCase()}`) ?? { lots: 0n, notional: 0n, settled: false };
  }

  async getProvider(provider: Address): Promise<ProviderInfo> {
    return this.providers.get(provider.toLowerCase()) ?? { ...qualified(0), status: ProviderStatus.None, grade: 0 };
  }

  async reportExists(seriesId: bigint, seller: Address): Promise<boolean> {
    return this.reports.has(`${seriesId}:${seller.toLowerCase()}`);
  }

  async oracleThreshold(): Promise<number> {
    return this.threshold;
  }

  async isAttestor(account: Address): Promise<boolean> {
    return this.attestors.has(account.toLowerCase());
  }

  async spotInputs(): Promise<SpotInputs> {
    return this.spot;
  }

  /** Mirrors DeliveryOracle.submitReport's checks, including signature recovery and ordering. */
  async submitReport(report: DeliveryReport, signatures: readonly Hex[]): Promise<Hex> {
    const action = `submitReport(${report.seriesId}, ${report.seller})`;
    this.submissions++;
    const injected = this.submitErrors.shift();
    if (injected) throw new TxError(`${action} failed: ${injected}`, { errorName: injected });
    const s = this.series.get(report.seriesId);
    if (!s || this.time < s.end) throw new TxError(`${action} failed: WindowNotEnded`, { errorName: 'WindowNotEnded' });
    const key = `${report.seriesId}:${report.seller.toLowerCase()}`;
    if (this.reports.has(key)) throw new TxError(`${action} failed: ReportExists`, { errorName: 'ReportExists' });
    const domain = deliveryOracleDomain(this.chainId, this.oracle);
    let last = 0n;
    let valid = 0;
    for (const sig of signatures) {
      const signer = await recoverDeliveryReportSigner(domain, report, sig);
      if (BigInt(signer) <= last) throw new TxError(`${action} failed: SignaturesNotSorted`, { errorName: 'SignaturesNotSorted' });
      last = BigInt(signer);
      if (this.attestors.has(signer.toLowerCase())) valid++;
    }
    if (valid < this.threshold) throw new TxError(`${action} failed: NotEnoughSignatures`, { errorName: 'NotEnoughSignatures' });
    this.reports.set(key, { report, signatures });
    return keccak256(stringToBytes(`tx:${key}`));
  }
}

export interface Harness {
  readonly chain: FakeChain;
  readonly gateway: Gateway;
  readonly url: string;
  readonly wsUrl: string;
  readonly ledger: DeliveryLedger;
  readonly store: DataStore;
  readonly prober: Prober;
  readonly attestor: Attestor;
  readonly registry: NodeRegistry;
  readonly meter: Meter;
  readonly dir: string;
  /** Connects a node agent with a mock backend and waits for its welcome. */
  connectNode(account: LocalAccount, mock?: MockBackendOptions): Promise<NodeClient>;
  close(): Promise<void>;
}

export async function startHarness(
  chain: FakeChain,
  options: {
    readonly signers?: readonly LocalAccount[];
    readonly config?: Partial<GatewayConfig>;
    readonly auth?: AuthenticatorOptions;
    readonly trustMockSpeed?: boolean;
  } = {},
): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'tne-gateway-test-'));
  const store = new DataStore(dir, 'test-instance');
  const ledger = new DeliveryLedger(store);
  const market = new Market(chain, { seriesTtlMs: 0, sellersTtlMs: 0 });
  // keys must name this gateway: one of its public URLs, or a loopback origin (and v1 keys are accepted) without any
  const publicUrls = options.config?.publicUrls ?? [];
  const expect = gatewayKeyExpectation(options.config?.chainId ?? chain.chainId, publicUrls, publicUrls.length === 0);
  const auth = new Authenticator(chain, market, { cacheMs: 0, expect, revocations: revocationLog(store), ...options.auth });
  const trustMockSpeed = options.trustMockSpeed ?? true;
  const meter = new Meter();
  const registry = new NodeRegistry();
  const router = new Router(registry);
  const prober = new Prober({ chain, market, registry, ledger, logger: silentLogger, intervalMs: 60_000, trustMockSpeed, timeoutMs: 5_000 });
  const attestor = new Attestor({
    chain,
    market,
    ledger,
    store,
    logger: silentLogger,
    signers: options.signers ?? [],
    instance: 'test-instance',
    probeIntervalSeconds: 10,
    trustMockSpeed,
  });
  const gateway = createGateway(
    { chainId: chain.chainId, instance: 'test-instance', version: '0.0.0-test', corsOrigins: ['*'], probeIntervalSeconds: 10, ...options.config },
    { chain, market, auth, meter, registry, router, ledger, prober, attestor, logger: silentLogger },
  );
  const { port } = await gateway.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;
  const clients: NodeClient[] = [];
  return {
    chain,
    gateway,
    url,
    wsUrl,
    ledger,
    store,
    prober,
    attestor,
    registry,
    meter,
    dir,
    async connectNode(account, mock = {}) {
      const backend = new MockBackend({ tokPerSec: 5_000, ttftMs: 1, ...mock });
      const client = new NodeClient({ url: wsUrl, account, backend, models: await backend.listModels(), version: 'tne-node/test', logger: silentLogger });
      clients.push(client);
      client.start();
      await client.ready(5_000);
      return client;
    },
    async close() {
      await Promise.all(clients.map((c) => c.stop()));
      await gateway.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Parses an SSE body into its `data:` payloads. */
export function sseData(body: string): string[] {
  return body
    .split(/\n\n/)
    .flatMap((block) => block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()))
    .filter((d) => d.length > 0);
}
