/**
 * Command line of `pnpm dev` (scripts/dev.ts) and the banner it prints once the stack is up: the URLs,
 * the demo personas and what each can do, a short tour, and how to serve real models.
 */
import { relative } from 'node:path';
import type { DevAccountRole } from '@tne/sdk';
import type { NodeBackend, Stack, StackAccount } from './stack.js';

export interface DevArgs {
  readonly multichain: boolean;
  readonly web: boolean;
  readonly seed: boolean;
  readonly sim: boolean;
  readonly backend: NodeBackend;
  readonly portBase: string | undefined;
  readonly help: boolean;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export const DEV_USAGE = `Usage: pnpm dev [options]          (pnpm dev:multichain = pnpm dev --multichain)

Starts the whole local stack in the foreground: a Hardhat chain, the contracts deployed and seeded
with demo data, the gateway, the keeper with time travel, provider nodes for the seeded providers
that sell, the market simulator (when present) and the web app. Ctrl-C stops everything.

Options:
  --multichain           two chains: the exchange on the T&E L1 stand-in (202612), USDC and the
                         index mirror on the C-Chain stand-in (31337), ICM relayed by the keeper
  --backend <name>       model backend of the provider nodes: mock (default), ollama, openai
  --no-web               do not start the web app
  --no-seed              deploy without the demo seed (no providers, no market, no history)
  --no-sim               do not start the market simulator
  --port-base <n>        ports n (C-Chain RPC), n+1 (L1 RPC), n+2 (gateway), n+3 (keeper), n+4 (web)
                         instead of 8545, 8546, 8787, 8788, 5173 (also TNE_PORT_BASE, TNE_*_PORT)
  -h, --help             show this help

Logs: .tne/logs/<service>.log. Deployment: .tne/dev/deployments/<chainId>.json (the committed
deployment records are not touched).`;

const BACKENDS: readonly NodeBackend[] = ['mock', 'ollama', 'openai'];

/** Parses the flags of `pnpm dev` (a leading `--` from pnpm is ignored). */
export function parseDevArgs(argv: readonly string[]): DevArgs {
  let multichain = false;
  let web = true;
  let seed = true;
  let sim = true;
  let backend: NodeBackend = 'mock';
  let portBase: string | undefined;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = (): string => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === '' || (inline === undefined && v.startsWith('--'))) throw new UsageError(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case '--':
        break;
      case '--multichain':
        multichain = true;
        break;
      case '--no-web':
        web = false;
        break;
      case '--no-seed':
        seed = false;
        break;
      case '--no-sim':
        sim = false;
        break;
      case '--backend': {
        const v = value();
        if (!BACKENDS.includes(v as NodeBackend)) throw new UsageError(`--backend must be ${BACKENDS.join(', ')}; got ${JSON.stringify(v)}`);
        backend = v as NodeBackend;
        break;
      }
      case '--port-base':
        portBase = value();
        break;
      case '-h':
      case '--help':
        help = true;
        break;
      default:
        throw new UsageError(`unknown option ${JSON.stringify(arg)} (see pnpm dev --help)`);
    }
  }
  return { multichain, web, seed, sim, backend, portBase, help };
}

/** What each demo role can do in the app (SPEC §9 roles; names are fictional). */
export const ROLE_GUIDE: readonly { readonly roles: readonly DevAccountRole[]; readonly label: string; readonly can: string }[] = [
  { roles: ['buyer'], label: 'Buyers', can: 'buy lots on Markets, sign an API key and call the gateway on Use, redeem after settlement' },
  { roles: ['provider'], label: 'Providers', can: 'post collateral and place asks on Provide or a series ticket; their nodes serve buyers' },
  { roles: ['liquidityProvider'], label: 'Fund LP', can: 'deposit into and withdraw from the Delivery Assurance Fund on Assurance' },
  { roles: ['corporateSeller'], label: 'Desk seller', can: 'take an unused AI commitment through the Desk: intake, list, consent, execution' },
  { roles: ['consentAuthority'], label: 'Consent', can: 'signs consent and execution for desk slices (a simulated provider consent desk)' },
  { roles: ['attestor'], label: 'Attestor', can: 'qualifies providers and attests desk slices; the gateway signs delivery reports with this key' },
  { roles: ['ops'], label: 'Ops', can: 'lists series, runs the desk operator steps, releases index outlier holds' },
  { roles: ['treasury'], label: 'Treasury', can: 'collects the fees' },
];

