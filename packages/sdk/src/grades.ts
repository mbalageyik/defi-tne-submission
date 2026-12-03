/**
 * Grade floors (doc 04 §2.2, SPEC §3). Grades carry capability floors and speed floors at the same time,
 * and the two move in opposite directions across the ladder: frontier models are slower, so G1 has the
 * lowest speed floor and the highest dCI floor. A higher grade delivers a lower grade at par only if it
 * also meets the lower grade's speed floor.
 */
import { GRADE_INFO, GRADES, Grade, ProviderStatus, isGrade, type GradeCode } from './dgt.js';

export interface GradeSpec {
  readonly grade: Grade;
  readonly code: GradeCode;
  readonly name: string;
  /** Minimum dCI (pinned Artificial Analysis Intelligence Index composite, held-out suite as veto). */
  readonly dciFloor: number;
  /** Endpoint Accuracy Index floor: share of reference-model accuracy the endpoint preserves, %. */
  readonly endpointAccuracyFloorPct: number;
  /** Tool-call JSON validity floor, %. */
  readonly toolCallJsonValidityPct: number;
  /** Tool-call schema compliance floor, %; null where the grade sets none. */
  readonly toolCallSchemaCompliancePct: number | null;
  /** Output speed floor, p50 tokens per second. */
  readonly speedFloorTokPerSec: number;
  /** Time-to-first-token ceiling, p95 seconds. */
  readonly ttftP95MaxSec: number;
  /** Minimum context served at par, tokens. */
  readonly minContextTokens: number;
  /** Availability floor over a rolling 30 days, excluding buyer-side 429s, %. */
  readonly availabilityFloorPct: number;
  readonly identitySurveillance: string;
  readonly attestationTrack: string;
}

export const GRADE_SPECS: Readonly<Record<Grade, GradeSpec>> = {
  1: {
    grade: 1,
    code: 'G1',
    name: GRADE_INFO[1].name,
    dciFloor: 55,
    endpointAccuracyFloorPct: 98,
    toolCallJsonValidityPct: 99.0,
    toolCallSchemaCompliancePct: 97,
    speedFloorTokPerSec: 40,
    ttftP95MaxSec: 2.0,
    minContextTokens: 200_000,
    availabilityFloorPct: 99.5,
    identitySurveillance: 'KBF daily + MET weekly',
    attestationTrack: 'Surveilled',
  },
  2: {
    grade: 2,
    code: 'G2',
    name: GRADE_INFO[2].name,
    dciFloor: 42,
    endpointAccuracyFloorPct: 97,
    toolCallJsonValidityPct: 98.5,
    toolCallSchemaCompliancePct: 95,
    speedFloorTokPerSec: 60,
    ttftP95MaxSec: 1.2,
    minContextTokens: 128_000,
    availabilityFloorPct: 99.5,
    identitySurveillance: 'KBF daily',
    attestationTrack: 'Surveilled or Attested',
  },
  3: {
    grade: 3,
    code: 'G3',
    name: GRADE_INFO[3].name,
    dciFloor: 28,
    endpointAccuracyFloorPct: 96,
    toolCallJsonValidityPct: 97.0,
    toolCallSchemaCompliancePct: 92,
    speedFloorTokPerSec: 150,
    ttftP95MaxSec: 0.6,
    minContextTokens: 64_000,
    availabilityFloorPct: 99.0,
    identitySurveillance: 'KBF weekly',
    attestationTrack: 'Attested preferred',
  },
  4: {
    grade: 4,
    code: 'G4',
    name: GRADE_INFO[4].name,
    dciFloor: 15,
    endpointAccuracyFloorPct: 95,
    toolCallJsonValidityPct: 95.0,
    toolCallSchemaCompliancePct: null,
    speedFloorTokPerSec: 400,
    ttftP95MaxSec: 0.35,
    minContextTokens: 32_000,
    availabilityFloorPct: 99.0,
    identitySurveillance: 'MET weekly',
    attestationTrack: 'Attested',
  },
};

