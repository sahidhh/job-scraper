import { describe, expect, it } from "vitest";
import { makeJob } from "@/components/dashboard/testJobFixture";
import { computeGateMetrics } from "./computeGateMetrics";
import type { GateRow } from "./types";

const OPTS = { keywordThreshold: 0.25, notifyThreshold: 0.75 };

let nextId = 0;
function row(overrides: Partial<GateRow> = {}): GateRow {
  nextId += 1;
  return {
    id: `job-${nextId}`,
    keywordScore: 0.5,
    aiScore: null,
    ineligibleReason: null,
    retryCount: 0,
    manualScore: null,
    ...overrides,
  };
}

describe("computeGateMetrics", () => {
  it("accepts a row built from the real dashboard job fixture", () => {
    // Tracer: a full JobWithScore must satisfy GateRow without mapping.
    const job = makeJob({ keywordScore: 0.1 });
    const metrics = computeGateMetrics([job], [{ jobId: job.id, relevant: true }], OPTS);
    expect(metrics).toEqual({
      n: 1,
      gateSkipped: 1,
      gateSkipRate: 1,
      notifyLabelled: 0,
      notifyRelevant: 0,
      precision: null,
      belowGateLabelled: 1,
      belowGateRelevant: 1,
    });
  });

  it("excludes ineligible and null-keyword rows from n", () => {
    const metrics = computeGateMetrics(
      [
        row({ keywordScore: 0.1 }),
        row({ keywordScore: 0.1, ineligibleReason: "geo_locked" }),
        row({ keywordScore: null }),
        row({ aiScore: 0.8 }),
      ],
      [],
      OPTS,
    );
    expect(metrics.n).toBe(2);
    expect(metrics.gateSkipped).toBe(1);
    expect(metrics.gateSkipRate).toBe(0.5);
  });

  it("does not count a row with aiScore set and keywordScore below threshold as gate-skipped", () => {
    const metrics = computeGateMetrics([row({ aiScore: 0.6, keywordScore: 0.1 })], [], OPTS);
    expect(metrics.n).toBe(1);
    expect(metrics.gateSkipped).toBe(0);
    expect(metrics.gateSkipRate).toBe(0);
  });

  it("does not count a manualScore row below the keyword threshold as gate-skipped", () => {
    const metrics = computeGateMetrics([row({ manualScore: 40, keywordScore: 0.1 })], [], OPTS);
    expect(metrics.gateSkipped).toBe(0);
  });

  it("uses judgedScore for notify, so a manualScore row on the 0-100 scale can pass", () => {
    const manualPass = row({ manualScore: 80 });
    const manualFail = row({ manualScore: 70 });
    const aiPass = row({ aiScore: 0.75 });
    const metrics = computeGateMetrics(
      [manualPass, manualFail, aiPass],
      [
        { jobId: manualPass.id, relevant: true },
        { jobId: manualFail.id, relevant: true },
        { jobId: aiPass.id, relevant: false },
      ],
      OPTS,
    );
    expect(metrics.notifyLabelled).toBe(2);
    expect(metrics.notifyRelevant).toBe(1);
    expect(metrics.precision).toBe(0.5);
  });

  it("gives precision null when no labelled row passes notify", () => {
    const low = row({ aiScore: 0.3 });
    const metrics = computeGateMetrics([low], [{ jobId: low.id, relevant: true }], OPTS);
    expect(metrics.notifyLabelled).toBe(0);
    expect(metrics.precision).toBeNull();
  });

  it("counts below-gate labelled and relevant rows", () => {
    const skippedRelevant = row({ keywordScore: 0.1 });
    const skippedIrrelevant = row({ keywordScore: 0.2 });
    const skippedUnlabelled = row({ keywordScore: 0.05 });
    const aboveGate = row({ keywordScore: 0.4 });
    const metrics = computeGateMetrics(
      [skippedRelevant, skippedIrrelevant, skippedUnlabelled, aboveGate],
      [
        { jobId: skippedRelevant.id, relevant: true },
        { jobId: skippedIrrelevant.id, relevant: false },
        { jobId: aboveGate.id, relevant: true },
      ],
      OPTS,
    );
    expect(metrics.gateSkipped).toBe(3);
    expect(metrics.belowGateLabelled).toBe(2);
    expect(metrics.belowGateRelevant).toBe(1);
  });

  it("ignores labels whose jobId is not in rows", () => {
    const metrics = computeGateMetrics([row({ aiScore: 0.9 })], [{ jobId: "missing", relevant: true }], OPTS);
    expect(metrics.notifyLabelled).toBe(0);
    expect(metrics.belowGateLabelled).toBe(0);
  });

  it("takes both thresholds from opts", () => {
    const r = row({ keywordScore: 0.3, aiScore: null });
    const scored = row({ aiScore: 0.6 });
    const labels = [
      { jobId: r.id, relevant: true },
      { jobId: scored.id, relevant: true },
    ];
    const defaults = computeGateMetrics([r, scored], labels, OPTS);
    expect(defaults.gateSkipped).toBe(0);
    expect(defaults.notifyLabelled).toBe(0);

    const raised = computeGateMetrics([r, scored], labels, { keywordThreshold: 0.35, notifyThreshold: 0.5 });
    expect(raised.gateSkipped).toBe(1);
    expect(raised.belowGateLabelled).toBe(1);
    expect(raised.notifyLabelled).toBe(1);
    expect(raised.precision).toBe(1);
  });

  it("returns n 0 and gateSkipRate 0 for empty rows", () => {
    expect(computeGateMetrics([], [], OPTS)).toEqual({
      n: 0,
      gateSkipped: 0,
      gateSkipRate: 0,
      notifyLabelled: 0,
      notifyRelevant: 0,
      precision: null,
      belowGateLabelled: 0,
      belowGateRelevant: 0,
    });
  });
});
