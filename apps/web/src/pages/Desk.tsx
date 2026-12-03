/**
 * Desk (docs/DESIGN.md §9.6): slices of corporate AI commitments offered for assignment. The list
 * with intake, KYB and the desk's parameters; one slice with its lifecycle timeline, price corridor,
 * escrow and bond, consent (the local devnet's authority labelled simulated) and the actions open to
 * each role.
 */
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { SALE_MODE_LABELS, SliceState } from '@tne/sdk';
import { HeldPayments, SliceActions } from '../components/desk/Actions.js';
import { CorridorBar } from '../components/desk/Corridor.js';
import { DeskParams, IntakePanel, KybPanel } from '../components/desk/Intake.js';
import { askTone, isOpenSlice, SliceTable } from '../components/desk/SliceTable.js';
import { SliceTimelineView } from '../components/desk/Timeline.js';
import { ConnectPrompt } from '../components/ConnectPrompt.js';
import { ProtocolGate } from '../components/ProtocolGate.js';
import { Glossary } from '../components/Glossary.js';
import { Stat } from '../components/Stat.js';
import { Empty, ErrorState } from '../components/States.js';
import { StatusChip } from '../components/StatusChip.js';
import { Account, Missing } from '../components/Value.js';
import { sliceStateChip } from '../lib/chips.js';
import { authorityMode } from '../lib/consent.js';
import { useDeployed } from '../lib/deployedContext.js';
import { authorityChanged, corridorView, floorText, SLICE_PAGE, sliceCash, sliceTimeline, SliceNotFoundError, termsSummary, type SliceDetail } from '../lib/desk.js';
import { moneyText, noun, provenanceText, regionText, sliceValueText, timeText } from '../lib/format.js';
import { nameOf } from '../lib/market.js';
import { useDesk, useSliceDetail } from '../lib/pageQueries.js';
import { useNames, useTokenSymbol } from '../lib/queries.js';
import { parseSeriesId } from './Series.js';

export function DeskPage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Desk</div>
      <h1 className="page-title">Commitment slices</h1>
      <p className="lede">
        Slices of corporate AI commitments, such as reserved throughput units, offered for assignment to a new buyer. Each slice is
        attested, KYB-cleared and consent-checked before it lists; the buyer's cash sits in escrow until the instrument's consent
        authority approves and confirms the assignment. Fees are charged only on success.
      </p>
      <Glossary terms={['slice', 'ptu', 'corridor', 'consent']} />
      <ProtocolGate inline>
        <DeskView />
      </ProtocolGate>
    </div>
  );
}

/** Seed accounts offered on the local devnet: the commitment holder, a buyer and the simulated consent authority. */
export const DESK_DEMO_ACCOUNTS = [17, 15, 2] as const;

