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
import { snapshotBannerText } from '../src/components/SnapshotBanner.js';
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

  it('says what the banner says, and lists the snapshot as read-only in the selector', () => {
    assert.equal(snapshotBannerText({ recordedAt: '2026-12-03T16:20:00.000Z', block: 1234 }), 'Recorded from a local run of these contracts on 3 Dec 2026, block 1,234. Read-only.');
    assert.equal(networkOptionText(SNAPSHOT_CHAIN_ID, 'Demo snapshot', false), 'Demo snapshot · read-only');
    assert.equal(networkOptionText(43113, 'Avalanche Fuji', false), 'Avalanche Fuji · 43113 · no market');
  });
});
