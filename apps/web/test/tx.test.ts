/** The transaction runner (lib/tx.ts executePlan) and the per-chain clock (lib/clock.ts). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Abi, Hex } from 'viem';
import { capacityExchangeAbi, mockUsdcAbi } from '@tne/sdk';
import type { ToastInput } from '../src/components/Toast.js';
import { chainClock, observeHead } from '../src/lib/clock.js';
import { executePlan, stepTitle, type PreparedWrite, type TxDeps, type TxPhase, type TxPlan } from '../src/lib/tx.js';
import { ADDR, CONTRACTS } from './fixtures.js';

const HASH_1 = `0x${'01'.repeat(32)}` as Hex;
const HASH_2 = `0x${'02'.repeat(32)}` as Hex;

const PLAN: TxPlan = {
  steps: [
    { label: 'Approve $3.12 tUSDC', request: { address: CONTRACTS.USDC, abi: mockUsdcAbi as Abi, functionName: 'approve', args: [CONTRACTS.CapacityExchange, 3_122_760n] } },
    { label: 'Buy 2 lots', request: { address: CONTRACTS.CapacityExchange, abi: capacityExchangeAbi as Abi, functionName: 'buy', args: [12n, 2n, 3_122_760n] } },
  ],
};

const ONE_STEP: TxPlan = {
  steps: [{ label: 'Cancel ask #12', request: { address: CONTRACTS.CapacityExchange, abi: capacityExchangeAbi as Abi, functionName: 'cancel' } }],
};

/** Fake wallet, chain and toasts that record what the runner does, in order. */
function harness(over: Partial<TxDeps> = {}) {
  const log: string[] = [];
  const toasts: { op: 'push' | 'update'; id: number; toast: ToastInput }[] = [];
  const phases: TxPhase[] = [];
  const simulated: PreparedWrite[] = [];
  const hashes = [HASH_1, HASH_2];
  let ids = 0;
  const deps: TxDeps = {
    account: ADDR.indie,
    walletChainId: 31337,
    chainId: 31337,
    explorer: null,
    async switchChain(chainId) {
      log.push(`switch ${chainId}`);
    },
    async simulate(request) {
      log.push(`simulate ${request.functionName}`);
      simulated.push(request);
      return { prepared: request.functionName };
    },
    async write(request) {
      log.push(`write ${(request as { prepared: string }).prepared}`);
      return hashes.shift()!;
    },
    async wait(hash) {
      log.push(`wait ${hash.slice(0, 4)}`);
      return { status: 'success', blockNumber: hash === HASH_1 ? 1_041n : 1_042n };
    },
    async block(blockNumber) {
      return { number: blockNumber, timestamp: 1_900_000_000n + blockNumber };
    },
    toasts: {
      push(toast) {
        toasts.push({ op: 'push', id: ++ids, toast });
        return ids;
      },
      update(id, toast) {
        toasts.push({ op: 'update', id, toast });
      },
    },
    async invalidate() {
      log.push('invalidate');
    },
    setPhase(phase) {
      phases.push(phase);
    },
    ...over,
  };
  return { deps, log, toasts, phases, simulated };
}

describe('stepTitle', () => {
  it('numbers the steps of a multi-step plan and leaves a single step as its label', () => {
    assert.equal(stepTitle(0, 2, 'Approve $3.12 tUSDC'), 'Step 1 of 2 · Approve $3.12 tUSDC');
    assert.equal(stepTitle(1, 2, 'Buy 2 lots'), 'Step 2 of 2 · Buy 2 lots');
    assert.equal(stepTitle(0, 1, 'Cancel ask #12'), 'Cancel ask #12');
  });
});

