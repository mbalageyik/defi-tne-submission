#!/usr/bin/env tsx
/**
 * tne-node: the provider node agent CLI (SPEC §5.2).
 *
 *   tne-node init                                   create .tne/node/key.json (or use TNE_PROVIDER_KEY)
 *   tne-node register --kind local|datacenter --region USE|EUW|TRC --name <n> --model <m>
 *   tne-node collateral deposit|withdraw <usd>
 *   tne-node ask --series <id> --price <usd per M dTok> --lots <n>
 *   tne-node status
 *   tne-node serve --gateway ws://… --backend ollama|openai|mock
 */
import { readFileSync } from 'node:fs';
import { formatEther } from 'viem';
import {
  DEV_ACCOUNTS,
  LOCALHOST_CHAIN_ID,
  TNE_L1_CHAIN_ID,
  decodeProviderMetadata,
  formatBps,
  formatIsoUtc,
  formatPrice,
  formatToken,
  formatUsd,
  isLocalChain,
  parsePrice,
  parseRegionCode,
  parseUsd,
} from '@tne/sdk';
import { ConfigError, Env, dataDir, isMainModule, loadDotEnv } from '../../shared/env.js';
import { createLogger, errorMessage, parseLogLevel } from '../../shared/log.js';
import {
  UsageError,
  choiceOption,
  flag,
  helpText,
  intOption,
  parseCommandLine,
  stringOption,
  type CommandSpec,
  type OptionSpec,
  type ParsedCommand,
} from './args.js';
import { MockBackend } from './backends/mock.js';
import { OllamaBackend } from './backends/ollama.js';
import { OpenAIBackend } from './backends/openai.js';
import type { Backend } from './backends/types.js';
import { connectChain, depositCollateral, placeAsk, providerStatus, registerProvider, withdrawCollateral, type NodeChain } from './chain.js';
import { NodeClient } from './client.js';
import { initKeyFile, keyFilePath, loadProviderKey, type ProviderKey } from './keys.js';

const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export const BACKENDS = ['ollama', 'openai', 'mock'] as const;
export type BackendName = (typeof BACKENDS)[number];

export const GLOBAL_OPTIONS: readonly OptionSpec[] = [
  { name: 'rpc', type: 'string', valueName: 'url', description: 'chain RPC (RPC_URL, default http://127.0.0.1:8545)' },
  { name: 'chain-id', type: 'string', valueName: 'id', description: 'expected chain id (CHAIN_ID; default: the RPC’s)' },
  { name: 'deployments', type: 'string', valueName: 'file', description: 'deployments document (DEPLOYMENTS_FILE)' },
  { name: 'key-file', type: 'string', valueName: 'path', description: 'provider key file (default .tne/node/key.json)' },
  { name: 'dev-account', type: 'string', valueName: 'index', description: 'use Hardhat dev account #index (local chains only)' },
  { name: 'log-level', type: 'string', valueName: 'level', description: 'debug, info, warn or error (LOG_LEVEL)' },
];

