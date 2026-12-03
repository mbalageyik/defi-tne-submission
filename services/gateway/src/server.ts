/**
 * The gateway HTTP server (SPEC §5.1): a Hono app on a Node http.Server, with the node WebSocket
 * (`/v1/nodes/connect`) upgraded on the same server.
 *
 *   GET  /health                          liveness, chain time, connected nodes
 *   GET  /v1/models                       models served by connected nodes (OpenAI list + `tne`)
 *   POST /v1/chat/completions             OpenAI-compatible, `stream: true` → SSE
 *   GET  /v1/usage                        the buyer's entitlements, buckets and receipts (authed)
 *   GET  /v1/providers                    connected nodes, measured tok/s, availability, probes
 *   GET  /v1/series/:id/delivery          per-seller contracted dTok, availability, traffic shortfall, provisional deliveredBps
 *   GET  /v1/evidence/:seriesId/:seller   the evidence bundle (exact bytes; keccak256 = evidenceHash)
 *   GET  /v1/evidence/:seriesId/:seller/report   the signed DeliveryReport and its submission state
 */
import { createAdaptorServer } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { IncomingMessage, Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import {
  NODE_CONNECT_PATH,
  NODE_MAX_MESSAGE_BYTES,
  NodeCloseCode,
  ProviderStatus,
  SSE_DONE,
  encodeSseComment,
  encodeSseEvent,
  formatIsoUtc,
} from '@tne/sdk';
import { getAddress, isAddress, type Address } from 'viem';
import { errorMessage, type Logger } from '../../shared/log.js';
import type { Attestor } from './attestor.js';
import type { Authenticator, Entitlement } from './auth.js';
import type { ChainView } from './chain.js';
import { formatScaledDTok, type DeliveryLedger, type UsageReceipt } from './delivery.js';
import { phaseOf, type Market, type SellerPosition } from './market.js';
import {
  dTokOfUsage,
  estimateOutputScaled,
  estimateRequest,
  formatScaled,
  ratePerMinuteScaled,
  type Meter,
  type RequestEstimate,
  type Reservation,
} from './metering.js';
import { JobFailure, acceptNodeConnection, type JobOutcome, type NodeSession } from './nodes.js';
import {
  OpenAIError,
  chunkBody,
  completionBody,
  newCompletionId,
  parseChatRequest,
  toNodeJob,
  usageChunkBody,
  type ChatRequest,
  type ModelEntry,
  type TneInfo,
} from './openai.js';
import type { Prober } from './probes.js';
import type { NodeRegistry, Route, RouteResult, Router } from './router.js';

export interface GatewayConfig {
  readonly chainId: number;
  /** Deployment instance id (namespaces the data directory). */
  readonly instance: string;
  readonly version: string;
  /** Allowed CORS origins; ['*'] for any. */
  readonly corsOrigins: readonly string[];
  readonly probeIntervalSeconds: number;
  /** Sellers tried per request before giving up (default 3). */
  readonly maxAttempts?: number;
  /** Job deadlines, ms. */
  readonly firstTokenTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly maxJobMs?: number;
  /** Largest request body (default 8 MiB). */
  readonly bodyLimitBytes?: number;
  /** Interval of SSE keep-alive comments, ms (default 15,000). */
  readonly keepAliveMs?: number;
  /** Node login and heartbeat timing (tests shorten them). */
  readonly node?: { readonly helloTimeoutMs?: number; readonly pingIntervalMs?: number; readonly heartbeatTimeoutMs?: number };
}

export interface GatewayServices {
  readonly chain: ChainView;
  readonly market: Market;
  readonly auth: Authenticator;
  readonly meter: Meter;
  readonly registry: NodeRegistry;
  readonly router: Router;
  readonly ledger: DeliveryLedger;
  readonly prober?: Prober;
  readonly attestor?: Attestor;
  readonly logger: Logger;
}

export interface Gateway {
  readonly app: Hono<Env>;
  readonly server: Server;
  /** Starts listening; resolves with the bound port (0 picks a free one). */
  listen(port: number, host: string): Promise<{ readonly port: number; readonly host: string }>;
  /** Stops background work, closes node connections and the server. */
  close(): Promise<void>;
}

type Env = { Variables: { requestId: string } };

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SERIES_ID_RE = /^[1-9]\d{0,76}$/;

const toJson = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)));

