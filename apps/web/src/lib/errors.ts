/**
 * Failed calls in plain words (docs/DESIGN.md §7): the decoded custom error becomes a sentence that
 * says what happened, with the error name in brackets; the raw first line stays available as detail.
 * Errors whose meaning depends on the call or on their arguments (a maker's collateral at a buy, an
 * empty exit window, a delisting that a match overtook) are worded for that case. Gateway refusals
 * (lib/gateway.ts GatewayError) are worded by their code.
 */
import { BaseError, UserRejectedRequestError } from 'viem';
import { errorSummary, revertErrorArgs, revertErrorName, shortAddress, SliceState } from '@tne/sdk';
import { moneyText, priceText, timeText } from './format.js';

const PLAIN: Readonly<Record<string, string>> = {
  TradingClosed: 'Trading in this series has closed',
  InvalidPrice: 'The price must be above zero and a multiple of the series tick',
  BelowMinLots: 'The order is below the series minimum',
  InsufficientRemaining: 'The order has fewer lots left than requested',
  SellerIneligible: 'This account may not sell this series (registry grade, hub or data class)',
  InsufficientCollateral:
    'Collateral does not cover the requirement: the largest of the minimum, a share of open notional and the default exposure of filled positions',
  SelfTrade: 'An order cannot be filled by its own maker',
  OrderInactive: 'The order is no longer on the book',
  UnknownOrder: 'There is no such order',
  NotMaker: 'Only the maker can cancel this order',
  WrongSide: 'That order is on the other side of the book',
  WindowNotEnded: 'The delivery window has not ended',
  NoPosition: 'This seller has no position in the series',
  AlreadySettled: 'This seller is already settled',
  ReportPending: 'The delivery report is pending and the grace period is still running',
  NotFinalized: 'The series is not finalized yet',
  SlippageExceeded: 'The cost is above the maximum you accepted',
  ZeroAmount: 'The amount must be above zero',
  EnforcedPause: 'Trading is paused by governance',
  NoReferencePrice: 'This index key has no reference price yet (no index value, no governance value): primary trading waits for one',
  PriceBelowReference: 'Primary prices must be at least 70% of the reference price of the index key',
  InvalidParams: 'These market parameters are outside their hard caps',
  ERC20InsufficientBalance: 'The token balance is too low',
  ERC20InsufficientAllowance: 'The token allowance is too low; approve first',
  ERC1155InsufficientBalance: 'This account holds fewer units than requested',
  ERC1155MissingApprovalForAll: 'The market contract is not approved to move these units',
  InvalidFaucetAmount: 'A faucet request must be between 1 and 10,000 tokens',
  AccessControlUnauthorizedAccount: 'This account does not have the role this action needs',
  UnknownSeries: 'There is no such series',
  ReportExists: 'A report for this seller is already in',
  NotRegistered: 'This account is not registered as a provider',
  AlreadyRegistered: 'This account is already registered',
  EmptyEntity: 'The entity id must not be empty',
  ReservedEntity: 'That entity id has the form of an account address, which is reserved: name the operator or company instead',
  InvalidRegion: 'There is no such hub',
  InvalidDataClass: 'There is no such data class',
  // Commitment Desk
  InvalidState: 'The slice is not in a state that allows this step',
  NotSeller: 'Only the seller of this slice can do this',
  UnknownAuthority: 'This instrument has no current consent authority for the slice (none is set, or it changed since listing)',
  AskOutsideCorridor: 'The ask is outside the corridor of this sale mode',
  EmptyCorridor: 'The corridor of this sale mode is empty: the floor is above the ceiling',
  BelowStolenInventoryFloor: 'The ask is below the stolen-inventory floor: too low a share of the official slice index value',
  DeadlinePassed: 'The deadline for this step has passed',
  DeadlineNotPassed: 'The deadline for this step has not passed yet',
  BadSignature: 'The signature is not from the consent authority of this instrument',
  SellerCannotBuy: 'The seller cannot match their own slice',
  NonTransferable: 'Slice receipts cannot be transferred',
  ZeroValue: 'A value that must be above zero is zero',
  KybRequired: 'This account is not KYB-cleared on the desk',
  TransferByTooLate: 'The transfer deadline can be at most 180 days after listing',
  InvalidFloorParams: 'The stolen-inventory floor is at most 40% of the index value, with a reference age of 1 to 365 days',
  InvalidDeskParams: 'The listing bond is at most $100,000 and the execution window 1 hour to 90 days',
  // Index
  NoData: 'The feed has no official value yet',
  NotHeld: 'That index point is not on hold',
  ReleaseTooSoon: 'A hold cannot be released in the second its point was published: try again a moment later',
  // Delivery Assurance Fund (ERC-4626)
  ERC4626ExceededMaxDeposit: 'The deposit is above what the fund accepts from this account',
  ERC4626ExceededMaxMint: 'The mint is above what the fund accepts from this account',
  ERC4626ExceededMaxWithdraw: 'The amount is above what this account can withdraw now',
  ERC4626ExceededMaxRedeem: 'The shares are above what this account can redeem now',
  ZeroShares: 'The deposit is too small to mint a share',
  ClaimAlreadyCovered: 'This claim was already covered',
  InvalidExitParams: 'The exit cooldown and the exit window must each be 1 hour to 30 days',
  InvalidCaps: 'Cover caps are at most 50% of the fund and $10,000,000 per claim',
  SafeERC20FailedOperation: 'The settlement token refused the transfer',
};

