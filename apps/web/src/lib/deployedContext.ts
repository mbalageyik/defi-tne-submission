/**
 * The deployed protocol of the selected network, provided by <ProtocolGate> to the pages it renders
 * (a page under the gate never sees a missing deployment).
 */
import { createContext, useContext } from 'react';
import type { DeployedProtocol } from './protocol.js';

export const DeployedContext = createContext<DeployedProtocol | null>(null);

export function useDeployed(): DeployedProtocol {
  const protocol = useContext(DeployedContext);
  if (!protocol) throw new Error('useDeployed must be used under <ProtocolGate>');
  return protocol;
}