function parseSeriesParam(raw: string): bigint {
  if (!SERIES_ID_RE.test(raw)) throw new OpenAIError(400, 'series id must be a positive integer', { code: 'invalid_series', param: 'seriesId' });
  return BigInt(raw);
}

function parseSellerParam(raw: string): Address {
  if (!isAddress(raw, { strict: false })) throw new OpenAIError(400, 'seller must be an address', { code: 'invalid_seller', param: 'seller' });
  return getAddress(raw);
}

const sse = (data: unknown): string => encodeSseEvent(JSON.stringify(data));

export function createGateway(config: GatewayConfig, services: GatewayServices): Gateway {
  const { chain, market, auth, meter, registry, router, ledger, logger } = services;
  const log = logger;
  const maxAttempts = config.maxAttempts ?? 3;
  const jobTimeouts = {
    firstTokenTimeoutMs: config.firstTokenTimeoutMs ?? 60_000,
    idleTimeoutMs: config.idleTimeoutMs ?? 60_000,
    maxDurationMs: config.maxJobMs ?? 600_000,
  };
  const app = new Hono<Env>();

  app.use('*', async (c, next) => {
    const given = c.req.header('x-request-id');
    const requestId = given && REQUEST_ID_RE.test(given) ? given : `req_${randomBytes(8).toString('hex')}`;
    c.set('requestId', requestId);
    const started = Date.now();
    await next();
    c.header('X-Request-Id', requestId);
    log.debug('request', { id: requestId, method: c.req.method, path: c.req.path, status: c.res.status, ms: Date.now() - started });
  });
  app.use(
    '*',
    cors({
      origin: config.corsOrigins.includes('*') ? '*' : [...config.corsOrigins],
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      exposeHeaders: ['X-Request-Id', 'X-TNE-Series', 'X-TNE-Provider', 'X-TNE-Receipt', 'X-TNE-DTok', 'X-TNE-Evidence-Hash', 'Retry-After'],
      maxAge: 600,
    }),
  );

  app.onError((error, c) => {
    if (error instanceof OpenAIError) {
      for (const [k, v] of Object.entries(error.headers)) c.header(k, v);
      return c.json(error.toJSON(), error.status as ContentfulStatusCode);
    }
    log.error('unhandled error', { id: c.get('requestId'), path: c.req.path, error: errorMessage(error) });
    return c.json(new OpenAIError(500, 'internal error', { code: 'internal_error' }).toJSON(), 500);
  });
  app.notFound((c) => c.json(new OpenAIError(404, `no route for ${c.req.method} ${c.req.path}`, { code: 'not_found' }).toJSON(), 404));

  const chainNow = async (): Promise<bigint> => {
    try {
      return await chain.now();
    } catch (error) {
      throw new OpenAIError(503, `chain RPC unavailable: ${errorMessage(error)}`, { code: 'chain_unavailable', headers: { 'Retry-After': '5' } });
    }
  };

  // ── status ──────────────────────────────────────────────────────────────────────────────

  app.get('/health', async (c) => {
    const now = chain.peekNow();
    return c.json({
      status: 'ok',
      service: 'tne-gateway',
      version: config.version,
      chainId: config.chainId,
      instance: config.instance,
      chainTime: now.toString(),
      chainTimeIso: formatIsoUtc(now),
      nodes: registry.all().length,
      attestors: services.attestor?.attestors ?? [],
      probeIntervalSeconds: config.probeIntervalSeconds,
    });
  });

  app.get('/v1/models', async (c) => {
    const now = await chainNow();
    const active = await market.activeSeries(now);
    const seriesByModel = new Map<string, Set<string>>();
    for (const entry of active) {
      for (const p of await market.positions(entry, now)) {
        for (const node of registry.byProvider(p.seller)) {
          for (const m of node.models) {
            const k = m.id.toLowerCase();
            const set = seriesByModel.get(k) ?? new Set<string>();
            set.add(entry.id.toString());
            seriesByModel.set(k, set);
          }
        }
      }
    }
    const firstSeen = new Map<string, number>();
    for (const s of registry.all()) {
      for (const m of s.models) {
        const k = m.id.toLowerCase();
        const t = Math.floor(s.connectedAt.getTime() / 1000);
        firstSeen.set(k, Math.min(firstSeen.get(k) ?? t, t));
      }
    }
    const data: ModelEntry[] = [...registry.models().values()]
      .map((m) => ({
        id: m.id,
        object: 'model' as const,
        created: firstSeen.get(m.id.toLowerCase()) ?? Math.floor(Date.now() / 1000),
        owned_by: 'tne-network',
        tne: {
          providers: [...m.providers].sort(),
          digests: [...m.digests].sort(),
          backends: [...m.backends].sort(),
          series: [...(seriesByModel.get(m.id.toLowerCase()) ?? [])].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
        },
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return c.json({ object: 'list', data });
  });

  // ── buyer usage ─────────────────────────────────────────────────────────────────────────

  app.get('/v1/usage', async (c) => {
    const identity = await auth.identify(c.req.header('authorization'));
    const now = await chainNow();
    const holdings = await auth.holdings(identity.buyer, now);
    const usage = ledger.buyerUsage(identity.buyer);
    return c.json(
      toJson({
        buyer: identity.buyer,
        keyExpiresAt: formatIsoUtc(identity.exp),
        chainTime: now,
        chainTimeIso: formatIsoUtc(now),
        entitlements: holdings.map((h) => ({
          seriesId: h.entry.id,
          ticker: h.entry.ticker,
          lots: h.lots,
          ratePerMinuteDTok: formatScaled(ratePerMinuteScaled(h.lots)),
          start: h.entry.series.start,
          end: h.entry.series.end,
          endIso: formatIsoUtc(h.entry.series.end),
        })),
        buckets: meter.snapshot(identity.buyer),
        series: usage.series.map((u) => ({ seriesId: u.seriesId, requests: u.requests, failed: u.failed, dTok: u.dTok })),
        recent: usage.recent,
      }),
    );
  });

  // ── providers and delivery ──────────────────────────────────────────────────────────────

  const nodeView = (s: NodeSession) => ({
    connectionId: s.connectionId,
    provider: s.provider,
    backend: s.backend,
    version: s.version,
    models: s.models,
    connectedAt: s.connectedAt.toISOString(),
    inflight: s.inflight,
    jobsCompleted: s.jobsCompleted,
    jobsFailed: s.jobsFailed,
    tokPerSec: s.lastTokPerSec === undefined ? null : Math.round(s.lastTokPerSec * 10) / 10,
  });

  app.get('/v1/providers', async (c) => {
    const now = await chainNow();
    const active = await market.activeSeries(now);
    const series = [];
    for (const entry of active) {
      const positions = await market.positions(entry, now);
      series.push({
        seriesId: entry.id,
        ticker: entry.ticker,
        start: entry.series.start,
        end: entry.series.end,
        sellers: positions.map((p) => {
          const st = ledger.sellerStats(entry.id, p.seller);
          const outcome = ledger.delivery(entry.id, p.seller, p.lots * entry.series.lotDTok);
          return {
            seller: p.seller,
            lots: p.lots,
            connected: registry.byProvider(p.seller).length > 0,
            probes: st.probesTotal,
            probesPassed: st.probesPassed,
            availabilityBps: outcome.availabilityBps,
            lastProbe: st.lastProbe ?? null,
          };
        }),
      });
    }
    return c.json(
      toJson({
        chainTime: now,
        chainTimeIso: formatIsoUtc(now),
        probeIntervalSeconds: config.probeIntervalSeconds,
        nodes: registry.all().map(nodeView),
        series,
      }),
    );
  });

  app.get('/v1/series/:id/delivery', async (c) => {
    const id = parseSeriesParam(c.req.param('id'));
    const entry = await market.getSeries(id);
    if (!entry) throw new OpenAIError(404, `series ${id} does not exist`, { code: 'series_not_found' });
    const now = await chainNow();
    const phase = phaseOf(entry.series, now);
    const positions = await market.positions(entry, now);
    const sellers = positions.map((p) => {
      const contracted = p.lots * entry.series.lotDTok;
      const o = ledger.delivery(entry.id, p.seller, contracted);
      const st = ledger.sellerStats(entry.id, p.seller);
      const report = services.attestor?.reportState(entry.id, p.seller);
      return {
        seller: p.seller,
        lots: p.lots,
        contractedDTok: contracted,
        availabilityBps: o.availabilityBps,
        probes: { total: st.probesTotal, passed: st.probesPassed },
        requests: { total: st.requests, ok: st.ok, failed: st.failed, cancelled: st.cancelled },
        servedDTok: formatScaledDTok(st.servedScaled),
        failedDTok: formatScaledDTok(st.failedScaled),
        availabilityShortfallDTok: o.availabilityShortfallDTok,
        trafficShortfallDTok: o.trafficShortfallDTok,
        shortfallDTok: o.shortfallDTok,
        boundBy: o.boundBy,
        deliveredBps: report ? report.report.deliveredBps : o.deliveredBps,
        provisional: !report,
        report: report
          ? { status: report.status, deliveredBps: report.report.deliveredBps, evidenceHash: report.report.evidenceHash, txHash: report.txHash, error: report.error }
          : null,
      };
    });
    return c.json(
      toJson({
        seriesId: entry.id,
        ticker: entry.ticker,
        phase,
        start: entry.series.start,
        end: entry.series.end,
        chainTime: now,
        lotDTok: entry.series.lotDTok,
        observed: ledger.isWatched(entry.id),
        sellers,
      }),
    );
  });

  app.get('/v1/evidence/:seriesId/:seller', (c) => {
    const id = parseSeriesParam(c.req.param('seriesId'));
    const seller = parseSellerParam(c.req.param('seller'));
    const text = ledger.store.readText(ledger.store.evidenceFile(id, seller));
    if (text === undefined) {
      throw new OpenAIError(404, `no evidence for seller ${seller} in series ${id}: it is written after the series ends`, { code: 'evidence_not_found' });
    }
    const report = services.attestor?.reportState(id, seller);
    if (report) c.header('X-TNE-Evidence-Hash', report.report.evidenceHash);
    return c.body(text, 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });

  app.get('/v1/evidence/:seriesId/:seller/report', (c) => {
    const id = parseSeriesParam(c.req.param('seriesId'));
    const seller = parseSellerParam(c.req.param('seller'));
    const report = services.attestor?.reportState(id, seller);
    if (!report) throw new OpenAIError(404, `no signed report for seller ${seller} in series ${id}`, { code: 'report_not_found' });
    return c.json(report);
  });

  // ── completions ─────────────────────────────────────────────────────────────────────────

  const noRoute = (result: Extract<RouteResult, { ok: false }>, ent: Entitlement, model: string): OpenAIError =>
    result.reason === 'model_not_found'
      ? new OpenAIError(
          404,
          `No connected seller of series ${ent.entry.id} (${ent.entry.ticker}) serves model ${JSON.stringify(model)}. ` +
            `Available: ${result.available.join(', ') || 'none'}. Use model "auto" for any.`,
          { code: 'model_not_found', param: 'model' },
        )
      : new OpenAIError(503, `No seller of series ${ent.entry.id} (${ent.entry.ticker}) is connected to the gateway right now; retry shortly.`, {
          code: 'no_provider_available',
          headers: { 'Retry-After': '10' },
        });

  interface Served {
    readonly outcome: JobOutcome;
    readonly route: Route;
    readonly receipt: UsageReceipt;
    readonly dTokScaled: bigint;
  }

  /** Runs a request on `first`, failing over to other sellers while `canRetry()` allows; writes one receipt per attempt. */
  async function serve(args: {
    readonly requestId: string;
    readonly ent: Entitlement;
    readonly request: ChatRequest;
    readonly estimate: RequestEstimate;
    readonly positions: readonly SellerPosition[];
    readonly first: Route;
    readonly signal: AbortSignal;
    readonly onDelta?: (delta: string, route: Route) => void;
    readonly canRetry: () => boolean;
  }): Promise<Served> {
    const { ent, request, estimate } = args;
    const grade = ent.entry.series.grade;
    const exclude = new Set<string>();
    let route = args.first;
    for (let attempt = 1; ; attempt++) {
      const current = route;
      const base = {
        id: `rcpt_${randomBytes(8).toString('hex')}`,
        requestId: args.requestId,
        attempt,
        at: new Date().toISOString(),
        chainTime: ent.now.toString(),
        seriesId: ent.entry.id.toString(),
        buyer: ent.buyer,
        seller: current.seller,
        node: current.node.connectionId,
        backend: current.node.backend,
        model: current.model,
        stream: request.stream,
      };
      try {
        const outcome = await current.node.runJob(toNodeJob(request, current.model), {
          signal: args.signal,
          ...(args.onDelta ? { onDelta: (d: string) => args.onDelta!(d, current) } : {}),
          ...jobTimeouts,
        });
        const dTok = dTokOfUsage(outcome.usage, grade);
        const receipt: UsageReceipt = {
          ...base,
          status: 'ok',
          usage: outcome.usage,
          dTok: formatScaled(dTok.totalScaled),
          dTokScaled: dTok.totalScaled.toString(),
          failedDTokScaled: '0',
          ...(outcome.ttftMs !== undefined ? { ttftMs: outcome.ttftMs } : {}),
          durationMs: outcome.durationMs,
          ...(outcome.measuredTokPerSec !== undefined ? { tokPerSec: Math.round(outcome.measuredTokPerSec * 10) / 10 } : {}),
        };
        ledger.recordReceipt(receipt);
        return { outcome, route: current, receipt, dTokScaled: dTok.totalScaled };
      } catch (error) {
        const failure = error instanceof JobFailure ? error : new JobFailure('protocol', errorMessage(error));
        if (failure.kind === 'cancelled') {
          const partial = estimate.inputScaled + estimateOutputScaled(failure.partial, grade);
          ledger.recordReceipt({
            ...base,
            status: 'cancelled',
            error: 'client disconnected',
            dTok: formatScaled(partial),
            dTokScaled: partial.toString(),
            failedDTokScaled: '0',
            durationMs: failure.durationMs,
          });
          throw failure;
        }
        // a failed request counts against the seller, at most one minute of the buyer's entitlement
        const cap = meter.capacityOf(ent.buyer, ent.entry.id) ?? estimate.totalScaled;
        const failed = estimate.totalScaled < cap ? estimate.totalScaled : cap;
        ledger.recordReceipt({
          ...base,
          status: 'failed',
          error: failure.message,
          dTok: '0',
          dTokScaled: '0',
          failedDTokScaled: failed.toString(),
          ...(failure.ttftMs !== undefined ? { ttftMs: failure.ttftMs } : {}),
          durationMs: failure.durationMs,
        });
        log.warn('request attempt failed', { id: args.requestId, attempt, seller: current.seller, kind: failure.kind, error: failure.message });
        exclude.add(current.seller.toLowerCase());
        if (attempt >= maxAttempts || !args.canRetry() || args.signal.aborted) throw failure;
        const next = router.pick(ent.entry.id, args.positions, request.model, exclude);
        if (!next.ok) throw failure;
        route = next.route;
      }
    }
  }

  const failureError = (failure: JobFailure): OpenAIError =>
    failure.kind === 'timeout'
      ? new OpenAIError(504, `The provider did not answer in time: ${failure.message}`, { code: 'provider_timeout' })
      : new OpenAIError(502, `The provider failed to complete the request: ${failure.message}`, { code: 'provider_failed' });

  app.post(
    '/v1/chat/completions',
    bodyLimit({
      maxSize: config.bodyLimitBytes ?? 8 * 1024 * 1024,
      onError: (c) => c.json(new OpenAIError(413, 'request body too large', { code: 'request_too_large' }).toJSON(), 413),
    }),
    async (c) => {
      const requestId = c.get('requestId');
      const ent = await auth.entitle(c.req.header('authorization'), c.req.header('x-tne-series'));
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new OpenAIError(400, 'request body must be JSON', { code: 'invalid_json' });
      }
      const request = parseChatRequest(body);
      const seriesId = ent.entry.id;
      const estimate = estimateRequest(request, ent.entry.series.grade);
      const admission = meter.admit(ent.buyer, seriesId, ent.lots, estimate.inputScaled);
      if (!admission.ok) {
        throw new OpenAIError(
          429,
          `Rate limit: ${ent.lots} unit(s) of series ${seriesId} (${ent.entry.ticker}) allow ${formatScaled(admission.capacityScaled)} dTok per minute; retry in ${admission.retryAfterSeconds} s.`,
          { code: 'rate_limit_exceeded', headers: { 'Retry-After': String(admission.retryAfterSeconds) } },
        );
      }
      const reservation: Reservation = admission.reservation;
      ledger.markWatched(seriesId, ent.now);
      let positions: readonly SellerPosition[];
      try {
        positions = await market.positions(ent.entry, ent.now);
      } catch (error) {
        meter.refund(reservation);
        throw new OpenAIError(503, `chain RPC unavailable: ${errorMessage(error)}`, { code: 'chain_unavailable', headers: { 'Retry-After': '5' } });
      }
      const first = router.pick(seriesId, positions, request.model);
      if (!first.ok) {
        meter.refund(reservation);
        throw noRoute(first, ent, request.model);
      }
      const id = newCompletionId();
      const created = Math.floor(Date.now() / 1000);
      const tneOf = (served: Served): TneInfo => ({
        seriesId: seriesId.toString(),
        provider: served.route.seller,
        dTok: served.receipt.dTok,
        receiptId: served.receipt.id,
      });
      const settle = (result: { served?: Served; failure?: JobFailure }): void => {
        if (result.served) meter.settle(reservation, result.served.dTokScaled);
        else if (result.failure?.kind === 'cancelled') {
          meter.settle(reservation, estimate.inputScaled + estimateOutputScaled(result.failure.partial, ent.entry.series.grade));
        } else meter.refund(reservation);
      };
      ledger.begin(seriesId);

      if (!request.stream) {
        let served: Served;
        try {
          served = await serve({ requestId, ent, request, estimate, positions, first: first.route, signal: c.req.raw.signal, canRetry: () => true });
        } catch (error) {
          const failure = error instanceof JobFailure ? error : new JobFailure('protocol', errorMessage(error));
          settle({ failure });
          if (failure.kind === 'cancelled') return new Response(null, { status: 499 }); // client closed the request
          throw failureError(failure);
        } finally {
          ledger.end(seriesId);
        }
        settle({ served });
        c.header('X-TNE-Series', seriesId.toString());
        c.header('X-TNE-Provider', served.route.seller);
        c.header('X-TNE-Receipt', served.receipt.id);
        c.header('X-TNE-DTok', served.receipt.dTok);
        return c.json(
          completionBody({
            id,
            created,
            model: served.route.model,
            content: served.outcome.content,
            finishReason: served.outcome.finishReason,
            usage: served.outcome.usage,
            tne: tneOf(served),
          }),
        );
      }

      // streaming: deltas go to the client as they arrive; failover only before the first delta
      const encoder = new TextEncoder();
      const abort = new AbortController();
      c.req.raw.signal.addEventListener('abort', () => abort.abort(), { once: true });
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      let open = true;
      const write = (text: string): void => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          open = false;
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          controller = ctrl;
        },
        cancel() {
          open = false;
          abort.abort();
        },
      });
      let sentRole = false;
      let sentContent = false;
      const role = (model: string): void => {
        if (sentRole) return;
        sentRole = true;
        write(sse(chunkBody({ id, created, model }, { role: 'assistant', content: '' })));
      };
      const keepAlive = setInterval(() => write(encodeSseComment('keep-alive')), config.keepAliveMs ?? 15_000);
      void (async () => {
        try {
          const served = await serve({
            requestId,
            ent,
            request,
            estimate,
            positions,
            first: first.route,
            signal: abort.signal,
            onDelta: (delta, route) => {
              role(route.model);
              sentContent = true;
              write(sse(chunkBody({ id, created, model: route.model }, { content: delta })));
            },
            canRetry: () => !sentContent,
          });
          settle({ served });
          const args = { id, created, model: served.route.model };
          role(served.route.model);
          write(sse(chunkBody(args, {}, served.outcome.finishReason, tneOf(served))));
          if (request.includeUsage) write(sse(usageChunkBody(args, served.outcome.usage, tneOf(served))));
          write(encodeSseEvent(SSE_DONE));
        } catch (error) {
          const failure = error instanceof JobFailure ? error : new JobFailure('protocol', errorMessage(error));
          settle({ failure });
          if (failure.kind !== 'cancelled') write(sse(failureError(failure).toJSON()));
        } finally {
          clearInterval(keepAlive);
          ledger.end(seriesId);
          if (open) {
            open = false;
            try {
              controller.close();
            } catch {
              // already closed by the client
            }
          }
        }
      })();
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'X-TNE-Series': seriesId.toString(),
          'X-Request-Id': requestId,
        },
      });
    },
  );

  // ── node WebSocket and server lifecycle ─────────────────────────────────────────────────

  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  const wss = new WebSocketServer({ noServer: true, maxPayload: NODE_MAX_MESSAGE_BYTES });
  const nodeLog = log.child('nodes');

  const admit = async (provider: Address): Promise<string | null> => {
    const info = await chain.getProvider(provider);
    if (info.status === ProviderStatus.None) return `${provider} is not registered in ProviderRegistry (run tne-node register)`;
    return null;
  };

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== NODE_CONNECT_PATH) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      acceptNodeConnection(ws, req, {
        chainId: config.chainId,
        logger: nodeLog,
        admit,
        ...(config.node ?? {}),
        onSession: (session) => {
          registry.add(session);
          nodeLog.info('node connected', {
            provider: session.provider,
            connection: session.connectionId,
            backend: session.backend,
            models: session.models.map((m) => m.id).join(','),
          });
        },
        onClose: (session, code, reason) => {
          registry.remove(session);
          nodeLog.info('node disconnected', { provider: session.provider, connection: session.connectionId, code, reason });
        },
      });
    });
  });

  let closing: Promise<void> | undefined;
  return {
    app,
    server,
    listen(port, host) {
      return new Promise((resolve, reject) => {
        const onError = (error: Error): void => reject(error);
        server.once('error', onError);
        server.listen(port, host, () => {
          server.off('error', onError);
          const address = server.address();
          resolve({ port: typeof address === 'object' && address ? address.port : port, host });
        });
      });
    },
    close() {
      closing ??= (async () => {
        await Promise.all([services.prober?.stop(), services.attestor?.stop()]);
        for (const ws of wss.clients) ws.close(NodeCloseCode.Shutdown, 'gateway shutting down');
        wss.close();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      })();
      return closing;
    },
  };
}
