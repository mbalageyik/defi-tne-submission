/**
 * EIP-712 typed data signed off-chain and verified on-chain:
 *  - DeliveryReport — attestors → DeliveryOracle (domain "TNE Delivery Oracle", version "1")
 *  - Consent, Execution — an instrument's consent authority → CommitmentDesk (domain "TNE Commitment Desk", version "1")
 * Type strings, field order and domains are those of IDeliveryOracle.sol and ICommitmentDesk.sol.
 *
 * Signing: pass the `*TypedData(...)` definition to any signer (viem account, wallet client, wagmi
 * `signTypedData`), or use the `sign*` helpers with a viem local account.
 */
import {
  getAddress,
  hashTypedData,
  isAddress,
  isHex,
  keccak256,
  recoverTypedDataAddress,
  size,
  stringToBytes,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem';

export const EIP712_VERSION = '1';
export const DELIVERY_ORACLE_DOMAIN_NAME = 'TNE Delivery Oracle';
export const COMMITMENT_DESK_DOMAIN_NAME = 'TNE Commitment Desk';

export const DELIVERY_REPORT_TYPE =
  'DeliveryReport(uint256 seriesId,address seller,uint16 deliveredBps,uint64 spotPrice,uint64 servedDTok,bytes32 evidenceHash)';
export const CONSENT_TYPE = 'Consent(uint256 sliceId,address seller,address buyer,bool approve,uint64 deadline)';
export const EXECUTION_TYPE = 'Execution(uint256 sliceId,bytes32 executionHash)';

export const DELIVERY_REPORT_TYPEHASH: Hex = keccak256(stringToBytes(DELIVERY_REPORT_TYPE));
export const CONSENT_TYPEHASH: Hex = keccak256(stringToBytes(CONSENT_TYPE));
export const EXECUTION_TYPEHASH: Hex = keccak256(stringToBytes(EXECUTION_TYPE));

export const deliveryReportTypes = {
  DeliveryReport: [
    { name: 'seriesId', type: 'uint256' },
    { name: 'seller', type: 'address' },
    { name: 'deliveredBps', type: 'uint16' },
    { name: 'spotPrice', type: 'uint64' },
    { name: 'servedDTok', type: 'uint64' },
    { name: 'evidenceHash', type: 'bytes32' },
  ],
} as const;

export const consentTypes = {
  Consent: [
    { name: 'sliceId', type: 'uint256' },
    { name: 'seller', type: 'address' },
    { name: 'buyer', type: 'address' },
    { name: 'approve', type: 'bool' },
    { name: 'deadline', type: 'uint64' },
  ],
} as const;

export const executionTypes = {
  Execution: [
    { name: 'sliceId', type: 'uint256' },
    { name: 'executionHash', type: 'bytes32' },
  ],
} as const;

/** Mirror of IDeliveryOracle.DeliveryReport. */
export interface DeliveryReport {
  readonly seriesId: bigint;
  readonly seller: Address;
  /** 10,000 × (1 − S / contracted dTok). */
  readonly deliveredBps: number;
  /** P_spot for imbalance pricing, $/M dTok. */
  readonly spotPrice: bigint;
  /** dTok actually served to buyers (informational). */
  readonly servedDTok: bigint;
  /** keccak256 of the evidence bundle. */
  readonly evidenceHash: Hex;
}

export interface ConsentMessage {
  readonly sliceId: bigint;
  readonly seller: Address;
  readonly buyer: Address;
  readonly approve: boolean;
  readonly deadline: bigint;
}

export interface ExecutionMessage {
  readonly sliceId: bigint;
  readonly executionHash: Hex;
}

/** An EIP-712 domain with every field the contracts use. */
export interface ContractDomain {
  readonly name: string;
  readonly version: string;
  readonly chainId: number;
  readonly verifyingContract: Address;
}

const UINT64_MAX = (1n << 64n) - 1n;
const UINT256_MAX = (1n << 256n) - 1n;

function domain(name: string, chainId: number, verifyingContract: Address): ContractDomain {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new RangeError(`invalid chainId ${chainId}`);
  if (!isAddress(verifyingContract, { strict: false })) throw new TypeError(`invalid verifyingContract ${verifyingContract}`);
  return { name, version: EIP712_VERSION, chainId, verifyingContract: getAddress(verifyingContract) };
}

/** Domain of the DeliveryOracle at `oracle` on `chainId`. */
export const deliveryOracleDomain = (chainId: number, oracle: Address): ContractDomain =>
  domain(DELIVERY_ORACLE_DOMAIN_NAME, chainId, oracle);

/** Domain of the CommitmentDesk at `desk` on `chainId`. */
export const commitmentDeskDomain = (chainId: number, desk: Address): ContractDomain =>
  domain(COMMITMENT_DESK_DOMAIN_NAME, chainId, desk);

const checkUint = (v: bigint, max: bigint, name: string): void => {
  if (typeof v !== 'bigint' || v < 0n || v > max) throw new RangeError(`${name} out of range: ${String(v)}`);
};
const checkAddress = (v: string, name: string): void => {
  if (!isAddress(v, { strict: false })) throw new TypeError(`${name} is not an address: ${v}`);
};
const checkBytes32 = (v: string, name: string): void => {
  if (!isHex(v, { strict: true }) || size(v) !== 32) throw new TypeError(`${name} is not bytes32: ${v}`);
};

/** Validates a DeliveryReport against the Solidity field types and the oracle's deliveredBps ≤ 10,000 rule. */
export function assertDeliveryReport(report: DeliveryReport): void {
  checkUint(report.seriesId, UINT256_MAX, 'seriesId');
  checkAddress(report.seller, 'seller');
  if (!Number.isInteger(report.deliveredBps) || report.deliveredBps < 0 || report.deliveredBps > 10_000) {
    throw new RangeError(`deliveredBps must be in [0, 10000], got ${report.deliveredBps}`);
  }
  checkUint(report.spotPrice, UINT64_MAX, 'spotPrice');
  checkUint(report.servedDTok, UINT64_MAX, 'servedDTok');
  checkBytes32(report.evidenceHash, 'evidenceHash');
}

function assertConsent(message: ConsentMessage): void {
  checkUint(message.sliceId, UINT256_MAX, 'sliceId');
  checkAddress(message.seller, 'seller');
  checkAddress(message.buyer, 'buyer');
  if (typeof message.approve !== 'boolean') throw new TypeError('approve must be a boolean');
  checkUint(message.deadline, UINT64_MAX, 'deadline');
}

function assertExecution(message: ExecutionMessage): void {
  checkUint(message.sliceId, UINT256_MAX, 'sliceId');
  checkBytes32(message.executionHash, 'executionHash');
}

export function deliveryReportTypedData(domain_: ContractDomain, report: DeliveryReport) {
  assertDeliveryReport(report);
  return {
    domain: domain_,
    types: deliveryReportTypes,
    primaryType: 'DeliveryReport' as const,
    message: { ...report },
  };
}

export function consentTypedData(domain_: ContractDomain, message: ConsentMessage) {
  assertConsent(message);
  return { domain: domain_, types: consentTypes, primaryType: 'Consent' as const, message: { ...message } };
}

export function executionTypedData(domain_: ContractDomain, message: ExecutionMessage) {
  assertExecution(message);
  return {
    domain: domain_,
    types: executionTypes,
    primaryType: 'Execution' as const,
    message: { ...message },
  };
}

/** Same digest as IDeliveryOracle.reportDigest; attestors sign it. */
export const deliveryReportDigest = (domain_: ContractDomain, report: DeliveryReport): Hex =>
  hashTypedData(deliveryReportTypedData(domain_, report));

/** Same digest as ICommitmentDesk.consentDigest. */
export const consentDigest = (domain_: ContractDomain, message: ConsentMessage): Hex =>
  hashTypedData(consentTypedData(domain_, message));

/** Same digest as ICommitmentDesk.executionDigest. */
export const executionDigest = (domain_: ContractDomain, message: ExecutionMessage): Hex =>
  hashTypedData(executionTypedData(domain_, message));

/** Signs a DeliveryReport with a local account (attestor key). Rejects an invalid report. */
export async function signDeliveryReport(signer: LocalAccount, domain_: ContractDomain, report: DeliveryReport): Promise<Hex> {
  return signer.signTypedData(deliveryReportTypedData(domain_, report));
}

/** Signs a consent decision with a local account (consent authority key). */
export async function signConsent(signer: LocalAccount, domain_: ContractDomain, message: ConsentMessage): Promise<Hex> {
  return signer.signTypedData(consentTypedData(domain_, message));
}

/** Signs an execution confirmation with a local account (consent authority key). */
export async function signExecution(signer: LocalAccount, domain_: ContractDomain, message: ExecutionMessage): Promise<Hex> {
  return signer.signTypedData(executionTypedData(domain_, message));
}

/** The address a DeliveryReport signature recovers to. Rejects an invalid report or a malformed signature. */
export async function recoverDeliveryReportSigner(domain_: ContractDomain, report: DeliveryReport, signature: Hex): Promise<Address> {
  return recoverTypedDataAddress({ ...deliveryReportTypedData(domain_, report), signature: normalizeSignature(signature) });
}

export async function recoverConsentSigner(domain_: ContractDomain, message: ConsentMessage, signature: Hex): Promise<Address> {
  return recoverTypedDataAddress({ ...consentTypedData(domain_, message), signature: normalizeSignature(signature) });
}

export async function recoverExecutionSigner(domain_: ContractDomain, message: ExecutionMessage, signature: Hex): Promise<Address> {
  return recoverTypedDataAddress({ ...executionTypedData(domain_, message), signature: normalizeSignature(signature) });
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Recovers with a pre-validated message; any signature problem (length, v, curve point) means "not signed". */
async function recoversTo(recover: (signature: Hex) => Promise<Address>, signature: Hex, expected: Address): Promise<boolean> {
  let sig: Hex;
  try {
    sig = normalizeSignature(signature);
  } catch {
    return false;
  }
  try {
    return sameAddress(await recover(sig), expected);
  } catch {
    return false;
  }
}

/**
 * True iff `signature` over the report recovers to `expectedSigner`. Rejects for an invalid report
 * (a caller bug); a malformed, malleable or foreign signature yields false.
 */
export async function verifyDeliveryReport(
  domain_: ContractDomain,
  report: DeliveryReport,
  signature: Hex,
  expectedSigner: Address,
): Promise<boolean> {
  const typedData = deliveryReportTypedData(domain_, report);
  return recoversTo((sig) => recoverTypedDataAddress({ ...typedData, signature: sig }), signature, expectedSigner);
}

export async function verifyConsent(
  domain_: ContractDomain,
  message: ConsentMessage,
  signature: Hex,
  expectedSigner: Address,
): Promise<boolean> {
  const typedData = consentTypedData(domain_, message);
  return recoversTo((sig) => recoverTypedDataAddress({ ...typedData, signature: sig }), signature, expectedSigner);
}

export async function verifyExecution(
  domain_: ContractDomain,
  message: ExecutionMessage,
  signature: Hex,
  expectedSigner: Address,
): Promise<boolean> {
  const typedData = executionTypedData(domain_, message);
  return recoversTo((sig) => recoverTypedDataAddress({ ...typedData, signature: sig }), signature, expectedSigner);
}

/** secp256k1n / 2: OpenZeppelin's ECDSA rejects signatures with a larger s (malleability). */
const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

/**
 * Normalizes a 65-byte ECDSA signature to the r‖s‖v form OpenZeppelin's ECDSA accepts (v ∈ {27, 28});
 * some wallets produce v ∈ {0, 1}. Rejects any other length or v, and a high-s signature, which the
 * contracts reject as malleable.
 */
export function normalizeSignature(signature: Hex): Hex {
  if (!isHex(signature, { strict: true }) || size(signature) !== 65) {
    throw new TypeError('signature must be 65 bytes (r ‖ s ‖ v)');
  }
  if (BigInt(`0x${signature.slice(66, 130)}`) > SECP256K1_HALF_N) {
    throw new TypeError('signature s is in the upper half of the curve order (malleable)');
  }
  const v = Number.parseInt(signature.slice(130, 132), 16);
  if (v === 27 || v === 28) return signature.toLowerCase() as Hex;
  if (v === 0 || v === 1) return `${signature.slice(0, 130).toLowerCase()}${(v + 27).toString(16)}` as Hex;
  throw new TypeError(`unsupported signature v ${v}`);
}

export interface SignerSignature {
  readonly signer: Address;
  readonly signature: Hex;
}

/**
 * Orders attestor signatures as IDeliveryOracle.submitReport requires: strictly ascending signer
 * address. Throws on a duplicate signer.
 */
export function orderSignaturesBySigner(entries: readonly SignerSignature[]): Hex[] {
  const sorted = [...entries].sort((a, b) => {
    const x = BigInt(a.signer);
    const y = BigInt(b.signer);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  for (let i = 1; i < sorted.length; i++) {
    if (sameAddress(sorted[i]!.signer, sorted[i - 1]!.signer)) throw new Error(`duplicate signer ${sorted[i]!.signer}`);
  }
  return sorted.map((e) => normalizeSignature(e.signature));
}

/**
 * Deterministic JSON for evidence bundles: object keys sorted, bigint as decimal strings, no
 * whitespace, `toJSON()` honoured (Date → ISO string), undefined object properties dropped (as
 * JSON.stringify does). Throws on undefined array items, functions, symbols, non-finite numbers and
 * non-plain objects without `toJSON`.
 */
export function canonicalJson(value: unknown): string {
  const walk = (v: unknown): string => {
    if (v === null) return 'null';
    switch (typeof v) {
      case 'boolean':
        return v ? 'true' : 'false';
      case 'number':
        if (!Number.isFinite(v)) throw new TypeError(`non-finite number in evidence: ${v}`);
        return JSON.stringify(v);
      case 'bigint':
        return JSON.stringify(v.toString());
      case 'string':
        return JSON.stringify(v);
      case 'object': {
        if (Array.isArray(v)) return `[${v.map(walk).join(',')}]`;
        const withToJson = v as { toJSON?: () => unknown };
        if (typeof withToJson.toJSON === 'function') return walk(withToJson.toJSON());
        const proto: unknown = Object.getPrototypeOf(v);
        if (proto !== Object.prototype && proto !== null) throw new TypeError('evidence objects must be plain objects');
        const entries = Object.entries(v as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${walk(x)}`).join(',')}}`;
      }
      default:
        throw new TypeError(`unsupported value in evidence: ${typeof v}`);
    }
  };
  return walk(value);
}

/** evidenceHash of a DeliveryReport: keccak256 of the exact evidence bytes (or of canonicalJson(value)). */
export function evidenceHash(evidence: string | Uint8Array | object): Hex {
  if (evidence instanceof Uint8Array) return keccak256(evidence);
  if (typeof evidence === 'string') return keccak256(stringToBytes(evidence));
  return keccak256(stringToBytes(canonicalJson(evidence)));
}
