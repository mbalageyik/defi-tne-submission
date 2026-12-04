/**
 * Disclosures the app shows next to market activity. On this build's networks (local devnets and
 * Avalanche Fuji) the trades, orders and makers are the team's fictional demo accounts: the seed script
 * and the market simulator. The line is short, factual and always visible where trades are shown.
 */
import { FUJI_CHAIN_ID, isLocalChain } from '@tne/sdk';
import { isSnapshotChain } from './snapshotReplay.js';

/** Where the activity on `chainId` comes from, or null for a network without simulated activity. */
export function activityDisclosure(chainId: number): string | null {
  if (isSnapshotChain(chainId)) return 'This is a recording of a local devnet: its trades and orders came from fictional demo accounts run by the seed script and the team\'s simulator.';
  if (isLocalChain(chainId)) return 'Trades and orders on this devnet come from fictional demo accounts run by the seed script and the team\'s simulator.';
  if (chainId === FUJI_CHAIN_ID) return 'Trades on this network come from fictional demo accounts run by the team\'s simulator, and from anyone testing with a wallet.';
  return null;
}
