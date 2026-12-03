import { computeJobStats, judgedScore } from "./computeJobStats";

// computeJobStats does not export its row type; derive it from the function
// signature (same pattern as computeJobStats.test.ts) instead of copying it.
type StatsRow = Parameters<typeof computeJobStats>[0][number];

export type GateRow = StatsRow & { id: string };
export type GateSampleRow = GateRow & { title: string; companyName: string; url: string };

export type GateLabel = { jobId: string; relevant: boolean };

export type GateMetrics = {
  n: number;
  gateSkipped: number;
  gateSkipRate: number;
  notifyLabelled: number;
  precision: number | null;
  belowGateLabelled: number;
  belowGateRelevant: number;
};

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

    const skipped = row.aiScore === null && row.manualScore === null && row.keywordScore < opts.keywordThreshold;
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
    precision: notifyLabelled === 0 ? null : notifyRelevant / notifyLabelled,
    belowGateLabelled,
    belowGateRelevant,
  };
}
