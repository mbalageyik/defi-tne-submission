/**
 * Collateral (docs/DESIGN.md §9.4): deposited, required, open notional, default exposure and free with
 * the rule for the provider's kind, what resting primary asks need to fill in full; deposit (approving
 * CapacityExchange first when needed) and withdraw of the free part.
 */
import { useState } from 'react';
import { ProviderKind } from '@tne/sdk';
import { allowanceText, bpsText, moneyText, priceText, provenanceText } from '../../lib/format.js';
import { parseDecimalInput } from '../../lib/input.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { collateralRuleText, collateralToFill, planDeposit, planWithdraw, type ProviderConsole } from '../../lib/provide.js';
import { AmountInput } from '../AmountInput.js';
import { Stat } from '../Stat.js';
import { TxButton } from '../TxButton.js';

const plain = (amount: bigint): string => moneyText(amount).replace(/^\$/, '').replace(/,/g, '');

export function CollateralPanel({ protocol, data, symbol }: { readonly protocol: DeployedProtocol; readonly data: ProviderConsole; readonly symbol: string }) {
  const [depositText, setDepositText] = useState('');
  const [withdrawText, setWithdrawText] = useState('');
  const deposit = parseDecimalInput(depositText, 6);
  const withdraw = parseDecimalInput(withdrawText, 6);
  const { collateral, params, provider } = data;
  const dep = planDeposit(protocol, { amount: deposit.value, balance: data.balance, allowance: data.allowance, symbol });
  const wd = planWithdraw(protocol, { amount: withdraw.value, free: collateral.free });
  const rule = provider
    ? `${provider.kind === ProviderKind.DataCenter ? 'Data center' : 'Local'} rule: ${collateralRuleText(provider.kind, params)}`
    : `Local: ${collateralRuleText(ProviderKind.Local, params)} · Data center: ${collateralRuleText(ProviderKind.DataCenter, params)}`;
  const toFill = collateralToFill(data);
  const exposed = collateral.exposureKnown;
  return (
    <div className="stack">
      <div className="stats stats--compact">
        <Stat size="m" label={`Deposited · ${symbol}`} value={moneyText(collateral.deposited)} />
        <Stat
          size="m"
          label={`Required · ${symbol}`}
          value={moneyText(collateral.required)}
          note={exposed ? 'max(minimum, rate × open notional, default exposure)' : 'max(rate × open notional, minimum)'}
        />
        <Stat size="m" label={`Open notional · ${symbol}`} value={moneyText(collateral.openNotional)} note="resting primary asks and unsettled positions" />
        {exposed ? (
          <Stat size="m" label={`Default exposure · ${symbol}`} value={moneyText(collateral.exposure)} note="of filled positions, until they settle" />
        ) : null}
        <Stat size="m" label={`Free · ${symbol}`} value={moneyText(collateral.free)} tone={collateral.free > 0n ? 'ok' : 'neutral'} note="withdrawable now" />
      </div>
      <p className="caption">
        {rule} · {provenanceText({ chainId: protocol.chainId, block: data.head.number, at: data.now })}
      </p>
      {exposed ? (
        <p className="caption">
          Required is the largest of the minimum for your kind, a share of open notional, and the default exposure of your filled
          primary positions: what a total default would owe their buyers at the reference price of each key. A fill of n lots at
          price P adds n × lot dTok × (max(0, R - P) + max({bpsText(params.adderAlphaBps).replace(/\.00%$/, '%')} × R, {priceText(params.adderFloor)}) +
          $0.000001) per M dTok, released when the position settles; buyers cannot fill an ask whose exposure your collateral does
          not cover. Only the free part withdraws.
        </p>
      ) : null}
      {toFill ? (
        <div className={toFill.shortfall > 0n ? 'reason reason--critical' : 'reason'} role="status">
          {toFill.shortfall > 0n
            ? `For buyers to fill all ${toFill.asks === 1 ? 'of your resting primary ask' : `${toFill.asks} of your resting primary asks`} at today's reference prices, collateral must reach ${moneyText(toFill.needed)}: deposit ${moneyText(toFill.shortfall)} more.`
            : `Your collateral covers fills of all your resting primary asks at today's reference prices (${moneyText(toFill.needed)} needed).`}
        </div>
      ) : null}
      <div className="provide-forms">
        <div className="ticket stack">
          <AmountInput
            label={`Deposit · ${symbol}`}
            value={depositText}
            onChange={setDepositText}
            unit={symbol}
            error={deposit.error}
            hint={`balance ${moneyText(data.balance)} · allowance ${allowanceText(data.allowance)}`}
            onMax={data.balance > 0n ? () => setDepositText(plain(data.balance)) : undefined}
            placeholder="0.00"
          />
          <TxButton protocol={protocol} label={dep.plan && dep.plan.steps.length > 1 ? 'Approve and deposit' : 'Deposit'} plan={dep.plan} reason={deposit.error ?? dep.reason} />
        </div>
        <div className="ticket stack">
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
          <TxButton protocol={protocol} variant="secondary" label="Withdraw" plan={wd.plan} reason={withdraw.error ?? wd.reason} />
        </div>
      </div>
    </div>
  );
}