/** Population rules a listed grade must keep on a rolling 30-day basis (doc 04 §2.2). */
export const GRADE_POPULATION_RULES = Object.freeze({
  minIndependentModelFamilies: 3,
  minUnaffiliatedSellers: 5,
  maxSingleSellerShareBps: 4_000,
});

function spec(grade: number): GradeSpec {
  if (!isGrade(grade)) throw new RangeError(`invalid grade ${grade}`);
  return GRADE_SPECS[grade];
}

export const gradeSpec = (grade: number): GradeSpec => spec(grade);

/** Minimum dCI of a grade: G1 55 · G2 42 · G3 28 · G4 15. */
export const dciFloor = (grade: number): number => spec(grade).dciFloor;

/** Output speed floor of a grade, tok/s p50: G1 40 · G2 60 · G3 150 · G4 400. */
export const speedFloor = (grade: number): number => spec(grade).speedFloorTokPerSec;

/** The highest grade whose dCI floor `dci` meets, or null below G4. */
export function gradeForDci(dci: number): Grade | null {
  if (!Number.isFinite(dci)) throw new RangeError(`dci must be finite, got ${dci}`);
  for (const g of GRADES) if (dci >= GRADE_SPECS[g].dciFloor) return g;
  return null;
}

/** Whether measured output speed meets the grade's speed floor. */
export function meetsSpeedFloor(grade: number, tokPerSec: number): boolean {
  if (!Number.isFinite(tokPerSec) || tokPerSec < 0) return false;
  return tokPerSec >= speedFloor(grade);
}

/**
 * Gateway probe rule (SPEC §5.1): a probe of a series passes if it completed and the measured
 * tok/s is at least the series grade's speed floor.
 */
export function probePasses(seriesGrade: number, probe: { readonly completed: boolean; readonly tokPerSec: number }): boolean {
  return probe.completed && meetsSpeedFloor(seriesGrade, probe.tokPerSec);
}

/** The highest grade whose dCI floor and speed floor are both met, or null. */
export function highestQualifyingGrade(measured: { readonly dci: number; readonly tokPerSec: number }): Grade | null {
  for (const g of GRADES) {
    if (measured.dci >= GRADE_SPECS[g].dciFloor && meetsSpeedFloor(g, measured.tokPerSec)) return g;
  }
  return null;
}

/** Grades an endpoint qualified at `providerGrade` may sell: itself and every lower grade. */
export function deliverableGrades(providerGrade: number): readonly Grade[] {
  spec(providerGrade);
  return GRADES.filter((g) => g >= providerGrade);
}

/** A higher (numerically lower) grade delivers a lower one at par. */
export const canDeliverGrade = (providerGrade: number, seriesGrade: number): boolean =>
  isGrade(providerGrade) && isGrade(seriesGrade) && providerGrade <= seriesGrade;

/** A stricter (numerically higher) data class delivers a less strict one at par. */
export const canDeliverDataClass = (providerClass: number, seriesClass: number): boolean => providerClass >= seriesClass;

export interface ProviderTerms {
  readonly status: number;
  readonly grade: number;
  readonly region: number;
  readonly dataClass: number;
}

/**
 * Mirror of ProviderRegistry.isEligible: status ∈ {Qualified, Deranked}, a series grade no lower than G4,
 * provider.grade ≤ grade (numerically), same region, provider.dataClass ≥ dataClass.
 */
export function isEligible(
  provider: ProviderTerms,
  series: { readonly grade: number; readonly region: number; readonly dataClass: number },
): boolean {
  const activeStatus = provider.status === ProviderStatus.Qualified || provider.status === ProviderStatus.Deranked;
  return (
    activeStatus &&
    series.grade <= Grade.G4 &&
    provider.grade <= series.grade &&
    provider.region === series.region &&
    provider.dataClass >= series.dataClass
  );
}
