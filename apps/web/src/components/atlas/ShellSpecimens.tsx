/**
 * The gallery's sheet of the shared components (docs/DESIGN.md §3.2), development builds only: figures,
 * statuses, the form fields with their hint, error and Max, the states of §5, a code block that scrolls,
 * the terms list and the toasts of every kind. Demo values written into this file; nothing reads the chain.
 */
import { useState, type ReactNode } from 'react';
import { DRIFT_HOLD_CHIP, providerStatusChip, txChip } from '../../lib/chips.js';
import { ActivityNote } from '../ActivityNote.js';
import { AmountInput } from '../AmountInput.js';
import { CodeBlock } from '../CodeBlock.js';
import { Glossary } from '../Glossary.js';
import { ServiceNotice } from '../ServiceNotice.js';
import { Stat } from '../Stat.js';
import { Command, Empty, ErrorState, Notice } from '../States.js';
import { ChipList } from '../StatusChip.js';
import { SelectField, TextField } from '../TextField.js';
import { ToastRegion, type ToastData } from '../Toast.js';
import { Missing, Price } from '../Value.js';
import { cx, PANEL } from './classes.js';

const TOASTS: readonly ToastData[] = [
  { id: 1, kind: 'pending', title: 'Buy 2 lots of DGT.G1.USE.D2.H.2026-12-05T11', body: 'Step 1 of 2 · Approve tUSDC' },
  { id: 2, kind: 'ok', title: 'Bought 2 lots', body: 'Confirmed in block 1,024', hash: '0x5c1e8a0b3f2d4e6a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c', href: 'https://testnet.snowtrace.io/tx/0x5c1e' },
  { id: 3, kind: 'error', title: 'Buy failed: the ask is no longer fillable', detail: 'OrderNotFillable(41): the maker withdrew collateral after the book was read.' },
  { id: 4, kind: 'info', title: 'Chain time moved 1 h forward', body: '3,600 s · the keeper ran its tick' },
];

const CODE = `curl -N https://<your-gateway>/v1/chat/completions \\
  -H "Authorization: Bearer $TNE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "auto", "stream": true, "messages": [{"role": "user", "content": "Hello, a long line that scrolls inside its box"}]}'`;

function Box({ title, children, className }: { readonly title: string; readonly children: ReactNode; readonly className?: string }) {
  return (
    <div className={cx(PANEL, 'min-w-0 p-5', className)}>
      <p className="type-label mb-4 text-fg-3">{title}</p>
      {children}
    </div>
  );
}

export function ShellSpecimens() {
  const [amount, setAmount] = useState('12.5');
  const [name, setName] = useState('');
  const [hub, setHub] = useState('EUW');
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <Box title="Stat: sizes and tones">
          <div className="grid grid-cols-2 gap-x-6 gap-y-6">
            <Stat label="Fund assets · tUSDC" value="$49,979.28" size="xl" at={1_796_475_840n} className="col-span-2" />
            <Stat label="Last print" value="$4.825" unit="/M dTok" size="m" note="+0.10% on the previous print" />
            <Stat label="Delivered" value="82.00%" size="m" tone="caution" note="18% short" />
            <Stat label="Failed reports" value="1" size="m" tone="critical" />
            <Stat label="Best ask" value={null} size="m" missing="no resting asks" />
          </div>
        </Box>
        <Box title="Statuses, values and the activity line">
          <div className="space-y-4">
            <ChipList chips={[providerStatusChip(1), providerStatusChip(2), providerStatusChip(3), txChip('pending'), txChip('confirmed'), txChip('failed'), DRIFT_HOLD_CHIP]} />
            <p className="text-ui text-fg-2">
              Price <Price value={4_805_000n} kind="transacted" /> · missing <Missing why="no print in this period" />
            </p>
            <ActivityNote chainId={31337} />
          </div>
        </Box>
      </div>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <Box title="Form fields: hint, error, Max, select">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <AmountInput label="Deposit · tUSDC" value={amount} onChange={setAmount} unit="tUSDC" hint="Balance $1,250.00" onMax={() => setAmount('1250')} />
            <AmountInput label="Price" value="4.8" onChange={() => undefined} unit="/M dTok" error="At least $4.805: the primary price floor of this series" />
            <TextField label="Name buyers see" value={name} onChange={setName} placeholder="Lisbon Homelab" hint="Shown in the order book and on the map" />
            <SelectField label="Delivery hub" value={hub} onChange={setHub} options={[{ value: 'USE', label: 'US East' }, { value: 'EUW', label: 'EU West' }, { value: 'TR', label: 'T\u00fcrkiye' }]} />
          </div>
        </Box>
        <Box title="States">
          <div className="space-y-6">
            <Empty label="No series listed">
              The keeper lists hourly series ahead of time on a running stack; start it with <Command>pnpm --filter @tne/keeper start</Command>.
            </Empty>
            <ErrorState label="Could not read the order book" error={new Error('HTTP request failed. Status: 503')} onRetry={() => undefined} />
            <ServiceNotice service="gateway" status={{ state: 'down', base: 'http://127.0.0.1:8787', recheck: () => undefined }} what="Try it sends one chat request through the metering gateway." />
          </div>
        </Box>
      </div>
      <Box title="Notice (inside a page)">
        <Notice kicker="Network" title="Not deployed on Avalanche Fuji (43113)" level={2}>
          <p>
            This build carries no deployment for chain 43113. Run <Command>pnpm --filter @tne/contracts run deploy</Command> and rebuild the app.
          </p>
        </Notice>
      </Box>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <Box title="Code block: scrolls inside its box">
          <CodeBlock label="Shell, streamed" code={CODE} note="export TNE_API_KEY=<the key you signed>" />
        </Box>
        <Box title="Terms on this page">
          <Glossary terms={['dgt', 'lot', 'dtok', 'imbalance']} />
        </Box>
      </div>
      <Box title="Toasts: pending, confirmed, failed, note">
        {/* `translate-x-0` makes this box the containing block of the fixed toast region. */}
        <div className="relative h-160 translate-x-0 overflow-hidden rounded-sm bg-inset">
          <ToastRegion toasts={TOASTS} onDismiss={() => undefined} />
        </div>
      </Box>
    </div>
  );
}
