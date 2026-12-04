/**
 * The Provide page's rules and reads (src/lib/provide.ts): the registry record and its history, what a
 * status means and which series it may sell into, settlement outcomes, the registration checks and the
 * register() arguments, collateral, cancel and settle plans, the tne-node commands, and the console
 * loader over a scripted chain.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, stringToBytes, zeroHash, type Address } from 'viem';
import { DEFAULT_EXCHANGE_PARAMS, decodeProviderMetadata, ProviderKind, ProviderStatus, seriesTicker, Side, Source } from '@tne/sdk';
import { resetLogCache } from '../src/lib/logs.js';
import {
  askFillOf,
  checkRegistration,
  collateralRuleText,
  collateralToFill,
  COMMAND_WIDTH,
  commandText,
  eligibilityText,
  loadProviderConsole,
  NODE_BACKENDS,
  nodeCommands,
  planCancel,
  planDeposit,
  planRegister,
  planSettle,
  planWithdraw,
  positionOutcome,
  registrationMetadataURI,
  registryEventText,
  requestedDataClassOf,
  shellWord,
  statusMeaning,
  toRegistryRecord,
  type NodeCommandInput,
  type RegistrationForm,
} from '../src/lib/provide.js';
import type { TxPlan } from '../src/lib/tx.js';
import { ADDR, CONTRACTS, END, HOUR, protocol, SERIES, START } from './fixtures.js';
import { eventLog, scriptedClient } from './scriptedChain.js';

const P = protocol(31337);

/** Each step's contract, function and arguments. */
const calls = (plan: TxPlan | null) => plan?.steps.map((s) => [s.request.address, s.request.functionName, s.request.args]);

const FORM: RegistrationForm = {
  kind: ProviderKind.DataCenter,
  region: 1,
  dataClass: 2,
  name: ' Kestrel DC ',
  entity: ' Kestrel Compute ',
  model: 'llama3.1:8b',
  digest: '',
  hardware: '8x H100',
  backend: 'ollama',
};

