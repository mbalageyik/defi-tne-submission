/**
 * What a series delivers (docs/DESIGN.md §4.2, §4.3, revision): the performance its grade guarantees
 * (@tne/sdk GRADE_SPECS: the rulebook a seller is qualified against and settled on) and, while it delivers,
 * what the metering gateway measured of its sellers (GET /v1/providers: probe speed and availability). The
 * guarantee is a floor every seller of the grade must clear; a shortfall is refunded with an imbalance
 * payment. The measurement is the gateway's latest probes, never a promise.
 */
import { GRADE_SPECS, type Grade } from '@tne/sdk';
import type { GatewayProviders } from './gateway.js';

export interface Guarantee {
  /** Output speed floor, p50 tokens per second. */
  readonly speed: number;
  /** Time to first token, p95 ceiling, seconds. */
  readonly firstToken: number;
  /** Capability index floor (dCI, 0–100 scale; higher is more capable). */
  readonly quality: number;
  /** Tool-call JSON validity floor, %. */
  readonly toolCalls: number;
  /** Context served at par, tokens. */
  readonly context: number;
  /** Availability floor over 30 days, %. */
  readonly availability: number;
}

/** The guarantee of a grade (1–4); undefined for anything else. */
export function guaranteeOf(grade: number): Guarantee | undefined {
  const g = GRADE_SPECS[grade as Grade];
  if (!g) return undefined;
  return {
    speed: g.speedFloorTokPerSec,
    firstToken: g.ttftP95MaxSec,
    quality: g.dciFloor,
    toolCalls: g.toolCallJsonValidityPct,
    context: g.minContextTokens,
    availability: g.availabilityFloorPct,
  };
}

export interface Measured {
  /** Median of the sellers' last probe speeds, tok/s; null when no probe measured a speed. */
  readonly speed: number | null;
  /** Mean availability of the sellers so far, %; null with no probe. */
  readonly availability: number | null;
  /** Sellers the gateway measures for the series. */
  readonly sellers: number;
}

const median = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The gateway's measurements per series id (only series it routes now, in delivery). */
export function measuredBySeries(p: GatewayProviders | undefined): ReadonlyMap<string, Measured> {
  const out = new Map<string, Measured>();
  for (const s of p?.series ?? []) {
    const speeds = s.sellers.map((x) => x.lastProbe?.tokPerSec).filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
    const probed = s.sellers.filter((x) => x.probes > 0);
    out.set(String(s.seriesId), {
      speed: median(speeds),
      availability: probed.length > 0 ? probed.reduce((t, x) => t + x.availabilityBps, 0) / probed.length / 100 : null,
      sellers: s.sellers.length,
    });
  }
  return out;
}

/** A speed on the meter, 0–1, on a log scale from 20 to 500 tok/s (so 40 and 400 both read). */
export function speedShare(tokPerSec: number): number {
  const lo = Math.log(20);
  const hi = Math.log(500);
  return Math.min(1, Math.max(0, (Math.log(Math.max(tokPerSec, 1)) - lo) / (hi - lo)));
}

/** A capability index on the meter, 0–1, against 60 (above the highest floor). */
export const qualityShare = (dci: number): number => Math.min(1, Math.max(0, dci / 60));

/** "200k", "128k" tokens of context. */
export const contextText = (tokens: number): string => (tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens));
