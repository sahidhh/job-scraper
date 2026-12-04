import { createHash } from "node:crypto";
import type { JobRepository } from "@/features/jobs/domain/JobRepository";
import type {
  CompanyHistoryPage,
  CreateStatusInput,
  Job,
  JobFilters,
  JobsPage,
  JobStatus,
  JobWithScore,
  NormalizedJob,
  UpdateStatusInput,
  UpsertResult,
} from "@/features/jobs/domain/types";
import type { GateSampleRow } from "@/features/jobs/domain/types";
import { computeFingerprint } from "@/features/jobs/application/computeFingerprint";
import { computeJobStats, judgedScore } from "@/features/jobs/domain/computeJobStats";
import { isAboveShrug } from "@/features/scoring/domain/scoreBands";
import { normalizeCompanyName } from "@/features/companies/domain/normalizeCompanyName";
import type { JobSource } from "@/shared/domain/enums";
import { jobMatchesRoles } from "@/shared/domain/roleMatch";
import { buildRoleFilter, sanitizeRoleForFilter } from "@/shared/infrastructure/roleFilter";
import type { TypedSupabaseClient } from "@/shared/infrastructure/supabaseClient";
import { toAppError } from "@/shared/infrastructure/supabaseError";
import type { Database } from "../../../../supabase/database.types";

type JobRow = Database["public"]["Tables"]["jobs"]["Row"];
type JobInsertRow = Database["public"]["Tables"]["jobs"]["Insert"];
type JobStatusRow = Database["public"]["Tables"]["job_statuses"]["Row"];
type JobDuplicateInsertRow = Database["public"]["Tables"]["job_duplicates"]["Insert"];

const ARCHIVED_STATUS_LABEL = "Archived";

// findForDashboard doesn't select `description` (P1 #4) -- never rendered
// by JobRow, and dropping it shrinks the dashboard's RSC payload.
interface DashboardJobRow extends Omit<JobRow, "description"> {
  canonical_company_name: string;
  fingerprint: string;
  contact_email: string | null;
  contact_email_category: string | null;
  contact_email_confidence: string | null;
  job_scores: {
    keyword_score: number;
    ai_score: number | null;
    ai_reasoning: string | null;
    overall_score: number | null;
    overall_score_reasons: string[] | null;
    retry_count: number | null;
    role_selection_id: string;
  }[];
  // PostgREST returns a single object (or null) for 1-to-1 FK/PK joins,
  // while older test fixtures pass a 1-element array.
  job_state:
    | { status_id: string | null; job_statuses: { id: string; label: string; color: string } | null }
    | { status_id: string | null; job_statuses: { id: string; label: string; color: string } | null }[]
    | null;
}

// Columns selected in findForDashboard; mirrors DashboardJobRow but without
// the embedded foreign-table columns (those are added by PostgREST).
const DASHBOARD_SELECT =
  "id, source, source_job_id, company_id, company_name, canonical_company_name, title, location_raw, location_tags, url, min_years, posted_at, first_seen_at, last_seen_at, updated_at, is_active, inactive_reason, ineligible_reason, fingerprint, contact_email, contact_email_category, contact_email_confidence, manual_score, manual_standout, manual_verify, manual_requirements, job_scores!left(keyword_score, ai_score, ai_reasoning, overall_score, overall_score_reasons, retry_count, role_selection_id), job_state!left(status_id, job_statuses(id, label, color))";

const UPSERT_BATCH_SIZE = 500;

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    source: row.source,
    sourceJobId: row.source_job_id,
    companyId: row.company_id,
    companyName: row.company_name,
    title: row.title,
    locationRaw: row.location_raw,
    locationTags: row.location_tags,
    description: row.description,
    url: row.url,
    postedAt: row.posted_at,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    updatedAt: row.updated_at,
    isActive: row.is_active,
    inactiveReason: row.inactive_reason,
    minYears: row.min_years ?? null,
    canonicalCompanyName: row.canonical_company_name,
    fingerprint: row.fingerprint,
    contactEmail: row.contact_email,
    contactEmailCategory: row.contact_email_category as Job["contactEmailCategory"],
    contactEmailConfidence: row.contact_email_confidence as Job["contactEmailConfidence"],
    salaryCurrency: row.salary_currency,
    salaryMin: row.salary_min,
    salaryMax: row.salary_max,
    salaryPeriod: row.salary_period as Job["salaryPeriod"],
    salaryConfidence: row.salary_confidence as Job["salaryConfidence"],
    employmentType: row.employment_type as Job["employmentType"],
    seniority: row.seniority as Job["seniority"],
    workArrangement: row.work_arrangement as Job["workArrangement"],
    visaSponsorship: row.visa_sponsorship,
    relocationAssistance: row.relocation_assistance,
    securityClearance: row.security_clearance,
    urgentHiring: row.urgent_hiring,
    ineligibleReason: row.ineligible_reason as Job["ineligibleReason"],
    manualScore: row.manual_score,
    manualStandout: row.manual_standout,
    manualVerify: row.manual_verify,
    manualRequirements: row.manual_requirements,
  };
}

