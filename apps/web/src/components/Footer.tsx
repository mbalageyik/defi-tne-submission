/** Footer: chain provenance (block, chain time), the theme switch and the test-network notice. */
import { networkInfo, rpcUrlOf } from '../lib/chains.js';
import { activityDisclosure } from '../lib/disclosure.js';
import { countText, timeText } from '../lib/format.js';
import { useSelectedChainId } from '../lib/network.js';
import { useHead } from '../lib/chainQueries.js';
import { THEME_CHOICES, useTheme } from '../lib/theme.js';

export function Footer() {
  const chainId = useSelectedChainId();
  const head = useHead(chainId);
  const [theme, setTheme] = useTheme();
  const info = networkInfo(chainId);
  let chainLine: string;
  if (head.data) chainLine = `chain ${chainId} · block ${countText(head.data.number)} · chain time ${timeText(head.data.now)}`;
  else if (head.isError) chainLine = `chain ${chainId} · the RPC at ${rpcUrlOf(chainId) ?? '(none)'} is not answering`;
  else chainLine = `Reading chain ${chainId}…`;
  return (
    <footer className="shell-footer">
      <div className="wrap stack">
        <div className="shell-footer__row">
          <span className="caption">{chainLine}</span>
          <span className="seg" role="group" aria-label="Theme">
            {THEME_CHOICES.map((c) => (
              <button key={c} type="button" aria-pressed={theme === c} onClick={() => setTheme(c)}>
                {c}
              </button>
            ))}
          </span>
        </div>
        <p className="caption">
          Exchange of AI: a market for graded AI compute that we are building on Avalanche. {info.name} is a test network
          {info.local ? ' on your machine' : ''}; {info.tokenSymbol} and every balance here are test tokens with no value.
        </p>
        {activityDisclosure(chainId) ? <p className="caption">{activityDisclosure(chainId)} Demo account names are fictional.</p> : null}
      </div>
    </footer>
  );
}
