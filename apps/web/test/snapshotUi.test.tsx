/**
 * The Demo snapshot in the UI, rendered to static markup: transaction buttons that say the recording is
 * read-only instead of failing, "View as" in place of the wallet prompts, the banner's sentence and the
 * selector's entry.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
import { ConnectPrompt } from '../src/components/ConnectPrompt.js';
import { networkOptionText } from '../src/components/NetworkSelector.js';
import { SnapshotBanner, snapshotBannerText, snapshotCaptionText, snapshotTimeText, snapshotTradeText } from '../src/components/SnapshotBanner.js';
import { TxButton } from '../src/components/TxButton.js';
import { ToastProvider } from '../src/components/Toast.js';
import { resolveProtocol, type DeployedProtocol } from '../src/lib/protocol.js';
import { createQueryClient } from '../src/lib/queryClient.js';
import { SNAPSHOT_CHAIN_ID, SNAPSHOT_READ_ONLY, SNAPSHOT_READ_ONLY_SHORT } from '../src/lib/snapshotReplay.js';
import { wagmiConfig } from '../src/lib/wagmi.js';
import { CONTRACTS, deployment, protocol as localProtocol } from './fixtures.js';

const inApp = (node: ReactNode): string =>
  renderToStaticMarkup(
    <WagmiProvider config={wagmiConfig} reconnectOnMount={false}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ToastProvider>{node}</ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </WagmiProvider>,
  );

const text = (markup: string): string => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

const snapshot = resolveProtocol(SNAPSHOT_CHAIN_ID, [deployment(SNAPSHOT_CHAIN_ID)]) as DeployedProtocol;
const plan = { steps: [{ label: 'Buy 1 lot', request: { address: CONTRACTS.CapacityExchange, abi: [], functionName: 'buy', args: [] } }] };

describe('the Demo snapshot in the UI', () => {
  it('resolves the recorded deployment as the snapshot network', () => {
    assert.equal(snapshot.status, 'deployed');
    assert.equal(snapshot.network.name, 'Demo snapshot');
  });

  it('shows transaction buttons disabled with the read-only sentence (short in tables), never runnable', () => {
    const big = inApp(<TxButton protocol={snapshot} plan={plan} label="Buy" />);
    assert.match(big, /<button[^>]*disabled=""/);
    assert.ok(text(big).includes(SNAPSHOT_READ_ONLY));
    const small = inApp(<TxButton protocol={snapshot} plan={plan} label="Settle" small />);
    assert.ok(text(small).includes(SNAPSHOT_READ_ONLY_SHORT));
    assert.ok(small.includes(`title="${SNAPSHOT_READ_ONLY.replace(/'/g, '&#x27;')}"`));
    // elsewhere the button keeps its usual reasons
    assert.ok(!text(inApp(<TxButton protocol={localProtocol()} plan={plan} label="Buy" />)).includes(SNAPSHOT_READ_ONLY));
  });

  it('offers the seed accounts to view as, read-only, where a page would ask for a wallet', () => {
    const t = text(inApp(<ConnectPrompt chainId={SNAPSHOT_CHAIN_ID} purpose="see your units" accounts={[13, 11]} />));
    assert.match(t, /Read-only recording/);
    assert.match(t, /View as Indie developer · buyer/);
    assert.match(t, /View as Atlas Robotics · buyer/);
    assert.doesNotMatch(t, /Connect a wallet/);
  });

  it('says what the banner says, and lists the snapshot by name in the selector', () => {
    assert.equal(snapshotBannerText({ recordedAt: '2026-12-03T16:20:00.000Z', block: 1234 }), 'Recorded from a local run of these contracts on 3 Dec 2026, block 1,234. Read-only.');
    assert.equal(networkOptionText(SNAPSHOT_CHAIN_ID, 'Demo snapshot', false), 'Demo snapshot');
    assert.equal(networkOptionText(43113, 'Avalanche Fuji', false), 'Avalanche Fuji · 43113 · no market');
  });

  it("gives the recording's chain time as chain time, and says why it is not the day it was recorded", () => {
    const recordedAt = '2026-12-03T16:10:20.876Z';
    const chainTime = Date.UTC(2026, 11, 5, 13, 10, 1) / 1000;
    assert.equal(snapshotTimeText({ recordedAt, chainTime }), "Pages show that block's chain time, 5 Dec 2026 13:10 UTC: the local chain's clock had been moved ahead of real time.");
    // Recorded the same day: nothing to explain.
    assert.equal(snapshotTimeText({ recordedAt: '2026-12-05T20:00:00.000Z', chainTime }), "Pages show that block's chain time, 5 Dec 2026 13:10 UTC.");
    // The phone form says the same in a parenthesis.
    assert.equal(snapshotTimeText({ recordedAt, chainTime }, 'short'), "Chain time 5 Dec 2026 13:10 UTC (the run's clock ran ahead).");
    assert.equal(snapshotTimeText({ recordedAt: '2026-12-07T09:00:00.000Z', chainTime }, 'short'), "Chain time 5 Dec 2026 13:10 UTC (the run's clock ran behind).");
    assert.equal(snapshotTimeText({ recordedAt: '2026-12-05T20:00:00.000Z', chainTime }, 'short'), 'Chain time 5 Dec 2026 13:10 UTC.');
  });

  it('keeps the caption short on phones, and names the demo accounts fictional and their activity simulated in both forms', () => {
    const manifest = { recordedAt: '2026-12-03T16:10:20.876Z', chainTime: Date.UTC(2026, 11, 5, 13, 10, 1) / 1000 };
    const long = snapshotCaptionText(manifest, 'long', []);
    const short = snapshotCaptionText(manifest, 'short', []);
    assert.equal(
      long,
      "Pages show that block's chain time, 5 Dec 2026 13:10 UTC: the local chain's clock had been moved ahead of real time. Demo accounts are fictional; their activity is simulated. To trade, run the stack locally with pnpm dev.",
    );
    assert.equal(short, "Chain time 5 Dec 2026 13:10 UTC (the run's clock ran ahead). Fictional demo accounts, simulated activity.");
    for (const caption of [long, short]) {
      assert.match(caption, /fictional/i);
      assert.match(caption, /simulated/);
    }
    // about two lines at 390 px, where the long form took five
    assert.ok(short.length <= 110, `${short.length}`);
    // before the manifest loads: no chain time yet
    assert.equal(snapshotCaptionText(undefined, 'short', []), 'Fictional demo accounts, simulated activity.');
    assert.equal(snapshotCaptionText(undefined, 'long', [deployment(43113)]), 'Demo accounts are fictional; their activity is simulated. To trade, connect to Fuji or run the stack locally.');
  });

  it('sends traders to Fuji only where this build has the market there, else to the local stack', () => {
    assert.equal(snapshotTradeText([]), 'To trade, run the stack locally with pnpm dev.');
    const fuji = deployment(43113);
    assert.equal(snapshotTradeText([fuji]), 'To trade, connect to Fuji or run the stack locally.');
    // A record without the market contracts on Fuji does not count.
    assert.equal(snapshotTradeText([{ ...fuji, contracts: {} }]), 'To trade, run the stack locally with pnpm dev.');
  });

  it('renders nothing off the Demo snapshot', () => {
    assert.doesNotMatch(inApp(<SnapshotBanner />), /Demo snapshot|role="note"/);
  });
});
