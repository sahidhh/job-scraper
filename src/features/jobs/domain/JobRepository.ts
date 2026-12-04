import type { GateSampleRow } from "./computeGateMetrics";
import type { CompanyHistoryPage, CreateStatusInput, Job, JobFilters, JobsPage, JobStatus, NormalizedJob, UpdateStatusInput, UpsertResult } from "./types";

export interface JobRepository {
  /**
   * Single job by id, including `description` (unlike findForDashboard's
   * page rows, which omit it -- P1 #4). Feeds application drafting
   * (features/applications), the only caller that needs the full posting
   * text server-side.
   */
  getById(id: string): Promise<Job | null>;

  /**
   * All configured statuses ordered by sortOrder (job_statuses table, P0).
   * Drives the per-row status dropdown and the dashboard status filter.
   */
  listStatuses(): Promise<JobStatus[]>;

  /**
   * Create a new status entry in job_statuses (P3 settings CRUD).
   */
  createStatus(input: CreateStatusInput): Promise<JobStatus>;

  /**
   * Update an existing status's label and/or color by id (P3).
   */
  updateStatus(id: string, input: UpdateStatusInput): Promise<JobStatus>;

  /**
   * Delete a status. Nullifies any job_state rows referencing it first (P3).
   */
  deleteStatus(id: string): Promise<void>;

  /**
   * Assign `statusId` to every job in `jobIds` (upsert into job_state on
   * job_id). Used by the per-row dropdown (single id) and the bulk-select
   * action bar (many ids). "Archive" is just setting the Archived status.
   */
  setJobStatus(jobIds: string[], statusId: string): Promise<void>;

  /**
   * Upsert on (source, sourceJobId). Preserves firstSeenAt on conflict,
   * bumps updatedAt. Batched internally by the implementation
   * (repositories.md §2).
   *
   * Before inserting a job with a (source, sourceJobId) not already in the
   * table, its fingerprint (normalized title + canonical company +
   * location, computeFingerprint.ts) is checked against every existing job
   * regardless of source. A match means the same logical posting was
   * already ingested from another source: the row is skipped (not
   * inserted) and logged to job_duplicates for provenance instead --
   * counted in UpsertResult.duplicates (Phase 1 Task 1).
   */
  upsertMany(jobs: NormalizedJob[]): Promise<UpsertResult>;

  /**
   * Jobs whose title matches one of expandedRoles, and which either have
   * no job_scores row for (roleSelectionId, resumeVersion), or have one
   * with keyword_score >= keywordThreshold and ai_score IS NULL (stage 2
   * failed -- retried on the next run). Jobs that were intentionally skipped
   * at the keyword gate (keyword_score < keywordThreshold, ai_score IS NULL)
   * are excluded so they are not re-queued forever, as are jobs with a
   * non-null ineligible_reason (hard-excluded at ingest -- AD-51; they too
   * were previously re-queued on every run) and jobs whose retry_count has
   * reached maxAiRetries (AD-52 -- the only one of the three whose retries
   * cost real tokens). Jobs scored against a prior resume version are
   * included so they are re-scored against the current version. Feeds
   * scripts/score.ts.
   */
  findUnscored(
    roleSelectionId: string,
    expandedRoles: string[],
    resumeVersion: number,
    keywordThreshold: number,
    maxAiRetries: number,
  ): Promise<Job[]>;

  /**
   * Jobs joined with job_scores for (roleSelectionId, resumeVersion),
   * filtered/sorted for the /dashboard table, capped at `limit` rows.
   * Scores from prior resume versions are excluded; those jobs appear as
   * unscored (pending re-score). `hasMore` indicates whether additional
   * rows exist beyond `limit`.
   *
   * Also returns `total` and `stats` for the whole filtered set (not the page
   * slice). `keywordThreshold` splits "awaiting AI" from "deliberately skipped
   * below the gate", and `maxAiRetries` splits it again from "gave up after
   * repeated failures" (computeJobStats).
   */
  findForDashboard(
    roleSelectionId: string,
    filters: JobFilters,
    limit: number,
    resumeVersion: number,
    keywordThreshold: number,
    maxAiRetries: number,
  ): Promise<JobsPage>;

  /**
   * Every active job joined with job_scores for (roleSelectionId,
   * resumeVersion), paged past PostgREST's 1,000-row cap with no row limit.
   * Read-only. Same score rule as findForDashboard: jobs scored only against
   * another resume version come back with null scores. Feeds the gate
   * metrics proof (computeGateMetrics) and its labelling sample.
   */
  listGateRows(roleSelectionId: string, resumeVersion: number): Promise<GateSampleRow[]>;

  /**
   * Marks active jobs that haven't been seen for `thresholdDays` as inactive
   * (is_active=false, inactive_reason='expired'). Called once per scrape run
   * after all sources have been ingested. Returns the count of jobs marked.
   */
  markExpiredJobs(thresholdDays: number): Promise<number>;
  /**
   * Find other jobs by the same company name, newest first, paged via
   * `offset`/`limit`. `hasMore` indicates rows exist beyond this page.
   */
  findCompanyHistory(companyName: string, offset: number, limit: number): Promise<CompanyHistoryPage>;
}