describe('registry record', () => {
  it('reads the data class applied for from the metadata, and nothing from other URIs', () => {
    assert.equal(requestedDataClassOf(registrationMetadataURI(FORM)), 2);
    assert.equal(requestedDataClassOf(`data:application/json,${encodeURIComponent('{"name":"x","dataClass":"D3"}')}`), 3);
    for (const uri of ['', 'ipfs://abc', 'data:application/json,{not json', `data:application/json,${encodeURIComponent('{"dataClass":"D9"}')}`, `data:application/json,${encodeURIComponent('{"dataClass":2}')}`]) {
      assert.equal(requestedDataClassOf(uri), null, uri);
    }
  });

  it('is null for an unregistered account and decodes the metadata otherwise', () => {
    const raw = {
      kind: 1,
      status: ProviderStatus.None,
      track: 0,
      grade: 0,
      region: 0,
      dataClass: 0,
      registeredAt: 0n,
      updatedAt: 0n,
      entityId: zeroHash,
      modelDigest: zeroHash,
      teeQuoteHash: zeroHash,
      metadataURI: '',
    };
    assert.equal(toRegistryRecord(raw), null);
    const r = toRegistryRecord({ ...raw, status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 1, registeredAt: START, metadataURI: registrationMetadataURI(FORM) });
    assert.ok(r);
    assert.equal(r.status, ProviderStatus.Qualified);
    assert.equal(r.grade, 2);
    assert.equal(r.registeredAt, START);
    assert.equal(r.metadata?.name, 'Kestrel DC');
    assert.deepEqual(r.metadata?.models, ['llama3.1:8b']);
    // Qualified D1, applied for D2: both are kept.
    assert.equal(r.dataClass, 1);
    assert.equal(r.requestedDataClass, 2);
  });

  it('puts each registry event in a line', () => {
    assert.deepEqual(registryEventText('ProviderRegistered', { kind: 1, region: 1 }), { kind: 'registered', text: 'Registered as data center in EU West (EUW): provisional' });
    assert.equal(registryEventText('ProviderRegistered', { kind: 0, region: 2 }).text, 'Registered as local in Türkiye (TRC): provisional');
    assert.deepEqual(registryEventText('ProviderMetadataUpdated', { requalificationRequired: true }), {
      kind: 'metadata',
      text: 'Metadata updated with new weights: back to provisional',
    });
    assert.equal(registryEventText('ProviderMetadataUpdated', { requalificationRequired: false }).text, 'Metadata updated');
    assert.deepEqual(registryEventText('ProviderQualified', { grade: 2, dataClass: 2, track: 0 }), { kind: 'qualified', text: 'Qualified G2 Workhorse · D2 ZDR · Attested' });
    assert.equal(registryEventText('ProviderQualified', { grade: 3, dataClass: 0, track: 1 }).text, 'Qualified G3 Efficient · D0 Open · Surveilled');
    assert.equal(registryEventText('ProviderQualified', { grade: 3, dataClass: 0, track: 7 }).text, 'Qualified G3 Efficient · D0 Open · track 7');
    assert.deepEqual(registryEventText('ProviderDeranked', { fromGrade: 2, toGrade: 3 }), { kind: 'deranked', text: 'Deranked from G2 to G3' });
    assert.equal(registryEventText('ProviderSuspended', {}).kind, 'suspended');
    assert.deepEqual(registryEventText('ProviderReinstated', {}), { kind: 'reinstated', text: 'Reinstated: provisional until qualified again' });
  });

  it('says what each status means for selling', () => {
    assert.match(statusMeaning(ProviderStatus.Provisional), /attestor probes the node/);
    assert.match(statusMeaning(ProviderStatus.Qualified), /may place primary asks/);
    assert.match(statusMeaning(ProviderStatus.Deranked), /lower grade/);
    assert.match(statusMeaning(ProviderStatus.Suspended), /no new selling; open positions still settle/);
    assert.equal(statusMeaning(ProviderStatus.None), 'Not registered.');
  });

  it('lists the series a qualified or deranked provider may sell into', () => {
    const r = { status: ProviderStatus.Qualified, grade: 2, region: 1, dataClass: 2 };
    assert.equal(eligibilityText(r), 'G2–G4 · EU West (EUW) · D0–D2');
    assert.equal(eligibilityText({ ...r, status: ProviderStatus.Deranked, grade: 4, dataClass: 0 }), 'G4 · EU West (EUW) · D0');
    for (const status of [ProviderStatus.None, ProviderStatus.Provisional, ProviderStatus.Suspended]) assert.equal(eligibilityText({ ...r, status }), 'None yet');
  });
});

describe('positionOutcome', () => {
  const open = { settled: false, defaulted: false, deliveredBps: 0, imbalance: 0n, collateralSlashed: 0n, vaultCovered: 0n } as const;

  it('is open until it can settle, then settleable by report or after the grace period', () => {
    assert.deepEqual(positionOutcome({ ...open, settle: { can: false, reason: 'Waiting for the delivery report', until: END + HOUR } }), {
      kind: 'pending',
      label: 'Open',
      detail: 'Waiting for the delivery report',
    });
    const byReport = positionOutcome({ ...open, settle: { can: true, basis: 'report' } });
    assert.equal(byReport.kind, 'settleable');
    assert.match(byReport.detail, /report is in/);
    assert.match(positionOutcome({ ...open, settle: { can: true, basis: 'grace' } }).detail, /grace period is over: settles as delivered in full/);
  });

  it('names the settlement: delivered, short (collateral first, then the fund) or without a report', () => {
    const settled = { ...open, settled: true, settle: { can: false, reason: 'Already settled' } } as const;
    assert.equal(positionOutcome({ ...settled, deliveredBps: 10_000 }).kind, 'delivered');
    assert.deepEqual(positionOutcome({ ...settled, deliveredBps: 9_000, imbalance: 120_000_000n, collateralSlashed: 100_000_000n, vaultCovered: 20_000_000n }), {
      kind: 'short',
      label: 'Short',
      detail: 'Delivered 90.00%; imbalance $120.00: collateral paid $100.00, the fund covered $20.00',
    });
    assert.equal(
      positionOutcome({ ...settled, deliveredBps: 9_000, imbalance: 50_000_000n, collateralSlashed: 50_000_000n }).detail,
      'Delivered 90.00%; imbalance $50.00: collateral paid $50.00',
    );
    const unreported = positionOutcome({ ...settled, defaulted: true, deliveredBps: 10_000 });
    assert.equal(unreported.kind, 'unreported');
    assert.equal(unreported.label, 'No report');
  });
});