describe('executePlan', () => {
  it('simulates, sends and awaits each step in order, refetching after each confirmation', async () => {
    const h = harness();
    assert.equal(await executePlan(PLAN, h.deps), true);
    assert.deepEqual(h.log, ['simulate approve', 'write approve', 'wait 0x01', 'invalidate', 'simulate buy', 'write buy', 'wait 0x02', 'invalidate']);
    assert.deepEqual(h.simulated[1], { ...PLAN.steps[1]!.request, account: ADDR.indie, chainId: 31337 });
  });

  it('follows each step with one toast from wallet confirmation to the confirming block', async () => {
    const h = harness();
    await executePlan(PLAN, h.deps);
    assert.deepEqual(h.toasts.slice(0, 3), [
      { op: 'push', id: 1, toast: { kind: 'pending', title: 'Step 1 of 2 · Approve $3.12 tUSDC', body: 'Confirm in wallet…' } },
      { op: 'update', id: 1, toast: { kind: 'pending', title: 'Step 1 of 2 · Approve $3.12 tUSDC', body: 'Pending…', hash: HASH_1, href: null } },
      { op: 'update', id: 1, toast: { kind: 'ok', title: 'Step 1 of 2 · Approve $3.12 tUSDC · confirmed in block 1,041', hash: HASH_1, href: null } },
    ]);
    assert.equal(h.toasts[5]?.toast.title, 'Step 2 of 2 · Buy 2 lots · confirmed in block 1,042');
  });

  it('reports the phase of each step and ends idle', async () => {
    const h = harness();
    await executePlan(PLAN, h.deps);
    assert.deepEqual(
      h.phases.map((p) => (p.kind === 'confirm' || p.kind === 'pending' ? `${p.kind} ${p.step + 1}/${p.total}` : p.kind)),
      ['confirm 1/2', 'pending 1/2', 'confirm 2/2', 'pending 2/2', 'idle'],
    );
  });

  it('fills in empty arguments and links the transaction on a network with an explorer', async () => {
    const h = harness({ chainId: 43113, walletChainId: 43113, explorer: 'https://testnet.snowtrace.io' });
    await executePlan(ONE_STEP, h.deps);
    assert.deepEqual(h.simulated[0]?.args, []);
    assert.equal(h.toasts[1]?.toast.href, `https://testnet.snowtrace.io/tx/${HASH_1}`);
    assert.equal(h.toasts[2]?.toast.title, 'Cancel ask #12 · confirmed in block 1,041');
  });

  it('explains a simulated revert before the wallet opens and stops the plan', async () => {
    const h = harness({
      async simulate() {
        throw Object.assign(new Error('execution reverted: TradingClosed()'), { errorName: 'TradingClosed' });
      },
    });
    assert.equal(await executePlan(PLAN, h.deps), false);
    assert.deepEqual(h.log, []);
    assert.deepEqual(h.toasts.at(-1), {
      op: 'update',
      id: 1,
      toast: {
        kind: 'error',
        title: 'Step 1 of 2 · Approve $3.12 tUSDC: Trading in this series has closed (TradingClosed)',
        detail: 'execution reverted: TradingClosed()',
        hash: undefined,
        href: null,
      },
    });
    assert.deepEqual(h.phases.at(-1), { kind: 'idle' });
  });

  it('treats a reverted receipt as a failure that keeps the transaction hash', async () => {
    const h = harness({
      async wait() {
        return { status: 'reverted', blockNumber: 1_041n };
      },
      chainId: 43113,
      walletChainId: 43113,
      explorer: 'https://testnet.snowtrace.io',
    });
    assert.equal(await executePlan(PLAN, h.deps), false);
    const last = h.toasts.at(-1)!;
    assert.equal(last.toast.kind, 'error');
    assert.match(last.toast.title, /^Step 1 of 2 · Approve \$3\.12 tUSDC: .*reverted/);
    assert.equal(last.toast.hash, HASH_1);
    assert.equal(last.toast.href, `https://testnet.snowtrace.io/tx/${HASH_1}`);
    assert.ok(!h.log.includes('invalidate'), 'nothing is refetched for a failed step');
  });

  it('says so when the wallet rejects the request', async () => {
    const h = harness({
      async write() {
        throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      },
    });
    assert.equal(await executePlan(ONE_STEP, h.deps), false);
    assert.equal(h.toasts.at(-1)?.toast.title, 'Cancel ask #12: Request rejected in the wallet');
  });

  it('switches the wallet to the protocol network first', async () => {
    const h = harness({ walletChainId: 1 });
    assert.equal(await executePlan(ONE_STEP, h.deps), true);
    assert.equal(h.log[0], 'switch 31337');
    assert.deepEqual(h.phases[0], { kind: 'switching' });
  });

  it('stops when the wallet cannot switch networks', async () => {
    const h = harness({
      walletChainId: 1,
      async switchChain() {
        throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      },
    });
    assert.equal(await executePlan(ONE_STEP, h.deps), false);
    assert.deepEqual(h.log, []);
    assert.equal(h.toasts[0]?.toast.title, 'Could not switch the wallet: Request rejected in the wallet');
    assert.deepEqual(h.phases, [{ kind: 'switching' }, { kind: 'idle' }]);
  });

  it('asks for a wallet when no account is connected', async () => {
    const h = harness({ account: undefined });
    assert.equal(await executePlan(PLAN, h.deps), false);
    assert.deepEqual(h.toasts, [{ op: 'push', id: 1, toast: { kind: 'error', title: 'Connect a wallet first' } }]);
    assert.deepEqual(h.log, []);
  });

  it('still confirms when the block time cannot be read, and feeds the chain clock when it can', async () => {
    const failing = harness({
      chainId: 31338,
      walletChainId: 31338,
      async block() {
        throw new Error('no block');
      },
    });
    assert.equal(await executePlan(ONE_STEP, failing.deps), true);
    const ok = harness({ chainId: 31339, walletChainId: 31339 });
    await executePlan(ONE_STEP, ok.deps);
    assert.equal(chainClock(31339).latestBlockTimestamp, 1_900_000_000n + 1_041n);
  });
});

describe('chain clock', () => {
  it('follows observed heads and never runs behind the newest block', () => {
    const t = observeHead(990_001)({ number: 10n, timestamp: 4_000_000_000n });
    assert.ok(t >= 4_000_000_000n && t < 4_000_000_005n, `estimate ${t}`);
    assert.equal(chainClock(990_001).latestBlockTimestamp, 4_000_000_000n);
  });

  it('starts over when the head goes backwards (a restarted devnet)', () => {
    observeHead(990_002)({ number: 50n, timestamp: 4_100_000_000n });
    const after = observeHead(990_002)({ number: 3n, timestamp: 4_000_000_000n });
    assert.ok(after < 4_100_000_000n, `estimate ${after} kept the old chain time`);
    assert.equal(chainClock(990_002).latestBlockTimestamp, 4_000_000_000n);
  });

  it('keeps separate clocks per chain', () => {
    observeHead(990_003)({ number: 1n, timestamp: 4_200_000_000n });
    assert.equal(chainClock(990_004).latestBlockTimestamp, undefined);
  });
});
