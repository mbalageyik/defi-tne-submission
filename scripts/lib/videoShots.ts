/**
 * The shot list of docs/DEMO-SCRIPT.md as the recorder plays it: eight shots with their lengths (the
 * script's time codes), the captions (short, honest: a local devnet, demo accounts and data, test
 * tokens, simulated parts named as such) and the clicks behind each shot. Every figure in a caption is
 * read from the chain first (DemoPlan): nothing is assumed about the seed.
 */
import { FUJI_CHAIN_ID, formatUsd, keyLabelName } from '@tne/sdk';
import type { Locator } from './videoBrowser.js';
import type { DemoPlan } from './videoChain.js';
import type { Director, ShotSpec } from './videoDirector.js';
import { MAX_VIDEO_SECONDS, scheduleShots, type ScheduledShot } from './videoTimeline.js';

/** The shots in order; `seconds` follow the time codes of docs/DEMO-SCRIPT.md (a test keeps them in step). */
export const SHOT_LIST: readonly { readonly id: string; readonly title: string; readonly seconds: number }[] = [
  { id: 'overview', title: 'Overview', seconds: 12 },
  { id: 'provide', title: 'Provide', seconds: 20 },
  { id: 'buy', title: 'Buy', seconds: 23 },
  { id: 'use', title: 'Use', seconds: 20 },
  { id: 'settle', title: 'Settle', seconds: 27 },
  { id: 'desk', title: 'Desk', seconds: 19 },
  { id: 'index', title: 'Index', seconds: 14 },
  { id: 'network', title: 'Network', seconds: 15 },
];

/** The video ends this much before 2:30, so rounding never pushes it over. */
export const END_MARGIN_SECONDS = 0.4;

/** Standing note on the caption line of every shot. */
export const STANDING_NOTE = 'Local devnet · demo data · test tokens';

export interface TimedShot extends ShotSpec, ScheduledShot {}

/** The shot list on the clock, the last shot ending END_MARGIN_SECONDS before the limit. */
export function timedShots(maxSeconds = MAX_VIDEO_SECONDS): TimedShot[] {
  const scheduled = scheduleShots(SHOT_LIST, maxSeconds);
  return scheduled.map((s, i) => {
    const last = i === scheduled.length - 1;
    const end = last ? Math.min(s.end, maxSeconds - END_MARGIN_SECONDS) : s.end;
    return { ...s, end, seconds: end - s.start, kicker: `${String(i + 1).padStart(2, '0')} · ${s.title}` };
  });
}

/** What the captions say about the chain (from DemoPlan; also built by hand in tests). */
export interface CaptionFacts {
  readonly provider: string;
  readonly buyer: string;
  readonly seller: string;
  readonly lots: number;
  readonly collateralBps: number;
  readonly collateralMin: bigint;
  /** Delivered shares of the mixed series' sellers, in bps. */
  readonly delivered: readonly number[] | undefined;
  /** A position the Delivery Assurance Fund paid cover on: in the mixed series itself (`same`) or another one. */
  readonly covered: { readonly deliveredBps: number; readonly slashed: bigint; readonly cover: bigint; readonly hourly: boolean; readonly same: boolean } | undefined;
  readonly holder: { readonly name: string; readonly units: bigint; readonly payout: bigint } | undefined;
  /** Whether the Network shot shows the Fuji deployment (else the local devnet's). */
  readonly fuji: boolean;
}

const pct = (bps: number): string => `${Number.isInteger(bps / 100) ? bps / 100 : (bps / 100).toFixed(1)}%`;
const list = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
/** "Lisbon Homelab (RTX 4090)" → "Lisbon Homelab": the part a caption needs. */
export const shortName = (name: string): string => name.replace(/\s*\(.*\)\s*$/, '');

