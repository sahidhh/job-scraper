import { describe, expect, it } from "vitest";
import type { GateSampleRow } from "./types";
import { sampleGateStrata } from "./sampleGateStrata";

const OPTS = {
  seed: 255,
  notify: 20,
  belowNotify: 15,
  gateSkipped: 15,
  keywordThreshold: 0.25,
  notifyThreshold: 0.75,
};

let nextId = 0;
function row(overrides: Partial<GateSampleRow> = {}): GateSampleRow {
  nextId += 1;
  const id = `job-${String(nextId).padStart(3, "0")}`;
  return {
    id,
    title: `Engineer ${nextId}`,
    companyName: "Example Co",
    url: `https://example.com/job/${nextId}`,
    isActive: true,
    keywordScore: 0.5,
    aiScore: null,
    ineligibleReason: null,
    retryCount: 0,
    manualScore: null,
    ...overrides,
  };
}

function corpus(): GateSampleRow[] {
  return [
    ...Array.from({ length: 30 }, () => row({ aiScore: 0.9 })),
    ...Array.from({ length: 25 }, () => row({ aiScore: 0.4 })),
    ...Array.from({ length: 25 }, () => row({ keywordScore: 0.1 })),
    row({ keywordScore: 0.1, ineligibleReason: "no_sponsorship" }),
    row({ keywordScore: null }),
  ];
}

describe("sampleGateStrata", () => {
  it("takes the requested size from each stratum", () => {
    const { csvRows, answerKey } = sampleGateStrata(corpus(), OPTS);

    expect(csvRows).toHaveLength(50);
    const strata = Object.values(answerKey);
    expect(strata.filter((s) => s === "notify")).toHaveLength(20);
    expect(strata.filter((s) => s === "belowNotify")).toHaveLength(15);
    expect(strata.filter((s) => s === "gateSkipped")).toHaveLength(15);
    expect(csvRows.map((r) => r.jobId).sort()).toEqual(Object.keys(answerKey).sort());
  });

  it("gives the same CSV for the same seed, whatever the input order", () => {
    const rows = corpus();
    const a = JSON.stringify(sampleGateStrata(rows, OPTS).csvRows);
    const b = JSON.stringify(sampleGateStrata([...rows].reverse(), OPTS).csvRows);
    const c = JSON.stringify(sampleGateStrata(rows, { ...OPTS, seed: 7 }).csvRows);

    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it("shuffles the strata together instead of listing them in blocks", () => {
    const { csvRows, answerKey } = sampleGateStrata(corpus(), OPTS);
    const firstTwenty = csvRows.slice(0, 20).map((r) => answerKey[r.jobId]);

    expect(new Set(firstTwenty).size).toBeGreaterThan(1);
  });

  it("takes all rows of a short stratum and does not crash", () => {
    const rows = [row({ aiScore: 0.9 }), row({ aiScore: 0.9 }), row({ keywordScore: 0.1 })];
    const { csvRows, answerKey } = sampleGateStrata(rows, OPTS);

    expect(csvRows).toHaveLength(3);
    expect(Object.values(answerKey).sort()).toEqual(["gateSkipped", "notify", "notify"]);
    expect(sampleGateStrata([], OPTS).csvRows).toEqual([]);
  });

  it("puts a manual-score row in notify via judgedScore and leaves out ineligible rows", () => {
    const manual = row({ manualScore: 90 });
    const ineligible = row({ aiScore: 0.9, ineligibleReason: "no_sponsorship" });
    const aiBelowGate = row({ aiScore: 0.4, keywordScore: 0.1 });
    const { answerKey } = sampleGateStrata([manual, ineligible, aiBelowGate], OPTS);

    expect(answerKey).toEqual({ [manual.id]: "notify", [aiBelowGate.id]: "belowNotify" });
  });


  it("never samples an expired job: the labeller needs a live posting", () => {
    const rows = [
      ...Array.from({ length: 5 }, () => row({ aiScore: 0.9, isActive: false })),
      ...Array.from({ length: 3 }, () => row({ aiScore: 0.9 })),
      row({ keywordScore: 0.1, isActive: false }),
    ];

    const { answerKey } = sampleGateStrata(rows, OPTS);

    const expired = new Set(rows.filter((r) => !r.isActive).map((r) => r.id));
    expect(Object.keys(answerKey)).toHaveLength(3);
    expect(Object.keys(answerKey).some((id) => expired.has(id))).toBe(false);
  });
});
