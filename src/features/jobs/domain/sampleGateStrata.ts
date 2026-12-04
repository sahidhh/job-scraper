import { z } from "zod";
import { INELIGIBLE_REASON_LABELS, type IneligibleReason } from "@/features/scoring/domain/classifyEligibility";
import { judgedScore } from "./computeJobStats";
import type { GateLabel, GateSampleRow } from "./computeGateMetrics";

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

const CSV_COLUMNS = ["jobId", "title", "company", "url", "relevant"] as const;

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
  if (row.ineligibleReason !== null || row.keywordScore === null) return null;
  const score = judgedScore(row);
  if (score !== null && score >= opts.notifyThreshold) return "notify";
  if (row.aiScore !== null) return "belowNotify";
  if (row.manualScore === null && row.keywordScore < opts.keywordThreshold) return "gateSkipped";
  return null;
}

/**
 * Draws the blind labelling sample for proof 1: three strata (notify-passing,
 * AI-scored below notify, gate-skipped), each a seeded random pick, then all
 * shuffled together. Input is sorted by id first, so the same seed gives the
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

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toGateLabelsCsv(rows: readonly GateCsvRow[]): string {
  const lines = [CSV_COLUMNS.join(","), ...rows.map((row) => CSV_COLUMNS.map((c) => csvField(row[c])).join(","))];
  return `${lines.join("\n")}\n`;
}

function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records.filter((r) => r.some((value) => value.trim() !== ""));
}

const TRUE_VALUES = new Set(["1", "true", "yes", "y"]);
const FALSE_VALUES = new Set(["0", "false", "no", "n"]);

/** Reads a filled labels.csv. Rows with an empty `relevant` are unlabelled and skipped. */
export function parseGateLabelsCsv(text: string): GateLabel[] {
  const [header, ...records] = parseCsv(text.replace(/^﻿/, ""));
  const jobIdIndex = header?.indexOf("jobId") ?? -1;
  const relevantIndex = header?.indexOf("relevant") ?? -1;
  if (jobIdIndex < 0 || relevantIndex < 0) throw new Error("labels CSV needs a jobId and a relevant column");

  const labels: GateLabel[] = [];
  for (const record of records) {
    const jobId = (record[jobIdIndex] ?? "").trim();
    const value = (record[relevantIndex] ?? "").trim().toLowerCase();
    if (value === "") continue;
    if (TRUE_VALUES.has(value)) labels.push({ jobId, relevant: true });
    else if (FALSE_VALUES.has(value)) labels.push({ jobId, relevant: false });
    else throw new Error(`labels CSV: job ${jobId} has relevant="${value}"; use 1/0, yes/no or true/false`);
  }
  return labels;
}

const ineligibleReasonSchema = z.custom<IneligibleReason>(
  (value) => typeof value === "string" && Object.hasOwn(INELIGIBLE_REASON_LABELS, value),
);

const gateSampleRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  companyName: z.string(),
  url: z.string(),
  keywordScore: z.number().nullable(),
  aiScore: z.number().nullable(),
  manualScore: z.number().nullable(),
  ineligibleReason: ineligibleReasonSchema.nullable(),
  retryCount: z.number().nullable(),
});

/** Parses a --rows-json dry-run file (an array of GateSampleRow, as listGateRows returns). */
export function parseGateRowsJson(text: string): GateSampleRow[] {
  return z.array(gateSampleRowSchema).parse(JSON.parse(text));
}

export type GateSource = { kind: "rowsJson"; path: string } | { kind: "live" };

/** The gate scripts need exactly one source; null means print usage and exit 2. */
export function resolveGateSource(args: { rowsJson?: string; live?: boolean }): GateSource | null {
  const hasRowsJson = args.rowsJson !== undefined;
  const live = args.live === true;
  if (hasRowsJson === live) return null;
  return args.rowsJson !== undefined ? { kind: "rowsJson", path: args.rowsJson } : { kind: "live" };
}
