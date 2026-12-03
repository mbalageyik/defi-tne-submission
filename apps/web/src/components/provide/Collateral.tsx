/**
 * Collateral (docs/DESIGN.md §9.4): deposited, required, open notional and free with the rule for the
 * provider's kind; deposit (approving CapacityExchange first when needed) and withdraw of the free part.
 */
import { useState } from 'react';
import { ProviderKind } from '@tne/sdk';
import { allowanceText, moneyText, provenanceText } from '../../lib/format.js';
import { parseDecimalInput } from '../../lib/input.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { collateralRuleText, planDeposit, planWithdraw, type ProviderConsole } from '../../lib/provide.js';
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
  return (
    <div className="stack">
      <div className="stats stats--compact">
        <Stat size="m" label={`Deposited · ${symbol}`} value={moneyText(collateral.deposited)} />
        <Stat size="m" label={`Required · ${symbol}`} value={moneyText(collateral.required)} note="max(rate × open notional, minimum)" />
        <Stat size="m" label={`Open notional · ${symbol}`} value={moneyText(collateral.openNotional)} note="resting primary asks and unsettled positions" />
        <Stat size="m" label={`Free · ${symbol}`} value={moneyText(collateral.free)} tone={collateral.free > 0n ? 'ok' : 'neutral'} note="withdrawable now" />
      </div>
      <p className="caption">
        {rule} · {provenanceText({ chainId: protocol.chainId, block: data.head.number, at: data.now })}
      </p>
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
