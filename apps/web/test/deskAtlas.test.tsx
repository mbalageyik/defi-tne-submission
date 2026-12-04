/**
 * The Atlas parts of the Desk, slice, Assurance and Not found pages: slice ids from the route, the
 * networks with a desk, the stage counts of the slices sheet, how each slice state reads as a dot and a
 * word, the stations of a fund exit, the corridor's geometry, the provenance line that breaks only
 * between its parts, the sheet numbers of a page that reorders its sheets on phones, and the cap figure.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { SaleMode, SliceState } from '@tne/sdk';
import { CapFigure, exitRailProps } from '../src/components/assurance/Fund.js';
import { SheetHeader } from '../src/components/atlas/SheetHeader.js';
import { TimeRail } from '../src/components/atlas/TimeRail.js';
import { NBSP } from '../src/components/atlas/tokens.js';
import { escrowParts } from '../src/components/desk/Actions.js';
import { Choice } from '../src/components/desk/Intake.js';
import { keepLast, spanText, unbroken } from '../src/components/desk/glue.js';
import { TokenHead, Words } from '../src/components/desk/Words.js';
import { corridorGeometry } from '../src/components/desk/Corridor.js';
import { Kv } from '../src/components/desk/Kv.js';
import { ProvenanceLine, provenanceParts } from '../src/components/desk/ProvenanceLine.js';
import { finalText, sliceStatus } from '../src/components/desk/status.js';
import { SNAPSHOT_CHAIN_ID } from '../src/lib/snapshotReplay.js';
import { exitStations, exitStatus, type ExitRules } from '../src/lib/assurance.js';
import { chainsWithDesk, corridorView, deskRoute, parseSliceId, stageCounts } from '../src/lib/desk.js';
import { DeskRoute } from '../src/components/desk/Route.js';
import { NotFoundPage } from '../src/pages/NotFound.js';

const html = (node: ReactNode): string => renderToStaticMarkup(<MemoryRouter initialEntries={['/nowhere/at-all']}>{node}</MemoryRouter>);
const text = (markup: string): string => markup.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

describe('desk page helpers', () => {
  it('reads a slice id from the route: a positive whole number, nothing else', () => {
    assert.equal(parseSliceId('7'), 7n);
    for (const raw of [undefined, '', '0', '-3', '3.5', 'abc', '1e3', ' 7']) assert.equal(parseSliceId(raw), undefined, String(raw));
  });

  it('finds the other networks whose deployment has a Commitment Desk', () => {
    const d = (chainId: number, desk: boolean) => ({ chainId, contracts: desk ? { CommitmentDesk: '0x1' } : {} }) as never;
    assert.deepEqual(chainsWithDesk(31337, [d(31337, true), d(43113, true), d(99999, false)]), [43113]);
    assert.deepEqual(chainsWithDesk(31337, []), []);
  });

  it('counts the slices by where they stand, in lifecycle order', () => {
    const at = (...states: number[]) => states.map((state) => ({ state }));
    assert.equal(
      stageCounts(at(SliceState.Refused, SliceState.Printed, SliceState.Listed, SliceState.Printed, SliceState.ConsentRequested)),
      '1 listed, 1 waiting for consent, 2 printed and 1 refused',
    );
    assert.equal(stageCounts(at(SliceState.Intake, SliceState.Attested)), '2 in review');
    assert.equal(stageCounts([]), null);
  });
});

describe('where the slices stand', () => {
  const at = (...states: number[]) => states.map((state) => ({ state }));

  it('counts the slices at each station of the route, the review states as one, and the exits taken in lifecycle order', () => {
    const r = deskRoute(at(SliceState.Intake, SliceState.Attested, SliceState.Listed, SliceState.Printed, SliceState.Printed, SliceState.Refused, SliceState.Withdrawn));
    assert.deepEqual(
      r.stations.map((s) => [s.label, s.count]),
      [
        ['In review', 2],
        ['Listed', 1],
        ['Matched', 0],
        ['Consent requested', 0],
        ['Consented', 0],
        ['Executed', 0],
        ['Settled', 0],
        ['Printed', 2],
      ],
    );
    assert.deepEqual(r.exits.map((e) => [e.label, e.count]), [['Withdrawn', 1], ['Refused', 1]]);
    assert.deepEqual(deskRoute([]).exits, []);
    assert.ok(deskRoute([]).stations.every((s) => s.count === 0));
  });

  it('counts the intake slices the list leaves out at In review, where they stand', () => {
    const r = deskRoute(at(SliceState.Listed), 2);
    assert.deepEqual(r.stations.map((s) => [s.label, s.count, s.unlisted]).slice(0, 2), [
      ['In review', 2, 2],
      ['Listed', 1, 0],
    ]);
    assert.ok(r.stations.slice(1).every((s) => s.unlisted === 0));
    const t = text(renderToStaticMarkup(<DeskRoute slices={at(SliceState.Listed)} unlisted={1} />));
    assert.match(t, /^1 In review 1 of them not listed 1 Listed/);
    assert.ok(!text(renderToStaticMarkup(<DeskRoute slices={at(SliceState.Listed)} />)).includes('not listed'));
  });

  it('draws the route as an ordered list: each station its count and name, filled where a slice stands, and the exits with their words', () => {
    const out = renderToStaticMarkup(<DeskRoute slices={at(SliceState.Listed, SliceState.Printed, SliceState.Refused)} />);
    assert.match(out, /<ol aria-label="Where the slices stand"/);
    const t = text(out);
    assert.match(t, /^0 In review 1 Listed 0 Matched 0 Consent requested 0 Consented 0 Executed 0 Settled 1 Printed 1 Closed without a sale 1 refused/);
    assert.equal(out.split('border-fg bg-fg').length - 1, 3, 'two stations and the exits hold a slice');
    // never the live colour: a listed slice is not live data
    assert.ok(!/magenta|live/.test(out));
  });
});

describe('slice states as a dot and a word', () => {
  it('says each state in ink, hollow while an assignment is in flight, red for a failure, and never in the live colour', () => {
    assert.deepEqual([sliceStatus(SliceState.Listed).tone, sliceStatus(SliceState.Listed).hollow], ['ink', false]);
    for (const s of [SliceState.Matched, SliceState.ConsentRequested, SliceState.Consented, SliceState.Executed]) assert.deepEqual([sliceStatus(s).tone, sliceStatus(s).hollow], ['ink', true], String(s));
    for (const s of [SliceState.Rejected, SliceState.Refused, SliceState.FailedExecution]) assert.equal(sliceStatus(s).tone, 'down', String(s));
    for (let s = 1; s <= 17; s++) {
      const v = sliceStatus(s);
      assert.notEqual(v.tone, 'live', String(s));
      assert.ok(v.label.length > 0 && v.title.length > 0, String(s));
    }
    assert.equal(sliceStatus(SliceState.ConsentRequested).label, 'Consent requested');
    assert.match(sliceStatus(SliceState.ConsentRequested).title, /consent authority/);
    assert.equal(sliceStatus(99).label, 'State 99');
  });

  it('reads each meaning as a clause of its own: no colon to stack behind "Refused 6 Dec 03:02 UTC."', () => {
    for (let s = 1; s <= 17; s++) assert.ok(!sliceStatus(s).title.includes(':'), `${s}: ${sliceStatus(s).title}`);
    assert.equal(sliceStatus(SliceState.Refused).title, 'the consent authority refused; the buyer was refunded in full');
  });

  it('closes a slice in a final state with what happened, then that nothing is left to do', () => {
    for (const s of [SliceState.Printed, SliceState.Rejected, SliceState.Withdrawn, SliceState.Expired, SliceState.Refused, SliceState.Refunded]) {
      assert.match(finalText(s), /[Nn]othing is left to do\.$/, String(s));
    }
    assert.equal(finalText(SliceState.Refused), 'The consent authority refused and the buyer was refunded in full. Nothing is left to do.');
    assert.equal(finalText(99), 'Nothing is left to do in this state.');
  });
});

describe('glued text', () => {
  it('keeps the last two words of a sentence together, and a short phrase whole', () => {
    assert.equal(keepLast('its history stays on chain.'), `its history stays on${NBSP}chain.`);
    assert.equal(keepLast('Times from the desk\'s records, in UTC'), `Times from the desk's records, in${NBSP}UTC`);
    assert.equal(keepLast('alone'), 'alone');
    assert.equal(unbroken('90 days'), `90${NBSP}days`);
    assert.equal(unbroken('4 Feb 2027 03:02 UTC'), `4${NBSP}Feb${NBSP}2027${NBSP}03:02${NBSP}UTC`);
  });

  it("heads a column with its token in the token's casing, the separator glued to the label", () => {
    assert.equal(renderToStaticMarkup(<TokenHead label="Face" symbol="tUSDC" />), `Face${NBSP}· <span class="normal-case">tUSDC</span>`);
  });

  it('breaks a name only between its words, never at the hyphen inside one', () => {
    const out = renderToStaticMarkup(<Words text="Ostrava GPU Co-op" />);
    assert.equal(out, '<span class="whitespace-nowrap">Ostrava</span> <span class="whitespace-nowrap">GPU</span> <span class="whitespace-nowrap">Co-op</span>');
    assert.equal(text(out), 'Ostrava GPU Co-op');
    assert.equal(renderToStaticMarkup(<Words text="Kestrel" />), '<span class="whitespace-nowrap">Kestrel</span>');
    // a trailing parenthetical stays with the word before it: "desk (simulated)" never leaves "(simulated)" alone
    const simulated = renderToStaticMarkup(<Words text="Provider consent desk (simulated)" />);
    assert.ok(simulated.endsWith(`<span class="whitespace-nowrap">desk${NBSP}(simulated)</span>`), simulated);
    assert.equal(text(simulated), 'Provider consent desk (simulated)');
    // in a table cell, a name of three words or more keeps its last two together; a two-word name is left as it is
    assert.equal(renderToStaticMarkup(<Words text="Quarry Lane Logistics" keepLast />), `<span class="whitespace-nowrap">Quarry</span> <span class="whitespace-nowrap">Lane${NBSP}Logistics</span>`);
    assert.equal(renderToStaticMarkup(<Words text="Fjord Health" keepLast />), '<span class="whitespace-nowrap">Fjord</span> <span class="whitespace-nowrap">Health</span>');
  });

  it('says a span of chain time in words, one form for the desk and the fund, the number never apart from its unit', () => {
    assert.deepEqual([86_400n, 7n * 86_400n, 90n * 86_400n, 3_600n, 120n, 1n].map(spanText), ['1 day', '7 days', '90 days', '1 hour', '2 minutes', '1 second'].map(unbroken));
  });

  it('says what a match escrows, and never a buyer fee of $0.00', () => {
    assert.equal(escrowParts({ askPrice: 60_000_000_000n, mode: SaleMode.Posted }, 1_200_000_000n), 'ask $60,000.00 + buyer fee $1,200.00');
    assert.equal(escrowParts({ askPrice: 60_000_000_000n, mode: SaleMode.RFQ }, 0n), 'the ask; no buyer fee in RFQ mode');
    assert.equal(escrowParts({ askPrice: 60_000_000_000n, mode: 9 }, 0n), 'the ask; no buyer fee');
  });

  it('glues each option of a choice: the label to its separator, the last two words of its note, and 44 px on phones and touch screens', () => {
    const out = renderToStaticMarkup(
      <Choice
        legend="Decision"
        name="consent-7"
        value="approve"
        onChange={() => undefined}
        options={[
          { value: 'approve', label: 'Approve', note: 'the assignment may execute' },
          { value: 'refuse', label: 'Refuse', note: 'full refund to the buyer, bond back to the seller' },
        ]}
      />,
    );
    assert.ok(out.includes(`Refuse${NBSP}<span class="text-fg-3">· full refund to the buyer, bond back to the${NBSP}seller</span>`), out);
    assert.equal((out.match(/max-md:min-h-11 pointer-coarse:min-h-11/g) ?? []).length, 2);
    assert.ok(!out.includes('sm:min-h-0'));
  });
});

describe('fund exit stations', () => {
  const RULES: ExitRules = { cooldown: 86_400n, window: 172_800n };
  const T = 1_900_000_000n;
  const lp = (exit: { opensAt: bigint; closesAt: bigint; shares: bigint | null } | null) => ({ shares: 5n, exit });

  it('shows what a request now would give when none is pending', () => {
    const s = exitStations(RULES, exitStatus({ exitRules: RULES }, lp(null), T), T);
    assert.deepEqual(
      s?.map((x) => [x.key, x.label, x.at, x.caution]),
      [
        ['requested', 'Request now', T, false],
        ['opens', 'Window opens', T + 86_400n, false],
        ['closes', 'Window closes', T + 86_400n + 172_800n, false],
      ],
    );
  });

  it('places a pending exit at its window, the request a cooldown before it, and turns the close to caution in its last stretch', () => {
    const exit = { opensAt: T + 3_600n, closesAt: T + 3_600n + 172_800n, shares: 5n };
    const cooling = exitStations(RULES, exitStatus({ exitRules: RULES }, lp(exit), T), T)!;
    assert.deepEqual(cooling.map((x) => x.at), [T + 3_600n - 86_400n, exit.opensAt, exit.closesAt]);
    assert.ok(cooling.every((x) => !x.caution));
    const lateNow = exit.closesAt - 3_000n;
    const late = exitStations(RULES, exitStatus({ exitRules: RULES }, lp(exit), lateNow), lateNow)!;
    assert.equal(late[2]?.caution, true, 'the last quarter of an open window');
    const early = exit.opensAt + 60n;
    assert.equal(exitStations(RULES, exitStatus({ exitRules: RULES }, lp(exit), early), early)![2]?.caution, false);
    // a shorter cooldown set after the request never puts the request in the future
    const shorter = exitStations({ cooldown: 60n, window: 172_800n }, exitStatus({ exitRules: RULES }, lp(exit), T), T)!;
    assert.ok(shorter[0]!.at <= T);
  });

  it('has no stations on a fund without two-step exits', () => {
    assert.equal(exitStations(null, exitStatus({ exitRules: null }, lp(null), T), T), null);
  });

  it('draws the rail at the recorded time in ink on the Demo snapshot, and the now in the live colour only on a live chain', () => {
    const status = exitStatus({ exitRules: RULES }, lp(null), T);
    const recorded = exitRailProps({ exitRules: RULES }, status, T, SNAPSHOT_CHAIN_ID)!;
    assert.equal(recorded.recorded, true);
    assert.match(recorded.nowText ?? '', /^Recorded · /);
    const still = renderToStaticMarkup(<TimeRail variant="vertical" {...recorded} />);
    assert.doesNotMatch(still, /live/, 'no live mark, live text or live wash anywhere on the snapshot rail');
    const live = exitRailProps({ exitRules: RULES }, status, T, 31337)!;
    assert.equal(live.recorded, false);
    assert.match(live.nowText ?? '', /^Now · /);
    assert.match(renderToStaticMarkup(<TimeRail variant="vertical" {...live} />), /live/);
    assert.equal(exitRailProps({ exitRules: null }, exitStatus({ exitRules: null }, lp(null), T), T, 31337), null);
  });
});

describe('price corridor geometry', () => {
  const S = { faceValue: 100_000_000_000n, providerBilling: 0n, bestAlternative: 45_000_000_000n };

  it('puts each mark at its share of the face value and the ask plate under the pointer, inside the drawing', () => {
    const g = corridorGeometry(corridorView(S, SaleMode.Desk, 60_000_000_000n, 0n), 601, () => 100);
    assert.deepEqual([g.floorX, g.ceilingX, g.askX, g.minX], [300.5, 600.5, 360.5, null]);
    assert.deepEqual(g.plate, { x: 306.5, width: 108, text: 'Ask $60,000.00' });
    // an ask at the far end: the plate stays inside the drawing
    const edge = corridorGeometry(corridorView(S, SaleMode.Desk, 100_000_000_000n, 0n), 601, () => 100);
    assert.equal(edge.plate!.x + edge.plate!.width, 601);
    assert.equal(corridorGeometry(corridorView(S, SaleMode.Desk, 40_000_000_000n, 650_000n), 601, () => 100).plate?.text, 'Ask $40,000.00 · outside');
    assert.equal(corridorGeometry(corridorView(S, SaleMode.Desk, null, 0n), 601).plate, null);
  });
});

describe('provenance line', () => {
  it('writes the parts of provenanceText, each kept whole, a separator glued to the part before it', () => {
    const p = { chainId: 31337, block: 1_002n, at: 1_800_000_000n, n: [7, 'transitions'] as const, extra: ['ask posted until printed'] };
    assert.deepEqual(provenanceParts(p).slice(0, 2), ['chain 31337', 'block 1,002']);
    assert.equal(provenanceParts(p)[3], 'n = 7 transitions');
    const out = renderToStaticMarkup(<ProvenanceLine {...p} />);
    assert.ok(out.includes(`<span class="whitespace-nowrap">n = 7 transitions${NBSP}·</span>`));
    assert.ok(out.includes('<span class="whitespace-nowrap">ask posted until printed</span>'));
  });
});

describe('sheet numbers of a page that reorders its sheets on phones', () => {
  it('reads each layout in order: one number below 768 px, the other from it; one number when they agree', () => {
    const both = renderToStaticMarkup(<SheetHeader sheet={3} phoneSheet={1} label="Next step" title="Actions" id="a" />);
    assert.match(both, /Sheet <span class="md:hidden">1<\/span><span class="max-md:hidden">3<\/span>/);
    const one = renderToStaticMarkup(<SheetHeader sheet={2} label="Market" title="T" id="t" />);
    assert.ok(one.includes(`Sheet 2${NBSP}· Market`));
    assert.ok(renderToStaticMarkup(<SheetHeader sheet={2} phoneSheet={2} label="Market" title="T" id="t" />).includes(`Sheet 2${NBSP}· Market`));
  });
});

describe('cap figure and ruled lists', () => {
  it('says which rule sets the cap: the share of the assets, or the absolute cap drawn as a tick', () => {
    const share = text(html(<CapFigure view={{ totalAssets: 100_000_000_000n, capAbsolute: 250_000_000_000n, capBps: 1_500 }} symbol="tUSDC" />));
    assert.match(share, /15\.00% of the assets is \$15,000\.00 ; the absolute cap, \$250,000\.00 , is larger, so the 15\.00% share sets the cap\./);
    const absolute = html(<CapFigure view={{ totalAssets: 100_000_000_000n, capAbsolute: 5_000_000_000n, capBps: 1_500 }} symbol="tUSDC" />);
    assert.match(text(absolute), /the absolute cap, \$5,000\.00 , is smaller, so it sets the cap \(the tick\)\./);
    assert.match(absolute, /left:5%/);
    // an empty fund draws an empty bar, never NaN
    assert.ok(!html(<CapFigure view={{ totalAssets: 0n, capAbsolute: 1n, capBps: 1_500 }} symbol="tUSDC" />).includes('NaN'));
  });

  it('skips the rows a record does not have', () => {
    const out = html(<Kv items={[{ label: 'Shares', value: '5' }, null, false, { label: 'Wallet', value: '$1.00' }]} />);
    assert.equal(out.split('<dt').length - 1, 2);
  });
});

describe('not found', () => {
  it('names the address asked for and the two places to go, on an empty stretch of the map', () => {
    const out = html(<NotFoundPage />);
    const t = text(out);
    assert.match(t, /^Off the map No page at this address Nothing lives at \/nowhere\/at-all ?; the two pages below are good places to pick up the route\./);
    assert.match(t, /Where to go Overview .+ Markets /);
    assert.match(out, /href="\/"/);
    assert.match(out, /href="\/markets"/);
    assert.match(t, /the ring marks this address: open water/);
  });
});