/** Every caption of the video, by beat. */
export function captions(f: CaptionFacts) {
  const cv = f.covered;
  return {
    overview: [
      'Exchange of AI: a market for AI compute that we are building on Avalanche',
      'The Compute Price Index: one official value per grade, hub and data class, built from trades',
    ],
    provide: [
      `Act as a demo provider: ${shortName(f.provider)}, one GPU at home`,
      'Qualified by an attestor after probes: grade, hub and data class, on chain',
      `Collateral instead of a sales team: ${pct(f.collateralBps)} of open sales, at least ${formatUsd(f.collateralMin)}`,
      'Node online; the gateway measures its speed (demo node: mock backend)',
    ],
    buy: [
      `Now a buyer: the ${f.buyer} demo account`,
      'Each series: one grade, hub and data class over a delivery window',
      'A lot is 10,000 dTok per minute for the hour; prices in $ per million dTok',
      `Buy ${f.lots} lots from ${shortName(f.seller)}'s ask`,
      'One transaction: test USDC into escrow, units minted to the buyer',
    ],
    use: [
      'Local devnet time travel: +1 hour, and the delivery window opens',
      'The buyer signs an API key with its wallet: no transaction, no fee',
      'One OpenAI-compatible request through the gateway, drawn on the units held',
      "Routed to the seller's node and metered in dTok (demo node: mock backend, placeholder text)",
      'Usage per series, as the gateway metered it',
    ],
    settleCurtain: 'One more hour: the attestor signs delivery, the keeper settles',
    settle: [
      'Settled from the signed report: the seller is paid for what it delivered',
      `A seeded series ${f.delivered && f.delivered.length > 0 ? `delivered ${list(f.delivered.map(pct))}` : 'with mixed delivery'}: short sellers pay buyers back plus an imbalance`,
      cv
        ? `${cv.same ? 'Its short seller' : `Another seeded ${cv.hourly ? 'hour' : 'series'}`} delivered ${pct(cv.deliveredBps)}: ${formatUsd(cv.slashed)} from collateral, then ${formatUsd(cv.cover)} from the Assurance Fund`
        : 'Collateral paid every imbalance here; the Assurance Fund paid $0',
      f.holder ? `${shortName(f.holder.name)} (demo buyer) redeems ${f.holder.units} lots for ${formatUsd(f.holder.payout)} from the buyer pool` : 'Holders redeem their share of the buyer pool',
    ],
    desk: [
      "Commitment Desk: unused AI commitments change hands only with the provider's consent",
      'Every step is on chain, from intake to printed',
      "Consent signed by the provider's consent desk (simulated here); escrow is refunded on any exit",
    ],
    index: [
      "Every arm's-length trade is a print in the index",
      'Hourly points with n and pairs; flags when data is thin, carried forward or held',
      'Any contract reads it as a Chainlink-compatible feed',
    ],
    network: [
      f.fuji ? 'The contracts on Avalanche Fuji, each address linked to Snowtrace' : 'Here a local devnet; Fuji testnet addresses: docs/DEPLOYMENTS.md',
      'The T&E Compute L1 we are building: allowlisted senders, ICM to C-Chain',
    ],
    end: {
      title: 'Exchange of AI matches, Avalanche settles.',
      lines: ['We are building the market for AI compute', 'github.com/mbalageyik/defi-tne-submission · testnet software, demo data'],
    },
  };
}

export function captionFacts(plan: DemoPlan, fuji: boolean, lots: number): CaptionFacts {
  return {
    provider: plan.provider.name,
    buyer: plan.buyer.name,
    seller: plan.target.seller,
    lots,
    collateralBps: plan.collateral.bps,
    collateralMin: plan.collateral.min,
    delivered: plan.mixed ? [...plan.mixed.positions].sort((a, b) => b.deliveredBps - a.deliveredBps).map((p) => p.deliveredBps) : undefined,
    covered: plan.covered
      ? {
          deliveredBps: plan.covered.position.deliveredBps,
          slashed: plan.covered.position.slashed,
          cover: plan.covered.position.cover,
          hourly: plan.covered.series.end - plan.covered.series.start === 3_600n,
          same: plan.covered.series.id === plan.mixed?.series.id,
        }
      : undefined,
    holder: plan.holder ? { name: plan.holder.account.name, units: plan.holder.units, payout: plan.holder.payout } : undefined,
    fuji,
  };
}

/** What the shots need besides the director. */
export interface ShotContext {
  readonly plan: DemoPlan;
  readonly web: string;
  readonly lots: number;
  readonly fuji: boolean;
  readonly log: (line: string) => void;
  /** Units of a series that `owner` holds. */
  readonly unitsOf: (owner: `0x${string}`, seriesId: bigint) => Promise<bigint>;
  readonly isFinalized: (seriesId: bigint) => Promise<boolean>;
}

/** Polls `probe` until it is true; fails naming `what` after `timeoutMs`. */
export async function until(what: string, probe: () => Promise<boolean>, timeoutMs = 60_000, intervalMs = 400): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await probe().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

