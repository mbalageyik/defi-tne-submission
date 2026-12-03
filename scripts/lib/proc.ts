/**
 * Child processes of the local stack (scripts/lib/stack.ts).
 *
 * Each child runs in its own process group (`detached`), so stopping it signals the whole group and
 * reaches grandchildren too (pnpm → tsx → node): SIGTERM first, SIGKILL after a grace period. Its output
 * is split into lines that go to `<logDir>/<name>.log` (ANSI colour codes stripped, rotated to
 * `<name>.log.1` past a size cap) and, when echoing is on, to the console through `echo`. The last
 * lines are kept in memory for error messages.
 *
 * A reaper (scripts/lib/reaper.ts) holds the process group ids: if the parent dies without stopping its
 * children (SIGKILL, a crash), the reaper's stdin closes and it stops every group the parent registered.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/** Removes ANSI escape sequences (colours, cursor moves) from a line of output. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g, '');
}

/** An append-only log file that starts empty and rotates to `<file>.1` once it passes `maxBytes`. */
export class LogFile {
  readonly path: string;
  private readonly maxBytes: number;
  private fd: number;
  private bytes = 0;

  constructor(path: string, maxBytes = 64 * 1024 * 1024) {
    this.path = path;
    this.maxBytes = maxBytes;
    mkdirSync(join(path, '..'), { recursive: true });
    this.fd = openSync(path, 'w');
  }

  write(line: string): void {
    if (this.fd < 0) return;
    const data = `${line}\n`;
    const size = Buffer.byteLength(data);
    if (this.bytes > 0 && this.bytes + size > this.maxBytes) {
      closeSync(this.fd);
      renameSync(this.path, `${this.path}.1`);
      this.fd = openSync(this.path, 'w');
      this.bytes = 0;
    }
    writeSync(this.fd, data);
    this.bytes += size;
  }

  close(): void {
    if (this.fd < 0) return;
    closeSync(this.fd);
    this.fd = -1;
  }
}

/** How a child ended. `code` is null when a signal ended it. */
export interface ExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export const describeExit = (e: ExitInfo): string => (e.signal ? `was killed by ${e.signal}` : `exited with code ${e.code ?? 'unknown'}`);

export interface ServiceSpec {
  /** Short name: the log file name and the console prefix, e.g. "gateway" or "node-5". */
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Directory of the log file. */
  readonly logDir: string;
  /** Console sink for each output line (undefined: log file only). */
  readonly echo?: ((service: string, line: string) => void) | undefined;
  /** Lines kept for error messages (default 40). */
  readonly tailLines?: number;
}

/** One child process in its own process group, with its log. */
export class Service {
  readonly name: string;
  readonly logFile: string;
  /** Settles when the child has exited (also after a failed spawn). */
  readonly exited: Promise<ExitInfo>;
  private readonly child: ChildProcess;
  private readonly log: LogFile;
  private readonly recent: string[] = [];
  private readonly keep: number;
  private exit: ExitInfo | undefined;
  private stopping = false;

