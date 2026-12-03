import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { concat, encodeAbiParameters, keccak256, stringToBytes, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  COMMITMENT_DESK_DOMAIN_NAME,
  CONSENT_TYPEHASH,
  DELIVERY_ORACLE_DOMAIN_NAME,
  DELIVERY_REPORT_TYPEHASH,
  EIP712_VERSION,
  EXECUTION_TYPEHASH,
  assertDeliveryReport,
  canonicalJson,
  commitmentDeskDomain,
  consentDigest,
  consentTypedData,
  deliveryOracleDomain,
  deliveryReportDigest,
  deliveryReportTypedData,
  evidenceHash,
  executionDigest,
  normalizeSignature,
  orderSignaturesBySigner,
  recoverConsentSigner,
  recoverDeliveryReportSigner,
  recoverExecutionSigner,
  signConsent,
  signDeliveryReport,
  signExecution,
  verifyConsent,
  verifyDeliveryReport,
  verifyExecution,
  type ConsentMessage,
  type DeliveryReport,
  type ExecutionMessage,
} from '../src/eip712.js';

const ORACLE: Address = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const DESK: Address = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512';
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const attestor = privateKeyToAccount(generatePrivateKey());
const authority = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());

const report: DeliveryReport = {
  seriesId: 42n,
  seller: '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
  deliveredBps: 9_350,
  spotPrice: 2_455_000n,
  servedDTok: 5_610_000n,
  evidenceHash: evidenceHash({ series: 42, seller: '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65', availabilityBps: 9_350 }),
};
const consent: ConsentMessage = {
  sliceId: 3n,
  seller: '0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199',
  buyer: '0x71bE63f3384f5fb98995898A86B02Fb2426c5788',
  approve: false,
  deadline: 1_798_000_000n,
};
const execution: ExecutionMessage = { sliceId: 3n, executionHash: keccak256(stringToBytes('order form v2')) };

const oracleDomain = deliveryOracleDomain(43113, ORACLE);
const deskDomain = commitmentDeskDomain(43113, DESK);

/** Flips s to n − s and v to the other parity: the malleable twin of a valid signature. */
function malleableTwin(signature: Hex): Hex {
  const r = signature.slice(2, 66);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = Number.parseInt(signature.slice(130, 132), 16);
  return `0x${r}${toHex(SECP256K1_N - s, { size: 32 }).slice(2)}${(v === 27 ? 28 : 27).toString(16)}`;
}

describe('domains', () => {
  it('carry the contract name, version 1, chain id and checksummed verifying contract', () => {
    assert.deepEqual(deliveryOracleDomain(31337, ORACLE.toLowerCase() as Address), {
      name: DELIVERY_ORACLE_DOMAIN_NAME,
      version: EIP712_VERSION,
      chainId: 31337,
      verifyingContract: ORACLE,
    });
    assert.equal(deskDomain.name, COMMITMENT_DESK_DOMAIN_NAME);
    assert.equal(COMMITMENT_DESK_DOMAIN_NAME, 'TNE Commitment Desk');
    assert.equal(DELIVERY_ORACLE_DOMAIN_NAME, 'TNE Delivery Oracle');
    assert.throws(() => deliveryOracleDomain(0, ORACLE), RangeError);
    assert.throws(() => deliveryOracleDomain(1.5, ORACLE), RangeError);
    assert.throws(() => commitmentDeskDomain(1, '0x1234' as Address), TypeError);
  });
});

describe('digests equal the Solidity construction', () => {
  const domainSeparator = (name: string, chainId: bigint, verifyingContract: Address): Hex =>
    keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
        [
          keccak256(stringToBytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')),
          keccak256(stringToBytes(name)),
          keccak256(stringToBytes('1')),
          chainId,
          verifyingContract,
        ],
      ),
    );
  const digest = (separator: Hex, structHash: Hex): Hex => keccak256(concat(['0x1901', separator, structHash]));

  it('DeliveryReport', () => {
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'uint256' },
          { type: 'address' },
          { type: 'uint16' },
          { type: 'uint64' },
          { type: 'uint64' },
          { type: 'bytes32' },
        ],
        [
          DELIVERY_REPORT_TYPEHASH,
          report.seriesId,
          report.seller,
          report.deliveredBps,
          report.spotPrice,
          report.servedDTok,
          report.evidenceHash,
        ],
      ),
    );
    assert.equal(
      deliveryReportDigest(oracleDomain, report),
      digest(domainSeparator('TNE Delivery Oracle', 43113n, ORACLE), structHash),
    );
  });

  it('Consent', () => {
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'bool' }, { type: 'uint64' }],
        [CONSENT_TYPEHASH, consent.sliceId, consent.seller, consent.buyer, consent.approve, consent.deadline],
      ),
    );
    assert.equal(consentDigest(deskDomain, consent), digest(domainSeparator('TNE Commitment Desk', 43113n, DESK), structHash));
  });

  it('Execution', () => {
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'bytes32' }],
        [EXECUTION_TYPEHASH, execution.sliceId, execution.executionHash],
      ),
    );
    assert.equal(executionDigest(deskDomain, execution), digest(domainSeparator('TNE Commitment Desk', 43113n, DESK), structHash));
  });

  it('the domain separates chains and contracts', () => {
    assert.notEqual(deliveryReportDigest(oracleDomain, report), deliveryReportDigest(deliveryOracleDomain(31337, ORACLE), report));
    assert.notEqual(executionDigest(deskDomain, execution), executionDigest(commitmentDeskDomain(43113, ORACLE), execution));
  });
});

