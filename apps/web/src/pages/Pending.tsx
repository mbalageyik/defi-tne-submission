/**
 * The pages of SPEC §6 that are still being built (Provide, Use, Desk, Index, Assurance, Network): each
 * says what it will hold and where the same contracts can be used today, rather than showing an empty
 * frame or invented figures.
 */
import { Link } from 'react-router-dom';

export interface PendingPageSpec {
  readonly path: string;
  readonly kicker: string;
  readonly title: string;
  /** What the page will hold, one item per line. */
  readonly items: readonly string[];
}

export const PENDING_PAGES: readonly PendingPageSpec[] = [
  {
    path: '/provide',
    kicker: 'Provide',
    title: 'Sell graded capacity',
    items: [
      'Register a node and follow its qualification: grade, hub, data class, probes',
      'Deposit and withdraw collateral, with the requirement of every open position',
      'Place primary asks; positions, delivery reports and settlement outcomes',
      'Node setup for the gateway route',
    ],
  },
  {
    path: '/use',
    kicker: 'Use',
    title: 'Call the capacity you hold',
    items: [
      'Holdings by series, with the delivery window of each',
      'Sign an API key with the holding wallet; quickstart for the gateway endpoint',
      'Usage metered in normalized tokens against the lots held',
      'Redeem after settlement',
    ],
  },
  {
    path: '/desk',
    kicker: 'Desk',
    title: 'Commitment slices',
    items: [
      'Slices by state, from intake through consent to print',
      'Lifecycle timeline and the price corridor of each slice',
      'Actions for the seller, the buyer, the consent authority and Ops',
    ],
  },
  {
    path: '/index',
    kicker: 'Index',
    title: 'Compute price index',
    items: [
      'Every labelled key with its latest published point, sample count and flags',
      'History per key, carried and held points marked',
      'Methodology and the on-chain feeds that serve each key',
    ],
  },
  {
    path: '/assurance',
    kicker: 'Assurance',
    title: 'Delivery Assurance Fund',
    items: [
      'Fund assets, levies received and cover paid, with the cover cap',
      'Deposit and withdraw for liquidity providers',
      'Cover log: every claim the fund paid, by series and seller',
    ],
  },
  {
    path: '/network',
    kicker: 'Network',
    title: 'Chains and contracts',
    items: [
      'The selected chain, its block height and chain time',
      'Every contract of the deployment with explorer links',
      'The T&E L1 and the ICM links to C-Chain',
    ],
  },
];

export function PendingPage({ spec }: { readonly spec: PendingPageSpec }) {
  return (
    <div className="wrap page">
      <div className="page-kicker">{spec.kicker}</div>
      <h1 className="page-title">{spec.title}</h1>
      <p className="lede">We are building this page. It will hold:</p>
      <ul className="plain-list section">
        {spec.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <div className="empty section">
        <div className="label">In the meantime</div>
        <div className="empty__text">
          Every series, its order book, trades and settlement are on <Link to="/markets">Markets →</Link>; the latest index points are on
          the <Link to="/">Overview →</Link>
        </div>
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="wrap page">
      <div className="page-kicker">Not found</div>
      <h1 className="page-title">No page at this address</h1>
      <p className="lede">
        <Link to="/">Overview →</Link> · <Link to="/markets">Markets →</Link>
      </p>
    </div>
  );
}
