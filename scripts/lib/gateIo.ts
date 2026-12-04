import { z } from "zod";
import { INELIGIBLE_REASON_LABELS, type IneligibleReason } from "@/features/scoring/domain/classifyEligibility";
import type { GateCsvRow } from "@/features/jobs/domain/sampleGateStrata";
import type { GateLabel, GateSampleRow } from "@/features/jobs/domain/types";
import { optionalEnv } from "@/shared/infrastructure/env";
import { escapeCsvCell } from "./exportTopMatchesFormat";

// I/O for the gate-metrics proof scripts (gate-sample.ts, gate-metrics.ts):
// CSV and JSON files, the source flag and the live Supabase read. The pure
// rules stay in src/features/jobs/domain (sampleGateStrata, computeGateMetrics).

const CSV_COLUMNS = ["jobId", "title", "company", "url", "relevant"] as const;

export const GATE_SOURCE_USAGE = `  --rows-json  read GateSampleRow[] from a file; never touches Supabase
  --live       read all scored rows from Supabase (default: active role selection + active resume)`;

export function toGateLabelsCsv(rows: readonly GateCsvRow[]): string {
  const lines = [CSV_COLUMNS.join(","), ...rows.map((row) => CSV_COLUMNS.map((c) => escapeCsvCell(row[c])).join(","))];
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
  isActive: z.boolean(),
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

/** KEYWORD_THRESHOLD and NOTIFY_THRESHOLD, with the same defaults as score.ts and notify.ts. */
export function readGateThresholds(): { keywordThreshold: number; notifyThreshold: number } {
  return {
    keywordThreshold: Number(optionalEnv("KEYWORD_THRESHOLD", "0.25")),
    notifyThreshold: Number(optionalEnv("NOTIFY_THRESHOLD", "0.75")),
  };
}

/**
 * Reads every scored row for one (role selection, resume version) from
 * Supabase. Defaults: the active role selection and the active resume. The
 * imports are lazy, so a --rows-json run never loads the Supabase client.
 */
export async function loadLiveGateRows(
  log: (line: string) => void,
  roleSelectionArg?: string,
  resumeVersionArg?: string,
): Promise<GateSampleRow[]> {
  const [{ createSupabaseServiceClient }, { SupabaseJobRepository }, { SupabaseResumeRepository }, { SupabaseRoleRepository }] =
    await Promise.all([
      import("@/shared/infrastructure/supabaseClient"),
      import("@/features/jobs/infrastructure/SupabaseJobRepository"),
      import("@/features/resume/infrastructure/SupabaseResumeRepository"),
      import("@/features/roles/infrastructure/SupabaseRoleRepository"),
    ]);
  const client = createSupabaseServiceClient();

  const roleSelectionId = roleSelectionArg ?? (await new SupabaseRoleRepository(client).getActiveSelection())?.id;
  if (!roleSelectionId) throw new Error("no --role-selection and no active role selection");
  const resumeVersion =
    resumeVersionArg !== undefined
      ? Number(resumeVersionArg)
      : (await new SupabaseResumeRepository(client).getActive())?.version;
  if (resumeVersion === undefined || !Number.isInteger(resumeVersion)) {
    throw new Error("no valid --resume-version and no active resume");
  }
  log(`role selection ${roleSelectionId}, resume version ${resumeVersion}`);
  return new SupabaseJobRepository(client).listGateRows(roleSelectionId, resumeVersion);
}