  constructor(spec: ServiceSpec) {
    this.name = spec.name;
    this.keep = spec.tailLines ?? 40;
    this.log = new LogFile(join(spec.logDir, `${spec.name}.log`));
    this.logFile = this.log.path;
    this.log.write(`$ ${[spec.command, ...spec.args].join(' ')}  (in ${spec.cwd})`);
    this.child = spawn(spec.command, [...spec.args], {
      cwd: spec.cwd,
      env: spec.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let streamsOpen = 2;
    let ended: ExitInfo | undefined;
    let settled = false;
    let resolveExit: (e: ExitInfo) => void = () => undefined;
    this.exited = new Promise<ExitInfo>((resolve) => {
      resolveExit = resolve;
    });
    const settle = (): void => {
      if (settled || !ended || streamsOpen > 0) return;
      settled = true;
      this.exit = ended;
      this.log.write(`[${this.name} ${describeExit(ended)}]`);
      this.log.close();
      resolveExit(ended);
    };
    const onLine = (line: string): void => {
      const clean = stripAnsi(line).replace(/\s+$/, '');
      this.log.write(clean);
      this.recent.push(clean);
      if (this.recent.length > this.keep) this.recent.shift();
      if (spec.echo && clean !== '') spec.echo(this.name, clean);
    };
    for (const stream of [this.child.stdout, this.child.stderr]) {
      if (!stream) {
        streamsOpen -= 1;
        continue;
      }
      const rl = createInterface({ input: stream, crlfDelay: Infinity });
      rl.on('line', onLine);
      rl.on('close', () => {
        streamsOpen -= 1;
        settle();
      });
    }
    this.child.on('error', (error) => {
      onLine(`[${this.name}: ${error.message}]`);
      ended ??= { code: 127, signal: null };
      streamsOpen = 0;
      settle();
    });
    this.child.on('exit', (code, signal) => {
      ended = { code, signal };
      settle();
      // a grandchild can hold the pipes open after the group leader exits: stop waiting for them
      setTimeout(() => {
        streamsOpen = 0;
        settle();
      }, 2_000).unref();
    });
  }

  /** Process id of the group leader (also the process group id), when the spawn succeeded. */
  get pid(): number | undefined {
    return this.child.pid;
  }

  /** True until the child has exited. */
  get running(): boolean {
    return this.exit === undefined;
  }

  /** How it ended, once it has. */
  get exitInfo(): ExitInfo | undefined {
    return this.exit;
  }

  /** Whether stop() was called (an exit after it is expected). */
  get stopRequested(): boolean {
    return this.stopping;
  }

  /** The last output lines (ANSI stripped). */
  tail(lines = 20): readonly string[] {
    return this.recent.slice(-lines);
  }

  /**
   * Stops the whole process group: SIGTERM, then SIGKILL once `graceMs` has passed. Resolves when the
   * group leader has exited (at once if it already had).
   */
  async stop(graceMs = 5_000): Promise<ExitInfo> {
    this.stopping = true;
    const pid = this.child.pid;
    if (this.exit || pid === undefined) return this.exited;
    signalGroup(pid, 'SIGTERM');
    const timer = setTimeout(() => signalGroup(pid, 'SIGKILL'), graceMs);
    const info = await this.exited;
    clearTimeout(timer);
    // the leader is gone; make sure nothing else of its group lingers
    if (groupAlive(pid)) {
      signalGroup(pid, 'SIGTERM');
      await waitGroupGone(pid, 1_500);
      if (groupAlive(pid)) signalGroup(pid, 'SIGKILL');
    }
    return info;
  }
}

/** Sends `signal` to the process group `pgid`; false when the group no longer exists. */
export function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Whether any process of the group `pgid` is still running. */
export const groupAlive = (pgid: number): boolean => signalGroup(pgid, 0);

async function waitGroupGone(pgid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pgid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
}

/** Client side of the reaper: tells it which process groups to stop if this process dies first. */
export class Reaper {
  private readonly child: ChildProcess;
  private closed = false;

  /** Starts the reaper (`node --import tsx scripts/lib/reaper.ts`) from `repoRoot`. */
  constructor(repoRoot: string, script: string) {
    this.child = spawn(process.execPath, ['--import', 'tsx', script], {
      cwd: repoRoot,
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    this.child.on('error', () => {
      this.closed = true;
    });
    this.child.stdin?.on('error', () => {
      this.closed = true;
    });
    this.child.unref();
  }

  private send(line: string): void {
    if (this.closed || !this.child.stdin || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${line}\n`);
  }

  /** Registers a process group to stop if this process dies. */
  watch(pgid: number | undefined): void {
    if (pgid !== undefined) this.send(`add ${pgid}`);
  }

  /** Drops a process group that was stopped normally. */
  forget(pgid: number | undefined): void {
    if (pgid !== undefined) this.send(`remove ${pgid}`);
  }

  /** Every child was stopped: the reaper exits without signalling anything. */
  release(): void {
    if (this.closed) return;
    this.send('done');
    this.closed = true;
    this.child.stdin?.end();
  }
}
