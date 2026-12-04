/**
 * Desk (docs/DESIGN.md §4.8): slices of corporate AI commitments offered for assignment. The list
 * page: the slices (all or open), the payments held for the connected account, and the intake with the
 * desk's rules and KYB. The slice page: its terms, figures, the lifecycle as a route line, the price
 * corridor beside the consent record (the local devnet's authority labelled simulated), and the actions
 * open to each role; on phones the actions come right after the figures.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { REGION_INFO, SALE_MODE_LABELS, SliceState, isTerminalSliceState } from '@tne/sdk';
import { HeldPayments, SliceActions, sliceActionsFor } from '../components/desk/Actions.js';
import { CautionBanner } from '../components/desk/Banner.js';
import { CorridorBar } from '../components/desk/Corridor.js';
import { keepLast, unbroken } from '../components/desk/glue.js';
import { DeskParams, IntakePanel, KybPanel } from '../components/desk/Intake.js';
import { Kv } from '../components/desk/Kv.js';
import { ProvenanceLine } from '../components/desk/ProvenanceLine.js';
import { DeskRoute } from '../components/desk/Route.js';
import { Words } from '../components/desk/Words.js';
import { askTone, INK_LINK, isOpenSlice, SliceStateDot, SliceTable, TAP_LINK, Who } from '../components/desk/SliceTable.js';
import { finalText, sliceStatus } from '../components/desk/status.js';
import { SliceTimelineView } from '../components/desk/Timeline.js';
import { buttonClass, cx, LABEL, SEGMENT, SEGMENT_ITEM } from '../components/atlas/classes.js';
import { LinkArrow } from '../components/atlas/icons.js';
import { KeyText } from '../components/atlas/KeyDecoder.js';
import { SheetHeader } from '../components/atlas/SheetHeader.js';
import { StatStrip } from '../components/atlas/StatStrip.js';
import { StatusDot } from '../components/atlas/StatusDot.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { CopyButton } from '../components/CopyButton.js';
import { useSelectNetwork } from '../components/NetworkSelector.js';
import { Page, PageHeader, SHEET_GAP } from '../components/Page.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Stat } from '../components/Stat.js';
import { Empty, ErrorState } from '../components/States.js';
import { Missing } from '../components/Value.js';
import { networkInfo } from '../lib/chains.js';
import { isSimulatedAuthority } from '../lib/consent.js';
import { useDeployed } from '../lib/deployedContext.js';
import {
  authorityChanged,
  chainsWithDesk,
  corridorView,
  floorText,
  parseSliceId,
  SLICE_PAGE,
  sliceCash,
  sliceTimeline,
  SliceNotFoundError,
  stageCounts,
  type SliceDetail,
  type SliceRecord,
} from '../lib/desk.js';
import { moneyText, noun, sliceValueText, timeCell, timeText } from '../lib/format.js';
import { useDesk, useSliceDetail } from '../lib/pageQueries.js';
import { useNames, useTokenSymbol } from '../lib/queries.js';
import { appDeployments, isSnapshotChain } from '../lib/snapshot.js';

export function DeskPage() {
  return (
    <Page>
      <PageHeader
        kicker="Desk"
        title="Commitment slices"
        lede="Unused AI commitments, such as reserved throughput units, offered to a new buyer. The buyer's cash waits in escrow until the provider's consent authority approves the assignment; fees are charged only on success."
        glossary={['slice', 'ptu', 'corridor', 'consent']}
      />
      <ProtocolGate inline>
        <DeskView />
      </ProtocolGate>
    </Page>
  );
}

/** Seed accounts offered on the local devnet: the commitment holder, a buyer and the simulated consent authority. */
export const DESK_DEMO_ACCOUNTS = [17, 15, 2] as const;

/** The deployment on this chain has no CommitmentDesk: say so, and offer the networks of this build that have one. */
function NoDesk({ chainId }: { readonly chainId: number }) {
  const select = useSelectNetwork();
  const others = chainsWithDesk(chainId, appDeployments());
  return (
    <Empty label="No Commitment Desk here">
      <span className="block">
        The deployment on chain {chainId} has no CommitmentDesk contract.{' '}
        {others.length > 0 ? 'These networks of this build have one:' : 'No network of this build has one yet.'}
      </span>
      <span className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        {others.map((id) => (
          <button key={id} type="button" className={buttonClass('secondary', 'sm')} onClick={() => select(id)}>
            Switch to {networkInfo(id).name}
          </button>
        ))}
        <Link to="/network" className={cx(INK_LINK, 'whitespace-nowrap')}>
          <LinkArrow>Network and contracts</LinkArrow>
        </Link>
      </span>
    </Empty>
  );
}