// PostgREST cannot order the parent `jobs` rows by the embedded one-to-many
// `job_scores.overall_score` column -- a `.order(..., { foreignTable })` on it
// is a silent no-op that left the dashboard effectively posted_at-ordered
// (freshness) instead of score-ranked. findForDashboard therefore fetches the
// filtered set (bounded by DASHBOARD_FETCH_CAP -- single-user scale, see
// design/limitations.md for the ceiling + the RPC follow-up) ordered by
// posted_at, then applies the real ranking in memory with this comparator:
// overall_score desc, nulls last, posted_at desc as the tiebreaker.
const DASHBOARD_FETCH_CAP = 1000;

function byOverallScoreDescThenPostedAt(a: JobWithScore, b: JobWithScore): number {
  if (a.overallScore !== b.overallScore) {
    if (a.overallScore === null) return 1; // nulls (unscored) last
    if (b.overallScore === null) return -1;
    return b.overallScore - a.overallScore; // higher score first
  }
  const pa = a.postedAt ?? "";
  const pb = b.postedAt ?? "";
  return pa < pb ? 1 : pa > pb ? -1 : 0; // newer posted_at first
}

// Claude-routine rows never have a job_scores row (overallScore always
// null), so origin='routine_agent' ranks by manualScore instead -- same
// null-handling/tiebreaker shape as byOverallScoreDescThenPostedAt above.
function byManualScoreDescThenPostedAt(a: JobWithScore, b: JobWithScore): number {
  if (a.manualScore !== b.manualScore) {
    if (a.manualScore === null) return 1;
    if (b.manualScore === null) return -1;
    return b.manualScore - a.manualScore;
  }
  const pa = a.postedAt ?? "";
  const pb = b.postedAt ?? "";
  return pa < pb ? 1 : pa > pb ? -1 : 0;
}

function toDashboardJob(row: DashboardJobRow): JobWithScore {
  const score = row.job_scores[0] as DashboardJobRow["job_scores"][number] | undefined;
  const jobState = Array.isArray(row.job_state) ? row.job_state[0] : row.job_state;
  const status = jobState?.job_statuses ?? null;
  return {
    id: row.id,
    source: row.source,
    sourceJobId: row.source_job_id,
    companyId: row.company_id,
    companyName: row.company_name,
    title: row.title,
    locationRaw: row.location_raw,
    locationTags: row.location_tags,
    url: row.url,
    postedAt: row.posted_at,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    updatedAt: row.updated_at,
    isActive: row.is_active,
    inactiveReason: row.inactive_reason,
    ineligibleReason: row.ineligible_reason as JobWithScore["ineligibleReason"],
    keywordScore: score?.keyword_score ?? null,
    aiScore: score?.ai_score ?? null,
    aiReasoning: score?.ai_reasoning ?? null,
    overallScore: score?.overall_score ?? null,
    overallScoreReasons: score?.overall_score_reasons ?? null,
    retryCount: score?.retry_count ?? null,
    minYears: row.min_years ?? null,
    statusId: status?.id ?? null,
    statusLabel: status?.label ?? null,
    statusColor: status?.color ?? null,
    manualScore: row.manual_score,
    manualStandout: row.manual_standout,
    manualVerify: row.manual_verify,
    manualRequirements: row.manual_requirements,
  };
}

// listGateRows: only the columns computeGateMetrics and the labelling sample
// read. The job_scores embed is filtered to one (role, resume) pair, so it
// holds zero or one row.
type GateJobRow = Pick<DashboardJobRow, "id" | "title" | "company_name" | "url" | "is_active" | "manual_score" | "ineligible_reason"> & {
  job_scores: Pick<DashboardJobRow["job_scores"][number], "keyword_score" | "ai_score" | "retry_count">[];
};

const GATE_SELECT =
  "id, title, company_name, url, is_active, manual_score, ineligible_reason, job_scores!left(keyword_score, ai_score, retry_count, role_selection_id)";

const GATE_PAGE_SIZE = 1000;

function toGateSampleRow(row: GateJobRow): GateSampleRow {
  const score = row.job_scores[0];
  return {
    id: row.id,
    title: row.title,
    companyName: row.company_name,
    url: row.url,
    isActive: row.is_active,
    keywordScore: score?.keyword_score ?? null,
    aiScore: score?.ai_score ?? null,
    manualScore: row.manual_score,
    ineligibleReason: row.ineligible_reason as GateSampleRow["ineligibleReason"],
    retryCount: score?.retry_count ?? null,
  };
}

function toJobStatus(row: Pick<JobStatusRow, "id" | "label" | "color" | "sort_order">): JobStatus {
  return { id: row.id, label: row.label, color: row.color, sortOrder: row.sort_order };
}

