/**
 * Ports of the local stack: the fixed defaults of `pnpm dev`, a block of consecutive ports from a base
 * (`--port-base`), single overrides from the environment, or free random ports (`pnpm e2e`). Every port
 * is checked before anything starts, and a taken one is named with the service that needs it.
 */
import { createServer } from 'node:net';

/** The services that listen. `l1Rpc` only exists in multichain-local mode. */
export interface StackPorts {
  /** C-Chain stand-in (chain 31337): the only chain in single mode. */
  readonly rpc: number;
  /** T&E L1 stand-in (chain 202612) in multichain-local mode. */
  readonly l1Rpc: number;
  readonly gateway: number;
  /** Keeper dev server (time travel). */
  readonly keeper: number;
  readonly web: number;
}

export type PortName = keyof StackPorts;

export const DEFAULT_PORTS: StackPorts = { rpc: 8545, l1Rpc: 8546, gateway: 8787, keeper: 8788, web: 5173 };

/** Offsets from `--port-base`, in the order of the defaults. */
const BASE_OFFSETS: Readonly<Record<PortName, number>> = { rpc: 0, l1Rpc: 1, gateway: 2, keeper: 3, web: 4 };

/** What each port is for, in messages. */
export const PORT_ROLES: Readonly<Record<PortName, string>> = {
  rpc: 'C-Chain RPC (chain 31337)',
  l1Rpc: 'T&E L1 RPC (chain 202612)',
  gateway: 'gateway',
  keeper: 'keeper dev server',
  web: 'web app',
};

/** Environment variables that override one port each (TNE_PORT_BASE moves them all). */
export const PORT_ENV: Readonly<Record<PortName, string>> = {
  rpc: 'TNE_RPC_PORT',
  l1Rpc: 'TNE_L1_RPC_PORT',
  gateway: 'TNE_GATEWAY_PORT',
  keeper: 'TNE_KEEPER_PORT',
  web: 'TNE_WEB_PORT',
};

export class PortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortError';
  }
}

function parsePort(text: string, what: string): number {
  if (!/^\d+$/.test(text.trim())) throw new PortError(`${what} must be a port number, got ${JSON.stringify(text)}`);
  const port = Number(text);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new PortError(`${what} must be a port number from 1 to 65535, got ${text}`);
  return port;
}

/**
 * The fixed ports: the defaults, moved as a block by `base` (--port-base, else TNE_PORT_BASE), then
 * single overrides from TNE_*_PORT.
 */
export function planPorts(options: { readonly base?: string | number | undefined; readonly env?: Readonly<Record<string, string | undefined>> } = {}): StackPorts {
  const env = options.env ?? {};
  const baseText = options.base ?? env['TNE_PORT_BASE'];
  const baseWhat = options.base !== undefined ? '--port-base' : 'TNE_PORT_BASE';
  const ports: Record<PortName, number> = { ...DEFAULT_PORTS };
  if (baseText !== undefined && String(baseText).trim() !== '') {
    const base = parsePort(String(baseText), baseWhat);
    if (base + 4 > 65_535) throw new PortError(`${baseWhat} ${base} leaves no room for the five ports it moves (base to base + 4)`);
    for (const name of Object.keys(BASE_OFFSETS) as PortName[]) ports[name] = base + BASE_OFFSETS[name];
  }
  for (const name of Object.keys(PORT_ENV) as PortName[]) {
    const raw = env[PORT_ENV[name]];
    if (raw !== undefined && raw.trim() !== '') ports[name] = parsePort(raw, PORT_ENV[name]);
  }
  const seen = new Map<number, PortName>();
  for (const name of Object.keys(ports) as PortName[]) {
    const other = seen.get(ports[name]);
    if (other) throw new PortError(`the ${PORT_ROLES[name]} and the ${PORT_ROLES[other]} would both use port ${ports[name]}`);
    seen.set(ports[name], name);
  }
  return ports;
}

/** Whether `port` can be bound on `host` now. */
export function isPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** A port the OS reports free on `host` (bound to port 0, then released). */
export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ port: 0, host, exclusive: true }, () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no port assigned'))));
    });
  });
}

/** Distinct free ports for every service. */
export async function randomPorts(host = '127.0.0.1'): Promise<StackPorts> {
  const taken = new Set<number>();
  const pick = async (): Promise<number> => {
    for (;;) {
      const p = await freePort(host);
      if (!taken.has(p)) {
        taken.add(p);
        return p;
      }
    }
  };
  return { rpc: await pick(), l1Rpc: await pick(), gateway: await pick(), keeper: await pick(), web: await pick() };
}

/**
 * Throws a PortError naming every port in `names` that is taken, with what to do about it. `hint` is
 * appended (e.g. how to move the ports).
 */
export async function assertPortsFree(ports: StackPorts, names: readonly PortName[], hint: string, host = '127.0.0.1'): Promise<void> {
  const busy: string[] = [];
  for (const name of names) if (!(await isPortFree(ports[name], host))) busy.push(`${ports[name]} (${PORT_ROLES[name]})`);
  if (busy.length === 0) return;
  throw new PortError(`port${busy.length > 1 ? 's' : ''} ${busy.join(', ')} ${busy.length > 1 ? 'are' : 'is'} in use. ${hint}`);
}
