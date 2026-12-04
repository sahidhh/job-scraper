import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { computeGateMetrics, type GateSampleRow } from "@/features/jobs/domain/computeGateMetrics";
import { parseGateLabelsCsv, parseGateRowsJson, resolveGateSource } from "@/features/jobs/domain/sampleGateStrata";
import { optionalEnv } from "@/shared/infrastructure/env";

// Proof 1 (R1): gate skip rate + notify precision from a labelled sample.
// Logs go to stderr; stdout is the GateMetrics JSON only.
const USAGE = `usage: npm run gate:metrics -- (--rows-json <file> | --live) --labels <csv> [--role-selection <id>] [--resume-version <n>]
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
  console.error(`[gate-metrics] role selection ${roleSelectionId}, resume version ${resumeVersion}`);
  return new SupabaseJobRepository(client).listGateRows(roleSelectionId, resumeVersion);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "rows-json": { type: "string" },
      live: { type: "boolean" },
      labels: { type: "string" },
      "role-selection": { type: "string" },
      "resume-version": { type: "string" },
    },
  });
  const source = resolveGateSource({ rowsJson: values["rows-json"], live: values.live });
  if (source === null || values.labels === undefined) {
    console.error(USAGE);
    process.exit(2);
  }

  const labels = parseGateLabelsCsv(readFileSync(values.labels, "utf8"));
  const rows =
    source.kind === "rowsJson"
      ? parseGateRowsJson(readFileSync(source.path, "utf8"))
      : await loadLiveRows(values["role-selection"], values["resume-version"]);
  if (source.kind === "rowsJson") {
    console.error(`[gate-metrics] dry run: ${rows.length} rows from ${source.path} (no role selection / resume version)`);
  }

  const keywordThreshold = Number(optionalEnv("KEYWORD_THRESHOLD", "0.25"));
  const notifyThreshold = Number(optionalEnv("NOTIFY_THRESHOLD", "0.75"));
  console.error(`[gate-metrics] ${labels.length} labels from ${values.labels}; keyword ${keywordThreshold}, notify ${notifyThreshold}`);

  const metrics = computeGateMetrics(rows, labels, { keywordThreshold, notifyThreshold });
  console.log(JSON.stringify(metrics, null, 2));
}

main().catch((err: unknown) => {
  console.error("[gate-metrics] fatal error", err);
  process.exit(1);
});