// `excluded.first_seen_at` is never written, so the existing value (or the
// `first_seen_at` column default on insert) is preserved on conflict.
// `last_seen_at` IS always written -- it stamps the current scrape run on
// every touch (new or existing job), which is what the expiration sweep reads.
function toUpsertRow(job: NormalizedJob, fingerprint: string): JobInsertRow {
  const now = new Date().toISOString();
  return {
    source: job.source,
    source_job_id: job.sourceJobId,
    company_id: job.companyId,
    company_name: job.companyName,
    canonical_company_name: normalizeCompanyName(job.companyName),
    title: job.title,
    location_raw: job.locationRaw,
    location_tags: job.locationTags,
    description: job.description,
    url: job.url,
    posted_at: job.postedAt,
    updated_at: now,
    last_seen_at: now,
    is_active: true,
    min_years: job.minYears ?? null,
    fingerprint,
    contact_email: job.contactEmail ?? null,
    contact_email_category: job.contactEmailCategory ?? null,
    contact_email_confidence: job.contactEmailConfidence ?? null,
    salary_currency: job.salaryCurrency ?? null,
    salary_min: job.salaryMin ?? null,
    salary_max: job.salaryMax ?? null,
    salary_period: job.salaryPeriod ?? null,
    salary_confidence: job.salaryConfidence ?? null,
    employment_type: job.employmentType ?? null,
    seniority: job.seniority ?? null,
    work_arrangement: job.workArrangement ?? null,
    visa_sponsorship: job.visaSponsorship ?? null,
    relocation_assistance: job.relocationAssistance ?? null,
    security_clearance: job.securityClearance ?? false,
    urgent_hiring: job.urgentHiring ?? false,
    ineligible_reason: job.ineligibleReason ?? null,
    manual_score: job.manualScore ?? null,
    manual_standout: job.manualStandout ?? null,
    manual_verify: job.manualVerify ?? null,
    manual_requirements: job.manualRequirements ?? null,
  };
}

function hashDescription(description: string): string {
  return createHash("sha256").update(description.trim()).digest("hex");
}

function jobKey(source: JobSource, sourceJobId: string): string {
  return `${source}:${sourceJobId}`;
}

function toDuplicateRow(job: NormalizedJob, canonicalJobId: string): JobDuplicateInsertRow {
  const now = new Date().toISOString();
  return {
    canonical_job_id: canonicalJobId,
    source: job.source,
    source_job_id: job.sourceJobId,
    url: job.url,
    last_seen_at: now,
  };
}

// repositories.md §2.
export class SupabaseJobRepository implements JobRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getById(id: string): Promise<Job | null> {
    const { data, error } = await this.client.from("jobs").select("*").eq("id", id).maybeSingle();

