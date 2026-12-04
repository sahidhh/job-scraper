import { judgedScore } from "./computeJobStats";
import { isGateSkipped } from "./computeGateMetrics";
import type { GateSampleRow } from "./types";

export type GateStratum = "notify" | "belowNotify" | "gateSkipped";

export type GateCsvRow = { jobId: string; title: string; company: string; url: string; relevant: "" };

export type GateSampleOptions = {
  seed: number;
  notify: number;
  belowNotify: number;
  gateSkipped: number;
  keywordThreshold: number;
  notifyThreshold: number;
};

// mulberry32: small, seedable, good enough to draw a labelling sample.
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (pool.length > 0) out.push(...pool.splice(Math.floor(random() * pool.length), 1));
  return out;
}

function stratumOf(row: GateSampleRow, opts: GateSampleOptions): GateStratum | null {
  if (!row.isActive || row.ineligibleReason !== null || row.keywordScore === null) return null;
  const score = judgedScore(row);
  if (score !== null && score >= opts.notifyThreshold) return "notify";
  if (row.aiScore !== null) return "belowNotify";
  if (isGateSkipped(row, opts.keywordThreshold)) return "gateSkipped";
  return null;
}

/**
 * Draws the blind labelling sample for proof 1: three strata (notify-passing,
 * AI-scored below notify, gate-skipped), each a seeded random pick, then all
 * shuffled together. Expired jobs are never sampled: the labeller needs a
 * live posting (they still count in computeGateMetrics). Input is sorted by id first, so the same seed gives the
 * same sample whatever order the repository paged the rows in. A short
 * stratum gives all of its rows. The stratum per job goes only to answerKey;
 * csvRows carry no score or stratum, so the labeller cannot see them.
 */
export function sampleGateStrata(
  rows: readonly GateSampleRow[],
  opts: GateSampleOptions,
): { csvRows: GateCsvRow[]; answerKey: Record<string, GateStratum> } {
  const random = seededRandom(opts.seed);
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sizes: Record<GateStratum, number> = {
    notify: opts.notify,
    belowNotify: opts.belowNotify,
    gateSkipped: opts.gateSkipped,
  };

  const picked: { row: GateSampleRow; stratum: GateStratum }[] = [];
  for (const stratum of ["notify", "belowNotify", "gateSkipped"] as const) {
    const members = sorted.filter((row) => stratumOf(row, opts) === stratum);
    for (const row of shuffle(members, random).slice(0, sizes[stratum])) picked.push({ row, stratum });
  }

  const answerKey: Record<string, GateStratum> = {};
  const csvRows = shuffle(picked, random).map(({ row, stratum }) => {
    answerKey[row.id] = stratum;
    return { jobId: row.id, title: row.title, company: row.companyName, url: row.url, relevant: "" as const };
  });
  return { csvRows, answerKey };
}
