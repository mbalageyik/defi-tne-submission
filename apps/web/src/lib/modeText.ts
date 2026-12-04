/**
 * The deployment mode in words (docs/DESIGN.md §3.2): the footer quotes it on every page and the Network
 * page states it, so neither can claim an L1 on a single chain. A module of its own, so the footer does
 * not pull the Network page's reads (lib/market and the contract ABIs) into the first load;
 * lib/networkInfo.ts re-exports it.
 */
import type { Deployment } from '@tne/sdk';

/** "single": C-Chain only; "l1": the L1 plus C-Chain over ICM; "multichain-local": both chains on this machine. */
export const MODE_TEXT: Readonly<Record<Deployment['mode'], string>> = {
  single: 'Single chain: every contract on this network, no ICM',
  l1: 'T&E Compute L1 with C-Chain over ICM',
  'multichain-local': 'Two local chains standing in for C-Chain and the L1, linked by a mock ICM messenger',
};
