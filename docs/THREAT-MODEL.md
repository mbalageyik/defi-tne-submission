# Threat model and security notes

Scope: contracts in `contracts/contracts`, the gateway/attestor, the node agent, the keeper, the web app and
the L1/ICM configuration. Status: testnet software, not audited. An external audit is a precondition for
any mainnet deployment (see `docs/BUSINESS.md` §6).

## Assets
- Buyer cash in series escrow and bid locks; seller collateral; the Assurance Fund; desk escrow and bonds.
- Integrity of delivery reports (they move money) and of index prints (others may rely on them).
- Provider identity and the weights they serve.

## Trust assumptions (explicit)
| Actor | Trusted for | Bounded by |
|---|---|---|
| Attestor committee (M-of-N) | Delivery outcomes per seller per series | Threshold signatures, evidence hash on-chain, per-claim cover cap, seller collateral; reports cannot be replaced once final |
| Registry attestors | Grade / class / track qualification | Only gates new selling; open positions still settle by reports |
| Consent authority per instrument | Consent and execution of desk transfers | EIP-712 signatures bound to slice, seller, buyer, deadline; full refund on refusal or failure |
| Governor | Parameters | Hard caps in `setParams` (fees ≤ 10%, levy ≤ fee, collateral 5–100%, grace ≤ 30 d); should be a multisig + timelock before mainnet |
| Pauser | Emergency stop of new risk | Cannot block cancels, free-collateral withdrawals, settlement, redemption, refunds or expiries |

## Threats and mitigations
| # | Threat | Mitigation | Residual |
|---|---|---|---|
| T1 | Seller substitutes a cheaper model | Attested track: weights digest + optional TEE quote hash on-chain; digest change drops the provider to Provisional; statistical probes on the Surveilled track; derank/suspend | Closed-model verification is probabilistic |
| T2 | Seller is offline or slow during the window | Availability probes vs grade speed floors, timed by the gateway on unmarked jobs with unpredictable prompts; node-reported token counts capped by the streamed text and max_tokens, impossible reports failed; `S = max(S_traffic, S_avail)`; refund + imbalance from collateral; Fund cover beyond it | Fund cap per claim limits recovery in a mass failure; probe answers are timed, not graded, so a node that streams plausible text quickly for every short job can pass probes (its buyers' failures still count) |
| T2b | Buyer manufactures a seller's shortfall (requests the seller cannot serve, overload, refusals) | Requests beyond a node frame or the grade's context at par refused before routing; admission reserves the whole estimate, bounding a buyer's work in flight by its entitlement; failures count only when the seller caused them (not: refusals no other seller served, jobs beyond the seller's contracted load in flight, outputs past the time limit at the speed floor); a buyer's counted failures never exceed its entitlement so far; failures not caused by a seller are charged to the buyer | In a single-seller series a node can refuse (HTTP 400/413/422) requests it does not want to serve without a counted failure; the refusals are in the evidence |
| T3 | Attestor collusion with a seller (inflated delivery) | M-of-N, independent attestors before mainnet, public evidence bundles, buyers can audit receipts | A colluding quorum can misreport within one series |
| T4 | Attestor silence | Grace period, then default settlement as full delivery (silence is not evidence of failure) | Buyers rely on attestor liveness for refunds; mitigated by multiple attestors and keepers |
| T5 | Index manipulation via wash trades | Related-entity exclusion via registry entities; pair ≤ 40%, seller ≤ 30%, buyer ≤ 20%; outlier hold ±30% with administrator release; carry-forward on thin data | Sybil buyers without KYB on C-Chain (the L1 allowlist closes this) |
| T6 | Stolen or fictitious commitments on the Desk | Attestation of documents (hash on-chain), KYB, consent authority signature, stolen-inventory floor (asks < 40% of reference refused), escrow refunded on every exit | Attestation quality is off-chain |
| T7 | Reentrancy through ERC-1155 / ERC-721 receiver hooks or token callbacks | `nonReentrant` on every external entry that moves value, checks-effects-interactions, SafeERC20 | — |
| T8 | Rounding drift draining escrow | Floor division everywhere value leaves; invariant tests assert balance ≥ obligations; redemption pays pro rata with bounded dust | Dust remains in the contract |
| T9 | Signature replay | EIP-712 domains bind chain id and verifying contract; consent includes deadline and parties; one final report per (series, seller) | — |
| T10 | Front-running a resting order | Orders are explicit (id, price); `maxCost` bounds the taker's spend; no on-chain matching engine to sandwich | Race for the best ask is first-come |
| T11 | Gateway compromise (API keys, routing) | API keys are wallet signatures that name the gateway and chain, expire within 90 days, can be revoked by their buyer and are never stored; gateway holds no funds; the oracle attestor key it holds can be rotated by governance (`setAttestor`), and the deploy library can give ProviderRegistry and CommitmentDesk ATTESTOR_ROLE to other accounts (`registryAttestors`, `deskAttestors`) kept off the gateway host | A compromised gateway can deny service (counts against sellers until detected). With threshold 1 its key alone signs delivery reports; in the demo deployment (SPEC §9 #1) the same key also qualifies providers and attests desk slices, so a production deployment should split the roles and run threshold ≥ 2 with co-signers on other hosts |
| T12 | Node agent compromise on a home machine, or a node pointed at a look-alike gateway | The node key only controls that provider's registry entry and collateral; serving runs against a local backend; the login signature names the gateway origin the node dialed and the chain, and the gateway accepts only its own public origins, so a server the node was pointed at cannot log in as the provider elsewhere; remote gateways only over wss:// | Operators must protect their key and check the gateway URL they configure |
| T13 | ICM message forgery | Receivers accept only from the TeleporterMessenger, the configured source chain id and peer contract; Warp signatures verified by the validator set (quorum 67%) | Mock messenger in local dev skips Warp verification |
| T14 | Bridge accounting | Remote supply ≤ amount locked at home (tested); only the configured peer can mint or release | — |
| T15 | L1 governance capture | Allowlist, fee and minter admins should be a multisig; validator changes through the ACP-77 validator manager | PoA set is small at launch |
| T16 | Web app phishing / wrong network | Network badge, explicit contract addresses with explorer links, no blind signing — every signature request is human-readable EIP-712 or EIP-191 text | — |

## Testing that backs these claims
- Solidity unit and fuzz tests for every contract; invariant/stateful tests on the exchange (escrow,
  collateral, supply, pool conservation) and the desk (escrow conservation across all exits).
- TypeScript end-to-end test of the full lifecycle on a local chain; the `pnpm e2e` run drives the real
  gateway, node agent and keeper.
