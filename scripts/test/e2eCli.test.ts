import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { E2E_USAGE, E2eUsageError, JOURNEYS, JOURNEY_SUMMARY, e2eReport, findPlaywright, formatSeconds, parseE2eArgs, parseTestCounts } from '../lib/e2eCli.js';
import { REPO_ROOT } from '../lib/stack.js';

describe('parseE2eArgs', () => {
  it('runs every journey, without the simulator, by default', () => {
    assert.deepEqual(parseE2eArgs([]), { only: [...JOURNEYS], sim: false, help: false });
    assert.deepEqual(JOURNEYS, ['smoke', 'assurance', 'desk', 'provider', 'buyer']);
  });

  it('keeps the run order whatever order --only names them in', () => {
    assert.deepEqual(parseE2eArgs(['--only', 'buyer,smoke']).only, ['smoke', 'buyer']);
    assert.deepEqual(parseE2eArgs(['--', '--only=desk', '--sim']), { only: ['desk'], sim: true, help: false });
    assert.equal(parseE2eArgs(['--help']).help, true);
  });

  it('rejects unknown journeys and options', () => {
    assert.throws(() => parseE2eArgs(['--only', 'checkout']), (e: unknown) => e instanceof E2eUsageError && /unknown journey "checkout"/.test(e.message));
    assert.throws(() => parseE2eArgs(['--only']), /--only needs/);
    assert.throws(() => parseE2eArgs(['--headed']), /unknown option "--headed"/);
  });

  it('describes every journey in the usage text', () => {
    for (const j of JOURNEYS) assert.ok(E2E_USAGE.includes(JOURNEY_SUMMARY[j]), j);
  });
});

describe('findPlaywright', () => {
  it('prefers the workspace, then the global npm root', () => {
    const tried: string[] = [];
    const found = findPlaywright('/repo', {
      resolveFrom: (from) => {
        tried.push(from);
        return from === '/repo/package.json' ? '/repo/node_modules/playwright/index.js' : undefined;
      },
      globalRoot: () => assert.fail('the workspace had it'),
    });
    assert.equal(found, '/repo/node_modules/playwright/index.js');
    assert.deepEqual(tried, ['/repo/apps/web/package.json', '/repo/package.json']);
  });

  it('falls back to the global npm root, and finds nothing when that has no copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'tne-npm-root-'));
    try {
      const pkg = join(root, 'playwright');
      mkdirSync(pkg);
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'playwright', version: '0.0.0', main: 'index.js' }));
      writeFileSync(join(pkg, 'index.js'), 'module.exports = {};');
      const fromGlobal = (from: string): string | undefined => (from.startsWith(root) ? join(pkg, 'index.js') : undefined);
      assert.equal(findPlaywright('/repo', { resolveFrom: fromGlobal, globalRoot: () => root }), join(pkg, 'index.js'));
      assert.equal(findPlaywright('/repo', { resolveFrom: fromGlobal, globalRoot: () => undefined }), undefined);
      assert.equal(findPlaywright('/repo', { resolveFrom: fromGlobal, globalRoot: () => join(root, 'missing') }), undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('finds a real copy with Node resolution when one is installed', () => {
    const found = findPlaywright(REPO_ROOT);
    if (found !== undefined) assert.ok(existsSync(found));
  });
});

describe('parseTestCounts', () => {
  it('reads the totals of the spec reporter, the last ones when there are several', () => {
    const spec = ['▶ buyer', '  ✔ buys a lot (12.3ms)', 'ℹ tests 3', 'ℹ suites 1', 'ℹ pass 2', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0'].join('\n');
    assert.deepEqual(parseTestCounts(spec), { tests: 3, pass: 2, fail: 1, cancelled: 0, skipped: 0 });
    assert.deepEqual(parseTestCounts(`ℹ tests 1\nℹ pass 1\n${spec}`)?.tests, 3);
  });

  it('reads TAP totals too, and nothing from output without them', () => {
    assert.deepEqual(parseTestCounts('ok 1 - x\n# tests 1\n# pass 1\n# fail 0\n'), { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0 });
    assert.equal(parseTestCounts('the process was killed'), undefined);
  });
});

describe('e2eReport', () => {
  it('lists each journey with its tests and time, and says where the output is', () => {
    const lines = e2eReport(
      [
        { journey: 'smoke', ok: true, counts: { tests: 8, pass: 8, fail: 0, cancelled: 0, skipped: 0 }, seconds: 35.2 },
        { journey: 'buyer', ok: false, counts: { tests: 1, pass: 0, fail: 1, cancelled: 0, skipped: 0 }, seconds: 61 },
        { journey: 'desk', ok: false, counts: undefined, seconds: 300, note: 'timed out after 5 min 0 s' },
      ],
      400,
      '/repo/.tne/e2e',
    );
    assert.equal(lines[1], 'e2e: 3 journeys, 1 passed, 2 failed (buyer, desk) in 6 min 40 s');
    assert.match(lines[2]!, /^ {2}smoke {6}pass {2}8\/8 tests passed +35 s$/);
    assert.match(lines[3]!, /^ {2}buyer {6}FAIL {2}0\/1 tests passed, 1 failed +1 min 1 s$/);
    assert.match(lines[4]!, /^ {2}desk {7}FAIL {2}no test summary +5 min 0 s {2}timed out after 5 min 0 s$/);
    assert.equal(lines[5], 'output: /repo/.tne/e2e (logs/, journeys/, screenshots/)');
  });

  it('formats durations in seconds, then minutes and seconds', () => {
    assert.equal(formatSeconds(0.4), '0 s');
    assert.equal(formatSeconds(59.6), '1 min 0 s');
    assert.equal(formatSeconds(125), '2 min 5 s');
  });
});
