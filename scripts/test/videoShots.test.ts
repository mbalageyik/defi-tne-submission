import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { overlayScript } from '../lib/videoOverlay.js';
import { STANDING_NOTE, captions, shortName, type CaptionFacts } from '../lib/videoShots.js';

/** Words the project's copy never uses (README, docs, captions). */
const BANNED = /\b(returns?|roi|investments?|invest|yields?|apy|guaranteed savings|democrati[sz]e\w*|seamless\w*|revolutionary|unlock\w*|we operate)\b/i;

const FACTS: CaptionFacts = {
  provider: 'Lisbon Homelab (RTX 4090)',
  buyer: 'Indie developer',
  seller: 'Ostrava GPU Co-op (2× Mac Studio)',
  lots: 2,
  collateralBps: 2_000,
  collateralMin: 25_000_000n,
  delivered: [10_000, 8_200, 4_000],
  covered: undefined,
  holder: { name: 'Meridian Bank AI team', units: 20n, payout: 86_140_000n },
  fuji: false,
};

const texts = (c: ReturnType<typeof captions>): string[] => [
  ...c.overview,
  ...c.provide,
  ...c.buy,
  ...c.use,
  ...c.settle,
  c.settleCurtain,
  ...c.desk,
  ...c.index,
  ...c.network,
  c.end.title,
  ...c.end.lines,
];

describe('captions', () => {
  const COVERED = { deliveredBps: 0, slashed: 40_000_000n, cover: 32_000_000n, hourly: true, same: false };
  const variants: CaptionFacts[] = [
    FACTS,
    { ...FACTS, covered: COVERED },
    { ...FACTS, covered: { ...COVERED, same: true, deliveredBps: 4_000 } },
    { ...FACTS, delivered: undefined, holder: undefined, fuji: true },
  ];

  it('follow the copy rules and stay short enough for two lines of the lower third', () => {
    for (const f of variants) {
      for (const t of [...texts(captions(f)), STANDING_NOTE]) {
        assert.doesNotMatch(t, BANNED, t);
        assert.ok(t.length <= 105, `${t.length} characters: ${t}`);
        assert.equal(t, t.trim());
      }
    }
  });

  it('label the demo: local devnet, demo data and test tokens on every caption line, the simulated consent and mock node named', () => {
    assert.match(STANDING_NOTE, /local devnet/i);
    assert.match(STANDING_NOTE, /demo data/i);
    assert.match(STANDING_NOTE, /test tokens/i);
    const all = texts(captions(FACTS)).join('\n');
    assert.match(all, /simulated/);
    assert.match(all, /mock backend/);
    assert.match(all, /we are building/i);
  });

  it('take every figure from the chain facts', () => {
    const c = captions(FACTS);
    assert.match(c.provide[2]!, /20% of open sales, at least \$25\.00/);
    assert.match(c.buy[3]!, /^Buy 2 lots from Ostrava GPU Co-op's ask$/);
    assert.equal(c.settle[1], 'A seeded series delivered 100%, 82% and 40%: short sellers pay buyers back plus an imbalance');
    assert.equal(c.settle[2], 'Collateral paid every imbalance here; the Assurance Fund paid $0');
    assert.equal(c.settle[3], 'Meridian Bank AI team (demo buyer) redeems 20 lots for $86.14 from the buyer pool');
    const cover = { deliveredBps: 0, slashed: 40_000_000n, cover: 32_000_000n, hourly: true, same: false };
    assert.equal(captions({ ...FACTS, covered: cover }).settle[2], 'Another seeded hour delivered 0%: $40.00 from collateral, then $32.00 from the Assurance Fund');
    assert.match(captions({ ...FACTS, covered: { ...cover, same: true, deliveredBps: 4_000 } }).settle[2]!, /^Its short seller delivered 40%/);
    assert.match(captions({ ...FACTS, fuji: true }).network[0]!, /Fuji/);
    assert.match(captions({ ...FACTS, delivered: [10_000, 8_250] }).settle[1]!, /delivered 100% and 82\.5%:/);
  });

  it('shortens demo names to what a caption needs', () => {
    assert.equal(shortName('Lisbon Homelab (RTX 4090)'), 'Lisbon Homelab');
    assert.equal(shortName('Indie developer'), 'Indie developer');
  });
});

describe('overlayScript', () => {
  it('is plain JavaScript that parses, with its options inlined', () => {
    const script = overlayScript({ zoom: 4 / 3, note: STANDING_NOTE });
    assert.doesNotThrow(() => new Function(script));
    assert.ok(script.includes(JSON.stringify(STANDING_NOTE)));
    assert.ok(script.includes('__tneVideo'));
    assert.doesNotMatch(script, /\$\{/, 'no template placeholder left in the page script');
  });
});
