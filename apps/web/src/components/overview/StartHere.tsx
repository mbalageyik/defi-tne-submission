/**
 * Sheet 3 · Start here (docs/DESIGN.md §4.1): who does what, as a table (the role with its map symbol,
 * what you do, the page, and on the demo chains the demo account to act or view as), beside a night code
 * card that calls the gateway the way one calls OpenAI. A table and a code card, not a grid of role cards.
 * The code names the configured gateway, else a placeholder: never 127.0.0.1 off the local devnet.
 */
import { Link } from 'react-router-dom';
import { isLocalChain } from '@tne/sdk';
import { demoAccountAt, shortDemoName } from '../../lib/demoAccounts.js';
import { useSelectedChainId } from '../../lib/network.js';
import { isDemoChain, isSnapshotChain, liveGatewayBase } from '../../lib/snapshot.js';
import { useActAs } from '../../lib/useActAs.js';
import { quickstart } from '../../lib/quickstart.js';
import { buttonClass, cx, NIGHT_PANEL } from '../atlas/classes.js';
import { LinkArrow, Symbol, type SymbolKind } from '../atlas/icons.js';
import { SheetHeader } from '../atlas/SheetHeader.js';
import { CopyButton } from '../CopyButton.js';
import { DataTable, type Column } from '../DataTable.js';
import { Missing } from '../Value.js';
import { glueLast, TAP_LINK } from './Parts.js';

interface RoleRow {
  readonly role: string;
  readonly symbol: SymbolKind;
  readonly what: string;
  readonly to: string;
  readonly page: string;
  readonly demo: number | null;
}

const ROLES: readonly RoleRow[] = [
  { role: 'Provider, local hardware', symbol: 'local', what: 'Register, post $25 or more, sell hourly lots', to: '/provide', page: 'Provide', demo: 9 },
  { role: 'Provider, data center', symbol: 'dc', what: 'Qualify at G1 to G2, post 10%, sell day, week and month lots', to: '/provide', page: 'Provide', demo: 5 },
  { role: 'Buyer', symbol: 'buyer', what: 'Buy lots, sign an API key, call the endpoint', to: '/markets', page: 'Markets', demo: 13 },
  { role: 'Holder of a commitment', symbol: 'desk', what: "Assign a slice with the provider's consent", to: '/desk', page: 'Desk', demo: 17 },
  { role: 'Assurance Fund depositor', symbol: 'lp', what: 'Deposit into the Delivery Assurance Fund', to: '/assurance', page: 'Assurance', demo: 16 },
  { role: 'Protocol or risk team', symbol: 'feed', what: 'Read the index and its feeds', to: '/index', page: 'Index', demo: null },
];

/** A gateway on this machine (a development build's VITE_GATEWAY_URL): it serves the local devnet only. */
const LOOPBACK = /^https?:\/\/(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;

/**
 * The base URL a code sample may show on `chainId` (docs/DESIGN.md §6.7): the configured gateway, else a
 * placeholder. A loopback gateway is shown on a local chain only, never to a visitor of Fuji or the
 * Demo snapshot.
 */
export function sampleBase(chainId: number, base: string | null = liveGatewayBase(chainId)): string {
  if (base && (isLocalChain(chainId) || !LOOPBACK.test(base))) return base;
  return 'https://<your-gateway>';
}

export function StartHere({ sheet = 3 }: { readonly sheet?: number } = {}) {
  const chainId = useSelectedChainId();
  const demo = isDemoChain(chainId);
  const snapshot = isSnapshotChain(chainId);
  const actAs = useActAs();
  const base = sampleBase(chainId);
  const code = quickstart(base).python;
  const columns: Column<RoleRow>[] = [
    {
      key: 'role',
      header: 'Role',
      primary: true,
      // the role on one line, what you do under it in balanced lines: no word is left alone on a line
      render: (r) => (
        <span className="flex items-start gap-2.5 py-1">
          <Symbol kind={r.symbol} className="mt-1 text-fg" />
          <span className="min-w-0">
            <span className="block font-medium text-fg sm:whitespace-nowrap">{r.role}</span>
            <span className="sr-only">: </span>
            <span className="mt-0.5 block text-balance text-fg-2">{r.what}</span>
          </span>
        </span>
      ),
    },
    {
      key: 'page',
      header: 'Page',
      nowrap: true,
      render: (r) => (
        <Link to={r.to} className={cx('font-medium text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg', TAP_LINK)}>
          <LinkArrow>{r.page}</LinkArrow>
        </Link>
      ),
    },
  ];
  if (demo) {
    const verb = snapshot ? 'View as' : 'Act as';
    columns.push({
      key: 'demo',
      // the dek says what the demo accounts are (read-only on the recording, no wallet on the devnet)
      header: verb,
      nowrap: true,
      render: (r) => {
        if (r.demo === null) return <Missing why="no wallet needed to read" />;
        const name = shortDemoName(demoAccountAt(r.demo).name);
        return (
          <button type="button" aria-label={`${verb} ${name}`} className={buttonClass('secondary', 'sm')} onClick={() => void actAs(r.demo!)}>
            {name}
          </button>
        );
      },
    });
  }
  return (
    <section aria-labelledby="start-head">
      <SheetHeader
        sheet={sheet}
        label="Start here"
        id="start-head"
        title="Where to start, by what you do"
        dek={
          demo
            ? snapshot
              ? glueLast("Demo accounts are the seed's fictional participants; the recording shows what each one held, read-only.")
              : glueLast("Demo accounts are the seed's fictional participants; the local node holds their keys, so no wallet is needed.")
            : glueLast('Connect a browser wallet on the page of your role; every balance on this network is a test token with no value.')
        }
      />
      <div className="mt-8 grid min-w-0 grid-cols-1 gap-x-10 gap-y-10 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-7">
          <DataTable columns={columns} rows={ROLES} rowKey={(r) => r.role} label="Where to start" mobile="stack" />
        </div>
        <div className={cx(NIGHT_PANEL, 'min-w-0 self-start p-5 xl:col-span-5')}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h3 className="type-label text-fg">Call it like OpenAI</h3>
              <p className="mt-1 text-caption text-fg-3">{glueLast('Python, the OpenAI SDK, the key in TNE_API_KEY')}</p>
            </div>
            <CopyButton text={code} what="the Python example" />
          </div>
          <pre tabIndex={0} className="mt-4 max-w-full overflow-x-auto rounded-sm bg-inset p-4 font-mono text-code text-fg">
            <code>{code}</code>
          </pre>
          <p className="mt-3 text-caption text-fg-3">
            {isLocalChain(chainId)
              ? 'The local gateway of this devnet; sign a key on Use and draw on the units you hold.'
              : 'Point base_url at a gateway that serves this deployment; sign a key on Use and draw on the units you hold.'}
          </p>
          <Link to="/use" className={cx('mt-3 inline-flex items-center text-ui font-medium text-fg underline decoration-rule-2 underline-offset-4 hover:decoration-fg', TAP_LINK)}>
            <LinkArrow>Sign an API key on Use</LinkArrow>
          </Link>
        </div>
      </div>
    </section>
  );
}
