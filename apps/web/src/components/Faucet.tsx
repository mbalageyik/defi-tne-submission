/**
 * The tUSDC faucet in the chain strip, by the Network selector (in the Menu on phones; test networks:
 * shown when the settlement token is MockUSDC and a wallet is connected, since the faucet mints to the
 * caller). Its own chunk: the transaction runner loads with it, not with the first page.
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
  // money with its unit, as everywhere (docs/DESIGN.md §6.8): "$10,000.00 in tUSDC", never "10,000.00 tUSDC"
  const amount = `${moneyText(limit)} in ${token.data.symbol}`;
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