describe('sign, recover and verify round trips', () => {
  it('DeliveryReport', async () => {
    const sig = await signDeliveryReport(attestor, oracleDomain, report);
    assert.equal(await recoverDeliveryReportSigner(oracleDomain, report, sig), attestor.address);
    assert.equal(await verifyDeliveryReport(oracleDomain, report, sig, attestor.address), true);
    assert.equal(await verifyDeliveryReport(oracleDomain, report, sig, stranger.address), false);
    assert.equal(await verifyDeliveryReport(oracleDomain, { ...report, deliveredBps: 9_351 }, sig, attestor.address), false);
    assert.equal(await verifyDeliveryReport(deliveryOracleDomain(31337, ORACLE), report, sig, attestor.address), false);
    // Same signature as signing the typed data with the account directly.
    assert.equal(await attestor.signTypedData(deliveryReportTypedData(oracleDomain, report)), sig);
  });

  it('Consent', async () => {
    const sig = await signConsent(authority, deskDomain, consent);
    assert.equal(await recoverConsentSigner(deskDomain, consent, sig), authority.address);
    assert.equal(await verifyConsent(deskDomain, consent, sig, authority.address), true);
    assert.equal(await verifyConsent(deskDomain, { ...consent, approve: true }, sig, authority.address), false);
    assert.equal(await verifyConsent(deskDomain, { ...consent, buyer: stranger.address }, sig, authority.address), false);
  });

  it('Execution', async () => {
    const sig = await signExecution(authority, deskDomain, execution);
    assert.equal(await recoverExecutionSigner(deskDomain, execution, sig), authority.address);
    assert.equal(await verifyExecution(deskDomain, execution, sig, authority.address), true);
    assert.equal(await verifyExecution(deskDomain, { ...execution, sliceId: 4n }, sig, authority.address), false);
  });

  it('a malformed signature is "not signed", an invalid message is an error', async () => {
    const sig = await signDeliveryReport(attestor, oracleDomain, report);
    assert.equal(await verifyDeliveryReport(oracleDomain, report, '0x1234', attestor.address), false);
    assert.equal(await verifyDeliveryReport(oracleDomain, report, `${sig.slice(0, 130)}05` as Hex, attestor.address), false);
    assert.equal(await verifyDeliveryReport(oracleDomain, report, malleableTwin(sig), attestor.address), false);
    assert.equal(await verifyDeliveryReport(oracleDomain, report, `0x${'00'.repeat(64)}1b`, attestor.address), false);
    await assert.rejects(verifyDeliveryReport(oracleDomain, { ...report, deliveredBps: 10_001 }, sig, attestor.address), RangeError);
    await assert.rejects(recoverDeliveryReportSigner(oracleDomain, report, '0x1234'), TypeError);
    await assert.rejects(signDeliveryReport(attestor, oracleDomain, { ...report, spotPrice: 1n << 64n }), RangeError);
  });
});

