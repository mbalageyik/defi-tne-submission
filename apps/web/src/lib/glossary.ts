/**
 * The market's own words, each with a one-line meaning (SPEC §3). Pages show the few they use, under
 * their title, so a first-time reader is never left with an unexplained "dTok" or "imbalance".
 */
export const GLOSSARY = {
  dgt: { term: 'DGT', text: 'a capacity contract for graded AI throughput: one grade, hub, data class and delivery window' },
  dtok: { term: 'dTok', text: 'normalized tokens: input, cached and output tokens weighted onto one scale, so models price alike' },
  lot: { term: 'Lot', text: '10,000 dTok per minute, sustained over the whole delivery window (an hour lot is 600,000 dTok)' },
  price: { term: '$/M dTok', text: 'price in dollars per million dTok' },
  primary: { term: 'Primary · resale', text: 'new capacity a provider sells before delivery starts · units a holder resells until it ends' },
  imbalance: { term: 'Imbalance', text: "what a seller that delivers short pays holders on top of the refund: the spot price's excess over the trade price, plus an adder" },
  grade: { term: 'Grade · hub · data class', text: 'G1 Frontier to G4 Utility · where it is served (US East, EU West) · D0 Open to D3 certified zero retention' },
  collateral: { term: 'Collateral', text: 'what a seller posts: the largest of a minimum, 20% (local) or 10% (data center) of open sales, and its default exposure' },
  exposure: { term: 'Default exposure', text: 'what a total default would owe buyers at the reference price; each primary fill adds to it until its position settles' },
  reference: { term: 'Reference price', text: "a key's official index value (or a governance value until it has one): primary prices must be at least 70% of it" },
  unit: { term: 'Unit', text: 'one lot held: the right to draw 10,000 dTok per minute through the gateway during the window' },
  pool: { term: 'Buyer pool', text: 'refunds, imbalance payments and cover of a series, shared by its holders unit by unit' },
  print: { term: 'Print', text: 'a primary trade recorded in the index (resales and related-entity trades are not)' },
  vwap: { term: 'VWAP', text: "volume-weighted average price of a period's prints" },
  sample: { term: 'n · pairs', text: 'trades in the period · distinct unrelated buyer–seller pairs' },
  carried: { term: 'Carried', text: 'an insufficient period republishes the last official value' },
  levy: { term: 'Levy', text: '0.40% of the notional of each trade, taken out of its fees and paid into the fund' },
  cover: { term: 'Cover', text: "what the fund pays buyers when a short seller's collateral does not cover the imbalance" },
  exit: { term: 'Exit window', text: 'fund shares leave in two steps: request an exit, then withdraw inside a window that opens after a cooldown' },
  slice: { term: 'Slice', text: "part of a company's AI commitment, such as reserved throughput units, assigned to a new buyer" },
  ptu: { term: 'PTU', text: 'provisioned throughput units: reserved model capacity under an enterprise agreement' },
  corridor: { term: 'Corridor', text: 'the price range an ask must fall in, from the attested values of the slice' },
  consent: { term: 'Consent authority', text: "the provider's desk that approves an assignment; on the local devnet a demo key stands in (simulated)" },
} as const;

export type GlossaryKey = keyof typeof GLOSSARY;
