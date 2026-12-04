/**
 * Typed access to a deployed protocol for the scripts: addresses from a SPEC §5 deployment document,
 * ABIs from the compiled artifacts (typed by the SDK's generated ABIs), and every write confirmed
 * through `send`, so a failure names the action and the custom error. A caller without compiled
 * artifacts (the keeper's market simulator) passes the SDK's generated ABIs instead.
 */
import { erc20Abi, getContract, maxUint256, type Account, type Address, type Hash, type TransactionReceipt } from 'viem';
import { abiOf, type Abis, type DeployableName } from './artifacts.js';
import { send, type ChainContext } from './chain.js';
import type { Deployment } from './sdk.js';

/** Contract names whose address is recorded under another name in deployment documents. */
const RECORDED_AS: Partial<Record<DeployableName, string>> = { MockUSDC: 'USDC' };

/** Where a Protocol takes each contract's ABI from (default: the compiled artifact). */
export type AbiSource = <N extends DeployableName>(name: N) => Abis[N];

export class Protocol {
  readonly ctx: ChainContext;
  readonly doc: Deployment;
  private readonly abiOf: AbiSource;

  constructor(ctx: ChainContext, doc: Deployment, options: { readonly abis?: AbiSource } = {}) {
    if (doc.chainId !== ctx.chainId) throw new Error(`the deployment is for chain ${doc.chainId}, the RPC serves chain ${ctx.chainId}`);
    this.ctx = ctx;
    this.doc = doc;
    this.abiOf = options.abis ?? abiOf;
  }

  /** The ABI of `name` this protocol uses. */
  abi<N extends DeployableName>(name: N): Abis[N] {
    return this.abiOf(name);
  }

  get chainId(): number {
    return this.ctx.chainId;
  }

  /** Whether the deployment records `name` (a contract name or "USDC"). */
  has(name: string): boolean {
    return this.doc.contracts[RECORDED_AS[name as DeployableName] ?? name] !== undefined;
  }

  /** Address of `name` (a contract name or "USDC") in the deployment. */
  address(name: string): Address {
    const recorded = RECORDED_AS[name as DeployableName] ?? name;
    const a = this.doc.contracts[recorded];
    if (!a) throw new Error(`the chain ${this.chainId} deployment (${this.doc.network}) has no ${recorded}`);
    return a;
  }

  /** Read-only binding of `name` (at its deployed address, or `at`). */
  read<N extends DeployableName>(name: N, at?: Address) {
    return getContract({ address: at ?? this.address(name), abi: this.abiOf(name), client: this.ctx.publicClient });
  }

  /** Binding of `name` whose writes are sent by `account`. */
  as<N extends DeployableName>(name: N, account: Account, at?: Address) {
    return getContract({
      address: at ?? this.address(name),
      abi: this.abiOf(name),
      client: { public: this.ctx.publicClient, wallet: this.ctx.wallet(account) },
    });
  }

  /** The settlement token as a plain ERC-20 (reads). */
  usdc() {
    return getContract({ address: this.address('USDC'), abi: erc20Abi, client: this.ctx.publicClient });
  }

  /** The settlement token as a plain ERC-20 whose writes are sent by `account`. */
  usdcAs(account: Account) {
    return getContract({ address: this.address('USDC'), abi: erc20Abi, client: { public: this.ctx.publicClient, wallet: this.ctx.wallet(account) } });
  }

  /** Sends one transaction and waits for its receipt (see chain.ts `send`). */
  tx(action: string, submit: () => Promise<Hash>): Promise<TransactionReceipt> {
    return send(this.ctx, action, submit);
  }

  /** Approves `spender` for the maximum amount unless the allowance is already effectively unlimited. */
  async approveMax(owner: Account, spender: Address, what: string): Promise<boolean> {
    const allowance = await this.usdc().read.allowance([owner.address, spender]);
    if (allowance >= maxUint256 / 2n) return false;
    await this.tx(`approve ${what}`, () => this.usdcAs(owner).write.approve([spender, maxUint256]));
    return true;
  }
}
