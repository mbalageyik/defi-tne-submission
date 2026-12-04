/**
 * Deposit and Withdraw on the Wallet page (docs/DESIGN.md §4.12). The market is non-custodial, so there
 * is no balance held for the wallet anywhere else: Deposit is the wallet's own address to receive tokens
 * at (with the test-network faucets and the contracts that take deposits of their own), and Withdraw sends
 * the settlement token from the wallet to another address with one ERC-20 transfer, checked first
 * (lib/wallet.ts `checkSend`).
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Address } from 'viem';
import { FUJI_CHAIN_ID, isLocalChain } from '@tne/sdk';
import { useToken } from '../../lib/chainQueries.js';
import { networkInfo } from '../../lib/chains.js';
import { moneyText } from '../../lib/format.js';
import type { DeployedProtocol } from '../../lib/protocol.js';
import { isSnapshotChain } from '../../lib/snapshot.js';
import { checkSend, contractNames, maxText, planSend } from '../../lib/wallet.js';
import { cx, LABEL, PANEL } from '../atlas/classes.js';
import { LinkArrow } from '../atlas/icons.js';
import { AmountInput } from '../AmountInput.js';
import { CopyButton } from '../CopyButton.js';
import { FaucetButton } from '../Faucet.js';
import { TextField } from '../TextField.js';
import { TxButton } from '../TxButton.js';
import { LINK } from '../use/parts.js';
import { FUJI_AVAX_FAUCET } from '../Wallet.js';

/** The panel's head: the label and one sentence. */
function Head({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <div>
      <h3 className={LABEL}>{label}</h3>
      <p className="mt-2 max-w-prose text-pretty text-ui text-fg-2">{text}</p>
    </div>
  );
}

export function DepositPanel({ protocol, address, symbol, id }: { readonly protocol: DeployedProtocol; readonly address: Address; readonly symbol: string; readonly id?: string }) {
  const network = networkInfo(protocol.chainId).name;
  const recorded = isSnapshotChain(protocol.chainId);
  const test = isLocalChain(protocol.chainId) || protocol.chainId === FUJI_CHAIN_ID;
  const faucet = !!useToken(protocol).data?.faucetLimit;
  return (
    <div id={id} className={cx(PANEL, 'flex min-w-0 flex-col gap-5 p-6')} role="region" aria-label="Deposit">
      <Head label="Deposit" text={`Tokens stay in your own wallet: to deposit, send ${symbol} or gas on ${network} to this address.`} />
      <div className="min-w-0">
        <div className="type-label text-fg-3">Your address on {network}</div>
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-3">
          <span className="min-w-0 break-code font-mono text-ui text-fg" title={address}>
            {address}
          </span>
          <CopyButton text={address} label="Copy address" what="of the connected wallet" />
        </div>
        <p className="mt-2 text-caption text-fg-3">Send only tokens on {network}: tokens sent from another chain do not arrive here.</p>
      </div>
      {test && !recorded ? (
        <div className="flex min-w-0 flex-col gap-2 border-t border-rule pt-4">
          <div className="type-label text-fg-3">Test funds</div>
          {faucet ? (
            <div className="flex flex-wrap items-center gap-3">
              <FaucetButton protocol={protocol} />
              <span className="text-caption text-fg-2">{`mints test ${symbol} (no value) to this wallet`}</span>
            </div>
          ) : null}
          {protocol.chainId === FUJI_CHAIN_ID ? (
            <span className="text-caption text-fg-2">
              Gas: test AVAX from the{' '}
              <a href={FUJI_AVAX_FAUCET} target="_blank" rel="noreferrer" className={LINK}>
                <LinkArrow external>Fuji faucet</LinkArrow>
              </a>
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col gap-1.5 border-t border-rule pt-4 text-caption text-fg-2">
        <span className="type-label text-fg-3">Deposits into contracts</span>
        <span>
          Collateral for selling:{' '}
          <Link to="/provide" className={LINK}>
            <LinkArrow>Provide</LinkArrow>
          </Link>
          {' · '}Shares of the fund:{' '}
          <Link to="/assurance" className={LINK}>
            <LinkArrow>Assurance</LinkArrow>
          </Link>
        </span>
      </div>
    </div>
  );
}

export function WithdrawPanel({
  protocol,
  address,
  balance,
  symbol,
  id,
}: {
  readonly protocol: DeployedProtocol;
  readonly address: Address;
  /** The wallet's settlement-token balance; undefined while it is read. */
  readonly balance: bigint | undefined;
  readonly symbol: string;
  readonly id?: string;
}) {
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const contracts = useMemo(() => contractNames(protocol), [protocol]);
  const check = checkSend({ to, amount, balance, self: address, contracts, symbol });
  const plan = check.ok ? planSend(protocol, check.to, check.amount, symbol) : null;
  // A field shows its error once something is typed in it; the reason by the button says what is missing.
  const toError = !check.ok && check.field === 'to' && to.trim() !== '' ? check.reason : undefined;
  const amountError = !check.ok && check.field === 'amount' && amount.trim() !== '' ? check.reason : undefined;
  return (
    <div id={id} className={cx(PANEL, 'flex min-w-0 flex-col gap-5 p-6')} role="region" aria-label="Withdraw">
      <Head label="Withdraw" text={`Send ${symbol} from your wallet to another address on ${networkInfo(protocol.chainId).name}. Your wallet asks you to confirm it.`} />
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <TextField label="To address" value={to} onChange={setTo} mono placeholder="0x…" error={toError} />
        <AmountInput
          label={`Amount · ${symbol}`}
          value={amount}
          onChange={setAmount}
          unit={symbol}
          error={amountError}
          hint={balance !== undefined ? `Balance ${moneyText(balance)} in ${symbol}` : undefined}
          onMax={balance !== undefined && balance > 0n ? () => setAmount(maxText(balance)) : undefined}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <TxButton
          protocol={protocol}
          plan={plan}
          label="Withdraw"
          variant="ink"
          reason={check.ok ? undefined : check.reason}
          onDone={(ok) => {
            if (ok) setAmount('');
          }}
        />
      </div>
    </div>
  );
}
