/**
 * Connected-node registry and request routing (SPEC §5.1): a buyer request of series S goes to a
 * connected seller of S, chosen in proportion to the seller's position lots (smooth weighted
 * round-robin, so a 3-lot seller gets exactly 3 of every 4 requests against a 1-lot seller), among the
 * sellers serving the requested model unless the model is `auto`. Within a seller, the connection
 * with the fewest running jobs wins.
 */
import type { Address } from 'viem';
import type { SellerPosition } from './market.js';
import type { NodeSession } from './nodes.js';
import { AUTO_MODEL } from './openai.js';

/** Model ids match exactly, ignoring case and an Ollama `:latest` tag. */
export function normalizeModelId(id: string): string {
  return id.trim().toLowerCase().replace(/:latest$/, '');
}

export function modelMatches(requested: string, served: string): boolean {
  return normalizeModelId(requested) === normalizeModelId(served);
}

export class NodeRegistry {
  private readonly sessions = new Map<string, NodeSession>();

  add(session: NodeSession): void {
    this.sessions.set(session.connectionId, session);
  }

  remove(session: NodeSession): void {
    if (this.sessions.get(session.connectionId) === session) this.sessions.delete(session.connectionId);
  }

  get size(): number {
    return this.sessions.size;
  }

  all(): NodeSession[] {
    return [...this.sessions.values()].filter((s) => s.isOpen);
  }

  /** Open connections of a provider, fewest running jobs first. */
  byProvider(provider: Address): NodeSession[] {
    const k = provider.toLowerCase();
    return this.all()
      .filter((s) => s.provider.toLowerCase() === k)
      .sort((a, b) => a.inflight - b.inflight || a.connectedAt.getTime() - b.connectedAt.getTime());
  }

  /** The node's own id of `model` (its first model for `auto`), or undefined when it does not serve it. */
  static servedModel(session: NodeSession, model: string): string | undefined {
    if (model === AUTO_MODEL) return session.models[0]?.id;
    return session.models.find((m) => modelMatches(model, m.id))?.id;
  }

  /** Every model served by a connected node, with who serves it. */
  models(): Map<string, { id: string; providers: Set<Address>; digests: Set<string>; backends: Set<string> }> {
    const out = new Map<string, { id: string; providers: Set<Address>; digests: Set<string>; backends: Set<string> }>();
    for (const s of this.all()) {
      for (const m of s.models) {
        const k = normalizeModelId(m.id);
        let entry = out.get(k);
        if (!entry) {
          entry = { id: m.id, providers: new Set(), digests: new Set(), backends: new Set() };
          out.set(k, entry);
        }
        entry.providers.add(s.provider);
        if (m.digest) entry.digests.add(m.digest);
        entry.backends.add(s.backend);
      }
    }
    return out;
  }
}

export interface Route {
  readonly seller: Address;
  readonly lots: bigint;
  readonly node: NodeSession;
  /** The model id as the node knows it. */
  readonly model: string;
}

export type RouteResult =
  | { readonly ok: true; readonly route: Route }
  | {
      readonly ok: false;
      /** `no_provider`: no seller of the series is connected; `model_not_found`: none serves the model. */
      readonly reason: 'no_provider' | 'model_not_found';
      /** Models the connected sellers of the series serve. */
      readonly available: readonly string[];
    };

export class Router {
  private readonly registry: NodeRegistry;
  /** Smooth weighted round-robin state per series and model: seller → current weight. */
  private readonly current = new Map<string, Map<string, bigint>>();

  constructor(registry: NodeRegistry) {
    this.registry = registry;
  }

  /**
   * Picks a seller of `seriesId` for `model` among `positions`, skipping sellers in `exclude`
   * (lowercase addresses that already failed this request).
   */
  pick(seriesId: bigint, positions: readonly SellerPosition[], model: string, exclude: ReadonlySet<string> = new Set()): RouteResult {
    const candidates: { seller: Address; lots: bigint; node: NodeSession; model: string }[] = [];
    const available = new Set<string>();
    let anyConnected = false;
    for (const p of positions) {
      if (p.lots <= 0n || exclude.has(p.seller.toLowerCase())) continue;
      const nodes = this.registry.byProvider(p.seller);
      if (nodes.length > 0) anyConnected = true;
      for (const n of nodes) for (const m of n.models) available.add(m.id);
      for (const node of nodes) {
        const served = NodeRegistry.servedModel(node, model);
        if (served !== undefined) {
          candidates.push({ seller: p.seller, lots: p.lots, node, model: served });
          break; // nodes are ordered by load: the first that serves the model
        }
      }
    }
    if (candidates.length === 0) {
      return { ok: false, reason: anyConnected ? 'model_not_found' : 'no_provider', available: [...available].sort() };
    }
    const key = `${seriesId}:${model === AUTO_MODEL ? AUTO_MODEL : normalizeModelId(model)}`;
    let weights = this.current.get(key);
    if (!weights) {
      weights = new Map();
      this.current.set(key, weights);
    }
    let total = 0n;
    let best: (typeof candidates)[number] | undefined;
    let bestWeight = 0n;
    for (const c of candidates) {
      const k = c.seller.toLowerCase();
      const w = (weights.get(k) ?? 0n) + c.lots;
      weights.set(k, w);
      total += c.lots;
      if (best === undefined || w > bestWeight) {
        best = c;
        bestWeight = w;
      }
    }
    const chosen = best!;
    weights.set(chosen.seller.toLowerCase(), bestWeight - total);
    return { ok: true, route: chosen };
  }

  /** Drops routing state of series that are no longer active. */
  forget(activeSeriesIds: ReadonlySet<string>): void {
    for (const key of [...this.current.keys()]) {
      if (!activeSeriesIds.has(key.slice(0, key.indexOf(':')))) this.current.delete(key);
    }
  }
}
