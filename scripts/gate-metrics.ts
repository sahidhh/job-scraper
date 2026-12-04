import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { computeGateMetrics } from "@/features/jobs/domain/computeGateMetrics";
import { GATE_SOURCE_USAGE, loadLiveGateRows, parseGateLabelsCsv, parseGateRowsJson, readGateThresholds, resolveGateSource } from "./lib/gateIo";

// Proof 1 (R1): gate skip rate + notify precision from a labelled sample.
// Logs go to stderr; stdout is the GateMetrics JSON only.
const USAGE = `usage: npm run gate:metrics -- (--rows-json <file> | --live) --labels <csv> [--role-selection <id>] [--resume-version <n>]
${GATE_SOURCE_USAGE}`;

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
      : await loadLiveGateRows((line) => console.error(`[gate-metrics] ${line}`), values["role-selection"], values["resume-version"]);
  if (source.kind === "rowsJson") {
    console.error(`[gate-metrics] dry run: ${rows.length} rows from ${source.path} (no role selection / resume version)`);
  }

  const { keywordThreshold, notifyThreshold } = readGateThresholds();
  console.error(`[gate-metrics] ${labels.length} labels from ${values.labels}; keyword ${keywordThreshold}, notify ${notifyThreshold}`);

  const metrics = computeGateMetrics(rows, labels, { keywordThreshold, notifyThreshold });
  console.error(
    `[gate-metrics] gate skip ${(metrics.gateSkipRate * 100).toFixed(1)}% (${metrics.gateSkipped}/${metrics.n}); precision k=${metrics.notifyRelevant}/${metrics.notifyLabelled}; below gate ${metrics.belowGateRelevant}/${metrics.belowGateLabelled} relevant`,
  );
  console.log(JSON.stringify(metrics, null, 2));
}

main().catch((err: unknown) => {
  console.error("[gate-metrics] fatal error", err);
  process.exit(1);
});
