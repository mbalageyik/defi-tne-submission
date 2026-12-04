/** "Act as" a seed account (local devnet): selects it in the demo connector and connects that connector if needed. */
import { useCallback } from 'react';
import { useAccount, useConnect, useConnectors } from 'wagmi';
import { isDemoConnector } from './demoAccounts.js';
import { useSelectedChainId } from './network.js';

export function useActAs(): (index: number) => Promise<void> {
  const connectors = useConnectors();
  const { connector } = useAccount();
  const { connectAsync } = useConnect();
  const chainId = useSelectedChainId();
  return useCallback(
    async (index: number) => {
      const demo = connectors.find((c) => isDemoConnector(c));
      if (!demo || !isDemoConnector(demo)) return;
      demo.selectAccount(index);
      if (!isDemoConnector(connector)) await connectAsync({ connector: demo, chainId: chainId as never });
    },
    [connectors, connector, connectAsync, chainId],
  );
}