describe('registration', () => {
  it('builds the metadata URI the SDK decodes, with the data class applied for', () => {
    const uri = registrationMetadataURI(FORM);
    assert.deepEqual(decodeProviderMetadata(uri), { name: 'Kestrel DC', models: ['llama3.1:8b'], hardware: '8x H100', backend: 'ollama' });
    const raw = JSON.parse(decodeURIComponent(uri.slice('data:application/json,'.length))) as Record<string, unknown>;
    assert.equal(raw['dataClass'], 'D2');
    // Empty optional fields are left out.
    const bare = JSON.parse(decodeURIComponent(registrationMetadataURI({ ...FORM, hardware: ' ', backend: '' }).slice(22))) as Record<string, unknown>;
    assert.deepEqual(Object.keys(bare).sort(), ['dataClass', 'models', 'name']);
    assert.throws(() => registrationMetadataURI({ ...FORM, hardware: 'x'.repeat(9_000) }), RangeError);
  });

  it('derives the entity id from the normalized entity name and the model digest from the model or the weights digest', () => {
    const { args, errors } = checkRegistration(FORM);
    assert.deepEqual(errors, {});
    assert.ok(args);
    assert.equal(args.kind, ProviderKind.DataCenter);
    assert.equal(args.region, 1);
    assert.equal(args.entityId, keccak256(stringToBytes('tne.entity:kestrel compute')));
    // Wallets that give the same name, in any case or spacing, are one entity.
    assert.equal(checkRegistration({ ...FORM, entity: 'KESTREL COMPUTE' }).args?.entityId, args.entityId);
    assert.notEqual(checkRegistration({ ...FORM, entity: 'Kestrel Labs' }).args?.entityId, args.entityId);
    assert.equal(args.modelDigest, keccak256(stringToBytes('tne.model:llama3.1:8b')));
    const hex = 'AB'.repeat(32);
    assert.equal(checkRegistration({ ...FORM, digest: `sha256:${hex}` }).args?.modelDigest, `0x${hex.toLowerCase()}`);
    assert.equal(checkRegistration({ ...FORM, digest: `0x${hex}` }).args?.modelDigest, `0x${hex.toLowerCase()}`);
    assert.equal(args.metadataURI, registrationMetadataURI(FORM));
    assert.deepEqual(calls(planRegister(P, args)), [[CONTRACTS.ProviderRegistry, 'register', [1, 1, args.entityId, args.modelDigest, args.metadataURI]]]);
  });

  it('says what to change, per field, and gives no arguments until every field is valid', () => {
    const errorsOf = (patch: Partial<RegistrationForm>) => {
      const c = checkRegistration({ ...FORM, ...patch });
      assert.equal(c.args, undefined);
      return c.errors;
    };
    assert.equal(errorsOf({ name: '  ' }).name, 'Enter the name buyers see');
    assert.equal(errorsOf({ name: 'n'.repeat(81) }).name, 'Use at most 80 characters');
    assert.equal(errorsOf({ entity: '' }).entity, 'Enter the operator or company name');
    assert.equal(errorsOf({ entity: 'e'.repeat(121) }).entity, 'Use at most 120 characters');
    assert.equal(errorsOf({ model: '' }).model, 'Enter the model id the node serves');
    assert.match(errorsOf({ model: 'llama 3' }).model ?? '', /no spaces/);
    assert.match(errorsOf({ digest: 'sha256:abc' }).digest ?? '', /64 hex characters/);
    assert.equal(errorsOf({ hardware: 'h'.repeat(201) }).hardware, 'Use at most 200 characters');
    assert.equal(errorsOf({ kind: 2 }).kind, 'Pick Local or Data center');
    assert.equal(errorsOf({ region: 3 }).region, 'Pick a delivery hub');
    assert.equal(errorsOf({ dataClass: 4 }).dataClass, 'Pick a data class');
    assert.deepEqual(Object.keys(errorsOf({ name: '', model: '' })).sort(), ['model', 'name']);
    // A metadata URI past the registry's limit is reported, not thrown.
    assert.match(errorsOf({ backend: 'b'.repeat(9_000) }).hardware ?? '', /characters encoded/);
    // Model ids as Ollama, Hugging Face and vLLM name them pass.
    for (const model of ['llama3.1:8b', 'Qwen/Qwen2.5-7B-Instruct', 'mock-1', 'org/model@rev+gguf']) assert.ok(checkRegistration({ ...FORM, model }).args, model);
  });
});