const region = (d: Director, name: string | RegExp): Locator => d.page.getByRole('region', { name, exact: typeof name === 'string' }).first();

/** Plays the shot list. The page shows the Overview, settled, with the cursor placed; nothing rolls yet. */
export async function playShots(d: Director, ctx: ShotContext, shots: readonly TimedShot[]): Promise<void> {
  const { plan } = ctx;
  const c = captions(captionFacts(plan, ctx.fuji, ctx.lots));
  const shot = (id: string): TimedShot => {
    const s = shots.find((x) => x.id === id);
    if (!s) throw new Error(`no shot ${id}`);
    return s;
  };
  const page = d.page;
  /** A highlight that is nice to have: skipped when its element is not there (a redesign may drop it). */
  const mark = async (target: Locator, ms: number): Promise<void> => {
    if ((await target.count().catch(() => 0)) > 0) await d.highlight(target, ms).catch(() => undefined);
  };

  // Content first, then its caption: a scroll or a new page waits until the caption on screen has been
  // read (Director.scrollTo, follow, dip); actions a caption describes happen while it is up.

  await d.shot(shot('overview'), async () => {
    await d.say(c.overview[0]!);
    await d.hold(450);
    d.roll();
    const tiles = region(d, /^Index · official values$/);
    await d.step('overview: the index tiles', () => d.scrollTo(tiles, { offset: -6 }));
    await d.say(c.overview[1]!);
    d.still();
    // a board row is named by its key's name ("Nova · US East, $4.805 /M dTok, …")
    const keyName = keyLabelName(plan.target.series.key)?.title ?? plan.target.series.key;
    await mark(tiles.getByRole('link', { name: new RegExp(`^${keyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`) }).first(), 3_000);
  });

  await d.shot(shot('provide'), async () => {
    await d.say(c.provide[0]!);
    await d.step('provide: act as the provider', () => d.actAs(plan.provider.name));
    await d.step('provide: open Provide', () => d.follow(d.nav('Provide'), () => region(d, 'Registry').waitFor({ state: 'visible', timeout: 30_000 })));
    await d.scrollTo(region(d, 'Registry'));
    await d.say(c.provide[1]!);
    await mark(region(d, 'Registry').getByText(/^Qualified$/i).first(), 2_600);
    await d.step('provide: collateral', () => d.scrollTo(region(d, 'Collateral')));
    await d.say(c.provide[2]!);
    await mark(region(d, 'Collateral').getByText(/at least \$/).first(), 2_600);
    await d.step('provide: the gateway measures the node', () => d.scrollTo(region(d, 'Gateway measurement'), { offset: 150 }));
    await d.say(c.provide[3]!);
    d.still();
    await mark(region(d, 'Gateway measurement').getByText(/tok\/s vs floor/).first(), 3_000);
  });

  await d.shot(shot('buy'), async () => {
    const t = plan.target;
    await d.say(c.buy[0]!);
    await d.step('buy: act as the buyer', () => d.actAs(plan.buyer.name));
    await d.step('buy: open Markets', () => d.follow(d.nav('Markets')));
    await d.say(c.buy[1]!);
    const link = page.getByRole('link', { name: t.series.name, exact: true }).first();
    await d.step(`buy: open ${t.series.ticker}`, () => d.follow(link, () => region(d, 'Trade ticket').waitFor({ state: 'visible', timeout: 30_000 })));
    await d.say(c.buy[2]!);
    await mark(page.getByText(/dTPM = [\d,]+ dTok/).first(), 2_600);
    const ticket = region(d, 'Trade ticket');
    await d.step('buy: the ticket', () => d.scrollTo(ticket, { offset: -12 }));
    await d.say(c.buy[3]!);
    const ask = ticket.getByLabel('Ask', { exact: true });
    if ((await ask.count()) > 0 && (await ask.inputValue()) !== String(t.askId)) await d.select(ask, String(t.askId));
    await d.step('buy: lots', () => d.type(ticket.getByLabel('Lots', { exact: true }), String(ctx.lots)));
    const before = await ctx.unitsOf(plan.buyer.address, t.series.id);
    await d.step('buy: send', async () => {
      await d.click(ticket.getByRole('button', { name: /^(Approve and buy|Buy)$/ }).first(), { highlight: true });
      await until('the units to arrive', async () => (await ctx.unitsOf(plan.buyer.address, t.series.id)) === before + BigInt(ctx.lots), 60_000);
    });
    await d.say(c.buy[4]!);
    d.still();
  });

  await d.shot(shot('use'), async () => {
    // a new page: the last caption leaves with the page it described
    await d.hideCaption();
    const t = plan.target;
    await d.step('use: open Use', () => d.follow(d.nav('Use'), () => region(d, 'Holdings').waitFor({ state: 'visible', timeout: 30_000 })));
    await d.say(c.use[0]!);
    const row = region(d, 'Holdings').getByRole('row').filter({ has: page.getByRole('link', { name: t.series.name, exact: true }) }).first();
    await d.step('use: fast-forward into the window', async () => {
      await d.click(d.fastForward(), { highlight: true, after: 300 });
      await row.getByText(/delivering/i).first().waitFor({ state: 'visible', timeout: 60_000 });
    });
    await mark(row, 2_200);
    const key = region(d, 'API key');
    await d.scrollTo(key);
    await d.say(c.use[1]!);
    await d.step('use: sign an API key', async () => {
      await d.click(key.getByRole('button', { name: /^Sign (an |a new )?(API )?key$/i }).first(), { highlight: true });
      await page.getByText(/^tne_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).first().waitFor({ state: 'visible', timeout: 30_000 });
    });
    const tryIt = region(d, 'Try it');
    await d.scrollTo(tryIt);
    await d.say(c.use[2]!);
    await d.step('use: try it', async () => {
      const pick = tryIt.getByRole('combobox', { name: 'Series', exact: true }).first();
      await until(`Try it to offer series #${t.series.id}`, async () => (await pick.locator(`option[value="${t.series.id}"]`).count()) > 0, 60_000);
      await d.select(pick, String(t.series.id));
      const send = tryIt.getByRole('button', { name: /^Send$/ }).first();
      await until('Try it to accept a prompt', () => send.isEnabled(), 60_000);
      await d.click(send, { highlight: true });
      await tryIt.getByText(/served by/).first().waitFor({ state: 'visible', timeout: 60_000 });
    });
    const served = tryIt.getByText(/served by/).first();
    await d.readOut();
    await d.reveal(served);
    await d.say(c.use[3]!);
    await mark(served, 3_400);
    d.still();
    if (d.fits(c.use[4]!, 1_400)) {
      await d.scrollTo(region(d, 'Usage'));
      await d.say(c.use[4]!);
    }
  });

  await d.shot(shot('settle'), async () => {
    // a new page: the last caption leaves with the page it described
    await d.hideCaption();
    const t = plan.target;
    const settlement = (): Locator => region(d, 'Settlement');
    let showing = t.series.id;
    /** Cuts to a settled series' settlement section. */
    const cutTo = async (seriesId: bigint): Promise<void> => {
      await d.dip(async () => {
        await page.goto(`${ctx.web}/#/series/${seriesId}`, { waitUntil: 'commit' });
        await settlement().waitFor({ state: 'visible', timeout: 30_000 });
        await d.settle();
        await d.stable();
        await d.scrollTo(settlement(), { ms: 0, during: true });
      });
      showing = seriesId;
    };
    await d.step('settle: open the series', () =>
      d.follow(region(d, 'Holdings').getByRole('link', { name: t.series.name, exact: true }).first(), () => settlement().waitFor({ state: 'visible', timeout: 30_000 })),
    );
    await d.step('settle: fast-forward past the window', () => d.click(d.fastForward(), { highlight: true, after: 300 }));
    await d.step('settle: settlement', () =>
      d.dip(async () => {
        await until('every seller of the series to settle', () => ctx.isFinalized(t.series.id), 180_000, 1_000);
        await page.waitForTimeout(1_500);
        await d.settle();
        await d.stable();
        await d.scrollTo(settlement(), { ms: 0, during: true });
      }, c.settleCurtain),
    );
    await d.say(c.settle[0]!);
    await mark(settlement().getByRole('row').filter({ hasText: shortName(t.seller) }).first(), 2_800);
    d.still();
    const { mixed, covered, holder } = plan;
    if (mixed) {
      await d.step('settle: the seeded series', () => cutTo(mixed.series.id));
      await d.say(c.settle[1]!);
      await mark(settlement().getByRole('table').first(), 3_000);
    }
    if (covered && covered.series.id !== showing) await d.step('settle: the hour the fund covered', () => cutTo(covered.series.id));
    if (covered || mixed) {
      await d.say(c.settle[2]!);
      if (covered) await mark(settlement().getByRole('row').filter({ hasText: shortName(covered.position.name) }).first(), 3_000);
    }
    if (!holder) return;
    if (holder.series.id !== showing) await d.step('settle: the holder\'s series', () => cutTo(holder.series.id));
    await d.say(c.settle[3]!);
    await d.step('settle: act as the holder', () => d.actAs(holder.account.name));
    await d.scrollTo(settlement(), { during: true, offset: -40 });
    await d.step('settle: redeem', async () => {
      await d.click(settlement().getByRole('button', { name: /^Redeem/ }).first(), { highlight: true });
      await until('the redemption', async () => (await ctx.unitsOf(holder.account.address, holder.series.id)) === 0n, 60_000);
    });
  });

  await d.shot(shot('desk'), async () => {
    // a new page: the last caption leaves with the page it described
    await d.hideCaption();
    await d.step('desk: open Desk', () => d.follow(d.nav('Desk'), () => region(d, 'Slices').waitFor({ state: 'visible', timeout: 30_000 })));
    await d.say(c.desk[0]!);
    if (plan.slice === undefined) return;
    const slices = region(d, 'Slices');
    await d.scrollTo(slices, { during: true });
    const link = slices.getByRole('link', { name: `#${plan.slice}`, exact: true }).first();
    await d.step(`desk: open slice #${plan.slice}`, () => d.follow(link, () => region(d, 'Lifecycle').waitFor({ state: 'visible', timeout: 30_000 })));
    await d.scrollTo(region(d, 'Lifecycle'), { offset: 240 });
    await d.say(c.desk[1]!, { minMs: 3_400 });
    await mark(region(d, 'Lifecycle'), 3_000);
    await d.scrollTo(region(d, 'Price corridor'), { offset: 20 });
    await d.say(c.desk[2]!);
    await mark(region(d, 'Consent').getByText(/^Simulated$/i).first(), 3_000);
    d.still();
  });

  await d.shot(shot('index'), async () => {
    // a new page: the last caption leaves with the page it described
    await d.hideCaption();
    await d.step('index: open Index', () => d.follow(d.nav('Index')));
    await d.say(c.index[0]!);
    const key = page.getByRole('link', { name: plan.indexKey, exact: true }).first();
    await d.step(`index: open ${plan.indexKey}`, () => d.follow(key, () => region(d, 'History').waitFor({ state: 'visible', timeout: 30_000 }), { during: true }));
    await d.scrollTo(region(d, 'History'));
    await d.say(c.index[1]!);
    d.still();
    await mark(region(d, 'History').getByRole('table').first(), 3_000);
    await d.scrollTo(region(d, 'Feed'));
    await d.say(c.index[2]!);
  });

  const last = shot('network');
  await d.shot(last, async () => {
    await d.hideCaption();
    await d.step('network: open Network', () => d.follow(d.nav('Network'), () => region(d, 'Contracts').waitFor({ state: 'visible', timeout: 30_000 })));
    let onFuji = false;
    if (ctx.fuji) {
      // the contracts on Avalanche Fuji, with Snowtrace links: the network selector in the header; when
      // Fuji does not answer in time, the shot stays on the local devnet
      const network = page.getByRole('combobox', { name: 'Network', exact: true }).first();
      try {
        await d.select(network, String(FUJI_CHAIN_ID));
        await d.offCamera(async () => {
          await d.settle(45_000);
          await d.stable();
          await region(d, 'Contracts').waitFor({ state: 'visible', timeout: 15_000 });
        });
        onFuji = true;
      } catch (error) {
        ctx.log(`the Network shot stays on the local devnet: Fuji did not load (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`);
        await network.selectOption(String(plan.chainId)).catch(() => undefined);
        await d.offCamera(() => d.settle()).catch(() => undefined);
      }
    }
    await d.scrollTo(region(d, 'Contracts'), { during: true });
    await d.say(captions(captionFacts(plan, onFuji, ctx.lots)).network[0]!);
    await d.scrollTo(region(d, 'T&E Compute L1'));
    await d.say(c.network[1]!);
    d.still();
    await d.readOut();
    const endCardMs = 2_800;
    const left = last.end * 1_000 - d.now() - endCardMs;
    if (left > 0) await d.hold(left);
    await d.endCard({ title: c.end.title, lines: c.end.lines, logo: 'brand/lockup-solid.svg' });
  });
}