function Reading({ chainId }: { readonly chainId: number }) {
  return <p className="text-caption text-fg-3">Reading chain {chainId}…</p>;
}

/** A state's meaning as a sentence of its own: "the consent authority refused; …" becomes "The consent authority refused; …". */
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function DeskView() {
  const protocol = useDeployed();
  const { address } = useAccount();
  const names = useNames(protocol);
  const symbol = useTokenSymbol(protocol);
  const [limit, setLimit] = useState(SLICE_PAGE);
  const query = useDesk(protocol, address, limit);
  const [openOnly, setOpenOnly] = useState(false);
  const rows = useMemo(() => (query.data ? query.data.slices.filter((s) => !openOnly || isOpenSlice(s.state)) : []), [query.data, openOnly]);
  if (!protocol.addresses.desk) return <NoDesk chainId={protocol.chainId} />;
  if (query.isError) return <ErrorState label="Could not read the desk" error={query.error} onRetry={() => void query.refetch()} />;
  const d = query.data;
  // the dek and the route count every slice on the desk: the intake slices the list leaves out stand in review
  const counts = d ? stageCounts([...d.slices, ...Array.from({ length: d.hiddenIntake }, () => ({ state: SliceState.Intake }))]) : null;
  return (
    <>
      {d?.paused ? (
        <CautionBanner label="Paused">Listing and matching are paused by governance; slices in flight can still be refunded and settled.</CautionBanner>
      ) : null}
      {d?.account && d.account.claimable > 0n ? (
        <section aria-labelledby="held-head" className="min-w-0">
          <h2 id="held-head" className="sr-only">
            Held for you
          </h2>
          <HeldPayments protocol={protocol} amount={d.account.claimable} symbol={symbol} />
        </section>
      ) : null}
      <section aria-labelledby="slices-head" className="min-w-0">
        <SheetHeader
          sheet={1}
          label="Listings"
          title="Slices"
          id="slices-head"
          dek={d ? (counts ? `On the desk: ${counts}.` : 'No slice is on the desk yet.') : 'Every slice offered on the desk, newest first.'}
          aside={d ? <ProvenanceLine chainId={protocol.chainId} block={d.head.number} at={d.now} /> : undefined}
        />
        {d && d.slices.length + d.hiddenIntake > 0 ? <DeskRoute slices={d.slices} unlisted={d.hiddenIntake} className="mt-10" /> : null}
        <div className="mt-8 flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <span className="flex flex-wrap items-center gap-3">
            <span className={LABEL} id="which-slices">
              Which slices
            </span>
            <span className={SEGMENT} role="group" aria-label="Which slices">
              <button type="button" className={SEGMENT_ITEM} aria-pressed={!openOnly} onClick={() => setOpenOnly(false)}>
                All
              </button>
              <button type="button" className={SEGMENT_ITEM} aria-pressed={openOnly} onClick={() => setOpenOnly(true)}>
                Open
              </button>
            </span>
          </span>
          {d ? (
            <span className="text-caption text-fg-3">
              {rows.length} of {d.slices.length} {noun(d.slices.length, 'slice')} shown
            </span>
          ) : null}
        </div>
        <div className="mt-4 min-w-0">{d ? <SliceTable protocol={protocol} snapshot={d} rows={rows} names={names} symbol={symbol} /> : <Reading chainId={protocol.chainId} />}</div>
        {d && (d.hiddenIntake > 0 || d.read < d.total) ? (
          <div className="mt-4 flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
            {d.hiddenIntake > 0 ? (
              <p className="max-w-prose text-pretty text-caption text-fg-2">
                {keepLast(
                  d.hiddenIntake === 1
                    ? '1 slice in intake is not listed here until an attestor has reviewed its documents.'
                    : `${d.hiddenIntake} slices in intake are not listed here until an attestor has reviewed their documents.`,
                )}
              </p>
            ) : null}
            {d.read < d.total ? (
              <button type="button" className={buttonClass('secondary', 'sm')} onClick={() => setLimit((n) => n + SLICE_PAGE)}>
                Show {Math.min(SLICE_PAGE, d.total - d.read)} older
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
      <section aria-labelledby="intake-head" className="min-w-0">
        <SheetHeader
          sheet={2}
          label="Intake"
          title="Open a slice"
          id="intake-head"
          dek="A seller offers part of a commitment. The terms go on chain as public JSON; the documents stay off chain until an attestor reviews them."
        />
        <div className="mt-8 grid min-w-0 grid-cols-1 gap-x-6 gap-y-10 lg:grid-cols-12">
          <div className="flex min-w-0 flex-col gap-6 lg:col-span-7">
            {!address ? <ConnectPrompt chainId={protocol.chainId} purpose="open a slice, match one or sign in its consent flow" accounts={DESK_DEMO_ACCOUNTS} /> : null}
            <IntakePanel protocol={protocol} />
          </div>
          <div className="flex min-w-0 flex-col gap-10 lg:col-span-5">
            <section aria-labelledby="params-head" className="min-w-0">
              <h3 id="params-head" className="type-display text-h3 text-fg">
                Desk rules
              </h3>
              <div className="mt-4">{d ? <DeskParams snapshot={d} symbol={symbol} /> : <Reading chainId={protocol.chainId} />}</div>
            </section>
            <section aria-labelledby="kyb-head" className="min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 id="kyb-head" className="type-display text-h3 text-fg">
                  KYB
                </h3>
                <span className="text-caption text-fg-3">KYB-role holders clear accounts</span>
              </div>
              <div className="mt-4">{d ? <KybPanel protocol={protocol} snapshot={d} /> : <Reading chainId={protocol.chainId} />}</div>
            </section>
          </div>
        </div>
      </section>
    </>
  );
}

// ── One slice ─────────────────────────────────────────────────────────────────────────────

const BACK = [{ to: '/desk', label: 'Desk' }] as const;

/** The way on from an address that is not a slice: its own line, at least 44 px tall below 768 px and on touch screens. */
function AllSlices() {
  return (
    <span className="mt-2 block">
      <Link to="/desk" className={cx(INK_LINK, TAP_LINK, 'whitespace-nowrap')}>
        <LinkArrow>All slices</LinkArrow>
      </Link>
    </span>
  );
}

export function SlicePage() {
  const { id } = useParams();
  const sliceId = parseSliceId(id);
  return (
    <Page>
      <ProtocolGate inline>
        {sliceId === undefined ? (
          <PageHeader
            kicker="Slice"
            crumbs={BACK}
            title="No such slice"
            lede={
              <>
                {`"${id ?? ''}" is not a slice id.`}
                <AllSlices />
              </>
            }
          />
        ) : (
          <SliceView sliceId={sliceId} />
        )}
      </ProtocolGate>
    </Page>
  );
}

/** The corridor shown on a slice page: the listed mode once listed, else Desk mode (the seller picks at listing). */
export function sliceCorridor(d: Pick<SliceDetail, 'slice' | 'floor'>) {
  const listed = d.slice.askPrice > 0n;
  return corridorView(d.slice, listed ? d.slice.mode : 0, listed ? d.slice.askPrice : null, d.floor.reference, d.floor.bps);
}

/** The slice's terms in a sentence: what is offered, where, for how long; then the sale mode and the deadline. */
function SliceLede({ s }: { readonly s: SliceRecord }) {
  const t = s.terms;
  const hub = REGION_INFO[s.region as keyof typeof REGION_INFO]?.name ?? `region ${s.region}`;
  const instrument = s.instrumentName ? (
    <KeyText text={s.instrumentName} className="text-[0.92em]" />
  ) : (
    // an instrument the app has no name for: its id cut in the middle, the whole id as the title and a copy button beside it
    <span className="inline-flex flex-wrap items-center gap-x-2 align-baseline">
      <span className="type-key text-[0.92em]" title={s.instrument}>{`${s.instrument.slice(0, 6)}…${s.instrument.slice(-4)}`}</span>
      <CopyButton text={s.instrument} what="instrument id" />
    </span>
  );
  const amount = t?.units !== undefined ? `${unbroken(`${t.units} ${t.unit ?? 'units'}`)} of ` : 'A slice of ';
  const left = t?.termMonthsRemaining !== undefined ? `, ${unbroken(`${t.termMonthsRemaining} ${noun(t.termMonthsRemaining, 'month')}`)} left` : '';
  const billing = t?.billing === 'monthly' ? ', billed monthly' : t?.billing ? `, ${t.billing}` : '';
  const mode = SALE_MODE_LABELS[s.mode as keyof typeof SALE_MODE_LABELS] ?? `mode ${s.mode}`;
  return (
    <>
      {amount}
      {instrument} in {hub}
      {left}
      {billing}.{' '}
      {s.askPrice > 0n
        ? `Listed in ${mode} mode${s.transferBy > 0n ? `; consent and execution must land by ${unbroken(timeText(s.transferBy))}` : ''}.`
        : 'Not listed yet: the seller picks the sale mode and the ask when listing.'}
    </>
  );
}

function SliceHeader({ sliceId, state, lede, aside }: { readonly sliceId: bigint; readonly state?: number; readonly lede?: ReactNode; readonly aside?: ReactNode }) {
  const title = `Slice #${sliceId}`;
  return (
    <PageHeader
      kicker={title}
      crumbs={BACK}
      ownHeading
      title={
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-2">
          <h1 className="type-display text-h1 text-fg">{title}</h1>
          {state !== undefined ? (
            <span className="text-ui font-semibold">
              <SliceStateDot state={state} size="md" />
            </span>
          ) : null}
        </div>
      }
      lede={lede}
      aside={aside}
    />
  );
}

function SliceView({ sliceId }: { readonly sliceId: bigint }) {
  const protocol = useDeployed();
  const { address } = useAccount();
  const names = useNames(protocol);
  const symbol = useTokenSymbol(protocol);
  const query = useSliceDetail(protocol, sliceId, address);
  if (!protocol.addresses.desk) {
    return (
      <>
        <SliceHeader sliceId={sliceId} />
        <NoDesk chainId={protocol.chainId} />
      </>
    );
  }
  if (query.isError) {
    return (
      <>
        <SliceHeader sliceId={sliceId} />
        {query.error instanceof SliceNotFoundError ? (
          <Empty label="No such slice">
            Slice #{String(sliceId)} is not on the desk on chain {protocol.chainId}.
            <AllSlices />
          </Empty>
        ) : (
          <ErrorState label="Could not read the slice" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </>
    );
  }
  const d = query.data;
  if (!d) return <SliceHeader sliceId={sliceId} lede={<Reading chainId={protocol.chainId} />} />;
  return <SliceDetailView d={d} protocol={protocol} names={names} symbol={symbol} account={address} />;
}

function SliceDetailView({
  d,
  protocol,
  names,
  symbol,
  account,
}: {
  readonly d: SliceDetail;
  readonly protocol: ReturnType<typeof useDeployed>;
  readonly names: ReadonlyMap<string, string>;
  readonly symbol: string;
  readonly account: `0x${string}` | undefined;
}) {
  const s = d.slice;
  const timeline = sliceTimeline(s.state, d.transitions);
  const corridor = s.faceValue > 0n ? sliceCorridor(d) : null;
  const tone = askTone(s);
  const cash = s.askPrice > 0n ? sliceCash(s) : null;
  const { mode, actions, open } = sliceActionsFor(protocol.chainId, d, account);
  const isMe = (a: string | null): boolean => !!a && !!account && a.toLowerCase() === account.toLowerCase();
  const snapshot = isSnapshotChain(protocol.chainId);
  const closed = isTerminalSliceState(s.state);
  const live = !closed && !snapshot;
  const status = sliceStatus(s.state);
  const entered = [...timeline.main, ...timeline.exits].find((step) => step.status === 'current');
  const modeName = SALE_MODE_LABELS[s.mode as keyof typeof SALE_MODE_LABELS] ?? `mode ${s.mode}`;
  const zero = (h: string): boolean => /^0x0+$/.test(h);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-8">
        <SliceHeader
          sliceId={s.id}
          state={s.state}
          lede={<SliceLede s={s} />}
          aside={
            <dl className="inline-grid grid-cols-[auto_auto] items-baseline gap-x-4 gap-y-1.5 text-left">
              <dt className={LABEL}>Seller</dt>
              <dd className="text-ui text-fg">
                <Who address={s.seller} names={names} chainId={protocol.chainId} you={isMe(s.seller)} />
              </dd>
              <dt className={LABEL}>Buyer</dt>
              <dd className="text-ui text-fg">{s.buyer ? <Who address={s.buyer} names={names} chainId={protocol.chainId} you={isMe(s.buyer)} /> : 'none yet'}</dd>
              <dt className={LABEL}>Hub</dt>
              <dd className="text-ui text-fg">{REGION_INFO[s.region as keyof typeof REGION_INFO]?.name ?? `region ${s.region}`}</dd>
            </dl>
          }
        />
        <StatStrip lead label="Slice figures">
          <Stat label="Face value" size="xl" value={s.faceValue > 0n ? moneyText(s.faceValue) : null} unit={symbol} missing="set at attestation" note={keepLast("the commitment's remaining value")} />
          <Stat
            label="Ask"
            size="m"
            value={s.askPrice > 0n ? moneyText(s.askPrice) : null}
            unit={symbol}
            missing="set when the seller lists"
            note={tone === 'transacted' ? 'printed' : tone === 'posted' ? 'posted' : undefined}
          />
          <Stat
            label="Escrow"
            size="m"
            value={moneyText(s.escrowed)}
            unit={symbol}
            note={keepLast(
              cash && s.escrowed > 0n
                ? cash.buyerFee > 0n
                  ? `ask + buyer fee ${moneyText(cash.buyerFee)}`
                  : `the ask; no buyer fee in ${modeName} mode`
                : 'held from match until settlement or refund',
            )}
          />
          <Stat label="Bond" size="m" value={moneyText(s.bond)} unit={symbol} note={keepLast(s.bond > 0n ? 'returned at settlement' : `listing bond ${moneyText(d.listingBond)}`)} />
          <Stat
            label="Slice index"
            size="m"
            unit="per $1 face"
            value={d.indexValue > 0n ? sliceValueText(d.indexValue) : null}
            missing="no official value yet"
            note={
              d.floor.why === 'applies' ? (
                <>
                  sets the <Words text="stolen-inventory" /> floor at {unbroken(`${Number(d.floor.bps) / 100}%`)}
                </>
              ) : d.floor.why === 'off' ? (
                <>
                  the <Words text="stolen-inventory" /> floor is off
                </>
              ) : d.floor.why === 'stale' ? (
                <>
                  too old to set the <Words text="stolen-inventory" /> floor
                </>
              ) : undefined
            }
          />
        </StatStrip>
        {d.paused ? <CautionBanner label="Paused">Listing and matching are paused by governance; this slice can still be refunded and settled.</CautionBanner> : null}
        {authorityChanged(s, d) ? (
          <CautionBanner label="Authority changed">
            The consent authority of this instrument changed since the slice was listed: it can no longer be consented.
            {s.state === SliceState.Consented
              ? ' Its execution fails once the execution deadline passes: full refund, bond to the seller.'
              : ' Anyone can expire it now: full refund to the buyer, bond back to the seller.'}
          </CautionBanner>
        ) : null}
      </div>

      <div className={cx('flex min-w-0 flex-col', SHEET_GAP)}>
        <section aria-labelledby="life-head" className="min-w-0">
          <SheetHeader
            sheet={1}
            phoneSheet={open ? 2 : undefined}
            label="Route"
            title="Lifecycle"
            id="life-head"
            dek={`${status.label}${entered?.at !== undefined ? `${closed ? ' ' : ' since '}${unbroken(`${timeCell(entered.at)} UTC`)}` : ''}. ${sentence(status.title)}.`}
            aside={keepLast("Times from the desk's records, in UTC")}
          />
          <div className="mt-8 min-w-0">
            <SliceTimelineView timeline={timeline} chainId={protocol.chainId} names={names} explorer={protocol.explorer} live={live} />
          </div>
        </section>

        <section aria-labelledby="terms-head" className="min-w-0">
          <SheetHeader
            sheet={2}
            phoneSheet={open ? 3 : undefined}
            label="Terms"
            title={
              corridor === null
                ? 'No corridor before attestation'
                : corridor.ask === null
                  ? `A ${moneyText(corridor.floor)} to ${moneyText(corridor.ceiling)} corridor`
                  : corridor.askOk === false
                    ? `Ask ${moneyText(corridor.ask)}, outside its corridor`
                    : `Ask ${moneyText(corridor.ask)} inside a ${moneyText(corridor.floor)} to ${moneyText(corridor.ceiling)} corridor`
            }
            id="terms-head"
            dek="The corridor holds every ask the desk accepts; the consent record says who approves the assignment and what was signed."
          />
          <div className="mt-8 grid min-w-0 grid-cols-1 gap-x-10 gap-y-12 lg:grid-cols-12">
            <section aria-labelledby="corridor-head" className="min-w-0 lg:col-span-7">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 id="corridor-head" className="type-display text-h3 text-fg">
                  Price corridor
                </h3>
                <span className="text-caption text-fg-3">{s.askPrice > 0n ? `in the listed mode, ${modeName}` : 'in Desk mode; the seller picks the mode when listing'}</span>
              </div>
              <div className="mt-5 min-w-0">
                {corridor ? (
                  <>
                    <CorridorBar view={corridor} symbol={symbol} askKind={tone === 'transacted' ? 'transacted' : 'posted'} />
                    <p className="mt-4 max-w-prose text-pretty text-caption text-fg-2">{floorText(d.floor)}.</p>
                  </>
                ) : (
                  <Empty label="No corridor yet">{keepLast("The attestor records face value, provider billing and the seller's best alternative first.")}</Empty>
                )}
              </div>
            </section>
            <section aria-labelledby="consent-head" className="min-w-0 lg:col-span-5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 id="consent-head" className="type-display text-h3 text-fg">
                  Consent
                </h3>
                {isSimulatedAuthority(mode) ? (
                  <span className="text-ui font-medium">
                    <StatusDot tone="ink" hollow label="Simulated" title="a demo key on the local devnet stands in for the provider's consent desk" />
                  </span>
                ) : null}
              </div>
              <Kv
                className="mt-5"
                items={[
                  {
                    label: 'Authority',
                    value: d.consentAuthority ? <Who address={d.consentAuthority} names={names} chainId={protocol.chainId} /> : <Missing why="no consent authority is set for this instrument" />,
                  },
                  d.sliceAuthority
                    ? {
                        label: 'At listing',
                        title: "consent and execution must be signed by the authority recorded at listing, while it is still the instrument's",
                        value:
                          d.consentAuthority && d.sliceAuthority.toLowerCase() === d.consentAuthority.toLowerCase() ? (
                            'the same: it signs for this slice'
                          ) : (
                            <Who address={d.sliceAuthority} names={names} chainId={protocol.chainId} />
                          ),
                      }
                    : null,
                  { label: 'Letter hash', mono: !zero(s.consentLetterHash), value: zero(s.consentLetterHash) ? <Missing why="consent not requested yet" /> : s.consentLetterHash },
                  { label: 'Consented', value: s.consentedAt > 0n ? timeText(s.consentedAt) : <Missing why="no consent yet" /> },
                  { label: 'Execute by', value: d.executionDeadline > 0n ? timeText(d.executionDeadline) : <Missing why="set at consent" /> },
                  { label: 'Execution hash', mono: !zero(s.executionHash), value: zero(s.executionHash) ? <Missing why="not executed yet" /> : s.executionHash },
                  { label: 'Documents', mono: !zero(s.docsHash), value: zero(s.docsHash) ? <Missing why="not attested yet" /> : s.docsHash },
                ]}
              />
            </section>
          </div>
        </section>

        <section aria-labelledby="actions-head" className={cx('min-w-0', open && 'max-md:order-first')}>
          <SheetHeader
            sheet={3}
            phoneSheet={open ? 1 : undefined}
            label="Next step"
            title="Actions"
            id="actions-head"
            dek={
              actions.length > 0
                ? 'What each role can do in this state; each step says why the connected account cannot take it.'
                : open
                  ? 'The slice is closed; the desk holds a payment for this account to claim.'
                  : finalText(s.state)
            }
            aside={<ProvenanceLine chainId={protocol.chainId} block={d.head.number} at={d.now} n={[d.transitions.length, noun(d.transitions.length, 'transition')]} />}
          />
          <div className="mt-8 flex min-w-0 flex-col gap-6">
            {!account && open ? <ConnectPrompt chainId={protocol.chainId} purpose="take this slice's next step" accounts={DESK_DEMO_ACCOUNTS} /> : null}
            <SliceActions protocol={protocol} detail={d} symbol={symbol} account={account} />
          </div>
        </section>
      </div>
    </>
  );
}
