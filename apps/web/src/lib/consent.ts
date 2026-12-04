/**
 * Consent and execution signatures for the Commitment Desk (ICommitmentDesk.submitConsent and
 * confirmExecution): the instrument's consent authority signs EIP-712 messages (@tne/sdk eip712) and
 * anyone relays them. Who can sign here: the connected wallet when it is the authority, or, on the
 * local devnet, the seed's consent authority, a demo key the local node holds, labelled simulated
 * everywhere it appears. A signature is checked against the authority before it is offered for relay.
 */
import { createWalletClient, http, type Address, type Hex, type TypedDataDefinition } from 'viem';
import {
  commitmentDeskDomain,
  consentTypedData,
  executionTypedData,
  isLocalChain,
  recoverConsentSigner,
  recoverExecutionSigner,
  type ConsentMessage,
  type ExecutionMessage,
} from '@tne/sdk';
import { demoAccountOf } from './demoAccounts.js';
import { isSnapshotChain } from './snapshotReplay.js';

export type AuthorityMode =
  /** The connected wallet is the instrument's consent authority. */
  | { readonly kind: 'wallet' }
  /** Local devnet: the seed's consent authority, signed by the local node (simulated). */
  | { readonly kind: 'simulated'; readonly name: string; readonly index: number }
  /** Someone else holds the key: they sign, anyone relays. */
  | { readonly kind: 'external'; readonly reason: string };

/**
 * Who can sign for `authority` in this session. On the Demo snapshot, a recording of a local devnet, the
 * seed's authority reads as simulated too, so the recording labels it as the devnet does (nothing is
 * signed there: every action is read-only).
 */
export function authorityMode(chainId: number, authority: Address | null, account: Address | undefined): AuthorityMode {
  if (authority === null) return { kind: 'external', reason: 'No consent authority is set for this instrument' };
  if (account && account.toLowerCase() === authority.toLowerCase()) return { kind: 'wallet' };
  const demo = demoAccountOf(authority);
  if ((isLocalChain(chainId) || isSnapshotChain(chainId)) && demo?.role === 'consentAuthority') return { kind: 'simulated', name: demo.name, index: demo.index };
  return { kind: 'external', reason: `Only the consent authority ${authority} signs; anyone can relay its signature` };
}

/** Signs EIP-712 typed data (the connected wallet, or the local node for a simulated authority). */
export type TypedDataSigner = (typedData: TypedDataDefinition) => Promise<Hex>;

/**
 * A signer that asks the node at `rpcUrl` to sign as `account` (eth_signTypedData_v4): the local devnet's
 * Hardhat node holds the keys of the public test mnemonic. Never used on a public network.
 */
export function nodeSigner(rpcUrl: string, account: Address): TypedDataSigner {
  const wallet = createWalletClient({ account, transport: http(rpcUrl) });
  return (typedData) => wallet.signTypedData({ account, ...(typedData as TypedDataDefinition) } as Parameters<typeof wallet.signTypedData>[0]);
}

export interface SignedConsent {
  readonly message: ConsentMessage;
  readonly signature: Hex;
}

export interface SignedExecution {
  readonly message: ExecutionMessage;
  readonly signature: Hex;
}

export class WrongSignerError extends Error {
  constructor(
    readonly signer: Address,
    readonly authority: Address,
  ) {
    super(`the signature recovers to ${signer}, not the consent authority ${authority}`);
    this.name = 'WrongSignerError';
  }
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Signs a consent decision for the desk at `desk` and checks it recovers to `authority`. */
export async function signConsentDecision(
  sign: TypedDataSigner,
  chainId: number,
  desk: Address,
  authority: Address,
  message: ConsentMessage,
): Promise<SignedConsent> {
  const domain = commitmentDeskDomain(chainId, desk);
  const signature = await sign(consentTypedData(domain, message) as unknown as TypedDataDefinition);
  const signer = await recoverConsentSigner(domain, message, signature);
  if (!same(signer, authority)) throw new WrongSignerError(signer, authority);
  return { message, signature };
}

/** Signs an execution confirmation for the desk at `desk` and checks it recovers to `authority`. */
export async function signExecutionConfirmation(
  sign: TypedDataSigner,
  chainId: number,
  desk: Address,
  authority: Address,
  message: ExecutionMessage,
): Promise<SignedExecution> {
  const domain = commitmentDeskDomain(chainId, desk);
  const signature = await sign(executionTypedData(domain, message) as unknown as TypedDataDefinition);
  const signer = await recoverExecutionSigner(domain, message, signature);
  if (!same(signer, authority)) throw new WrongSignerError(signer, authority);
  return { message, signature };
}