/** Where the error came from: the contract function a step called, when known. */
export interface ErrorContext {
  readonly functionName?: string;
}

const big = (v: unknown): bigint | undefined => (typeof v === 'bigint' ? v : typeof v === 'number' && Number.isSafeInteger(v) ? BigInt(v) : undefined);

/** 70% of a reference price, rounded up (the lowest primary price the market accepts before ticks). */
export const priceFloorOf = (reference: bigint): bigint => (reference * 7_000n + 9_999n) / 10_000n;

/** The sentence for an error that reads differently by call or by argument; undefined to use PLAIN. */
function contextual(name: string, args: readonly unknown[], fn: string | undefined): string | undefined {
  switch (name) {
    case 'InsufficientCollateral': {
      const [deposited, required] = [big(args[0]), big(args[1])];
      const figures = deposited !== undefined && required !== undefined ? ` (${moneyText(deposited)} deposited, ${moneyText(required)} required)` : '';
      if (fn === 'buy') return `The seller's collateral does not cover this fill's default exposure${figures}: pick another ask or fewer lots`;
      if (fn === 'withdrawCollateral') return `Only collateral above the requirement can be withdrawn${figures}; the default exposure of unsettled positions stays until they settle`;
      if (fn === 'placeAsk' || fn === 'sell') return `Collateral is below what this order needs${figures}: deposit more on Provide`;
      return figures ? `${PLAIN[name]}${figures}` : undefined;
    }
    case 'PriceBelowReference': {
      const reference = big(args[1]);
      if (reference === undefined || reference === 0n) return undefined;
      return `Primary prices must be at least 70% of the reference price ${priceText(reference)}: at least ${priceText(priceFloorOf(reference))} per M dTok`;
    }
    case 'InsufficientRemaining':
      return fn === 'redeem' ? 'The series has fewer unredeemed units than that' : undefined;
    case 'ERC4626ExceededMaxWithdraw':
    case 'ERC4626ExceededMaxRedeem': {
      const max = big(args[2]);
      if (max === 0n) return 'Withdrawals open only inside your exit window: request an exit, wait for the cooldown, then withdraw before the window closes';
      return max !== undefined && name === 'ERC4626ExceededMaxWithdraw' ? `At most ${moneyText(max)} can be withdrawn now` : undefined;
    }
    case 'InvalidState': {
      const state = big(args[1]);
      if (fn === 'withdraw' && state === BigInt(SliceState.Matched)) {
        return 'A buyer matched the slice before the delisting landed: nothing moved. To back out now, use "Back out of the match" (the bond goes to the buyer)';
      }
      if (fn === 'withdrawAfterMatch' && state === BigInt(SliceState.Listed)) return 'The slice is not matched: delist it instead';
      return undefined;
    }
    case 'UnknownAuthority':
      if (fn === 'list' || fn === 'precheckConsent') return 'No consent authority is set for this instrument';
      if (fn === 'matchSlice' || fn === 'submitConsent' || fn === 'confirmExecution') {
        return "The instrument's consent authority changed or was removed since listing: this slice can no longer be consented, only expired with a full refund";
      }
      return undefined;
    case 'KybRequired': {
      const account = args[0];
      return typeof account === 'string' ? `${shortAddress(account as `0x${string}`)} is not KYB-cleared on the desk` : undefined;
    }
    case 'TransferByTooLate': {
      const latest = big(args[1]);
      return latest !== undefined ? `The transfer deadline can be at most 180 days after listing: ${timeText(latest)} at the latest` : undefined;
    }
    case 'ZeroValue':
      return fn === 'claim' ? 'Nothing is held for this account' : undefined;
    default:
      return undefined;
  }
}

