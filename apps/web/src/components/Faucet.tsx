/**
 * The tUSDC faucet in the header (test networks: shown when the settlement token is MockUSDC and a
 * wallet is connected, since the faucet mints to the caller). Its own chunk: the transaction runner
 * loads with it, not with the first page.
 */
import { useAccount } from 'wagmi';
import { useToken } from '../lib/chainQueries.js';
import { moneyText } from '../lib/format.js';
import type { DeployedProtocol } from '../lib/protocol.js';
import { shellUsdcAbi } from '../lib/shellAbi.js';
import { useTx } from '../lib/tx.js';
import { buttonClass } from './atlas/classes.js';

export function FaucetButton({ protocol }: { readonly protocol: DeployedProtocol }) {
  const token = useToken(protocol);
  const { address } = useAccount();
  const tx = useTx(protocol);
  const limit = token.data?.faucetLimit;
  // Account-specific: offered once a wallet is connected (the faucet mints to the caller).
  if (!limit || !token.data || !address) return null;
  const amount = `${moneyText(limit).replace(/^\$/, '')} ${token.data.symbol}`;
  return (
    <button
      type="button"
      className={buttonClass('secondary', 'sm')}
      disabled={tx.busy}
      title={`Mint ${amount} (test tokens, no value) to your account`}
      onClick={() =>
        void tx.run({
          steps: [
            {
              label: `Faucet ${amount}`,
              request: { address: protocol.addresses.usdc, abi: shellUsdcAbi, functionName: 'faucet', args: [limit] },
            },
          ],
        })
      }
    >
      {tx.busy ? 'Pending…' : 'Faucet'}
    </button>
  );
}
