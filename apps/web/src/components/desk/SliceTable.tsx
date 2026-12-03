/**
 * Slice list (docs/DESIGN.md §9.6): id, instrument and terms, hub, face value, ask, sale mode, state
 * and the last change. The ask is a posted price until the slice settles, then the transacted one.
 */
import { Link } from 'react-router-dom';
import { SALE_MODE_LABELS, SliceState, isTerminalSliceState, regionCode } from '@tne/sdk';
import { sliceStateChip } from '../../lib/chips.js';
import { termsSummary, type DeskSnapshot, type SliceRecord } from '../../lib/desk.js';
import { moneyText, provenanceText, timeCell } from '../../lib/format.js';
import { nameOf } from '../../lib/market.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { DataTable, type Column } from '../DataTable.js';
import { Empty } from '../States.js';
import { StatusChip } from '../StatusChip.js';
import { Account, Missing } from '../Value.js';

const short = (h: string): string => `${h.slice(0, 10)}…`;

/** The ask cell's tone: transacted once settled or printed, posted while listed, none before listing. */
export function askTone(slice: Pick<SliceRecord, 'state' | 'askPrice'>): 'transacted' | 'posted' | null {
  if (slice.askPrice === 0n) return null;
  return slice.state === SliceState.Settled || slice.state === SliceState.Printed ? 'transacted' : 'posted';
}

/** Open = not in a terminal state (a failed execution is still open until it is refunded). */
export const isOpenSlice = (state: number): boolean => !isTerminalSliceState(state);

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
  const columns: Column<SliceRecord>[] = [
    { key: 'id', header: 'Slice', mono: true, nowrap: true, primary: true, render: (s) => <Link to={`/desk/${s.id}`}>#{String(s.id)}</Link> },
    {
      key: 'instrument',
      header: 'Instrument',
      block: true,
      render: (s) => (
        <span className="desk-instrument">
          <span className="mono" title={s.instrument}>
            {s.instrumentName ?? short(s.instrument)}
          </span>
          {termsSummary(s.terms) ? <span className="faint">{termsSummary(s.terms)}</span> : null}
        </span>
      ),
    },
    { key: 'hub', header: 'Hub', mono: true, render: (s) => regionCode(s.region) },
    { key: 'face', header: `Face · ${symbol}`, label: 'Face', align: 'right', render: (s) => (s.faceValue > 0n ? moneyText(s.faceValue) : <Missing why="set at attestation" />) },
    {
      key: 'ask',
      header: `Ask · ${symbol}`,
      label: 'Ask',
      align: 'right',
      render: (s) => {
        const tone = askTone(s);
        return tone === null ? <Missing why="set when the seller lists" /> : <span className={`num tone-${tone}`}>{moneyText(s.askPrice)}</span>;
      },
    },
    { key: 'mode', header: 'Mode', render: (s) => (s.askPrice > 0n ? SALE_MODE_LABELS[s.mode as keyof typeof SALE_MODE_LABELS] ?? `mode ${s.mode}` : <Missing why="chosen when the seller lists" />) },
    { key: 'state', header: 'State', render: (s) => <StatusChip chip={sliceStateChip(s.state)} /> },
    {
      key: 'seller',
      header: 'Seller',
      hidePhone: true,
      render: (s) => <Account address={s.seller} name={nameOf(names, protocol.chainId, s.seller)} you={s.seller.toLowerCase() === me} />,
    },
    { key: 'updated', header: 'Updated (UTC)', label: 'Updated', align: 'right', hidePhone: true, render: (s) => timeCell(s.updatedAt) },
  ];
  return (
    <DataTable
      label="Slices"
      columns={columns}
      rows={rows}
      rowKey={(s) => String(s.id)}
      empty={
        <Empty label="No slices">
          {snapshot.slices.length > 0 ? 'No open slice: show all to see settled and closed ones.' : 'No commitment has been offered on the desk yet.'}
        </Empty>
      }
      caption={provenanceText({
        chainId: protocol.chainId,
        block: snapshot.head.number,
        at: snapshot.now,
        n: [rows.length, `of ${snapshot.slices.length} slices`],
        extra: [...(snapshot.read < snapshot.total ? [`the newest ${snapshot.read} of ${snapshot.total} read`] : []), 'ask posted until printed'],
      })}
    />
  );
}