export const COMMANDS: readonly CommandSpec[] = [
  {
    name: 'init',
    summary: 'Create the provider key file (.tne/node/key.json) unless TNE_PROVIDER_KEY is set',
    options: [{ name: 'force', type: 'boolean', description: 'replace an existing key file' }],
  },
  {
    name: 'register',
    summary: 'Register this provider in ProviderRegistry (status Provisional until the attestor qualifies it)',
    options: [
      { name: 'kind', type: 'string', required: true, valueName: 'local|datacenter', description: 'provider kind' },
      { name: 'region', type: 'string', required: true, valueName: 'USE|EUW|TRC', description: 'delivery hub' },
      { name: 'name', type: 'string', required: true, valueName: 'name', description: 'display name' },
      { name: 'model', type: 'string', required: true, valueName: 'model', description: 'model id served' },
      { name: 'digest', type: 'string', valueName: 'sha256', description: 'weights digest (default: derived from the model id)' },
      { name: 'entity', type: 'string', valueName: 'label', description: 'operator label shared by wallets of one entity' },
      { name: 'hardware', type: 'string', valueName: 'text', description: 'hardware description' },
      { name: 'contact', type: 'string', valueName: 'text', description: 'contact' },
      { name: 'backend', type: 'string', valueName: 'name', description: 'serving software (ollama, vllm, llama.cpp, …)' },
    ],
  },
  {
    name: 'collateral',
    summary: 'Deposit or withdraw seller collateral (USD amount, e.g. 100 or 2500.50)',
    positionals: 'deposit|withdraw <usd>',
    positionalCount: 2,
    options: [],
  },
  {
    name: 'ask',
    summary: 'Place a primary ask: sell delivery of <lots> units of a series before it starts',
    options: [
      { name: 'series', type: 'string', required: true, valueName: 'id', description: 'series id' },
      { name: 'price', type: 'string', required: true, valueName: 'usd per M dTok', description: 'price, e.g. 2.45' },
      { name: 'lots', type: 'string', required: true, valueName: 'n', description: 'lots (10,000 dTok per minute each)' },
    ],
  },
  {
    name: 'status',
    summary: 'Show registry status, balances, collateral, open asks and positions',
    options: [{ name: 'json', type: 'boolean', description: 'print JSON' }],
  },
  {
    name: 'serve',
    summary: 'Connect to the gateway and serve jobs and probes from a backend',
    options: [
      { name: 'gateway', type: 'string', valueName: 'ws url', description: 'gateway (TNE_GATEWAY_URL, default ws://127.0.0.1:8787/v1/nodes/connect)' },
      { name: 'backend', type: 'string', valueName: 'ollama|openai|mock', description: 'backend (TNE_BACKEND)' },
      { name: 'model', type: 'string', valueName: 'ids', description: 'models to serve, comma-separated (default: all the backend lists; mock: mock-1)' },
      { name: 'url', type: 'string', valueName: 'url', description: 'backend URL (OLLAMA_URL / OPENAI_BASE_URL)' },
      { name: 'api-key', type: 'string', valueName: 'key', description: 'bearer token for the openai backend (prefer OPENAI_API_KEY)' },
      { name: 'tok-per-sec', type: 'string', valueName: 'n', description: 'mock speed, tokens per second (default 120)' },
      { name: 'mock-fail-every', type: 'string', valueName: 'n', description: 'mock: fail every n-th job (default never)' },
      { name: 'max-concurrency', type: 'string', valueName: 'n', description: 'jobs run at once (default 4)' },
      { name: 'allow-insecure-gateway', type: 'boolean', description: 'allow plain ws:// to a gateway on another machine (private networks only)' },
    ],
  },
];

interface Context {
  readonly env: Env;
  readonly parsed: ParsedCommand;
  readonly out: (line: string) => void;
}

function keyOf(ctx: Context): ProviderKey {
  const devIndex = intOption(ctx.parsed, 'dev-account', 0, DEV_ACCOUNTS.length - 1);
  const file = stringOption(ctx.parsed, 'key-file') ?? keyFilePath(dataDir());
  return loadProviderKey({ envKey: ctx.env.get('TNE_PROVIDER_KEY'), file, devIndex });
}

const keyLabel = (key: ProviderKey): string =>
  key.source === 'dev' ? `dev account #${key.devIndex} (${DEV_ACCOUNTS[key.devIndex!]?.name ?? 'Hardhat'})` : key.source === 'env' ? 'TNE_PROVIDER_KEY' : key.file!;

async function chainOf(ctx: Context, key: ProviderKey): Promise<NodeChain> {
  const chainId = intOption(ctx.parsed, 'chain-id', 1, Number.MAX_SAFE_INTEGER) ?? ctx.env.optionalInt('CHAIN_ID', 1);
  const chain = await connectChain({
    rpcUrl: stringOption(ctx.parsed, 'rpc') ?? ctx.env.url('RPC_URL', 'http://127.0.0.1:8545', ['http:', 'https:']),
    chainId,
    deploymentsFile: stringOption(ctx.parsed, 'deployments') ?? ctx.env.get('DEPLOYMENTS_FILE'),
    account: key.account,
  });
  if (key.source === 'dev' && !isLocalChain(chain.deployment.chainId)) {
    throw new ConfigError(`--dev-account keys are public test keys and only for local chains (this is chain ${chain.deployment.chainId})`);
  }
  return chain;
}

