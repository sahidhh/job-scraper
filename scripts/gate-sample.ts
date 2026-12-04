import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { sampleGateStrata } from "@/features/jobs/domain/sampleGateStrata";
import {
  GATE_SOURCE_USAGE,
  loadLiveGateRows,
  parseGateRowsJson,
  readGateThresholds,
  resolveGateSource,
  toGateLabelsCsv,
} from "./lib/gateIo";

// Proof 1 (R1): writes a blind, seeded labelling sample for the keyword gate.
// Exactly one source: --rows-json <file> (dry run, no Supabase) or --live.
const USAGE = `usage: npm run gate:sample -- (--rows-json <file> | --live) [--role-selection <id>] [--resume-version <n>] [--out-dir <dir>] [--seed <n>]
${GATE_SOURCE_USAGE}`;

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
      : await loadLiveGateRows((line) => console.log(`[gate-sample] ${line}`), values["role-selection"], values["resume-version"]);
  if (source.kind === "rowsJson") {
    console.log(`[gate-sample] dry run: ${rows.length} rows from ${source.path} (no role selection / resume version)`);
  }

  const seed = Number(values.seed ?? "255");
  const { keywordThreshold, notifyThreshold } = readGateThresholds();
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
