/**
 * Failed calls in plain words (docs/DESIGN.md §7): the decoded custom error becomes a sentence that
 * says what happened, with the error name in brackets; the raw first line stays available as detail.
 */
import { BaseError, UserRejectedRequestError } from 'viem';
import { errorSummary, revertErrorName } from '@tne/sdk';

const PLAIN: Readonly<Record<string, string>> = {
  TradingClosed: 'Trading in this series has closed',
  InvalidPrice: 'The price must be above zero and a multiple of the series tick',
  BelowMinLots: 'The order is below the series minimum',
  InsufficientRemaining: 'The order has fewer lots left than requested',
  SellerIneligible: 'This account may not sell this series (registry grade, hub or data class)',
  InsufficientCollateral: 'Deposited collateral does not cover the open notional',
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
  InvalidRegion: 'There is no such hub',
  InvalidDataClass: 'There is no such data class',
  // Commitment Desk
  InvalidState: 'The slice is not in a state that allows this step',
  NotSeller: 'Only the seller of this slice can do this',
  UnknownAuthority: 'No consent authority is set for this instrument',
  AskOutsideCorridor: 'The ask is outside the corridor of this sale mode',
  EmptyCorridor: 'The corridor of this sale mode is empty: the floor is above the ceiling',
  BelowStolenInventoryFloor: 'The ask is below 40% of the official slice index value (stolen-inventory floor)',
  DeadlinePassed: 'The deadline for this step has passed',
  DeadlineNotPassed: 'The deadline for this step has not passed yet',
  BadSignature: 'The signature is not from the consent authority of this instrument',
  SellerCannotBuy: 'The seller cannot match their own slice',
  NonTransferable: 'Slice receipts cannot be transferred',
  ZeroValue: 'A value that must be above zero is zero',
  KybRequired: 'This account is not KYB-cleared on the desk',
  // Index feeds
  NoData: 'The feed has no official value yet',
  // Delivery Assurance Fund (ERC-4626)
  ERC4626ExceededMaxDeposit: 'The deposit is above what the fund accepts from this account',
  ERC4626ExceededMaxMint: 'The mint is above what the fund accepts from this account',
  ERC4626ExceededMaxWithdraw: 'The amount is above what this account can withdraw now',
  ERC4626ExceededMaxRedeem: 'The shares are above what this account holds',
  ZeroShares: 'The deposit is too small to mint a share',
  ClaimAlreadyCovered: 'This claim was already covered',
};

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

/** Explains a failed read, simulation or transaction. */
export function explainError(error: unknown): ExplainedError {
  const detail = errorSummary(error);
  if (isRejection(error)) return { title: 'Request rejected in the wallet', detail, errorName: undefined, rejected: true };
  const errorName = revertErrorName(error) ?? (error as { errorName?: string } | null)?.errorName;
  if (errorName) {
    const plain = PLAIN[errorName];
    return { title: plain ? `${plain} (${errorName})` : `The contract rejected the call (${errorName})`, detail, errorName, rejected: false };
  }
  if (/fetch|network|failed to fetch|ECONNREFUSED|HTTP request failed/i.test(detail)) {
    return { title: 'Could not reach the network RPC', detail, errorName: undefined, rejected: false };
  }
  return { title: detail, detail, errorName: undefined, rejected: false };
}