    if (error) throw toAppError(error);
    return data ? toJob(data) : null;
  }

  async upsertMany(jobs: NormalizedJob[]): Promise<UpsertResult> {
    let inserted = 0;
    let updated = 0;
    let duplicates = 0;

    for (let i = 0; i < jobs.length; i += UPSERT_BATCH_SIZE) {
      const batch = jobs.slice(i, i + UPSERT_BATCH_SIZE);
      const existingKeyReasons = await this.findExistingKeys(batch);
      const existingKeys = new Set(existingKeyReasons.keys());

      // Rows deactivated as `duplicate` (#242) must stay inactive: an upsert
      // would set is_active = true and overwrite their fields. Treat a new
      // sighting as a duplicate sighting of the canonical job instead.
      const duplicateKeyed = batch.filter((job) => existingKeyReasons.get(jobKey(job.source, job.sourceJobId)) === "duplicate");
      const canonicalByDuplicateKey = await this.findCanonicalByDuplicateKeys(duplicateKeyed);

      // Fingerprint computed once per job and reused below (partitioning,
      // duplicate lookup, upsert payload) instead of recomputing it per step.
      const withFingerprint = batch.map((job) => ({ job, fingerprint: computeFingerprint(job) }));

      // Jobs not already keyed by (source, source_job_id) are candidates for
      // a fresh insert. Before inserting, check whether their fingerprint
      // (normalized title + canonical company + location) already matches a
      // job from a DIFFERENT source -- if so, it's the same logical posting
      // rediscovered elsewhere, not a new job (Phase 1 Task 1). That job is
      // skipped from the upsert and recorded as provenance in job_duplicates
      // instead.
      const candidateNew = withFingerprint.filter(({ job }) => !existingKeys.has(jobKey(job.source, job.sourceJobId)));
      const canonicalByFingerprint = await this.findCanonicalByFingerprint(candidateNew.map((c) => c.fingerprint));

      const toUpsert: { job: NormalizedJob; fingerprint: string }[] = [];
      const duplicateRows: JobDuplicateInsertRow[] = [];
      const canonicalJobIdsSeen = new Set<string>();
      // Same-batch reposts: a candidate-new job with the same fingerprint,
      // source and identical description as an EARLIER candidate-new job in
      // this batch is not inserted; it is recorded against the first job's
      // row once that row exists (#242).
      const firstByRepostKey = new Map<string, NormalizedJob>();
      const batchRepostDuplicates: { job: NormalizedJob; first: NormalizedJob }[] = [];

      for (const entry of withFingerprint) {
        const { job, fingerprint } = entry;
        const key = jobKey(job.source, job.sourceJobId);
        if (existingKeyReasons.get(key) === "duplicate") {
          const canonicalId = canonicalByDuplicateKey.get(key);
          if (canonicalId) {
            duplicateRows.push(toDuplicateRow(job, canonicalId));
            canonicalJobIdsSeen.add(canonicalId);
          }
          continue;
        }
        if (existingKeys.has(key)) {
          toUpsert.push(entry);
          continue;
        }

        const canonicalJobId = canonicalByFingerprint.get(fingerprint);
        if (canonicalJobId) {
          duplicateRows.push(toDuplicateRow(job, canonicalJobId));
          canonicalJobIdsSeen.add(canonicalJobId);
        } else {
          const repostKey = `${fingerprint}|${job.source}|${hashDescription(job.description)}`;
          const first = firstByRepostKey.get(repostKey);
          if (first) {
            batchRepostDuplicates.push({ job, first });
          } else {
            firstByRepostKey.set(repostKey, job);
            toUpsert.push(entry);
          }
        }
      }

      if (toUpsert.length > 0) {
        const { error } = await this.client
          .from("jobs")
          .upsert(
            toUpsert.map(({ job, fingerprint }) => toUpsertRow(job, fingerprint)),
            { onConflict: "source,source_job_id" },
          );
        if (error) throw toAppError(error);
      }

      for (const { job, first } of batchRepostDuplicates) {
        const firstId = await this.findJobId(first.source, first.sourceJobId);
        duplicateRows.push(toDuplicateRow(job, firstId));
        canonicalJobIdsSeen.add(firstId);
      }

      if (duplicateRows.length > 0) {
        await this.recordDuplicates(duplicateRows, canonicalJobIdsSeen);
      }

      for (const { job } of toUpsert) {
        if (existingKeys.has(jobKey(job.source, job.sourceJobId))) {
          updated += 1;
        } else {
          inserted += 1;
        }
      }
      duplicates += duplicateRows.length;
    }

    return { inserted, updated, duplicates };
  }

  private async findJobId(source: JobSource, sourceJobId: string): Promise<string> {
    const { data, error } = await this.client
      .from("jobs")
      .select("id")
      .eq("source", source)
      .eq("source_job_id", sourceJobId)
      .maybeSingle();
    if (error) throw toAppError(error);
    if (!data) throw new Error(`upsertMany: inserted job ${jobKey(source, sourceJobId)} not found`);
    return data.id;
  }

  // Fingerprints that already belong to a persisted job, regardless of
  // source or active status -- the cross-source duplicate check. Returns a
  // fingerprint -> canonical job id map. Cheap: one indexed IN-list query,
  // no per-row comparison (avoid expensive comparisons, Phase 1 Task 1).
  // Deliberately matches inactive (expired) jobs too -- recordDuplicates
  // reactivates the canonical row, since a source rediscovering it means
  // the posting is objectively still live.
  private async findCanonicalByFingerprint(fingerprints: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueFingerprints = [...new Set(fingerprints)];
    if (uniqueFingerprints.length === 0) return result;

    const { data, error } = await this.client
      .from("jobs")
      .select("id, fingerprint, inactive_reason")
      .in("fingerprint", uniqueFingerprints);
    if (error) throw toAppError(error);

    for (const row of data ?? []) {
      // A row deactivated as `duplicate` is never canonical: recordDuplicates
      // would reactivate it (#242).
      if (row.inactive_reason === "duplicate") continue;
      if (!result.has(row.fingerprint)) result.set(row.fingerprint, row.id);
    }
    return result;
  }

  // Canonical job ids for rows deactivated as `duplicate`, from their
  // job_duplicates provenance row. One query per source, not per job.
  private async findCanonicalByDuplicateKeys(jobs: NormalizedJob[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const idsBySource = new Map<JobSource, string[]>();
    for (const job of jobs) {
      const ids = idsBySource.get(job.source) ?? [];
      ids.push(job.sourceJobId);
      idsBySource.set(job.source, ids);
    }

    for (const [source, sourceJobIds] of idsBySource) {
      const { data, error } = await this.client
        .from("job_duplicates")
        .select("source_job_id, canonical_job_id")
        .eq("source", source)
        .in("source_job_id", sourceJobIds);
      if (error) throw toAppError(error);

      for (const row of data ?? []) {
        result.set(jobKey(source, row.source_job_id), row.canonical_job_id);
      }
    }
    return result;
  }

  // Persists provenance for duplicate rows and reactivates the canonical
  // job (last_seen_at refreshed, is_active restored) so a job that had
  // expired under its original source doesn't stay hidden from the
  // dashboard/scoring forever while still being listed elsewhere under a
  // different source (Phase 1 Task 1).
  private async recordDuplicates(duplicateRows: JobDuplicateInsertRow[], canonicalJobIds: Set<string>): Promise<void> {
    const { error: duplicateError } = await this.client
      .from("job_duplicates")
      .upsert(duplicateRows, { onConflict: "source,source_job_id" });
    if (duplicateError) throw toAppError(duplicateError);

    const { error: touchError } = await this.client
      .from("jobs")
      .update({ last_seen_at: new Date().toISOString(), is_active: true, inactive_reason: null })
      .in("id", [...canonicalJobIds]);
    if (touchError) throw toAppError(touchError);
  }

  // (source, source_job_id) pairs already in `jobs`, queried one source at
  // a time so the upsert's inserted/updated split can be computed without a
  // PostgREST `or()` filter (which is awkward to build safely from
  // arbitrary source_job_id values).
  // Returns key -> inactive_reason (null when none).
  private async findExistingKeys(jobs: NormalizedJob[]): Promise<Map<string, string | null>> {
    const idsBySource = new Map<JobSource, string[]>();
    for (const job of jobs) {
      const ids = idsBySource.get(job.source) ?? [];
      ids.push(job.sourceJobId);
      idsBySource.set(job.source, ids);
    }

    const keys = new Map<string, string | null>();
    for (const [source, sourceJobIds] of idsBySource) {
      const { data, error } = await this.client
        .from("jobs")
        .select("source_job_id, inactive_reason")
        .eq("source", source)
        .in("source_job_id", sourceJobIds);
      if (error) throw toAppError(error);

      for (const row of data ?? []) {
        keys.set(jobKey(source, row.source_job_id), row.inactive_reason ?? null);
      }
    }

    return keys;
  }

  async findUnscored(
    roleSelectionId: string,
    expandedRoles: string[],
    resumeVersion: number,
    keywordThreshold: number,
    maxAiRetries: number,
  ): Promise<Job[]> {
    const roleFilter = buildRoleFilter(expandedRoles);
    if (!roleFilter) return [];

    const PAGE_SIZE = 1000;

    // Query 1: fetch "done" IDs from job_scores (paginated past PostgREST's
    // 1,000-row cap so done rows beyond page 1 are never dropped).
    // A job is "done" for this (role_selection, resume_version) and must be
    // excluded from the scoring queue if either:
    //   (a) ai_score IS NOT NULL — fully scored, or
    //   (b) keyword_score < keywordThreshold — intentionally skipped at the
    //       keyword gate (ai_score is null by design, not by failure), or
    //   (c) retry_count >= maxAiRetries — the AI call has failed this many
    //       times, so we stop paying for it (AD-52). Unlike (a) and (b) this
    //       one costs real tokens on every attempt, which is the whole reason
    //       for the cap: retry_count was previously incremented and reported
    //       but never actually enforced anywhere.
    // Rows with keyword_score >= keywordThreshold, ai_score IS NULL and
    // retry_count < maxAiRetries are NOT excluded — they represent recoverable
    // AI call failures that should still be retried.
    const doneIdSet = new Set<string>();
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: doneRows, error: doneError } = await this.client
        .from("job_scores")
        .select("job_id")
        .eq("role_selection_id", roleSelectionId)
        .eq("resume_version", resumeVersion)
        .or(
          `ai_score.not.is.null,keyword_score.lt.${keywordThreshold},retry_count.gte.${maxAiRetries}`,
        )
        .order("job_id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (doneError) throw toAppError(doneError);
      const rows = doneRows ?? [];
      for (const row of rows) doneIdSet.add(row.job_id);
      if (rows.length < PAGE_SIZE) break;
    }

    // Query 2: fetch IDs and titles of all active, eligible candidate jobs
    // matching the role prefilter (paginated past PostgREST's 1,000-row cap).
    // Selecting only `id, title` keeps this query small regardless of how large
    // the done set grows while letting us enforce TITLE_DENYLIST in memory.
    //
    // `ineligible_reason is null` closes the second scoring loop (AD-51): a
    // hard-excluded job (geo-locked remote / onsite refusing sponsorship) keeps
    // ai_score null by design, but with keyword_score >= threshold it never
    // entered the done-set above, so every run re-fetched it, re-ran the gate,
    // re-wrote the same null, and bumped retry_count -- forever. Now that the
    // verdict is persisted at ingest, those jobs never enter the queue at all.
    // routine_agent jobs are never touched by the automated scrape/score
    // pipeline (AD-65/AD-66, supabase/migrations/20260803000001_manual_job_
    // matches.sql) -- they're ranked by manual_score, not overall_score, and
    // have no job_scores row by design, so without this filter they'd be
    // re-fetched and AI-scored (real token cost) on every run forever.
    const candidateRows: { id: string; title: string }[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error: candidateError } = await this.client
        .from("jobs")
        .select("id, title")
        .eq("is_active", true)
        .is("ineligible_reason", null)
        .neq("source", "routine_agent")
        .or(roleFilter)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      if (candidateError) throw toAppError(candidateError);
      const rows = (data ?? []) as { id: string; title: string }[];
      candidateRows.push(...rows);
      if (rows.length < PAGE_SIZE) break;
    }

    // Set difference + ingest-parity title check (expandedRoles OR allowlist,
    // minus token-safe denylist) in memory.
    const eligibleIds = candidateRows
      .filter((row) => !doneIdSet.has(row.id) && jobMatchesRoles({ title: row.title }, expandedRoles))
      .map((row) => row.id);
    if (eligibleIds.length === 0) return [];

    // Query 3+: fetch full job rows for eligible IDs in bounded chunks so that
    // no single IN list URL exceeds the 8 KB gateway limit.
    const CHUNK_SIZE = 100;
    const jobs: Job[] = [];
    for (let i = 0; i < eligibleIds.length; i += CHUNK_SIZE) {
      const chunk = eligibleIds.slice(i, i + CHUNK_SIZE);
      const { data, error } = await this.client.from("jobs").select("*").in("id", chunk);
      if (error) throw toAppError(error);
      jobs.push(...(data ?? []).map(toJob));
    }
    return jobs;
  }

  async findForDashboard(
    roleSelectionId: string,
    filters: JobFilters,
    limit: number,
    resumeVersion: number,
    keywordThreshold: number,
    maxAiRetries: number,
  ): Promise<JobsPage> {
    // Status filtering is resolved to a set of job ids first (mirrors the
    // aiScored-exclusion pattern in findUnscored): PostgREST filters on an
    // embedded resource only null out the embedding, they don't drop the
    // parent row, so status restrict/exclude must constrain `jobs.id`.
    const statusScope = await this.resolveStatusScope(filters);
    if (statusScope.restrictToIds && statusScope.restrictToIds.length === 0) {
      return { jobs: [], hasMore: false, total: 0, stats: computeJobStats([], keywordThreshold, maxAiRetries) };
    }

    // When minAiScore is set, use !inner so jobs without a qualifying score are
    // excluded from the result. When minAiScore is absent, keep !left so
    // unscored jobs remain visible on the dashboard (existing behaviour).
    const joinType = filters.minAiScore !== undefined ? "inner" : "left";
    const selectStr = DASHBOARD_SELECT.replace("job_scores!left", `job_scores!${joinType}`);

    let query = this.client
      .from("jobs")
      .select(selectStr)
      .eq("is_active", true)
      .eq("job_scores.role_selection_id", roleSelectionId)
      .eq("job_scores.resume_version", resumeVersion);

    if (filters.locationTags && filters.locationTags.length > 0) {
      query = query.overlaps("location_tags", filters.locationTags);
    }
    if (filters.sources && filters.sources.length > 0) {
      query = query.in("source", filters.sources);
    }
    // Default/'scraper' excludes routine_agent rows (today's behavior,
    // unchanged); 'routine_agent' shows only those rows (docs/tasks/
    // manual-job-matches.md §3).
    if (filters.origin === "routine_agent") {
      query = query.eq("source", "routine_agent");
    } else {
      query = query.neq("source", "routine_agent");
    }
    if (filters.remoteOnly) {
      // Narrow to postings tagged remote. ANDs with any locationTags filter
      // (two overlaps) -- intentional: "remote only" is a hard narrowing.
      query = query.overlaps("location_tags", ["remote"]);
    }
    if (!filters.includeIneligible) {
      // Default ON (AD-51): hide postings the candidate could never actually
      // apply to -- region-locked remote roles, and onsite roles that
      // explicitly refuse visa sponsorship. Replaces the old `sponsoringOnly`
      // filter, which required an explicit "we sponsor" phrase and therefore
      // matched almost nothing while also wrongly excluding India jobs, which
      // need no sponsorship at all.
      query = query.is("ineligible_reason", null);
    }
    if (filters.minAiScore !== undefined) {
      query = query.gte("job_scores.ai_score", filters.minAiScore);
    }
    if (filters.maxYears !== undefined) {
      // Soft: NULL min_years ("unknown") always passes, never excluded.
      query = query.or(`min_years.is.null,min_years.lte.${filters.maxYears}`);
    }
    if (filters.search) {
      const term = sanitizeRoleForFilter(filters.search);
      if (term.length > 0) {
        query = query.or(`title.ilike.%${term}%,company_name.ilike.%${term}%`);
      }
    }
    if (filters.excludeCompanies && filters.excludeCompanies.length > 0) {
      // Each .not() call ANDs together -- a job is kept only if its company
      // name matches none of the muted terms (De Morgan's over the OR a
      // human would phrase this as: "hide if it matches ANY muted company").
      for (const company of filters.excludeCompanies) {
        const term = sanitizeRoleForFilter(company);
        if (term.length > 0) {
          query = query.not("company_name", "ilike", `%${term}%`);
        }
      }
    }
    if (filters.excludeKeywords && filters.excludeKeywords.length > 0) {
      for (const keyword of filters.excludeKeywords) {
        const term = sanitizeRoleForFilter(keyword);
        if (term.length > 0) {
          query = query.not("title", "ilike", `%${term}%`);
        }
      }
    }
    if (filters.excludeEmploymentTypes && filters.excludeEmploymentTypes.length > 0) {
      // Soft, same pattern as maxYears above: NULL employment_type ("unknown")
      // always passes -- `.not(...in...)` alone would drop it, since SQL's
      // NOT (NULL IN (...)) is NULL, not true, and WHERE treats NULL as false.
      query = query.or(
        `employment_type.is.null,employment_type.not.in.(${filters.excludeEmploymentTypes.join(",")})`,
      );
    }
    if (statusScope.restrictToIds) {
      query = query.in("id", statusScope.restrictToIds);
    }
    if (statusScope.excludeIds && statusScope.excludeIds.length > 0) {
      query = query.not("id", "in", `(${statusScope.excludeIds.join(",")})`);
    }

    query = query
      // Fetch the filtered set ordered by posted_at as a stable secondary key;
      // the real overall_score-desc ranking (Theme 1 composite score: aiScore +
      // configurable bonuses) is applied in memory below, because PostgREST
      // can't order parent rows by the embedded job_scores column. posted_at is
      // the tiebreaker for equal/absent scores, covering "freshness" without
      // double-weighting it into the bonus formula. Rows written before the
      // overall_score column existed are backfilled to overall_score = ai_score
      // (migration 20260704000003), so older scored jobs are never demoted.
      .order("posted_at", { ascending: false })
      .limit(DASHBOARD_FETCH_CAP);

    const { data, error } = await query.returns<DashboardJobRow[]>();
    if (error) throw toAppError(error);

    const comparator =
      filters.origin === "routine_agent" ? byManualScoreDescThenPostedAt : byOverallScoreDescThenPostedAt;
    const ranked = (data ?? []).map(toDashboardJob).sort(comparator);

    // Stats are computed over the whole filtered set (`ranked`), not the page
    // slice, and cost nothing extra -- the rows are already in memory. This
    // replaces countJobStats, which ran three DB-wide COUNT queries that
    // ignored `filters` entirely and so never agreed with the visible list.
    // Computed BEFORE the low-match cut below so `lowMatchCount` can explain
    // how many rows that cut is hiding.
    const stats = computeJobStats(ranked, keywordThreshold, maxAiRetries);

    // Low-match jobs are filtered in memory, not in SQL: keyword_score lives
    // on the embedded job_scores resource, and a PostgREST filter there only
    // nulls the embedding rather than dropping the parent row (the same
    // constraint that forces the in-memory ranking above). Jobs with no score
    // row at all are never cut here -- they're unscored, not low-match.
    const afterLowMatch = filters.includeLowMatch
      ? ranked
      : ranked.filter((job) => job.keywordScore === null || job.keywordScore >= keywordThreshold);

    // Weak matches are cut here rather than via `minAiScore`'s SQL `gte`, for
    // three reasons: it keeps the `!left` join (a `gte` on the embedded
    // job_scores resource forces `!inner`, which would also drop every
    // unscored row, a different filter than the one asked for); it lets the
    // one cut serve both origins, since routine_agent rows carry
    // manual_score and no ai_score at all (AD-65); and `minAiScore` stays
    // what the user typed, not something the page silently pre-set.
    //
    // Default ON (AD-69), same inverted sense as the two cuts above: the AI
    // returns exactly AI_SCORE_SHRUG when a posting gives it nothing to judge,
    // and that single value was 47% of the scored, eligible, active set. They
    // are scored, so nothing else hides them -- they are simply not answers.
    const visible = filters.includeWeakMatch
      ? afterLowMatch
      : afterLowMatch.filter((job) => isAboveShrug(judgedScore(job)));

    const hasMore = visible.length > limit;
    const jobs = visible.slice(0, limit);

    return { jobs, hasMore, total: visible.length, stats };
  }

  // Translates the status filter into job-id constraints:
  //  - statusIds given  -> restrict to jobs currently in those statuses.
  //  - otherwise, unless includeArchived -> exclude jobs in the Archived
  //    status. Jobs with no job_state row are never Archived, so they stay.
  private async resolveStatusScope(
    filters: JobFilters,
  ): Promise<{ restrictToIds?: string[]; excludeIds?: string[] }> {
    if (filters.statusIds && filters.statusIds.length > 0) {
      return { restrictToIds: await this.jobIdsWithStatuses(filters.statusIds) };
    }

    if (!filters.includeArchived) {
      return { excludeIds: await this.jobIdsWithStatusLabel(ARCHIVED_STATUS_LABEL) };
    }

    return {};
  }

  private async jobIdsWithStatuses(statusIds: string[]): Promise<string[]> {
    const { data, error } = await this.client.from("job_state").select("job_id").in("status_id", statusIds);
    if (error) throw toAppError(error);
    return (data ?? []).map((row) => row.job_id);
  }

  // Merges the old statusIdByLabel + jobIdsWithStatuses pair into one round
  // trip via an inner join filter -- this runs on every dashboard load
  // (default "hide Archived" path), so the extra sequential query was a
  // fixed latency tax on every page view and every origin-toggle switch.
  private async jobIdsWithStatusLabel(label: string): Promise<string[]> {
    const { data, error } = await this.client
      .from("job_state")
      .select("job_id, job_statuses!inner(label)")
      .eq("job_statuses.label", label);
    if (error) throw toAppError(error);
    return (data ?? []).map((row) => row.job_id);
  }

  async listStatuses(): Promise<JobStatus[]> {
    const { data, error } = await this.client
      .from("job_statuses")
      .select("id, label, color, sort_order")
      .order("sort_order", { ascending: true });
    if (error) throw toAppError(error);
    return (data ?? []).map(toJobStatus);
  }

  async setJobStatus(jobIds: string[], statusId: string): Promise<void> {
    const now = new Date().toISOString();
    const { error } = await this.client
      .from("job_state")
      .upsert(
        jobIds.map((jobId) => ({ job_id: jobId, status_id: statusId, updated_at: now })),
        { onConflict: "job_id" },
      );
    if (error) throw toAppError(error);
  }

  async createStatus(input: CreateStatusInput): Promise<JobStatus> {
    const { data: maxData, error: maxError } = await this.client
      .from("job_statuses")
      .select("sort_order")
      .order("sort_order", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (maxError) throw toAppError(maxError);
    const nextSortOrder = (maxData?.sort_order ?? 0) + 1;

    const { data, error } = await this.client
      .from("job_statuses")
      .insert({ label: input.label, color: input.color, sort_order: nextSortOrder })
      .select("id, label, color, sort_order")
      .single();
    if (error) throw toAppError(error);
    return toJobStatus(data);
  }

  async updateStatus(id: string, input: UpdateStatusInput): Promise<JobStatus> {
    const updates: Partial<{ label: string; color: string }> = {};
    if (input.label !== undefined) updates.label = input.label;
    if (input.color !== undefined) updates.color = input.color;

    const { data, error } = await this.client
      .from("job_statuses")
      .update(updates)
      .eq("id", id)
      .select("id, label, color, sort_order")
      .single();
    if (error) throw toAppError(error);
    return toJobStatus(data);
  }

  async deleteStatus(id: string): Promise<void> {
    const { error: nullifyError } = await this.client
      .from("job_state")
      .update({ status_id: null })
      .eq("status_id", id);
    if (nullifyError) throw toAppError(nullifyError);

    const { error } = await this.client
      .from("job_statuses")
      .delete()
      .eq("id", id);
    if (error) throw toAppError(error);
  }

  async markExpiredJobs(thresholdDays: number): Promise<number> {
    const cutoff = new Date(Date.now() - thresholdDays * 24 * 60 * 60 * 1000).toISOString();

    const { data, error } = await this.client
      .from("jobs")
      .update({ is_active: false, inactive_reason: "expired" })
      .eq("is_active", true)
      .lt("last_seen_at", cutoff)
      .select("id");
    if (error) throw toAppError(error);
    return (data ?? []).length;
  }

  async listGateRows(roleSelectionId: string, resumeVersion: number): Promise<GateSampleRow[]> {
    const rows: GateSampleRow[] = [];
    for (let from = 0; ; from += GATE_PAGE_SIZE) {
      const { data, error } = await this.client
        .from("jobs")
        .select(GATE_SELECT)
        .eq("job_scores.role_selection_id", roleSelectionId)
        .eq("job_scores.resume_version", resumeVersion)
        .order("id", { ascending: true })
        .range(from, from + GATE_PAGE_SIZE - 1)
        .returns<GateJobRow[]>();
      if (error) throw toAppError(error);
      const page = data ?? [];
      rows.push(...page.map(toGateSampleRow));
      if (page.length < GATE_PAGE_SIZE) break;
    }
    return rows;
  }

  async findCompanyHistory(companyName: string, offset: number, limit: number): Promise<CompanyHistoryPage> {
    const { data, error } = await this.client
      .from("jobs")
      .select(DASHBOARD_SELECT)
      .eq("company_name", companyName)
      .order("posted_at", { ascending: false })
      // Over-fetch by one row past `limit` to detect hasMore without a
      // separate count query.
      .range(offset, offset + limit)
      .returns<DashboardJobRow[]>();
    if (error) throw toAppError(error);
    const rows = data ?? [];
    return { jobs: rows.slice(0, limit).map(toDashboardJob), hasMore: rows.length > limit };
  }
}
