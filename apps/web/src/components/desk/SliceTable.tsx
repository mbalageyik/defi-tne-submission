/**
 * The slice list of the Desk (docs/DESIGN.md §4.8): id, instrument with its terms and hub, state as a
 * StatusDot with its word and since when, face value, ask with its sale mode, and seller. Prices are ink
 * (§2.2.7): the ask is posted until the slice settles, which the state and the caption say. On phones each
 * row is a block (DataTable's stacked layout), one DOM for every width.
 */
import { Link } from 'react-router-dom';
import { REGION_INFO, SALE_MODE_LABELS, SliceState, isTerminalSliceState, regionCode, shortAddress } from '@tne/sdk';
import { shortDemoName } from '../../lib/demoAccounts.js';
import { termsSummary, type DeskSnapshot, type SliceRecord } from '../../lib/desk.js';
import { moneyText, timeCell } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { cx } from '../atlas/classes.js';
import { KeyText } from '../atlas/KeyDecoder.js';
import { StatusDot } from '../atlas/StatusDot.js';
import { NBSP } from '../atlas/tokens.js';
import { CopyButton } from '../CopyButton.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { Missing } from '../Value.js';
import { ProvenanceLine } from './ProvenanceLine.js';
import { keepLast } from './glue.js';
import { sliceStatus } from './status.js';
import { TokenHead, Words } from './Words.js';

/** An in-app link in ink with a hairline underline (links are never magenta). */
export const INK_LINK = 'text-fg underline decoration-rule-2 underline-offset-4 transition-colors duration-150 ease-atlas hover:decoration-fg';

/** A terms line whose breaks fall only between its parts: each " · " glued to the part before it, each number to its unit. */
const glueTerms = (text: string): string => text.replace(/ · /g, `${NBSP}· `).replace(/(\d) /g, `$1${NBSP}`);

/** A link that is the only way into a row's page: at least 44 x 44 px below 768 px and on touch screens (DESIGN §6.9). */
export const TAP_LINK =
  'max-md:inline-flex max-md:min-h-11 max-md:min-w-11 max-md:items-center pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center';

/** The ask cell's tone: transacted once settled or printed, posted while listed, none before listing. */
export function askTone(slice: Pick<SliceRecord, 'state' | 'askPrice'>): 'transacted' | 'posted' | null {
  if (slice.askPrice === 0n) return null;
  return slice.state === SliceState.Settled || slice.state === SliceState.Printed ? 'transacted' : 'posted';
}

/** Open = not in a terminal state (a failed execution is still open until it is refunded). */
export const isOpenSlice = (state: number): boolean => !isTerminalSliceState(state);

/** A slice's state as a dot and its word, with what it means as the tooltip. */
export function SliceStateDot({ state, size }: { readonly state: number; readonly size?: 'sm' | 'md' }) {
  const s = sliceStatus(state);
  return <StatusDot tone={s.tone} hollow={s.hollow} label={s.label} title={s.title} size={size} />;
}

/**
 * An account by name: the short form of a demo account's name ("Corporate holder"), the full name and
 * the address as the tooltip; the short address when the name is unknown.
 */
export function Who({
  address,
  names,
  chainId,
  you = false,
  keepLast = false,
}: {
  readonly address: string;
  readonly names: ReadonlyMap<string, string>;
  readonly chainId: number;
  readonly you?: boolean;
  /** Keep the last two words of a name of three or more together (a table cell with room for them). */
  readonly keepLast?: boolean;
}) {
  const full = nameOf(names, chainId, address);
  return (
    <span title={full ? `${full} · ${address}` : address}>
      {full ? <Words text={shortDemoName(full)} keepLast={keepLast} /> : <span className="type-key">{shortAddress(address)}</span>}
      {you ? <span className="text-fg-3"> · you</span> : null}
    </span>
  );
}

