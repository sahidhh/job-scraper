import { judgedScore } from "./computeJobStats";
import type { GateLabel, GateRow } from "./types";

export type GateMetrics = {
  n: number;
  gateSkipped: number;
  gateSkipRate: number;
  notifyLabelled: number;
  notifyRelevant: number;
  precision: number | null;
  belowGateLabelled: number;
  belowGateRelevant: number;
};

/**
 * The keyword gate rule, shared by the metrics and the labelling sample so
 * the two can never drift: no AI score, no manual score, and a keyword score
 * below the threshold. A row AI-scored under an older, lower threshold is not
 * gate-skipped. Callers exclude ineligible rows first.
 */
export function isGateSkipped(row: GateRow, keywordThreshold: number): boolean {
  return row.aiScore === null && row.manualScore === null && row.keywordScore !== null && row.keywordScore < keywordThreshold;
}

/**
 * Measures the keyword gate and the notify cut for one (role, resume) row set.
 *
 * - n: eligible rows (ineligibleReason null, keywordScore not null).
 * - gateSkipped: eligible rows with no AI score and no manual score whose
 *   keywordScore is below the threshold. A row that was AI-scored under an
 *   older, lower threshold is not counted, so threshold changes do not
 *   inflate the rate.
 * - Labelled counts consider eligible rows only; labels for unknown jobIds
 *   are ignored. Notify uses judgedScore, so manual (0-100) rows count too.
 */
export function computeGateMetrics(
  rows: GateRow[],
  labels: GateLabel[],
  opts: { keywordThreshold: number; notifyThreshold: number },
): GateMetrics {
  const relevantByJobId = new Map(labels.map((label) => [label.jobId, label.relevant]));

  let n = 0;
  let gateSkipped = 0;
  let notifyLabelled = 0;
  let notifyRelevant = 0;
  let belowGateLabelled = 0;
  let belowGateRelevant = 0;

  for (const row of rows) {
    if (row.ineligibleReason !== null || row.keywordScore === null) continue;
    n += 1;

    const skipped = isGateSkipped(row, opts.keywordThreshold);
    if (skipped) gateSkipped += 1;

    const relevant = relevantByJobId.get(row.id);
    if (relevant === undefined) continue;

    const score = judgedScore(row);
    if (score !== null && score >= opts.notifyThreshold) {
      notifyLabelled += 1;
      if (relevant) notifyRelevant += 1;
    }
    if (skipped) {
      belowGateLabelled += 1;
      if (relevant) belowGateRelevant += 1;
    }
  }

  return {
    n,
    gateSkipped,
    gateSkipRate: n === 0 ? 0 : gateSkipped / n,
    notifyLabelled,
    notifyRelevant,
    precision: notifyLabelled === 0 ? null : notifyRelevant / notifyLabelled,
    belowGateLabelled,
    belowGateRelevant,
  };
}
