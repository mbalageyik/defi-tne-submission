/**
 * Transaction helpers shared by the services and the web app: the viem chain for a deployment, the
 * custom error name of a reverted call, and one error type for failed writes whose message is the
 * first line of viem's short message (never a multi-kilobyte dump). Browser-safe.
 */
import { BaseError, ContractFunctionRevertedError, defineChain, type Chain, type Hex } from 'viem';
import { deploymentChain, getChain, withRpcUrl } from './chains.js';
import type { Deployment } from './deployments.js';

/**
 * The viem chain of a deployment with `rpcUrl` as its RPC: the SDK's own definition, else the chain the
 * record describes (`Deployment.chain`, e.g. our Avalanche L1), else a minimal definition.
 */
export function chainForDeployment(deployment: Deployment, rpcUrl: string): Chain {
  const known = getChain(deployment.chainId) ?? deploymentChain(deployment);
  if (known) return withRpcUrl(known, rpcUrl);
  return withRpcUrl(
    defineChain({
      id: deployment.chainId,
      name: deployment.network,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: [rpcUrl] } },
    }),
    rpcUrl,
  );
}

/** The custom error name a contract call reverted with (e.g. "ReportExists"), if viem decoded one. */
export function revertErrorName(error: unknown): string | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined;
}

/** The decoded arguments of the custom error, if any. */
export function revertErrorArgs(error: unknown): readonly unknown[] | undefined {
  if (!(error instanceof BaseError)) return undefined;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? revert.data?.args : undefined;
}

/** First line of an error's message (viem's shortMessage when present). */
export function errorSummary(error: unknown): string {
  if (error instanceof BaseError) return error.shortMessage.split('\n')[0] ?? error.name;
  if (error instanceof Error) {
    const short = (error as { shortMessage?: unknown }).shortMessage;
    return (typeof short === 'string' ? short : error.message).split('\n')[0] ?? error.name;
  }
  return String(error);
}

/** A failed transaction or simulation; `errorName` is the decoded custom error, `hash` set once sent. */
export class TxError extends Error {
  readonly errorName: string | undefined;
  readonly hash: Hex | undefined;

  constructor(message: string, options: { readonly errorName?: string | undefined; readonly hash?: Hex | undefined; readonly cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'TxError';
    this.errorName = options.errorName;
    this.hash = options.hash;
  }
}

/** Wraps any write error as a TxError whose message starts with `action` ("settleSeller(3, 0xab…)"). */
export function toTxError(error: unknown, action: string, hash?: Hex): TxError {
  if (error instanceof TxError) return error;
  const errorName = revertErrorName(error);
  const args = revertErrorArgs(error);
  const detail = errorName ? `${errorName}${args && args.length > 0 ? `(${args.map(String).join(', ')})` : ''}` : errorSummary(error);
  return new TxError(`${action} failed: ${detail}`, { errorName, hash, cause: error });
}
