import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { GateSampleRow } from "@/features/jobs/domain/computeGateMetrics";
import {
  parseGateRowsJson,
  resolveGateSource,
  sampleGateStrata,
  toGateLabelsCsv,
} from "@/features/jobs/domain/sampleGateStrata";
import { optionalEnv } from "@/shared/infrastructure/env";

// Proof 1 (R1): writes a blind, seeded labelling sample for the keyword gate.
// Exactly one source: --rows-json <file> (dry run, no Supabase) or --live.
const USAGE = `usage: npm run gate:sample -- (--rows-json <file> | --live) [--role-selection <id>] [--resume-version <n>] [--out-dir <dir>] [--seed <n>]
  --rows-json  read GateSampleRow[] from a file; never touches Supabase
  --live       read all scored rows from Supabase (default: active role selection + active resume)`;

async function loadLiveRows(roleSelectionArg?: string, resumeVersionArg?: string): Promise<GateSampleRow[]> {
  // Lazy imports: a --rows-json run never loads or constructs the Supabase client.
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
  console.log(`[gate-sample] role selection ${roleSelectionId}, resume version ${resumeVersion}`);
  return new SupabaseJobRepository(client).listGateRows(roleSelectionId, resumeVersion);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "rows-json": { type: "string" },
      live: { type: "boolean" },
      "role-selection": { type: "string" },
      "resume-version": { type: "string" },
      "out-dir": { type: "string" },
      seed: { type: "string" },
    },
  });
  const source = resolveGateSource({ rowsJson: values["rows-json"], live: values.live });
  if (source === null) {
    console.error(USAGE);
    process.exit(2);
  }

  const rows =
    source.kind === "rowsJson"
      ? parseGateRowsJson(readFileSync(source.path, "utf8"))
      : await loadLiveRows(values["role-selection"], values["resume-version"]);
  if (source.kind === "rowsJson") {
    console.log(`[gate-sample] dry run: ${rows.length} rows from ${source.path} (no role selection / resume version)`);
  }

  const seed = Number(values.seed ?? "255");
  const keywordThreshold = Number(optionalEnv("KEYWORD_THRESHOLD", "0.25"));
  const notifyThreshold = Number(optionalEnv("NOTIFY_THRESHOLD", "0.75"));
  const { csvRows, answerKey } = sampleGateStrata(rows, {
    seed,
    notify: 20,
    belowNotify: 15,
    gateSkipped: 15,
    keywordThreshold,
    notifyThreshold,
  });

  const outDir = values["out-dir"] ?? "gate-out";
  mkdirSync(outDir, { recursive: true });
  const csvPath = path.join(outDir, "labels.csv");
  const keyPath = path.join(outDir, "answer-key.json");
  writeFileSync(csvPath, toGateLabelsCsv(csvRows));
  writeFileSync(
    keyPath,
    `${JSON.stringify({ seed, keywordThreshold, notifyThreshold, strata: answerKey }, null, 2)}\n`,
  );

  const counts = Object.values(answerKey).reduce<Record<string, number>>((acc, s) => {
    acc[s] = (acc[s] ?? 0) + 1;
    return acc;
  }, {});
  console.log(
    `[gate-sample] seed ${seed}, keyword ${keywordThreshold}, notify ${notifyThreshold}: ${csvRows.length} rows ${JSON.stringify(counts)}`,
  );
  console.log(`[gate-sample] wrote ${csvPath} and ${keyPath}`);
}

main().catch((err: unknown) => {
  console.error("[gate-sample] fatal error", err);
  process.exit(1);
});
