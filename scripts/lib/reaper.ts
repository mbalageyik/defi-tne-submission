/**
 * The local stack's reaper, started by scripts/lib/proc.ts in its own process group.
 *
 * It reads lines on stdin: `add <pgid>` and `remove <pgid>` keep the set of process groups the stack
 * runs, `done` means the stack stopped them itself. When stdin ends without `done` — the stack process
 * died without stopping its children (SIGKILL, a crash) — it stops every group still registered:
 * SIGTERM, then SIGKILL after a grace period. Nothing is left holding ports or CPU.
 */
import { createInterface } from 'node:readline';

/** What a line of the protocol asks for, or undefined for a line that is not part of it. */
export type ReaperCommand = { readonly kind: 'add' | 'remove'; readonly pgid: number } | { readonly kind: 'done' };

export function parseReaperLine(line: string): ReaperCommand | undefined {
  const text = line.trim();
  if (text === 'done') return { kind: 'done' };
  const m = /^(add|remove) ([1-9]\d*)$/.exec(text);
  if (!m) return undefined;
  return { kind: m[1] as 'add' | 'remove', pgid: Number(m[2]) };
}

const signal = (pgid: number, sig: NodeJS.Signals | 0): boolean => {
  try {
    process.kill(-pgid, sig);
    return true;
  } catch {
    return false;
  }
};

/** Stops every group in `groups`: SIGTERM, then SIGKILL for the ones still alive after `graceMs`. */
export async function reap(groups: Iterable<number>, graceMs: number): Promise<void> {
  const list = [...groups];
  for (const g of list) signal(g, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && list.some((g) => signal(g, 0))) await new Promise((r) => setTimeout(r, 100));
  for (const g of list) if (signal(g, 0)) signal(g, 'SIGKILL');
}

function main(): void {
  const groups = new Set<number>();
  let done = false;
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const cmd = parseReaperLine(line);
    if (!cmd) return;
    if (cmd.kind === 'done') done = true;
    else if (cmd.kind === 'add') groups.add(cmd.pgid);
    else groups.delete(cmd.pgid);
  });
  rl.on('close', () => {
    if (done || groups.size === 0) process.exit(0);
    void reap(groups, 3_000).then(() => process.exit(0));
  });
}

const entry = process.argv[1];
if (entry !== undefined && /reaper\.ts$/.test(entry)) main();