async function cmdInit(ctx: Context): Promise<void> {
  if (ctx.env.get('TNE_PROVIDER_KEY')) {
    const key = loadProviderKey({ envKey: ctx.env.get('TNE_PROVIDER_KEY'), file: '' });
    ctx.out(`TNE_PROVIDER_KEY is set: provider ${key.account.address}; no key file needed.`);
    return;
  }
  const file = stringOption(ctx.parsed, 'key-file') ?? keyFilePath(dataDir());
  const r = initKeyFile(file, flag(ctx.parsed, 'force'));
  ctx.out(r.created ? `Created ${file}` : `Key file exists: ${file} (use --force to replace it)`);
  ctx.out(`Provider address: ${r.address}`);
  if (r.created) ctx.out('Fund it with gas and test USDC, then: tne-node register --kind local --region EUW --name "<name>" --model <model>');
}

async function cmdRegister(ctx: Context): Promise<void> {
  const key = keyOf(ctx);
  const kind = choiceOption(ctx.parsed, 'kind', ['local', 'datacenter'] as const)!;
  let region: number;
  try {
    region = parseRegionCode(stringOption(ctx.parsed, 'region')!.toUpperCase());
  } catch {
    throw new UsageError('--region must be USE, EUW or TRC');
  }
  const chain = await chainOf(ctx, key);
  const r = await registerProvider(chain, {
    kind,
    region,
    name: stringOption(ctx.parsed, 'name')!,
    model: stringOption(ctx.parsed, 'model')!,
    digest: stringOption(ctx.parsed, 'digest'),
    entity: stringOption(ctx.parsed, 'entity'),
    hardware: stringOption(ctx.parsed, 'hardware'),
    contact: stringOption(ctx.parsed, 'contact'),
    backend: stringOption(ctx.parsed, 'backend'),
  });
  ctx.out(`Registered ${key.account.address} (tx ${r.hash})`);
  ctx.out(`entityId ${r.entityId} · modelDigest ${r.modelDigest}`);
  ctx.out('Status: Provisional. The attestor qualifies the endpoint (grade, data class, track) before it can sell.');
}

async function cmdCollateral(ctx: Context): Promise<void> {
  const [action, amountText] = ctx.parsed.positionals as [string, string];
  if (action !== 'deposit' && action !== 'withdraw') throw new UsageError('usage: tne-node collateral deposit|withdraw <usd>');
  let amount: bigint;
  try {
    amount = parseUsd(amountText);
  } catch (error) {
    throw new UsageError(`not a USD amount: ${amountText} (${errorMessage(error)})`);
  }
  if (amount <= 0n) throw new UsageError('the amount must be positive');
  const key = keyOf(ctx);
  const chain = await chainOf(ctx, key);
  if (action === 'deposit') {
    const r = await depositCollateral(chain, amount);
    if (r.approveHash) ctx.out(`Approved the exchange (tx ${r.approveHash})`);
    ctx.out(`Deposited ${formatUsd(amount)} collateral (tx ${r.hash})`);
  } else {
    const r = await withdrawCollateral(chain, amount);
    ctx.out(`Withdrew ${formatUsd(amount)} collateral (tx ${r.hash})`);
  }
}