describe('collateral, cancel and settle plans', () => {
  it('states the collateral rule of each provider kind', () => {
    assert.equal(collateralRuleText(ProviderKind.DataCenter, DEFAULT_EXCHANGE_PARAMS), '10% of open notional, at least $5,000.00');
    assert.equal(collateralRuleText(ProviderKind.Local, DEFAULT_EXCHANGE_PARAMS), '20% of open notional, at least $25.00');
    assert.equal(collateralRuleText(ProviderKind.Local, { ...DEFAULT_EXCHANGE_PARAMS, collateralBpsLocal: 1_250 }), '12.50% of open notional, at least $25.00');
  });

  it('approves the exchange before a deposit only when the allowance is short', () => {
    const input = { balance: 1_000_000_000n, allowance: 0n, symbol: 'tUSDC' };
    assert.equal(planDeposit(P, { ...input, amount: undefined }).reason, 'Enter an amount');
    assert.equal(planDeposit(P, { ...input, amount: 0n }).reason, 'Enter an amount above zero');
    assert.equal(planDeposit(P, { ...input, amount: 2_000_000_000n }).reason, 'Balance is $1,000.00 tUSDC');
    assert.deepEqual(calls(planDeposit(P, { ...input, amount: 500_000_000n }).plan), [
      [CONTRACTS.USDC, 'approve', [CONTRACTS.CapacityExchange, 500_000_000n]],
      [CONTRACTS.CapacityExchange, 'depositCollateral', [500_000_000n]],
    ]);
    assert.deepEqual(calls(planDeposit(P, { ...input, allowance: 500_000_000n, amount: 500_000_000n }).plan), [[CONTRACTS.CapacityExchange, 'depositCollateral', [500_000_000n]]]);
  });

  it('withdraws only free collateral', () => {
    assert.equal(planWithdraw(P, { amount: undefined, free: 1n }).reason, 'Enter an amount');
    assert.equal(planWithdraw(P, { amount: 0n, free: 1n }).reason, 'Enter an amount above zero');
    assert.equal(planWithdraw(P, { amount: 2_000_000n, free: 1_000_000n }).reason, 'Only $1.00 is free; the rest backs open notional');
    assert.deepEqual(calls(planWithdraw(P, { amount: 1_000_000n, free: 1_000_000n }).plan), [[CONTRACTS.CapacityExchange, 'withdrawCollateral', [1_000_000n]]]);
  });

  it('cancels an ask and settles a seller', () => {
    assert.deepEqual(calls(planCancel(P, { id: 7n })), [[CONTRACTS.CapacityExchange, 'cancel', [7n]]]);
    assert.equal(planCancel(P, { id: 7n }).steps[0]?.label, 'Cancel ask #7');
    assert.deepEqual(calls(planSettle(P, 3n, ADDR.kestrel)), [[CONTRACTS.CapacityExchange, 'settleSeller', [3n, ADDR.kestrel]]]);
  });
});