/** Plain words for the gateway's error codes; the gateway's own message stays the detail. */
function gatewayText(code: string, message: string): string | undefined {
  switch (code) {
    case 'missing_api_key':
      return 'Sign an API key first';
    case 'expired_api_key':
      return 'This API key has expired: sign a new one';
    case 'revoked_api_key':
      return 'This API key was revoked: sign a new one';
    case 'invalid_api_key':
      if (/names no gateway/.test(message)) return 'This key names no gateway, and this gateway accepts only keys bound to it: sign a new key';
      if (/not this gateway/.test(message)) return 'This key was signed for another gateway or chain: sign a new key here';
      if (/lifetime exceeds/.test(message)) return 'This key lives longer than the 90 days a gateway accepts: sign a new one';
      if (/issued in the future/.test(message)) return "This key's issue time is ahead of the gateway's clock: check your computer's clock, then sign again";
      return 'The gateway does not accept this key: sign a new one';
    case 'invalid_revocation':
      return 'The gateway refused the revocation: it names another gateway or chain, or a time ahead of its clock';
    case 'invalid_signature':
      return 'The signature is not from the wallet it names';
    case 'context_length_exceeded':
      return "The prompt and max tokens exceed the context this series' grade serves at par: shorten the prompt";
    case 'request_too_large':
      return 'The request is larger than a provider node accepts: shorten it';
    case 'chain_unavailable':
      return 'The gateway could not read the chain just now: try again in a few seconds';
    default:
      return undefined;
  }
}

export interface ExplainedError {
  /** Plain sentence, with the custom error name in brackets when there is one. */
  readonly title: string;
  /** First line of the underlying error message. */
  readonly detail: string;
  readonly errorName: string | undefined;
  readonly rejected: boolean;
}

function isRejection(error: unknown): boolean {
  if (error instanceof BaseError) {
    return error.walk((e) => e instanceof UserRejectedRequestError || (e as { code?: unknown }).code === 4001) !== null;
  }
  return (error as { code?: unknown } | null)?.code === 4001;
}

/** An error the gateway answered with (lib/gateway.ts GatewayError, or anything shaped like it). */
const gatewayCodeOf = (error: unknown): string | undefined => {
  const e = error as { name?: unknown; code?: unknown } | null;
  return e && e.name === 'GatewayError' && typeof e.code === 'string' ? e.code : undefined;
};

/** Explains a failed read, simulation, transaction or gateway call; `context` names the contract function a step called. */
export function explainError(error: unknown, context: ErrorContext = {}): ExplainedError {
  const detail = errorSummary(error);
  if (isRejection(error)) return { title: 'Request rejected in the wallet', detail, errorName: undefined, rejected: true };
  const errorName = revertErrorName(error) ?? (error as { errorName?: string } | null)?.errorName;
  if (errorName) {
    const text = contextual(errorName, revertErrorArgs(error) ?? [], context.functionName) ?? PLAIN[errorName];
    return { title: text ? `${text} (${errorName})` : `The contract rejected the call (${errorName})`, detail, errorName, rejected: false };
  }
  const code = gatewayCodeOf(error);
  if (code) {
    const text = gatewayText(code, detail);
    if (text) return { title: text, detail, errorName: undefined, rejected: false };
  }
  if (/fetch|network|failed to fetch|ECONNREFUSED|HTTP request failed/i.test(detail)) {
    return { title: 'Could not reach the network RPC', detail, errorName: undefined, rejected: false };
  }
  // viem's first line can end on "reverted with the following reason:" with the reason on a line it drops: end the sentence there.
  return { title: detail.replace(/ with the following reason:\s*$/, '.'), detail, errorName: undefined, rejected: false };
}
