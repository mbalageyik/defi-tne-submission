/**
 * Collateral (docs/DESIGN.md §4.6): free (what withdraws now) as the lead figure, then deposited,
 * required, open notional and default exposure; a bar of the deposit split into what backs open sales
 * and what is free, with what the resting primary asks need to fill in full; the rule for the
 * provider's kind; deposit (approving CapacityExchange first when needed) and withdraw of the free part.
 */
import { useState } from 'react';
import { ProviderKind } from '@tne/sdk';
import { allowanceText, bpsText, moneyText, priceText, provenanceText } from '../../lib/format.js';
import { parseDecimalInput } from '../../lib/input.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { collateralRuleText, collateralToFill, planDeposit, planWithdraw, type ProviderConsole } from '../../lib/provide.js';
import { cx, PANEL } from '../atlas/classes.js';
import { Chevron } from '../atlas/icons.js';
import { StatStrip } from '../atlas/StatStrip.js';
import { useMinWidth } from '../atlas/useMediaQuery.js';
import { AmountInput } from '../AmountInput.js';
import { Stat } from '../Stat.js';
import { TxButton } from '../TxButton.js';
import { MINUS, NBSP } from '../atlas/tokens.js';
import { CaptionLine, CautionText, glueLast, KeepTail } from '../use/parts.js';

const plain = (amount: bigint): string => moneyText(amount).replace(/^\$/, '').replace(/,/g, '');

/** The parts of the collateral bar, as shares (0 to 1) of its full length. */
export interface CollateralBar {
  /** Deposit that backs open sales (the required part, up to what is deposited). */
  readonly locked: number;
  /** Deposit above the requirement: withdrawable. */
  readonly free: number;
  /** Requirement the deposit does not cover. */
  readonly short: number;
  /** Where the asks' fill requirement sits, when it is above the current requirement. */
  readonly needed: number | null;
}

/**
 * Splits the bar: its length is the largest of deposited, required and what the resting asks need to
 * fill; locked is the required part the deposit covers, free the rest of the deposit, short the
 * required part it does not cover.
 */
export function collateralBar(c: { readonly deposited: bigint; readonly required: bigint }, needed: bigint | undefined): CollateralBar {
  const max = [c.deposited, c.required, needed ?? 0n].reduce((m, v) => (v > m ? v : m), 0n);
  if (max === 0n) return { locked: 0, free: 0, short: 0, needed: null };
  const share = (v: bigint): number => Number((v * 1_000_000n) / max) / 1_000_000;
  const locked = c.required < c.deposited ? c.required : c.deposited;
  return {
    locked: share(locked),
    free: share(c.deposited - locked),
    short: share(c.required > c.deposited ? c.required - c.deposited : 0n),
    needed: needed !== undefined && needed > c.required ? share(needed) : null,
  };
}

const HATCH = { backgroundImage: 'repeating-linear-gradient(135deg, var(--a-caution-mark) 0 1.5px, transparent 1.5px 5px)' } as const;

/**
 * The deposit as a bar: locked (ink), free (light, outlined), short (caution hatch), and the asks' need as
 * a dashed caution tick. Under it a scale like a map's: end ticks, $0 on the left and the bar's full
 * length on the right. With nothing deposited or required the bar is an empty track and has no scale.
 */