describe('tne-node commands', () => {
  const input: NodeCommandInput = {
    backend: 'ollama',
    kind: ProviderKind.DataCenter,
    region: 1,
    name: 'Kestrel DC',
    entity: 'Kestrel Compute',
    model: 'llama3.1:8b',
    digest: '',
    hardware: '',
    gatewaySocket: 'ws://127.0.0.1:8787/v1/nodes/connect',
    rpcUrl: 'http://127.0.0.1:8545',
    devAccount: 9,
    registered: false,
  };
  /** Each command on one line, continuations joined. */
  const flat = (line: string): string => line.replace(/ \\\n {2}/g, ' ');

  it('quotes shell words only when they need it', () => {
    assert.equal(shellWord('llama3.1:8b'), 'llama3.1:8b');
    assert.equal(shellWord('Qwen/Qwen2.5-7B-Instruct'), 'Qwen/Qwen2.5-7B-Instruct');
    assert.equal(shellWord('Kestrel DC'), "'Kestrel DC'");
    assert.equal(shellWord("it's"), `'it'\\''s'`);
    assert.equal(shellWord('$(rm -rf ~)'), "'$(rm -rf ~)'");
  });

  it('keeps a command on one line when it fits, else puts each part on its own line', () => {
    assert.equal(commandText(['tne-node serve', '--backend mock']), 'tne-node serve --backend mock');
    assert.equal(commandText(['tne-node serve', '--backend mock'], 20), 'tne-node serve \\\n  --backend mock');
  });

  it('registers and serves with Ollama from a dev account, with no key step', () => {
    const blocks = nodeCommands(input);
    assert.deepEqual(
      blocks.map((b) => b.title),
      ['Register', 'Serve with Ollama'],
    );
    const register = flat(blocks[0]!.lines[0]!);
    assert.equal(
      register,
      "pnpm --filter @tne/node start register --dev-account 9 --kind datacenter --region EUW --name 'Kestrel DC' --model llama3.1:8b --entity 'Kestrel Compute' --backend ollama",
    );
    assert.doesNotMatch(register, /--rpc/);
    assert.deepEqual(blocks[1]!.lines.slice(0, 2), ['ollama pull llama3.1:8b', 'ollama serve']);
    assert.equal(
      flat(blocks[1]!.lines[2]!),
      'pnpm --filter @tne/node start serve --dev-account 9 --backend ollama --model llama3.1:8b --gateway ws://127.0.0.1:8787/v1/nodes/connect',
    );
    for (const b of blocks) for (const line of b.lines) for (const row of line.split('\n')) assert.ok(row.length <= COMMAND_WIDTH, row);
  });

  it('starts with a key on a public network and leaves out the register step once registered', () => {
    const blocks = nodeCommands({ ...input, devAccount: undefined, rpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc', registered: true });
    assert.deepEqual(
      blocks.map((b) => b.title),
      ['Key', 'Serve with Ollama'],
    );
    assert.equal(flat(blocks[0]!.lines[0]!), 'pnpm --filter @tne/node start init --rpc https://api.avax-test.network/ext/bc/C/rpc');
    assert.match(flat(blocks[1]!.lines[2]!), /--rpc https:\/\/api\.avax-test\.network\/ext\/bc\/C\/rpc --backend ollama/);
  });

  it('passes the digest, entity and hardware when given, quoted as needed', () => {
    const digest = `sha256:${'ab'.repeat(32)}`;
    const register = flat(nodeCommands({ ...input, digest, hardware: '8x H100 80GB', kind: ProviderKind.Local, region: 0 })[0]!.lines[0]!);
    assert.match(register, /--kind local --region USE /);
    assert.match(register, new RegExp(`--digest ${digest} --entity 'Kestrel Compute' --hardware '8x H100 80GB' --backend ollama$`));
    assert.doesNotMatch(flat(nodeCommands({ ...input, entity: ' ' })[0]!.lines[0]!), /--entity/);
  });

  it('serves vLLM and llama.cpp through the OpenAI backend, and the mock backend with its own model', () => {
    const vllm = nodeCommands({ ...input, backend: 'vllm', model: 'Qwen/Qwen2.5-7B-Instruct', registered: true });
    assert.equal(vllm[0]!.lines[0], 'vllm serve Qwen/Qwen2.5-7B-Instruct --port 8000');
    assert.match(flat(vllm[0]!.lines[1]!), /serve --dev-account 9 --backend openai --url http:\/\/127\.0\.0\.1:8000 --model Qwen\/Qwen2\.5-7B-Instruct --gateway /);
    const llama = nodeCommands({ ...input, backend: 'llamacpp' });
    assert.match(flat(llama[0]!.lines[0]!), /--backend llama\.cpp$/);
    assert.equal(llama[1]!.lines[0], 'llama-server -m ./model.gguf --alias llama3.1:8b --port 8080');
    assert.match(flat(llama[1]!.lines[1]!), /--backend openai --url http:\/\/127\.0\.0\.1:8080/);
    const mock = nodeCommands({ ...input, backend: 'mock', model: '', name: '' });
    assert.match(flat(mock[0]!.lines[0]!), /--name 'My node' --model mock-1 /);
    assert.equal(flat(mock[1]!.lines[0]!), 'pnpm --filter @tne/node start serve --dev-account 9 --backend mock --tok-per-sec 120 --gateway ws://127.0.0.1:8787/v1/nodes/connect');
    assert.deepEqual(
      NODE_BACKENDS.map((b) => b.id),
      ['ollama', 'vllm', 'llamacpp', 'mock'],
    );
  });
});

describe('loadProviderConsole', () => {
  beforeEach(() => resetLogCache());

  const ME = ADDR.kestrel;
  const OTHER = ADDR.lisbon;
  const SERIES_2_START = START + 2n * HOUR;
  const rawSeries = new Map<bigint, typeof SERIES>([
    [1n, SERIES],
    [2n, { ...SERIES, start: SERIES_2_START, end: SERIES_2_START + HOUR }],
  ]);
  const book = { primaryLots: 3n, settledLots: 0n, redeemedLots: 0n, sellerCount: 1, settledSellers: 0, escrow: 0n, buyerPool: 0n, redeemedAmount: 0n, finalized: false };
  const position = (lots: bigint) => ({
    lots,
    notional: lots * 1_476_000n,
    settled: false,
    defaulted: false,
    deliveredBps: 0,
    sellerPayout: 0n,
    refund: 0n,
    imbalance: 0n,
    collateralSlashed: 0n,
    vaultCovered: 0n,
  });
  const order = (seriesId: bigint, active: boolean) => ({ seriesId, maker: ME, side: Side.Ask, source: Source.Primary, price: 2_460_000n, lots: 2n, remaining: 1n, createdAt: START - HOUR, active });
  const orders = new Map([
    [7n, order(1n, true)],
    [8n, order(1n, false)],
    [11n, order(2n, true)],
  ]);
  const placed = (block: bigint, orderId: bigint, maker: Address, side: number) => eventLog(CONTRACTS.CapacityExchange, 'OrderPlaced', block, { orderId, maker, side });
  const trade = (block: bigint, seriesId: bigint, seller: Address, buyer: Address, source: number) =>
    eventLog(CONTRACTS.CapacityExchange, 'Trade', block, { seriesId, orderId: 7n, buyer, seller, source, price: 2_460_000n, lots: 1n, notional: 1_476_000n, buyerFee: 0n, sellerFee: 0n });

  const head = { number: 40n, timestamp: END + 1_800n };
  const script = () =>
    scriptedClient({
      head,
      reads: {
        ProviderRegistry: {
          getProvider: {
            kind: 1,
            status: ProviderStatus.Qualified,
            track: 0,
            grade: 2,
            region: 1,
            dataClass: 2,
            registeredAt: START - 86_400n,
            updatedAt: START - HOUR,
            entityId: keccak256(stringToBytes('tne.entity:kestrel compute')),
            modelDigest: zeroHash,
            teeQuoteHash: zeroHash,
            metadataURI: registrationMetadataURI(FORM),
          },
        },
        CapacityExchange: {
          params: DEFAULT_EXCHANGE_PARAMS,
          collateralOf: [6_000_000_000n, 5_000_000_000n, 20_000_000_000n],
          getOrder: ([id]: readonly unknown[]) => orders.get(id as bigint),
          seriesBook: book,
          positionOf: ([id]: readonly unknown[]) => position(id === 1n ? 2n : 1n),
        },
        USDC: { balanceOf: 750_000_000n, allowance: 0n },
        CapacityToken: { getSeries: ([id]: readonly unknown[]) => rawSeries.get(id as bigint) },
        DeliveryOracle: {
          getReport: ([id]: readonly unknown[]) =>
            id === 1n
              ? [true, { deliveredBps: 9_500, spotPrice: 2_460_000n, servedDTok: 1n, evidenceHash: zeroHash }]
              : [false, { deliveredBps: 0, spotPrice: 0n, servedDTok: 0n, evidenceHash: zeroHash }],
        },
      },
      logs: [
        eventLog(CONTRACTS.ProviderRegistry, 'ProviderRegistered', 5n, { provider: ME, kind: 1, region: 1 }),
        eventLog(CONTRACTS.ProviderRegistry, 'ProviderRegistered', 6n, { provider: OTHER, kind: 0, region: 0 }),
        eventLog(CONTRACTS.ProviderRegistry, 'ProviderQualified', 9n, { provider: ME.toLowerCase(), grade: 2, dataClass: 2, track: 0 }),
        placed(10n, 7n, ME, Side.Ask),
        placed(11n, 8n, ME, Side.Ask),
        placed(12n, 9n, ME, Side.Bid),
        placed(13n, 10n, OTHER, Side.Ask),
        placed(14n, 11n, ME, Side.Ask),
        trade(15n, 1n, ME, ADDR.indie, Source.Primary),
        trade(16n, 1n, ME, ADDR.atlas, Source.Primary),
        trade(17n, 2n, ME, ADDR.indie, Source.Primary),
        trade(18n, 3n, ME, ADDR.indie, Source.Resale),
        trade(19n, 4n, OTHER, ME, Source.Primary),
      ],
    });

  it("reads the account's record, history, collateral, active asks and primary positions", async () => {
    const { client, calls: reads } = script();
    const c = await loadProviderConsole(client, P, ME);
    assert.equal(c.now, head.timestamp);
    assert.equal(c.provider?.status, ProviderStatus.Qualified);
    assert.equal(c.provider?.metadata?.name, 'Kestrel DC');
    assert.equal(c.params.reportGrace, DEFAULT_EXCHANGE_PARAMS.reportGrace);
    // Only this account's registry events, oldest first, timed by their blocks.
    assert.deepEqual(
      c.history.map((h) => [h.kind, h.text, h.blockNumber, h.timestamp]),
      [
        ['registered', 'Registered as data center in EU West (EUW): provisional', 5n, head.timestamp - 70n],
        ['qualified', 'Qualified G2 Workhorse · D2 ZDR · Attested', 9n, head.timestamp - 62n],
      ],
    );
    assert.deepEqual(c.collateral, { deposited: 6_000_000_000n, required: 5_000_000_000n, openNotional: 20_000_000_000n, exposure: 0n, exposureKnown: false, free: 1_000_000_000n });
    assert.equal(c.provider?.entityConfirmed, undefined, 'a registry without entity confirmation');
    assert.ok(c.asks.every((a) => a.reference === undefined), 'no reference price without the exposure rule');
    assert.equal(c.balance, 750_000_000n);
    assert.equal(c.allowance, 0n);
    // Active asks of this account, newest first; bids, other makers and filled or cancelled asks are left out.
    assert.deepEqual(
      c.asks.map((a) => [a.id, a.seriesId, a.ticker, a.remaining, a.start]),
      [
        [11n, 2n, seriesTicker(rawSeries.get(2n)!), 1n, SERIES_2_START],
        [7n, 1n, seriesTicker(SERIES), 1n, START],
      ],
    );
    // One position per series sold primary, newest series first; resales and purchases are not positions.
    assert.deepEqual(
      c.positions.map((p) => [p.seriesId, p.phase, p.lots]),
      [
        [2n, 'trading', 1n],
        [1n, 'awaiting-reports', 2n],
      ],
    );
    const [later, ended] = c.positions;
    assert.deepEqual(ended?.settle, { can: true, basis: 'report' });
    assert.deepEqual(ended?.report, { deliveredBps: 9_500, spotPrice: 2_460_000n });
    assert.equal(later?.report, undefined);
    assert.equal(later?.settle.can, false);
    // Asks and positions share one series read per series.
    assert.equal(reads.filter((r) => r === 'CapacityToken.getSeries').length, 2);
  });

  it('reads the default exposure, the reference price of each key with a resting primary ask once, and whether the entity is confirmed', async () => {
    const key = SERIES.indexKey;
    const { client, calls } = scriptedClient({
      head: { number: 40n, timestamp: START - 2n * HOUR },
      reads: {
        ProviderRegistry: {
          getProvider: { kind: 0, status: ProviderStatus.Provisional, track: 0, grade: 0, region: 1, dataClass: 0, registeredAt: START - 86_400n, updatedAt: START - HOUR, entityId: keccak256(stringToBytes('tne.entity:kestrel compute')), modelDigest: zeroHash, teeQuoteHash: zeroHash, metadataURI: registrationMetadataURI(FORM) },
          entityConfirmed: false,
        },
        CapacityExchange: {
          params: DEFAULT_EXCHANGE_PARAMS,
          collateralOf: [6_000_000_000n, 5_000_000_000n, 20_000_000_000n],
          exposureOf: 1_200_000_000n,
          referencePrice: ([k]: readonly unknown[]) => (k === key ? 2_500_000n : 0n),
          PRIMARY_PRICE_FLOOR_BPS: 7_000,
          getOrder: ([id]: readonly unknown[]) => orders.get(id as bigint),
          seriesBook: book,
          positionOf: ([id]: readonly unknown[]) => position(id === 1n ? 2n : 1n),
        },
        ComputePriceIndex: { latest: { period: 3n, value: 2_500_000n, vwap: 2_500_000n, publishedAt: 0n, n: 5, pairs: 3, flags: 1, volume: 1n } },
        USDC: { balanceOf: 750_000_000n, allowance: 0n },
        CapacityToken: { getSeries: ([id]: readonly unknown[]) => rawSeries.get(id as bigint) },
        DeliveryOracle: { getReport: [false, { deliveredBps: 0, spotPrice: 0n, servedDTok: 0n, evidenceHash: zeroHash }] },
      },
      logs: [placed(10n, 7n, ME, Side.Ask), placed(14n, 11n, ME, Side.Ask), trade(15n, 1n, ME, ADDR.indie, Source.Primary)],
    });
    const c = await loadProviderConsole(client, P, ME);
    assert.deepEqual([c.collateral.exposure, c.collateral.exposureKnown], [1_200_000_000n, true]);
    assert.equal(c.provider?.entityConfirmed, false);
    assert.deepEqual(
      c.asks.map((a) => [a.id, a.reference?.price, a.reference?.source, a.lotDTok]),
      [
        [11n, 2_500_000n, 'index', SERIES.lotDTok],
        [7n, 2_500_000n, 'index', SERIES.lotDTok],
      ],
    );
    assert.equal(calls.filter((r) => r === 'CapacityExchange.referencePrice').length, 1, 'one read per key');
    // each 1-lot ask at $2.460 adds ceil(600,000 × ($0.040 + $0.375 + $0.000001)) = $0.249001 when filled
    assert.deepEqual(askFillOf(c.asks[0]!, c.collateral, c.params), { exposure: 249_001n, fillable: 1n, blocker: undefined });
    // open exposure $1,200 plus both asks stays below the $5,000 requirement: nothing more to deposit
    assert.deepEqual(collateralToFill(c), { needed: 5_000_000_000n, shortfall: 0n, asks: 2 });
    assert.deepEqual(collateralToFill({ ...c, collateral: { ...c.collateral, required: 1_000_000_000n, deposited: 1_200_000_000n } }), {
      needed: 1_200_498_002n,
      shortfall: 498_002n,
      asks: 2,
    });
  });

  it('uses the clock it is given, and never counts locked collateral as free', async () => {
    const { client } = script();
    const later = END + 2n * HOUR;
    const c = await loadProviderConsole(client, P, ME, () => later);
    assert.equal(c.now, later);
    assert.equal(c.positions.find((p) => p.seriesId === 1n)?.phase, 'settling');
    resetLogCache();
    const { client: short } = scriptedClient({
      head,
      reads: {
        ProviderRegistry: { getProvider: { kind: 0, status: 0, track: 0, grade: 0, region: 0, dataClass: 0, registeredAt: 0n, updatedAt: 0n, entityId: zeroHash, modelDigest: zeroHash, teeQuoteHash: zeroHash, metadataURI: '' } },
        CapacityExchange: { params: DEFAULT_EXCHANGE_PARAMS, collateralOf: [1_000_000n, 25_000_000n, 0n] },
        USDC: { balanceOf: 0n, allowance: 0n },
      },
    });
    const empty = await loadProviderConsole(short, P, ADDR.fjord);
    assert.equal(empty.provider, null);
    assert.equal(empty.collateral.free, 0n);
    assert.deepEqual([empty.history, empty.asks, empty.positions], [[], [], []]);
  });
});