describe('message validation', () => {
  it('DeliveryReport fields follow the Solidity types', () => {
    assertDeliveryReport(report);
    assertDeliveryReport({ ...report, deliveredBps: 0, spotPrice: (1n << 64n) - 1n });
    assert.throws(() => assertDeliveryReport({ ...report, deliveredBps: -1 }), RangeError);
    assert.throws(() => assertDeliveryReport({ ...report, deliveredBps: 1.5 }), RangeError);
    assert.throws(() => assertDeliveryReport({ ...report, seriesId: -1n }), RangeError);
    assert.throws(() => assertDeliveryReport({ ...report, servedDTok: 1n << 64n }), RangeError);
    assert.throws(() => assertDeliveryReport({ ...report, seller: '0xnope' as Address }), TypeError);
    assert.throws(() => assertDeliveryReport({ ...report, evidenceHash: '0x1234' }), TypeError);
  });

  it('Consent and Execution fields follow the Solidity types', () => {
    assert.throws(() => consentTypedData(deskDomain, { ...consent, deadline: -1n }), RangeError);
    assert.throws(() => consentTypedData(deskDomain, { ...consent, approve: 'yes' as unknown as boolean }), TypeError);
    assert.throws(() => executionDigest(deskDomain, { ...execution, executionHash: `0x${'zz'.repeat(32)}` as Hex }), TypeError);
  });

  it('typed data copies the message', () => {
    const td = deliveryReportTypedData(oracleDomain, report);
    assert.equal(td.primaryType, 'DeliveryReport');
    assert.notEqual(td.message, report);
    assert.deepEqual(td.message, report);
  });
});

describe('signature helpers', () => {
  it('normalizeSignature: v 0/1 → 27/28, lowercase, rejects bad length, v and high s', async () => {
    const sig = await signExecution(authority, deskDomain, execution);
    const v = Number.parseInt(sig.slice(130), 16);
    const raw = `${sig.slice(0, 130)}0${v - 27}` as Hex;
    assert.equal(normalizeSignature(raw), sig);
    assert.equal(normalizeSignature(sig.toUpperCase().replace('0X', '0x') as Hex), sig);
    assert.equal(await recoverExecutionSigner(deskDomain, execution, raw), authority.address);
    assert.throws(() => normalizeSignature(sig.slice(0, 130) as Hex), TypeError);
    assert.throws(() => normalizeSignature(`${sig.slice(0, 130)}02` as Hex), TypeError);
    assert.throws(() => normalizeSignature(malleableTwin(sig)), TypeError);
  });

  it('orderSignaturesBySigner sorts by ascending signer address and refuses duplicates', async () => {
    const accounts = [attestor, authority, stranger];
    const entries = await Promise.all(
      accounts.map(async (a) => ({ signer: a.address, signature: await signDeliveryReport(a, oracleDomain, report) })),
    );
    const ordered = orderSignaturesBySigner([...entries].reverse());
    const expected = [...entries].sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1)).map((e) => e.signature);
    assert.deepEqual(ordered, expected);
    const recovered = await Promise.all(ordered.map((s) => recoverDeliveryReportSigner(oracleDomain, report, s)));
    for (let i = 1; i < recovered.length; i++) assert.ok(BigInt(recovered[i - 1]!) < BigInt(recovered[i]!));
    assert.throws(
      () => orderSignaturesBySigner([entries[0]!, { ...entries[0]!, signer: entries[0]!.signer.toLowerCase() as Address }]),
      /duplicate signer/,
    );
  });
});

describe('evidence', () => {
  it('canonicalJson sorts keys, stringifies bigints and drops undefined properties', () => {
    assert.equal(
      canonicalJson({ b: 1, a: [true, null, 'x'], c: { z: 1n, y: undefined }, B: 0.5 }),
      '{"B":0.5,"a":[true,null,"x"],"b":1,"c":{"z":"1"}}',
    );
    assert.equal(canonicalJson({ at: new Date(Date.UTC(2026, 11, 4, 10)) }), '{"at":"2026-12-04T10:00:00.000Z"}');
    assert.equal(canonicalJson('é'), '"é"');
    assert.equal(canonicalJson(Object.assign(Object.create(null) as object, { k: 1 })), '{"k":1}');
  });

  it('canonicalJson refuses values without a canonical form', () => {
    class Point {
      x = 1;
    }
    assert.throws(() => canonicalJson(new Point()), TypeError);
    assert.throws(() => canonicalJson({ n: Number.NaN }), TypeError);
    assert.throws(() => canonicalJson([undefined]), TypeError);
    assert.throws(() => canonicalJson({ f: () => 1 }), TypeError);
    assert.throws(() => canonicalJson(Symbol('s')), TypeError);
  });

  it('evidenceHash hashes the exact bytes', () => {
    assert.equal(evidenceHash('evidence'), '0x97794b46b3afe9245d61058666381907ac8a35b0e3bce564cde9dd0eea648cb6');
    assert.equal(evidenceHash(stringToBytes('evidence')), evidenceHash('evidence'));
    assert.equal(evidenceHash({ a: 1, b: [2n] }), evidenceHash({ b: [2n], a: 1 }));
    assert.equal(evidenceHash({ a: 1 }), keccak256(stringToBytes('{"a":1}')));
  });
});
