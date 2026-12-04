/**
 * Smoke: every route of the app renders for the demo personas it matters to, at desktop (1440 px) and
 * phone (390 px) widths, with no console error, no uncaught exception, no failed request and nothing
 * wider than the viewport. Ids (series, slice, index key) are read from the chain.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, PHONE, Session, closeBrowser } from './lib/browser.js';
import { allSeries, chainNow, primaryAsks, sliceStates, stack } from './lib/stack.js';

type RouteName = 'overview' | 'markets' | 'series' | 'provide' | 'use' | 'wallet' | 'desk' | 'slice' | 'index' | 'key' | 'assurance' | 'network';
const ALL: readonly RouteName[] = ['overview', 'markets', 'series', 'provide', 'use', 'wallet', 'desk', 'slice', 'index', 'key', 'assurance', 'network'];

/** Who sees each route: a visitor and a buyer see everything, the others the pages their role changes. */
const MATRIX: readonly { readonly persona: string | null; readonly routes: readonly RouteName[] }[] = [
  { persona: null, routes: ALL },
  { persona: 'Indie developer', routes: ALL },
  { persona: 'Brightwater DC', routes: ['provide', 'series', 'use', 'wallet'] },
  { persona: 'Lisbon Homelab (RTX 4090)', routes: ['provide'] },
  { persona: 'Assurance LP', routes: ['assurance', 'overview', 'wallet'] },
  { persona: 'Corporate holder of an unused commitment', routes: ['desk', 'slice'] },
  { persona: 'Provider consent desk (simulated)', routes: ['slice'] },
  { persona: 'T&E Ops', routes: ['network', 'desk', 'slice', 'index'] },
];

let paths: Record<RouteName, string> | undefined;

before(async () => {
  const now = await chainNow();
  const series = await allSeries();
  // a series page with a live order book: the soonest upcoming series with an ask, else any series
  const upcoming = series.filter((s) => s.start > now).sort((a, b) => Number(a.start - b.start));
  let seriesId = upcoming[0]?.id ?? series[0]?.id;
  for (const s of upcoming) {
    if ((await primaryAsks(s.id)).length > 0) {
      seriesId = s.id;
      break;
    }
  }
  assert.ok(seriesId !== undefined, 'the seed lists series');
  const slices = [...(await sliceStates()).keys()];
  assert.ok(slices.length > 0, 'the seed has desk slices');
  const key = Object.keys(stack().deployment.feeds)[0];
  assert.ok(key, 'the deployment has index feeds');
  paths = {
    overview: '/',
    markets: '/markets',
    series: `/series/${seriesId}`,
    provide: '/provide',
    use: '/use',
    wallet: '/wallet',
    desk: '/desk',
    slice: `/desk/${slices[0]}`,
    index: '/index',
    key: `/index/${encodeURIComponent(key)}`,
    assurance: '/assurance',
    network: '/network',
  };
});

after(closeBrowser);

/** Opens each route as `persona` at one width and checks it rendered cleanly. */
async function checkRoutes(persona: string | null, routes: readonly RouteName[], viewport: { readonly width: number; readonly height: number }): Promise<void> {
  const session = await Session.open({ label: `smoke-${viewport.width}-${persona ?? 'visitor'}`, viewport });
  try {
    await session.step('open the app', () => session.go('/'));
    if (persona) await session.step('act as', () => session.actAs(persona));
    for (const name of routes) {
      const from = session.problems.length;
      await session.step(name, async () => {
        await session.go(paths![name]);
        await session.page.getByRole('heading', { level: 1 }).first().waitFor({ state: 'visible', timeout: 15_000 });
        const overflow = await session.horizontalOverflow();
        assert.equal(overflow, 0, `the page is ${overflow} px wider than the ${viewport.width} px viewport`);
        assert.deepEqual(session.problemsSince(from), [], 'console errors, uncaught exceptions or failed requests');
      });
    }
  } finally {
    await session.close();
  }
}

describe(`every route renders cleanly at ${DESKTOP.width} and ${PHONE.width} px`, () => {
  for (const m of MATRIX) {
    // both widths at once, in their own browser contexts
    it(`${m.persona ?? 'visitor without a wallet'}: ${m.routes.join(', ')}`, async () => {
      const results = await Promise.allSettled([DESKTOP, PHONE].map((viewport) => checkRoutes(m.persona, m.routes, viewport)));
      const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : []));
      assert.deepEqual(failures, []);
    });
  }
});