/** The lines printed once `pnpm dev` is up. `cwd` makes paths relative. */
export function devBanner(stack: Pick<Stack, 'mode' | 'urls' | 'chainId' | 'deploymentFiles' | 'logDir' | 'seeded' | 'backend' | 'simulator' | 'nodes'>, i: {
  readonly accounts: readonly StackAccount[];
  readonly cwd: string;
  readonly simAvailable: boolean;
  readonly simRequested: boolean;
}): string[] {
  const rel = (p: string): string => relative(i.cwd, p) || '.';
  const multichain = stack.mode === 'multichain-local';
  const nodes = stack.nodes();
  const lines: string[] = [];
  const row = (label: string, value: string): void => void lines.push(`  ${label.padEnd(16)} ${value}`);
  lines.push('');
  lines.push(
    `Exchange of AI: local stack up (${multichain ? 'two chains, ICM relayed by the keeper' : 'one chain'}; ${stack.seeded ? 'seeded demo data' : 'no seed'}; ${stack.backend} provider nodes)`,
  );
  lines.push('');
  if (stack.urls.web) row('Web app', `${stack.urls.web}/`);
  if (multichain) {
    row('T&E L1 RPC', `${stack.urls.l1Rpc} (chain 202612: the exchange, desk and index)`);
    row('C-Chain RPC', `${stack.urls.rpc} (chain 31337: USDC home, index mirror and feeds)`);
  } else {
    row('Chain RPC', `${stack.urls.rpc} (chain ${stack.chainId}, Hardhat; clock moved by time travel)`);
  }
  row('Gateway', `${stack.urls.gateway} (OpenAI-compatible: /v1/models, /v1/chat/completions)`);
  row('Keeper', `${stack.urls.keeper} (time travel: POST /dev/advance {"seconds": 3600})`);
  row('Deployment', stack.deploymentFiles.map(rel).join(', '));
  row('Logs', `${rel(stack.logDir)}/<service>.log`);
  row(
    'Provider nodes',
    nodes.length > 0
      ? `${nodes.map((n) => `${n.name} (#${n.index})`).join(', ')}: ${stack.backend === 'mock' ? 'mock backend, model mock-1 (simulated answers)' : `${stack.backend} backend`}`
      : 'none yet: a node starts for each seeded provider that sells capacity',
  );
  row(
    'Simulator',
    stack.simulator
      ? 'running: demo accounts trade on their own (simulated activity)'
      : !i.simRequested
        ? 'off (--no-sim)'
        : i.simAvailable
          ? 'stopped'
          : 'not in this checkout (services/keeper/src/sim.ts)',
  );
  lines.push('');
  lines.push('Demo personas (fictional; "Act as…" at the top right of the app; the local node holds their keys):');
  for (const g of ROLE_GUIDE) {
    const who = i.accounts.filter((a) => g.roles.includes(a.role));
    if (who.length === 0) continue;
    lines.push(`  ${g.label.padEnd(12)} ${who.map((a) => `${a.name} #${a.index}`).join(', ')}`);
    lines.push(`  ${''.padEnd(12)} ${g.can}`);
  }
  lines.push('');
  if (stack.seeded) {
    lines.push('Try this:');
    lines.push('  1. Markets: open an hourly series and buy 1 lot as Indie developer.');
    lines.push('  2. Use: sign an API key; when the series is delivering (header +1 h), Try it streams an answer from a provider node.');
    lines.push('  3. Network or header: +1 h / +1 d moves chain time; after the window the gateway reports delivery and the keeper settles; redeem on Use.');
    lines.push('  4. Desk: open the slice in "Consent requested", sign as the consent authority (simulated), relay, then execution and settle: the slice prints.');
    lines.push('  5. Provide: act as a provider, post collateral and place an ask (or register a new provider with a browser wallet).');
  } else {
    lines.push('No seed: the contracts are deployed and empty. Restart without --no-seed for the demo providers, buyers, history and desk slices.');
  }
  lines.push('');
  lines.push('Real models instead of mock nodes:');
  lines.push('  pnpm dev --backend ollama   Ollama at OLLAMA_URL (default http://127.0.0.1:11434), every model it lists');
  lines.push('  pnpm dev --backend openai   an OpenAI-compatible server at OPENAI_BASE_URL (vLLM, llama.cpp, LM Studio), OPENAI_API_KEY if it needs one');
  lines.push('  Probes measure real speed against the grade floors (G1 40, G2 60, G3 150, G4 400 tok/s).');
  lines.push('');
  lines.push('Ctrl-C stops everything.');
  return lines;
}