function Bar({ bar, label, full }: { readonly bar: CollateralBar; readonly label: string; readonly full: bigint }) {
  const pct = (v: number): string => `${(v * 100).toFixed(3)}%`;
  const empty = full === 0n;
  return (
    <div className="min-w-0">
      <div role="img" aria-label={label} className={cx('relative h-4 w-full', empty && 'border border-dashed border-edge')}>
        <div className="flex h-full w-full">
          {bar.locked > 0 ? <div className="h-full bg-fg" style={{ width: pct(bar.locked) }} /> : null}
          {bar.free > 0 ? <div className="h-full border border-edge bg-inset" style={{ width: pct(bar.free) }} /> : null}
          {bar.short > 0 ? <div className="h-full border border-caution-mark bg-caution-wash" style={{ width: pct(bar.short), ...HATCH }} /> : null}
        </div>
        {bar.needed !== null ? <div className="absolute -top-1.5 -bottom-1.5 border-l-2 border-dashed border-caution-mark" style={{ left: `calc(${pct(bar.needed)} - 1px)` }} /> : null}
      </div>
      {empty ? null : (
        <div aria-hidden="true" className="mt-1.5">
          <div className="h-1.5 border-x border-b border-edge" />
          <div className="mt-1 flex justify-between gap-4 font-mono text-label text-fg-3">
            <span>$0</span>
            <span>{moneyText(full)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function Swatch({ kind }: { readonly kind: 'locked' | 'free' | 'short' | 'needed' }) {
  if (kind === 'needed') return <span aria-hidden="true" className="inline-block h-3.5 w-0 shrink-0 border-l-2 border-dashed border-caution-mark" />;
  return (
    <span
      aria-hidden="true"
      className={cx('inline-block size-3 shrink-0', kind === 'locked' && 'bg-fg', kind === 'free' && 'border border-edge bg-inset', kind === 'short' && 'border border-caution-mark bg-caution-wash')}
      style={kind === 'short' ? HATCH : undefined}
    />
  );
}

export function CollateralPanel({ protocol, data, symbol, primary = true }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole; readonly symbol: string; readonly primary?: boolean }) {
  const [depositText, setDepositText] = useState('');
  const [withdrawText, setWithdrawText] = useState('');
  // Phones: the forms are one column and their buttons span it.
  const phone = !useMinWidth('md', true);
  const deposit = parseDecimalInput(depositText, 6);
  const withdraw = parseDecimalInput(withdrawText, 6);
  const { collateral, params, provider } = data;
  const dep = planDeposit(protocol, { amount: deposit.value, balance: data.balance, allowance: data.allowance, symbol });
  const wd = planWithdraw(protocol, { amount: withdraw.value, free: collateral.free });
  // The rule for the provider's kind, or both kinds before registering: each ends on "at least $…" as one piece.
  const rules = provider
    ? [`${provider.kind === ProviderKind.DataCenter ? 'Data center' : 'Local'} rule: ${collateralRuleText(provider.kind, params)}`]
    : [`Local: ${collateralRuleText(ProviderKind.Local, params)}`, `Data center: ${collateralRuleText(ProviderKind.DataCenter, params)}`];
  const toFill = collateralToFill(data);
  const exposed = collateral.exposureKnown;
  const bar = collateralBar(collateral, toFill?.needed);
  const full = [collateral.deposited, collateral.required, toFill?.needed ?? 0n].reduce((m, v) => (v > m ? v : m), 0n);
  const shortBy = collateral.required > collateral.deposited ? collateral.required - collateral.deposited : 0n;
  const unlimited = allowanceText(data.allowance) === 'unlimited';
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <StatStrip lead label="Collateral figures">
        <Stat size="xl" label="Free" value={moneyText(collateral.free)} unit={symbol} note={glueLast('withdrawable now')} />
        <Stat size="m" label="Deposited" value={moneyText(collateral.deposited)} unit={symbol} note={glueLast('CapacityExchange holds it')} />
        <Stat
          size="m"
          label="Required"
          value={moneyText(collateral.required)}
          unit={symbol}
          note={glueLast(exposed ? 'max(minimum, rate × open notional, default exposure)' : 'max(rate × open notional, minimum)')}
        />
        <Stat size="m" label="Open notional" value={moneyText(collateral.openNotional)} unit={symbol} note={glueLast('resting primary asks and unsettled positions')} />
        {exposed ? <Stat size="m" label="Default exposure" value={moneyText(collateral.exposure)} unit={symbol} note={glueLast('of filled positions, until they settle')} /> : null}
      </StatStrip>

      <div className="min-w-0">
        <Bar
          bar={bar}
          full={full}
          label={
            full === 0n
              ? 'Collateral: nothing deposited and nothing required yet.'
              : `Collateral: ${moneyText(collateral.deposited)} deposited, ${moneyText(collateral.required)} required, ${moneyText(collateral.free)} free${
                  shortBy > 0n ? `, ${moneyText(shortBy)} short` : ''
                }${toFill && toFill.needed > collateral.required ? `; the resting asks need ${moneyText(toFill.needed)} to fill` : ''}.`
          }
        />
        <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-caption text-fg-2">
          {full === 0n ? (
            <li>Nothing deposited and nothing required yet: a deposit fills the bar.</li>
          ) : (
            <>
              <li className="inline-flex items-center gap-2">
                <Swatch kind="locked" />
                backs open sales {moneyText(collateral.required < collateral.deposited ? collateral.required : collateral.deposited)}
              </li>
              <li className="inline-flex items-center gap-2">
                <Swatch kind="free" />
                free {moneyText(collateral.free)}
              </li>
            </>
          )}
          {shortBy > 0n ? (
            <li className="inline-flex items-center gap-2 text-caution">
              <Swatch kind="short" />
              required, not deposited {moneyText(shortBy)}
            </li>
          ) : null}
          {bar.needed !== null && toFill ? (
            <li className="inline-flex items-center gap-2 text-caution">
              <Swatch kind="needed" />
              your asks need {moneyText(toFill.needed)} to fill
            </li>
          ) : null}
        </ul>
        <p className="mt-3 max-w-none text-caption text-fg-3">
          {rules.map((r) => (
            <span key={r}>
              <KeepTail text={r} words={3} />
              {`${NBSP}· `}
            </span>
          ))}
          <CaptionLine text={provenanceText({ chainId: protocol.chainId, block: data.head.number, at: data.now })} />
        </p>
      </div>

      {toFill ? (
        <p role="status" className="max-w-prose text-ui text-fg">
          {toFill.shortfall > 0n ? (
            <CautionText>
              For buyers to fill all {toFill.asks === 1 ? 'of your resting primary ask' : `${toFill.asks} of your resting primary asks`} at today's reference prices, collateral must reach{' '}
              {moneyText(toFill.needed)}: deposit {moneyText(toFill.shortfall)} more.
            </CautionText>
          ) : (
            `Your collateral covers fills of all your resting primary asks at today's reference prices (${moneyText(toFill.needed)} needed).`
          )}
        </p>
      ) : null}

      {exposed ? (
        <details className="group max-w-prose">
          <summary className="inline-flex cursor-pointer list-none items-center gap-2 text-ui text-fg max-md:min-h-11 [&::-webkit-details-marker]:hidden">
            <Chevron className="transition-transform duration-200 ease-atlas group-open:rotate-180" />
            How the requirement counts default exposure
          </summary>
          <p className="mt-2 text-caption text-fg-2">
            Required is the largest of the minimum for your kind, a share of open notional, and the default exposure of your filled
            primary positions: what a total default would owe their buyers at the reference price of each key. A fill of n lots at
            price P adds n × lot dTok × (max(0, R {MINUS} P) + max({bpsText(params.adderAlphaBps).replace(/\.00%$/, '%')} × R, {priceText(params.adderFloor)}) +
            $0.000001) per M dTok, released when the position settles; buyers cannot fill an ask whose exposure your collateral does
            not cover. Only the free part{NBSP}withdraws.
          </p>
        </details>
      ) : null}

      <div className="grid min-w-0 gap-6 md:grid-cols-2">
        <div className={cx(PANEL, 'flex min-w-0 flex-col gap-4 p-5 md:p-6')}>
          <AmountInput
            label={`Deposit · ${symbol}`}
            value={depositText}
            onChange={setDepositText}
            unit={symbol}
            error={deposit.error}
            hint={`balance ${moneyText(data.balance)}`}
            onMax={data.balance > 0n ? () => setDepositText(plain(data.balance)) : undefined}
            placeholder="0.00"
          />
          {unlimited ? (
            <p className="max-w-none text-caption">
              <CautionText>{`unlimited approval to CapacityExchange${NBSP}· you can revoke it in your${NBSP}wallet`}</CautionText>
            </p>
          ) : (
            <p className="max-w-none text-caption text-fg-3">allowance to CapacityExchange {allowanceText(data.allowance)}: a deposit above it approves first</p>
          )}
          <TxButton
            protocol={protocol}
            variant={primary ? 'primary' : 'secondary'}
            label={dep.plan && dep.plan.steps.length > 1 ? 'Approve and deposit' : 'Deposit'}
            plan={dep.plan}
            reason={deposit.error ?? dep.reason}
            block={phone}
          />
        </div>
        <div className={cx(PANEL, 'flex min-w-0 flex-col gap-4 p-5 md:p-6')}>
          <AmountInput
            label={`Withdraw · ${symbol}`}
            value={withdrawText}
            onChange={setWithdrawText}
            unit={symbol}
            error={withdraw.error}
            hint={`free ${moneyText(collateral.free)}`}
            onMax={collateral.free > 0n ? () => setWithdrawText(plain(collateral.free)) : undefined}
            placeholder="0.00"
          />
          <p className="max-w-none text-caption text-fg-3">Only the free part withdraws; the rest backs your open sales until they settle.</p>
          <TxButton protocol={protocol} variant="secondary" label="Withdraw" plan={wd.plan} reason={withdraw.error ?? wd.reason} block={phone} />
        </div>
      </div>
    </div>
  );
}
