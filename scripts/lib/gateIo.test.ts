import { describe, expect, it } from "vitest";
import type { GateSampleRow } from "@/features/jobs/domain/types";
import { sampleGateStrata } from "@/features/jobs/domain/sampleGateStrata";
import { parseGateLabelsCsv, parseGateRowsJson, resolveGateSource, toGateLabelsCsv } from "./gateIo";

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

describe("toGateLabelsCsv", () => {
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
    const noIsActive: Partial<GateSampleRow> = row();
    delete noIsActive.isActive;
    expect(() => parseGateRowsJson(JSON.stringify([noIsActive]))).toThrow();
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
