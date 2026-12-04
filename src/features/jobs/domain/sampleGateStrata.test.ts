import { describe, expect, it } from "vitest";
import type { GateSampleRow } from "./computeGateMetrics";
import {
  parseGateLabelsCsv,
  parseGateRowsJson,
  resolveGateSource,
  sampleGateStrata,
  toGateLabelsCsv,
} from "./sampleGateStrata";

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
    const a = toGateLabelsCsv(sampleGateStrata(rows, OPTS).csvRows);
    const b = toGateLabelsCsv(sampleGateStrata([...rows].reverse(), OPTS).csvRows);
    const c = toGateLabelsCsv(sampleGateStrata(rows, { ...OPTS, seed: 7 }).csvRows);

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

  it("writes a blind CSV: no score or stratum column, relevant left empty", () => {
    const tricky = row({ aiScore: 0.9, title: 'Dev, "Senior"', companyName: "Example Co" });
    const csv = toGateLabelsCsv(sampleGateStrata([tricky], OPTS).csvRows);
    const [header, line] = csv.trimEnd().split("\n");

    expect(header).toBe("jobId,title,company,url,relevant");
    expect(header).not.toMatch(/score|stratum/i);
    expect(line).toBe(`${tricky.id},"Dev, ""Senior""",Example Co,${tricky.url},`);
  });
});

describe("parseGateLabelsCsv", () => {
  it("reads labelled rows, skips blank ones, and round-trips quoted fields", () => {
    const csv = [
      "jobId,title,company,url,relevant",
      'job-1,"Dev, ""Senior""",Example Co,https://example.com/job/1,1',
      "job-2,Dev,Example Co,https://example.com/job/2,no",
      "job-3,Dev,Example Co,https://example.com/job/3,",
      "job-4,Dev,Example Co,https://example.com/job/4,TRUE",
    ].join("\r\n");

    expect(parseGateLabelsCsv(csv)).toEqual([
      { jobId: "job-1", relevant: true },
      { jobId: "job-2", relevant: false },
      { jobId: "job-4", relevant: true },
    ]);
  });

  it("rejects an unknown relevant value and a missing column", () => {
    expect(() => parseGateLabelsCsv("jobId,relevant\njob-1,maybe")).toThrow(/job-1/);
    expect(() => parseGateLabelsCsv("jobId,title\njob-1,Dev")).toThrow(/relevant/);
  });
});

describe("parseGateRowsJson", () => {
  it("accepts GateSampleRow JSON and rejects a malformed row", () => {
    const good = [row({ aiScore: 0.9 })];
    expect(parseGateRowsJson(JSON.stringify(good))).toEqual(good);
    expect(() => parseGateRowsJson(JSON.stringify([{ id: "job-1" }]))).toThrow();
    expect(() => parseGateRowsJson(JSON.stringify([row({ ineligibleReason: null }), { ...row(), ineligibleReason: "nope" }]))).toThrow();
  });
});

describe("resolveGateSource", () => {
  it("needs exactly one of --rows-json or --live", () => {
    expect(resolveGateSource({})).toBeNull();
    expect(resolveGateSource({ rowsJson: "rows.json", live: true })).toBeNull();
    expect(resolveGateSource({ rowsJson: "rows.json" })).toEqual({ kind: "rowsJson", path: "rows.json" });
    expect(resolveGateSource({ live: true })).toEqual({ kind: "live" });
  });
});
