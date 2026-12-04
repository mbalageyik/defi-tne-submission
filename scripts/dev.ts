/**
 * `pnpm dev` (and `pnpm dev:multichain`): the whole local stack in the foreground, on the fixed ports of
 * the docs (8545, 8546, 8787, 8788, 5173; `--port-base` moves them), with prefixed logs, a banner with
 * the URLs and demo personas once everything answers, and Ctrl-C to stop it all. Exits non-zero when a
 * service stops on its own or the stack cannot start. Options: `pnpm dev --help`.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEV_USAGE, UsageError, devBanner, parseDevArgs, type DevArgs } from './lib/devCli.js';
import { DEFAULT_PORTS, PortError, REPO_ROOT, SIM_SCRIPT, StackError, consoleEcho, loadDotEnv, planPorts, stackAccounts, start, type Stack, type StackPorts } from './lib/stack.js';

loadDotEnv();
const color = process.stdout.isTTY === true && !process.env['NO_COLOR'];
const say = (line: string): void => void process.stdout.write(`${color ? '\u001b[1m▸\u001b[0m' : '▸'} ${line}\n`);
const fail = (line: string): void => void process.stderr.write(`${color ? '\u001b[31m' : ''}${line}${color ? '\u001b[0m' : ''}\n`);

function samePorts(a: StackPorts, b: StackPorts): boolean {
  return (Object.keys(a) as (keyof StackPorts)[]).every((k) => a[k] === b[k]);
}

async function main(): Promise<number> {
  let args: DevArgs;
  let ports: StackPorts;
  try {
    args = parseDevArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write(`${DEV_USAGE}\n`);
      return 0;
    }
    ports = planPorts({ base: args.portBase, env: process.env });
  } catch (error) {
    if (error instanceof UsageError || error instanceof PortError) {
      fail(`pnpm dev: ${error.message}`);
      return 2;
    }
    throw error;
  }

  // the default ports keep the documented locations; moved ports get their own run directory
  const moved = !samePorts(ports, DEFAULT_PORTS);
  const dir = moved ? join(REPO_ROOT, '.tne', `dev-${ports.rpc}`) : join(REPO_ROOT, '.tne', 'dev');
  const logDir = moved ? join(dir, 'logs') : join(REPO_ROOT, '.tne', 'logs');

  const interrupt = new AbortController();
  let stack: Stack | undefined;
  let stopping = false;
  let firstSignalAt = 0;
  const onSignal = (signal: NodeJS.Signals): void => {
    const now = Date.now();
    if (stopping) {
      // pnpm and tsx pass the same Ctrl-C on: only a later, separate one forces the exit
      if (now - firstSignalAt > 2_000) {
        fail('stopping now; the reaper ends whatever is left');
        process.exit(130);
      }
      return;
    }
    stopping = true;
    firstSignalAt = now;
    say(`${signal}: stopping the stack…`);
    interrupt.abort();
    void stack?.stop().then(() => {
      say('stopped');
      process.exit(0);
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);

  say(
    `starting the local stack (${args.multichain ? 'multichain-local' : 'single chain'}${args.seed ? ', seeded' : ', no seed'}, ${args.backend} nodes${args.web ? '' : ', no web app'}); logs in ${logDir}`,
  );
  try {
    stack = await start({
      dir,
      logDir,
      mode: args.multichain ? 'multichain-local' : 'single',
      ports,
      portHint: 'Stop the other stack (another pnpm dev?) or move every port with --port-base <n> (or TNE_PORT_BASE).',
      seed: args.seed,
      sim: args.sim,
      web: args.web ? 'dev' : 'none',
      backend: args.backend,
      echo: consoleEcho({ color, hide: ['chain', 'chain-l1'] }),
      progress: say,
      signal: interrupt.signal,
    });
  } catch (error) {
    if (stopping) return 0;
    if (error instanceof StackError) fail(`pnpm dev: ${error.report()}`);
    else if (error instanceof PortError) fail(`pnpm dev: ${error.message}`);
    else fail(`pnpm dev: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    return 1;
  }
  if (stopping) {
    await stack.stop();
    return 0;
  }

  for (const line of devBanner(stack, { accounts: stackAccounts(), cwd: process.cwd(), simAvailable: existsSync(SIM_SCRIPT), simRequested: args.sim })) {
    process.stdout.write(`${line}\n`);
  }

  const failure = await stack.failure;
  if (stopping) return 0;
  fail(`pnpm dev: ${failure.report()}`);
  return 1;
}

// after a Ctrl-C once the stack is up, the signal handler exits when everything has stopped
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    fail(`pnpm dev: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    process.exit(1);
  },
);