async function cmdAsk(ctx: Context): Promise<void> {
  const seriesText = stringOption(ctx.parsed, 'series')!;
  if (!/^[1-9]\d*$/.test(seriesText)) throw new UsageError('--series must be a series id');
  let price: bigint;
  try {
    price = parsePrice(stringOption(ctx.parsed, 'price')!);
  } catch (error) {
    throw new UsageError(`--price: ${errorMessage(error)}`);
  }
  if (price <= 0n) throw new UsageError('--price must be positive');
  const lots = intOption(ctx.parsed, 'lots', 1, 2 ** 32);
  const key = keyOf(ctx);
  const chain = await chainOf(ctx, key);
  const r = await placeAsk(chain, { seriesId: BigInt(seriesText), price, lots: BigInt(lots!) });
  ctx.out(`Ask${r.orderId !== undefined ? ` #${r.orderId}` : ''} placed: ${lots} lots of ${r.ticker} at ${formatPrice(price)} (notional ${formatUsd(r.notional)}; tx ${r.hash})`);
  if (r.warning) ctx.out(`Warning: ${r.warning}`);
}

async function cmdStatus(ctx: Context): Promise<void> {
  const key = keyOf(ctx);
  const chain = await chainOf(ctx, key);
  const s = await providerStatus(chain);
  if (flag(ctx.parsed, 'json')) {
    ctx.out(JSON.stringify({ ...s, key: keyLabel(key) }, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2));
    return;
  }
  const meta = decodeProviderMetadata(s.registry.metadataURI);
  ctx.out(`Provider    ${s.address}  (key: ${keyLabel(key)})`);
  ctx.out(`Chain       ${s.chainId} ${s.network} · chain time ${formatIsoUtc(s.chainTime)}`);
  ctx.out(`Balances    ${formatEther(s.nativeBalance)} gas token · ${formatToken(s.usdcBalance, s.usdcSymbol)}`);
  ctx.out(`Registry    ${s.registry.description}${meta ? ` · "${meta.name}"` : ''}`);
  ctx.out(
    `Collateral  deposited ${formatUsd(s.collateral.deposited)} · required ${formatUsd(s.collateral.required)} · open notional ${formatUsd(s.collateral.openNotional)} · default exposure ${formatUsd(s.collateral.exposure)}`,
  );
  if (s.openAsks.length === 0) ctx.out('Open asks   none');
  for (const [i, a] of s.openAsks.entries()) {
    ctx.out(`${i === 0 ? 'Open asks  ' : '           '} #${a.orderId} series ${a.seriesId} ${a.ticker} · ${a.remaining}/${a.lots} lots @ ${formatPrice(a.price)}`);
  }
  if (s.positions.length === 0) ctx.out('Positions   none');
  for (const [i, p] of s.positions.entries()) {
    const phase = s.chainTime < p.start ? `starts ${formatIsoUtc(p.start)}` : s.chainTime < p.end ? `delivering until ${formatIsoUtc(p.end)}` : 'ended';
    const settled = p.settled ? ` · settled at ${formatBps(p.deliveredBps)} delivered` : '';
    ctx.out(`${i === 0 ? 'Positions  ' : '           '} series ${p.seriesId} ${p.ticker} · ${p.lots} lots · notional ${formatUsd(p.notional)} · ${phase}${settled}`);
  }
}

function backendOf(ctx: Context, name: BackendName, logger: ReturnType<typeof createLogger>): Backend {
  const models = (stringOption(ctx.parsed, 'model') ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  const url = stringOption(ctx.parsed, 'url');
  switch (name) {
    case 'mock': {
      const tps = stringOption(ctx.parsed, 'tok-per-sec');
      const tokPerSec = tps === undefined ? 120 : Number(tps);
      if (!Number.isFinite(tokPerSec) || tokPerSec <= 0 || tokPerSec > 100_000) throw new UsageError('--tok-per-sec must be a number in (0, 100000]');
      return new MockBackend({ models, tokPerSec, failEvery: intOption(ctx.parsed, 'mock-fail-every', 0, 1_000_000) ?? 0 });
    }
    case 'ollama':
      return new OllamaBackend({ url: url ?? ctx.env.url('OLLAMA_URL', 'http://127.0.0.1:11434', ['http:', 'https:']), models });
    case 'openai':
      return new OpenAIBackend({
        url: url ?? ctx.env.url('OPENAI_BASE_URL', 'http://127.0.0.1:8000', ['http:', 'https:']),
        models,
        ...((stringOption(ctx.parsed, 'api-key') ?? ctx.env.get('OPENAI_API_KEY')) ? { apiKey: (stringOption(ctx.parsed, 'api-key') ?? ctx.env.get('OPENAI_API_KEY'))! } : {}),
        onEstimatedUsage: (model) => logger.warn('the server sent no token usage; estimated it from text length', { model }),
      });
  }
}

async function cmdServe(ctx: Context): Promise<void> {
  let level: ReturnType<typeof parseLogLevel>;
  try {
    level = parseLogLevel(stringOption(ctx.parsed, 'log-level') ?? ctx.env.get('LOG_LEVEL'));
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  const logger = createLogger('node', { level });
  const backendName = choiceOption(ctx.parsed, 'backend', BACKENDS) ?? (ctx.env.get('TNE_BACKEND') ? ctx.env.oneOf('TNE_BACKEND', BACKENDS, 'mock') : undefined);
  if (!backendName) throw new UsageError('serve needs --backend ollama|openai|mock (or TNE_BACKEND)');
  const key = keyOf(ctx);
  const backend = backendOf(ctx, backendName, logger);
  const models = await backend.listModels();
  if (models.length === 0) throw new ConfigError(`the ${backendName} backend serves no models`);
  const client = new NodeClient({
    url: stringOption(ctx.parsed, 'gateway') ?? ctx.env.str('TNE_GATEWAY_URL', 'ws://127.0.0.1:8787/v1/nodes/connect'),
    account: key.account,
    backend,
    models,
    version: `tne-node/${VERSION}`,
    logger,
    maxConcurrency: intOption(ctx.parsed, 'max-concurrency', 1, 256) ?? 4,
    allowInsecure: flag(ctx.parsed, 'allow-insecure-gateway'),
    ...(key.source === 'dev' ? { allowedChainIds: [LOCALHOST_CHAIN_ID, TNE_L1_CHAIN_ID] } : {}),
  });
  logger.info('serving', { provider: key.account.address, key: keyLabel(key), backend: backendName, models: models.map((m) => m.id).join(',') });
  client.start();
  await new Promise<void>((resolve) => {
    const stop = (signal: string): void => {
      logger.info('stopping', { signal });
      void client.stop().then(resolve);
    };
    process.once('SIGINT', () => stop('SIGINT'));
    process.once('SIGTERM', () => stop('SIGTERM'));
  });
}

const HANDLERS: Readonly<Record<string, (ctx: Context) => Promise<void>>> = {
  init: cmdInit,
  register: cmdRegister,
  collateral: cmdCollateral,
  ask: cmdAsk,
  status: cmdStatus,
  serve: cmdServe,
};

/** Runs the CLI; resolves with the exit code (0 ok, 1 failure, 2 usage or configuration error). */
export async function runCli(argv: readonly string[], io: { out: (line: string) => void; err: (line: string) => void } = {
  out: (l) => process.stdout.write(`${l}\n`),
  err: (l) => process.stderr.write(`${l}\n`),
}): Promise<number> {
  let parsed: ReturnType<typeof parseCommandLine>;
  try {
    parsed = parseCommandLine(argv, COMMANDS, GLOBAL_OPTIONS);
  } catch (error) {
    io.err(`tne-node: ${errorMessage(error)}`);
    io.err('Run `tne-node --help` for usage.');
    return 2;
  }
  if (parsed.command === undefined || parsed.help) {
    io.out(helpText(COMMANDS, GLOBAL_OPTIONS, parsed.command));
    return 0;
  }
  try {
    await HANDLERS[parsed.command.name]!({ env: new Env(), parsed, out: io.out });
    return 0;
  } catch (error) {
    io.err(`tne-node ${parsed.command.name}: ${errorMessage(error)}`);
    return error instanceof UsageError || error instanceof ConfigError ? 2 : 1;
  }
}

if (isMainModule(import.meta.url)) {
  loadDotEnv();
  void runCli(process.argv.slice(2)).then((code) => process.exit(code));
}
