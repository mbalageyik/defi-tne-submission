/**
 * A scripted stand-in for the viem PublicClient the Provide, Use, Desk, Index, Assurance and Network
 * loaders use. readContract answers from a table keyed by contract name, then function name: an
 * answer is a value, or a function of the call's arguments. Names come from the fixture deployment
 * (CONTRACTS) plus any extra named addresses (feeds, a mirror). getLogs filters a list of decoded logs
 * by address, event name and block range; getBlock serves the head and numbered blocks; getCode and
 * getChainId answer from the script. A read the script does not cover throws, naming it, and every
 * call is recorded so tests can check what was read.
 */
import type { Address, Hex, PublicClient } from 'viem';
import type { EventLog } from '../src/lib/logs.js';
import { CONTRACTS } from './fixtures.js';

/** A value, or a function of the call's arguments that returns one (or throws, like a revert). */
export type Answer = unknown;

export interface Script {
  readonly head: { readonly number: bigint; readonly timestamp: bigint };
  /** Answers by contract name, then function name. */
  readonly reads: Readonly<Record<string, Readonly<Record<string, Answer>>>>;
  /** More contract names by address, beside the fixture deployment's. */
  readonly names?: Readonly<Record<string, Address>>;
  readonly logs?: readonly EventLog[];
  /** Bytecode by contract name; a name without an entry has none. */
  readonly code?: Readonly<Record<string, Hex>>;
  readonly chainId?: number;
  /** Timestamps of numbered blocks (default: 2 s per block before the head). */
  readonly blockTimes?: ReadonlyMap<bigint, bigint>;
}

export const blockHash = (n: bigint): Hex => `0x${n.toString(16).padStart(64, '0')}` as Hex;

export function scriptedClient(script: Script): { client: PublicClient; calls: string[] } {
  const calls: string[] = [];
  const named: Record<string, Address> = { ...CONTRACTS, ...script.names };
  const nameOf = (address: string): string => {
    const hit = Object.entries(named).find(([, a]) => a.toLowerCase() === address.toLowerCase());
    if (!hit) throw new Error(`scripted chain: no contract at ${address}`);
    return hit[0];
  };
  const timeOf = (n: bigint): bigint => script.blockTimes?.get(n) ?? script.head.timestamp - (script.head.number - n) * 2n;

  const client = {
    async readContract({ address, functionName, args = [] }: { address: Address; functionName: string; args?: readonly unknown[] }): Promise<unknown> {
      const name = nameOf(address);
      calls.push(`${name}.${functionName}`);
      const table = script.reads[name];
      if (!table || !(functionName in table)) throw new Error(`scripted chain: ${name}.${functionName} is not scripted`);
      const answer = table[functionName];
      return typeof answer === 'function' ? (answer as (a: readonly unknown[]) => unknown)(args) : answer;
    },
    async getBlock(args: { blockTag?: string; blockNumber?: bigint }) {
      calls.push('getBlock');
      const n = args.blockNumber ?? script.head.number;
      if (n > script.head.number) throw new Error(`no block ${n}`);
      return { number: n, hash: blockHash(n), timestamp: n === script.head.number ? script.head.timestamp : timeOf(n) };
    },
    async getBlockNumber() {
      return script.head.number;
    },
    async getLogs({ address, events, fromBlock, toBlock }: { address: Address; events: readonly { name: string }[]; fromBlock: bigint; toBlock: bigint }) {
      calls.push('getLogs');
      const names = new Set(events.map((e) => e.name));
      return (script.logs ?? []).filter(
        (l) => l.address.toLowerCase() === address.toLowerCase() && names.has(l.eventName) && l.blockNumber >= fromBlock && l.blockNumber <= toBlock,
      );
    },
    async getCode({ address }: { address: Address }) {
      calls.push('getCode');
      return script.code?.[nameOf(address)];
    },
    async getChainId() {
      calls.push('getChainId');
      return script.chainId ?? 31337;
    },
  };
  return { client: client as unknown as PublicClient, calls };
}

let nextLogIndex = 0;

/** A decoded log of `eventName` emitted by `address` at `blockNumber`, with a unique log index and hash. */
export function eventLog(address: Address, eventName: string, blockNumber: bigint, args: Readonly<Record<string, unknown>>): EventLog {
  const i = nextLogIndex++;
  return {
    eventName,
    args,
    address,
    blockNumber,
    blockHash: blockHash(blockNumber),
    logIndex: i,
    transactionHash: `0x${(i + 1).toString(16).padStart(64, '0')}` as Hex,
  };
}

/** An answer that reverts with `message`. */
export const reverts =
  (message: string) =>
  (): never => {
    throw new Error(message);
  };
