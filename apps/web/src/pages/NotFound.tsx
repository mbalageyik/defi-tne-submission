/** The page for an address the router does not know. */
import { Link } from 'react-router-dom';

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
