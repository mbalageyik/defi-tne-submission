/**
 * The settlement-token calls the app shell makes on every page: symbol, decimals and the faucet limit
 * (footer and header), and faucet() with the error it can revert with. The items are copied verbatim
 * from @tne/sdk's mockUsdcAbi (test/shellAbi.test.ts keeps them equal), so the first load does not
 * carry every contract's ABI; the pages load those with their own code.
 */
export const shellUsdcAbi = [
  { type: 'function', name: 'FAUCET_LIMIT', inputs: [], outputs: [{ name: '', type: 'uint256', internalType: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'decimals', inputs: [], outputs: [{ name: '', type: 'uint8', internalType: 'uint8' }], stateMutability: 'pure' },
  { type: 'function', name: 'faucet', inputs: [{ name: 'amount', type: 'uint256', internalType: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
  { type: 'function', name: 'symbol', inputs: [], outputs: [{ name: '', type: 'string', internalType: 'string' }], stateMutability: 'view' },
  {
    type: 'error',
    name: 'InvalidFaucetAmount',
    inputs: [
      { name: 'requested', type: 'uint256', internalType: 'uint256' },
      { name: 'limit', type: 'uint256', internalType: 'uint256' },
    ],
  },
] as const;