function NoDesk({ chainId }: { readonly chainId: number }) {
  return (
    <Empty label="No Commitment Desk here">
      The deployment on chain {chainId} has no CommitmentDesk contract. <Link to="/network">Contracts →</Link>
    </Empty>
  );
}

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
  if (!d) return <p className="caption">Reading chain {protocol.chainId}…</p>;
  return (
    <>
      {d.paused ? (
        <div className="banner banner--critical section" role="status">
          <div className="banner__inner">
            <span className="label">Paused</span>
            <span>Listing and matching are paused by governance; slices in flight can still be refunded and settled.</span>
          </div>
        </div>
      ) : null}
      {!address ? (
        <div className="section">
          <ConnectPrompt chainId={protocol.chainId} purpose="open a slice, match one or sign in its consent flow" accounts={DESK_DEMO_ACCOUNTS} />
        </div>
      ) : null}
      <section className="section" aria-labelledby="slices-head">
        <div className="section__head">
          <h2 className="label" id="slices-head">
            Slices
          </h2>
          <span className="seg" role="group" aria-label="Which slices">
            <button type="button" aria-pressed={!openOnly} onClick={() => setOpenOnly(false)}>
              All
            </button>
            <button type="button" aria-pressed={openOnly} onClick={() => setOpenOnly(true)}>
              Open
            </button>
          </span>
        </div>
        <SliceTable protocol={protocol} snapshot={d} rows={rows} names={names} symbol={symbol} />
        {d.hiddenIntake > 0 || d.read < d.total ? (
          <div className="row">
            {d.hiddenIntake > 0 ? (
              <span className="caption">
                {d.hiddenIntake} {d.hiddenIntake === 1 ? 'slice' : 'slices'} in intake not shown: anyone can open one, so desk staff and its
                seller see them until an attestor has reviewed the documents.
              </span>
            ) : null}
            {d.read < d.total ? (
              <button type="button" className="btn btn--small" onClick={() => setLimit((n) => n + SLICE_PAGE)}>
                Show {Math.min(SLICE_PAGE, d.total - d.read)} older
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
      {d.account && d.account.claimable > 0n ? (
        <section className="section" aria-labelledby="held-head">
          <div className="section__head">
            <h2 className="label" id="held-head">
              Held for you
            </h2>
          </div>
          <HeldPayments protocol={protocol} amount={d.account.claimable} symbol={symbol} />
        </section>
      ) : null}
      <div className="split section">
        <section aria-labelledby="intake-head">
          <div className="section__head">
            <h2 className="label" id="intake-head">
              Open a slice
            </h2>
            <span className="section__note">seller: the terms are public; the documents stay off chain</span>
          </div>
          <IntakePanel protocol={protocol} />
        </section>
        <section aria-labelledby="params-head">
          <div className="section__head">
            <h2 className="label" id="params-head">
              Desk rules
            </h2>
          </div>
          <DeskParams snapshot={d} symbol={symbol} />
          <div className="section__head desk-kyb-head">
            <h2 className="label">KYB</h2>
            <span className="section__note">KYB-role holders clear accounts</span>
          </div>
          <KybPanel protocol={protocol} snapshot={d} />
        </section>
      </div>
    </>
  );
}

export function SlicePage() {
  const { id } = useParams();
  const sliceId = parseSeriesId(id);
  return (
    <div className="wrap page">
      <nav className="back-link" aria-label="Breadcrumb">
        <Link to="/desk">Desk</Link> <span className="faint">/</span> <span className="mut">Slice {sliceId !== undefined ? `#${sliceId}` : ''}</span>
      </nav>
      <ProtocolGate inline>
        {sliceId === undefined ? (
          <Empty label="No such slice">
            {`"${id ?? ''}" is not a slice id. `}
            <Link to="/desk">All slices →</Link>
          </Empty>
        ) : (
          <SliceView sliceId={sliceId} />
        )}
      </ProtocolGate>
    </div>
  );
}

/** The corridor shown on a slice page: the listed mode once listed, else Desk mode (the seller picks at listing). */
export function sliceCorridor(d: Pick<SliceDetail, 'slice' | 'floor'>) {
  const listed = d.slice.askPrice > 0n;
  return corridorView(d.slice, listed ? d.slice.mode : 0, listed ? d.slice.askPrice : null, d.floor.reference, d.floor.bps);
}

function SliceView({ sliceId }: { readonly sliceId: bigint }) {
  const protocol = useDeployed();
  const { address } = useAccount();
  const names = useNames(protocol);
  const symbol = useTokenSymbol(protocol);
  const query = useSliceDetail(protocol, sliceId, address);
  if (!protocol.addresses.desk) return <NoDesk chainId={protocol.chainId} />;
  if (query.isError) {
    if (query.error instanceof SliceNotFoundError) {
      return (
        <Empty label="No such slice">
          Slice #{String(sliceId)} is not on the desk on chain {protocol.chainId}. <Link to="/desk">All slices →</Link>
        </Empty>
      );
    }
    return <ErrorState label="Could not read the slice" error={query.error} onRetry={() => void query.refetch()} />;
  }
  const d = query.data;
  if (!d) {
    return (
      <>
        <h1 className="page-title page-title--s">Slice #{String(sliceId)}</h1>
        <p className="caption">Reading chain {protocol.chainId}…</p>
      </>
    );
  }
  const s = d.slice;
  const timeline = sliceTimeline(s.state, d.transitions);
  const corridor = s.faceValue > 0n ? sliceCorridor(d) : null;
  const tone = askTone(s);
  const cash = s.askPrice > 0n ? sliceCash(s) : null;
  const mode = authorityMode(protocol.chainId, d.consentAuthority, address);
  const summary = termsSummary(s.terms);
  const nameFor = (a: string) => nameOf(names, protocol.chainId, a);
  const isMe = (a: string | null) => !!a && !!address && a.toLowerCase() === address.toLowerCase();

  return (
    <>
      <div className="title-row">
        <h1 className="page-title page-title--s">Slice #{String(s.id)}</h1>
        <StatusChip chip={sliceStateChip(s.state)} />
      </div>
      <p className="terms">
        <span className="mono" title={s.instrument}>
          {s.instrumentName ?? `${s.instrument.slice(0, 10)}…`}
        </span>
        <span>{regionText(s.region)}</span>
        {summary ? <span>{summary}</span> : null}
        {s.askPrice > 0n ? <span>{SALE_MODE_LABELS[s.mode as keyof typeof SALE_MODE_LABELS]} mode</span> : null}
        {s.transferBy > 0n ? <span>transfer by {timeText(s.transferBy)}</span> : null}
        <span>
          seller <Account address={s.seller} name={nameFor(s.seller)} you={isMe(s.seller)} />
        </span>
        {s.buyer ? (
          <span>
            buyer <Account address={s.buyer} name={nameFor(s.buyer)} you={isMe(s.buyer)} />
          </span>
        ) : null}
      </p>

      <div className="stats section">
        <Stat label={`Face value · ${symbol}`} value={s.faceValue > 0n ? moneyText(s.faceValue) : null} missing="set at attestation" />
        <Stat
          label={`Ask · ${symbol}`}
          value={s.askPrice > 0n ? moneyText(s.askPrice) : null}
          tone={tone ?? 'neutral'}
          missing="set when the seller lists"
          note={tone === 'transacted' ? 'printed' : tone === 'posted' ? 'posted' : undefined}
        />
        <Stat
          label={`Escrow · ${symbol}`}
          value={moneyText(s.escrowed)}
          note={cash && s.escrowed > 0n ? `ask + buyer fee ${moneyText(cash.buyerFee)}` : 'held from match until settlement or refund'}
        />
        <Stat label={`Bond · ${symbol}`} value={moneyText(s.bond)} note={s.bond > 0n ? 'returned at settlement' : `listing bond ${moneyText(d.listingBond)}`} />
        <Stat
          label="Slice index · per $1 face"
          value={d.indexValue > 0n ? sliceValueText(d.indexValue) : null}
          tone="transacted"
          missing="no official value yet"
          note={
            d.floor.why === 'applies'
              ? `sets the stolen-inventory floor at ${Number(d.floor.bps) / 100}%`
              : d.floor.why === 'off'
                ? 'the stolen-inventory floor is off'
                : d.floor.why === 'stale'
                  ? 'too old to set the stolen-inventory floor'
                  : undefined
          }
        />
      </div>

      <section className="section" aria-labelledby="life-head">
        <div className="section__head">
          <h2 className="label" id="life-head">
            Lifecycle
          </h2>
          <span className="section__note">times from SliceTransition logs (UTC)</span>
        </div>
        <SliceTimelineView timeline={timeline} chainId={protocol.chainId} names={names} />
      </section>

      {authorityChanged(s, d) ? (
        <div className="banner banner--critical section" role="status">
          <div className="banner__inner">
            <span className="label">Authority changed</span>
            <span>
              The consent authority of this instrument changed since the slice was listed: it can no longer be consented.
              {s.state === SliceState.Consented
                ? ' Its execution fails once the execution deadline passes: full refund, bond to the seller.'
                : ' Anyone can expire it now: full refund to the buyer, bond back to the seller.'}
            </span>
          </div>
        </div>
      ) : null}

      <div className="split section">
        <section aria-labelledby="corridor-head">
          <div className="section__head">
            <h2 className="label" id="corridor-head">
              Price corridor
            </h2>
            <span className="section__note">{s.askPrice > 0n ? 'in the listed mode' : 'in Desk mode; the seller picks the mode when listing'}</span>
          </div>
          {corridor ? (
            <>
              <CorridorBar view={corridor} symbol={symbol} askKind={tone === 'transacted' ? 'transacted' : 'posted'} />
              <p className="caption">{floorText(d.floor)}.</p>
            </>
          ) : (
            <Empty label="No corridor yet">The attestor records face value, provider billing and the seller's best alternative first.</Empty>
          )}
        </section>
        <section aria-labelledby="consent-head">
          <div className="section__head">
            <h2 className="label" id="consent-head">
              Consent
            </h2>
            {mode.kind === 'simulated' ? <StatusChip tone="accent" variant="dashed" label="Simulated" title="a demo key on the local devnet stands in for the provider's consent desk" /> : null}
          </div>
          <dl className="kv kv--wrap">
            <dt>Authority</dt>
            <dd>
              {d.consentAuthority ? (
                <Account address={d.consentAuthority} name={nameFor(d.consentAuthority)} />
              ) : (
                <Missing why="no consent authority is set for this instrument" />
              )}
            </dd>
            {d.sliceAuthority ? (
              <>
                <dt>At listing</dt>
                <dd title="consent and execution must be signed by the authority recorded at listing, while it is still the instrument's">
                  {d.consentAuthority && d.sliceAuthority.toLowerCase() === d.consentAuthority.toLowerCase() ? (
                    'the same: it signs for this slice'
                  ) : (
                    <Account address={d.sliceAuthority} name={nameFor(d.sliceAuthority)} />
                  )}
                </dd>
              </>
            ) : null}
            <dt>Letter hash</dt>
            <dd className="mono" title={s.consentLetterHash}>
              {/^0x0+$/.test(s.consentLetterHash) ? <Missing why="consent not requested yet" /> : `${s.consentLetterHash.slice(0, 18)}…`}
            </dd>
            <dt>Consented</dt>
            <dd>{s.consentedAt > 0n ? timeText(s.consentedAt) : <Missing why="no consent yet" />}</dd>
            <dt>Execute by</dt>
            <dd>{d.executionDeadline > 0n ? timeText(d.executionDeadline) : <Missing why="set at consent" />}</dd>
            <dt>Execution hash</dt>
            <dd className="mono" title={s.executionHash}>
              {/^0x0+$/.test(s.executionHash) ? <Missing why="not executed yet" /> : `${s.executionHash.slice(0, 18)}…`}
            </dd>
            <dt>Documents</dt>
            <dd className="mono" title={s.docsHash}>
              {/^0x0+$/.test(s.docsHash) ? <Missing why="not attested yet" /> : `${s.docsHash.slice(0, 18)}…`}
            </dd>
          </dl>
        </section>
      </div>

      <section className="section" aria-labelledby="actions-head">
        <div className="section__head">
          <h2 className="label" id="actions-head">
            Actions
          </h2>
          <span className="section__note">
            {s.state === SliceState.Printed ? 'settled and printed' : 'by role; each says why the connected account cannot take it'}
          </span>
        </div>
        <div className="stack">
          {!address ? <ConnectPrompt chainId={protocol.chainId} purpose="take this slice's next step" accounts={DESK_DEMO_ACCOUNTS} /> : null}
          <SliceActions protocol={protocol} detail={d} symbol={symbol} account={address} />
          <p className="caption">{provenanceText({ chainId: protocol.chainId, block: d.head.number, at: d.now, n: [d.transitions.length, noun(d.transitions.length, 'transition')] })}</p>
        </div>
      </section>
    </>
  );
}
