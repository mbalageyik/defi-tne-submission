import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { hashTypedData, keccak256, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

/**
 * Cross-language check of the DeliveryOracle signature scheme: reports signed off-chain with viem's
 * EIP-712 `signTypedData` (as the gateway attestor does) must verify on-chain, and the oracle's
 * `reportDigest` must equal viem's `hashTypedData` for the same domain, types and message.
 */

const DELIVERY_REPORT_TYPES = {
  DeliveryReport: [
    { name: "seriesId", type: "uint256" },
    { name: "seller", type: "address" },
    { name: "deliveredBps", type: "uint16" },
    { name: "spotPrice", type: "uint64" },
    { name: "servedDTok", type: "uint64" },
    { name: "evidenceHash", type: "bytes32" },
  ],
} as const;

type Report = {
  seriesId: bigint;
  seller: Address;
  deliveredBps: number;
  spotPrice: bigint;
  servedDTok: bigint;
  evidenceHash: Hex;
};

/** Deterministic local test keys derived from public labels (never used outside tests). */
function testAccount(label: string): PrivateKeyAccount {
  return privateKeyToAccount(keccak256(toHex(`tne.test.${label}`)));
}

const G2 = 2;
const EUW = 1;
const D2 = 2;
const W_H = 0;

describe("DeliveryOracle — viem EIP-712 signatures", async () => {
  const { viem, networkHelpers } = await network.create();
  const publicClient = await viem.getPublicClient();
  const [adminWallet, sellerWallet] = await viem.getWalletClients();
  const admin = adminWallet.account.address;
  const seller = sellerWallet.account.address;

  const attestors = [testAccount("attestor-1"), testAccount("attestor-2"), testAccount("attestor-3")];
  const outsider = testAccount("outsider");

  /** Token + oracle with the given committee, one H series that has already ended. */
  async function deployEndedSeries(committee: PrivateKeyAccount[], threshold: number) {
    const token = await viem.deployContract("CapacityToken", [admin, "tne://series/"]);
    const oracle = await viem.deployContract("DeliveryOracle", [
      admin,
      token.address,
      committee.map((a) => a.address),
      threshold,
    ]);
    await token.write.grantRole([await token.read.LISTER_ROLE(), admin]);
    const now = BigInt(await networkHelpers.time.latest());
    const start = (now / 3600n + 1n) * 3600n;
    await token.write.createSeries([G2, EUW, D2, W_H, start, start + 3600n]);
    const seriesId = await token.read.seriesCount();
    await networkHelpers.time.increaseTo(start + 3600n);
    return { token, oracle, seriesId };
  }

  async function sign(account: PrivateKeyAccount, oracle: Address, report: Report): Promise<Hex> {
    return account.signTypedData({
      domain: {
        name: "TNE Delivery Oracle",
        version: "1",
        chainId: await publicClient.getChainId(),
        verifyingContract: oracle,
      },
      types: DELIVERY_REPORT_TYPES,
      primaryType: "DeliveryReport",
      message: report,
    });
  }

  function report(seriesId: bigint, deliveredBps: number): Report {
    return {
      seriesId,
      seller,
      deliveredBps,
      spotPrice: 2_450_000n,
      servedDTok: 491_400n,
      evidenceHash: keccak256(toHex(`evidence-${seriesId}-${deliveredBps}`)),
    };
  }

  it("reportDigest equals viem hashTypedData and a viem signature finalizes the report", async () => {
    const { oracle, seriesId } = await deployEndedSeries([attestors[0]], 1);
    const r = report(seriesId, 8_200);

    const viemDigest = hashTypedData({
      domain: {
        name: "TNE Delivery Oracle",
        version: "1",
        chainId: await publicClient.getChainId(),
        verifyingContract: oracle.address,
      },
      types: DELIVERY_REPORT_TYPES,
      primaryType: "DeliveryReport",
      message: r,
    });
    assert.equal(await oracle.read.reportDigest([r]), viemDigest);

    const signature = await sign(attestors[0], oracle.address, r);
    await viem.assertions.emitWithArgs(oracle.write.submitReport([r, [signature]]), oracle, "ReportFinalized", [
      seriesId,
      seller,
      8_200,
      2_450_000n,
      491_400n,
      r.evidenceHash,
      1,
    ]);

    const [exists, stored] = await oracle.read.getReport([seriesId, seller]);
    assert.equal(exists, true);
    assert.equal(stored.deliveredBps, 8_200);
    assert.equal(stored.spotPrice, 2_450_000n);
    assert.equal(stored.evidenceHash, r.evidenceHash);
  });

  it("2-of-3 committee: signatures must be sorted by signer and come from attestors", async () => {
    const { oracle, seriesId } = await deployEndedSeries(attestors, 2);
    const r = report(seriesId, 10_000);

    const signed = await Promise.all(
      attestors.map(async (a) => ({ signer: a.address.toLowerCase(), signature: await sign(a, oracle.address, r) })),
    );
    const ascending = [...signed].sort((x, y) => (x.signer < y.signer ? -1 : 1));
    const descending = [...ascending].reverse();

    await viem.assertions.revertWithCustomError(
      oracle.write.submitReport([r, descending.slice(0, 2).map((s) => s.signature)]),
      oracle,
      "SignaturesNotSorted",
    );

    const outsiderSig = { signer: outsider.address.toLowerCase(), signature: await sign(outsider, oracle.address, r) };
    const oneAttestorPlusOutsider = [ascending[0], outsiderSig].sort((x, y) => (x.signer < y.signer ? -1 : 1));
    await viem.assertions.revertWithCustomErrorWithArgs(
      oracle.write.submitReport([r, oneAttestorPlusOutsider.map((s) => s.signature)]),
      oracle,
      "NotEnoughSignatures",
      [1n, 2n],
    );

    await oracle.write.submitReport([r, ascending.slice(1).map((s) => s.signature)]);
    const [exists] = await oracle.read.getReport([seriesId, seller]);
    assert.equal(exists, true);
  });
});