export function SliceTable({
  protocol,
  snapshot,
  rows,
  names,
  symbol,
}: {
  readonly protocol: DeployedProtocol;
  readonly snapshot: DeskSnapshot;
  readonly rows: readonly SliceRecord[];
  readonly names: ReadonlyMap<string, string>;
  readonly symbol: string;
}) {
  const me = snapshot.account?.address.toLowerCase();
  // Six columns, so the table reads at 768 px without scrolling: the hub joins the instrument's terms, the
  // last change the state ("since ..."), the sale mode the ask. Phone blocks (DESIGN §4.8): the id, the
  // instrument with its terms and hub, the state, then face and ask; the instrument and the state read
  // without a caption there (`label: ''`), the seller stays in the table from 640 px.
  const columns: Column<SliceRecord>[] = [
    {
      key: 'id',
      header: 'Slice',
      mono: true,
      nowrap: true,
      primary: true,
      render: (s) => (
        <Link className={cx(INK_LINK, TAP_LINK)} to={`/desk/${s.id}`}>
          #{String(s.id)}
        </Link>
      ),
    },
    {
      key: 'instrument',
      header: 'Instrument',
      label: '',
      block: true,
      render: (s) => {
        const terms = termsSummary(s.terms);
        const hub = REGION_INFO[s.region as keyof typeof REGION_INFO]?.name ?? regionCode(s.region);
        return (
          <span className="flex min-w-0 flex-col">
            {s.instrumentName ? (
              <span title={s.instrument} className="min-w-0">
                <KeyText text={s.instrumentName} />
              </span>
            ) : (
              // an instrument the app has no name for: its id cut in the middle, the whole id as the title, a copy button in the row
              <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="type-key" title={s.instrument}>{`${s.instrument.slice(0, 6)}…${s.instrument.slice(-4)}`}</span>
                <CopyButton text={s.instrument} what={`instrument id of slice #${s.id}`} />
              </span>
            )}
            <span className="text-caption text-fg-3">{glueTerms(terms ? `${terms} · ${hub}` : hub)}</span>
          </span>
        );
      },
    },
    {
      key: 'state',
      header: 'State',
      label: '',
      block: true,
      render: (s) => (
        <span className="flex min-w-0 flex-col">
          <span className="whitespace-nowrap">
            <SliceStateDot state={s.state} />
          </span>
          <span className="whitespace-nowrap text-caption text-fg-3">since {timeCell(s.updatedAt)}</span>
        </span>
      ),
    },
    {
      key: 'face',
      header: <TokenHead label="Face" symbol={symbol} />,
      label: 'Face',
      align: 'right',
      render: (s) => (s.faceValue > 0n ? moneyText(s.faceValue) : <Missing why="set at attestation" />),
    },
    {
      key: 'ask',
      header: <TokenHead label="Ask" symbol={symbol} />,
      label: 'Ask',
      align: 'right',
      render: (s) =>
        askTone(s) === null ? (
          <Missing why="set when the seller lists" />
        ) : (
          <span className="inline-flex flex-col items-end">
            <span>{moneyText(s.askPrice)}</span>
            <span className="text-caption text-fg-3">{SALE_MODE_LABELS[s.mode as keyof typeof SALE_MODE_LABELS] ?? `mode ${s.mode}`} mode</span>
          </span>
        ),
    },
    {
      key: 'seller',
      header: 'Seller',
      hidePhone: true,
      // a name that wraps breaks into even lines ("Solenne / Retail Group"), and a longer one keeps its last two
      // words together ("Quarry / Lane Logistics") rather than leave one alone
      render: (s) => (
        <span className="block text-balance">
          <Who address={s.seller} names={names} chainId={protocol.chainId} you={s.seller.toLowerCase() === me} keepLast />
        </span>
      ),
    },
  ];
  return (
    <DataTable
      label="Slices"
      mobile="stack2"
      columns={columns}
      rows={rows}
      rowKey={(s) => String(s.id)}
      empty={
        snapshot.slices.length > 0 ? (
          <Empty label="No open slice">{keepLast('No open slice: show all to see settled and closed ones.')}</Empty>
        ) : snapshot.hiddenIntake > 0 ? (
          <Empty label="No slices listed">{keepLast('Every slice on the desk is still in intake; a slice is listed once an attestor has reviewed its documents.')}</Empty>
        ) : (
          <Empty label="No slices">
            {keepLast(
              'No commitment has been offered on the desk yet. A company with reserved capacity it no longer needs opens a slice under Open a slice; an attestor reviews it before it lists.',
            )}
          </Empty>
        )
      }
      caption={
        <ProvenanceLine
          chainId={protocol.chainId}
          block={snapshot.head.number}
          at={snapshot.now}
          n={[rows.length, `of ${snapshot.slices.length} slices`]}
          extra={[...(snapshot.read < snapshot.total ? [`the newest ${snapshot.read} of ${snapshot.total} read`] : []), 'ask posted until printed', 'times in UTC']}
        />
      }
    />
  );
}
