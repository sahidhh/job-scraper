import { describe, expect, it, vi } from "vitest";
import { mockSupabaseClient, queuedSupabaseClient } from "@/shared/infrastructure/testing/supabaseQueryMock";
import type { NormalizedJob } from "@/features/jobs/domain/types";
import { computeFingerprint } from "@/features/jobs/application/computeFingerprint";
import type { Database } from "../../../../supabase/database.types";
import { SupabaseJobRepository } from "./SupabaseJobRepository";

type JobRow = Database["public"]["Tables"]["jobs"]["Row"];

function makeJob(overrides: Partial<NormalizedJob> = {}): NormalizedJob {
  return {
    source: "greenhouse",
    sourceJobId: "1",
    companyId: "company-1",
    companyName: "Acme",
    title: "Senior React Developer",
    locationRaw: "Remote",
    locationTags: ["remote"],
    description: "Build things",
    url: "https://example.com/jobs/1",
    postedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const jobRow: JobRow = {
  id: "job-1",
  source: "greenhouse",
  source_job_id: "1",
  company_id: "company-1",
  company_name: "Acme",
  title: "Senior React Developer",
  location_raw: "Remote",
  location_tags: ["remote"],
  description: "Build things",
  url: "https://example.com/jobs/1",
  posted_at: "2026-01-01T00:00:00Z",
  first_seen_at: "2025-12-01T00:00:00Z",
  last_seen_at: "2026-06-01T00:00:00Z",
  updated_at: "2025-12-01T00:00:00Z",
  min_years: null,
  is_active: true,
  inactive_reason: null,
  canonical_company_name: "Acme",
  fingerprint: "test-fingerprint",
  contact_email: null,
  contact_email_category: null,
  contact_email_confidence: null,
  salary_currency: null,
  salary_min: null,
  salary_max: null,
  salary_period: null,
  salary_confidence: null,
  employment_type: null,
  seniority: null,
  work_arrangement: null,
  visa_sponsorship: null,
  relocation_assistance: null,
  security_clearance: false,
  urgent_hiring: false,
  ineligible_reason: null,
  manual_score: null,
  manual_standout: null,
  manual_verify: null,
  manual_requirements: null,
};

describe("SupabaseJobRepository", () => {
  describe("getById", () => {
    it("maps the row, including description", async () => {
      const { client, builder } = mockSupabaseClient({ data: jobRow, error: null });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.getById("job-1");

      expect(result?.id).toBe("job-1");
      expect(result?.description).toBe("Build things");
      expect(builder.eq).toHaveBeenCalledWith("id", "job-1");
    });

    it("returns null when no row matches", async () => {
      const { client } = mockSupabaseClient({ data: null, error: null });
      const repo = new SupabaseJobRepository(client);

      expect(await repo.getById("missing")).toBeNull();
    });
  });

  describe("upsertMany", () => {
    it("counts existing keys as updated and the rest as inserted, omitting first_seen_at from the payload", async () => {
      const { client, builders } = queuedSupabaseClient([
        { data: [{ source_job_id: "1" }], error: null }, // existing-key lookup
        { data: [], error: null }, // fingerprint lookup for job "2" (no match)
        { data: null, error: null }, // upsert
      ]);
      const repo = new SupabaseJobRepository(client);

      const jobs = [makeJob({ sourceJobId: "1" }), makeJob({ sourceJobId: "2" })];
      const result = await repo.upsertMany(jobs);

      expect(result).toEqual({ inserted: 1, updated: 1, duplicates: 0 });

      expect(builders).toHaveLength(3);
      const [lookupBuilder, fingerprintBuilder, upsertBuilder] = builders as [
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
      ];
      expect(lookupBuilder.eq).toHaveBeenCalledWith("source", "greenhouse");
      expect(lookupBuilder.in).toHaveBeenCalledWith("source_job_id", ["1", "2"]);
      expect(fingerprintBuilder.in).toHaveBeenCalledWith("fingerprint", [computeFingerprint(makeJob({ sourceJobId: "2" }))]);

      const upsertCall = upsertBuilder.upsert!.mock.calls[0] as unknown[];
      const rows = upsertCall[0] as Record<string, unknown>[];
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row).not.toHaveProperty("first_seen_at");
        expect(row).toHaveProperty("updated_at");
        expect(row).toHaveProperty("last_seen_at");
        expect(row).toHaveProperty("is_active", true);
        expect(row).toHaveProperty("fingerprint");
        expect(row).toHaveProperty("canonical_company_name", "Acme");
      }
      expect(upsertCall[1]).toEqual({ onConflict: "source,source_job_id" });
    });

    it("returns zero counts for an empty input without querying", async () => {
      const { client, builders } = queuedSupabaseClient([]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([]);

      expect(result).toEqual({ inserted: 0, updated: 0, duplicates: 0 });
      expect(builders).toHaveLength(0);
    });

    it("skips inserting a job whose fingerprint matches an already-persisted job from a different source", async () => {
      const duplicateJob = makeJob({ source: "wellfound", sourceJobId: "99", url: "https://wellfound.com/jobs/99" });
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null }, // existing-key lookup: no (source, sourceJobId) match
        { data: [{ id: "job-1", fingerprint: computeFingerprint(duplicateJob) }], error: null }, // fingerprint match
        { data: null, error: null }, // job_duplicates upsert
        { data: null, error: null }, // canonical job last_seen_at touch
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([duplicateJob]);

      expect(result).toEqual({ inserted: 0, updated: 0, duplicates: 1 });
      expect(builders).toHaveLength(4);

      const [, , duplicatesBuilder, touchBuilder] = builders as [
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
      ];

      const duplicateUpsertCall = duplicatesBuilder.upsert!.mock.calls[0] as unknown[];
      const duplicateRows = duplicateUpsertCall[0] as Record<string, unknown>[];
      expect(duplicateRows).toEqual([
        expect.objectContaining({
          canonical_job_id: "job-1",
          source: "wellfound",
          source_job_id: "99",
          url: "https://wellfound.com/jobs/99",
        }),
      ]);
      expect(duplicateUpsertCall[1]).toEqual({ onConflict: "source,source_job_id" });

      expect(touchBuilder.update).toHaveBeenCalledWith({
        last_seen_at: expect.any(String),
        is_active: true,
        inactive_reason: null,
      });
      expect(touchBuilder.in).toHaveBeenCalledWith("id", ["job-1"]);
    });

    it("reactivates an expired canonical job when a duplicate is rediscovered under another source", async () => {
      // Regression test: findCanonicalByFingerprint matches jobs regardless
      // of is_active, so an expired job can be "the canonical" -- it must be
      // reactivated, not left permanently hidden from the dashboard/scoring.
      const duplicateJob = makeJob({ source: "wellfound", sourceJobId: "42", url: "https://wellfound.com/jobs/42" });
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        { data: [{ id: "expired-job", fingerprint: computeFingerprint(duplicateJob) }], error: null },
        { data: null, error: null },
        { data: null, error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.upsertMany([duplicateJob]);

      const touchBuilder = builders[3] as Record<string, ReturnType<typeof vi.fn>>;
      expect(touchBuilder.update).toHaveBeenCalledWith(
        expect.objectContaining({ is_active: true, inactive_reason: null }),
      );
    });

    it("does not upsert a row deactivated as duplicate; refreshes its canonical via the duplicate path (#242)", async () => {
      const seenAgain = makeJob({ source: "mycareersfuture", sourceJobId: "dup-1" });
      const { client, builders } = queuedSupabaseClient([
        { data: [{ source_job_id: "dup-1", inactive_reason: "duplicate" }], error: null }, // existing-key lookup
        { data: [{ source_job_id: "dup-1", canonical_job_id: "canon-1" }], error: null }, // job_duplicates lookup
        { data: null, error: null }, // job_duplicates upsert
        { data: null, error: null }, // canonical touch
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([seenAgain]);

      expect(result).toEqual({ inserted: 0, updated: 0, duplicates: 1 });
      expect(builders).toHaveLength(4);
      // No jobs-table upsert: only lookups, the job_duplicates upsert and the canonical touch ran.
      expect(builders[0]!.upsert).not.toHaveBeenCalled();
      expect(builders[1]!.upsert).not.toHaveBeenCalled();
      expect(builders[1]!.eq).toHaveBeenCalledWith("source", "mycareersfuture");
      expect(builders[2]!.upsert).toHaveBeenCalledTimes(1);
      const duplicateRows = (builders[2]!.upsert!.mock.calls[0] as unknown[])[0] as Record<string, unknown>[];
      expect(duplicateRows).toEqual([
        expect.objectContaining({ canonical_job_id: "canon-1", source: "mycareersfuture", source_job_id: "dup-1" }),
      ]);
      expect(builders[3]!.in).toHaveBeenCalledWith("id", ["canon-1"]);
    });

    it("skips a duplicate-deactivated row that has no job_duplicates row (#242)", async () => {
      const seenAgain = makeJob({ source: "mycareersfuture", sourceJobId: "dup-2" });
      const { client, builders } = queuedSupabaseClient([
        { data: [{ source_job_id: "dup-2", inactive_reason: "duplicate" }], error: null },
        { data: [], error: null }, // job_duplicates lookup: none
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([seenAgain]);

      expect(result).toEqual({ inserted: 0, updated: 0, duplicates: 0 });
      expect(builders).toHaveLength(2);
    });

    it("still upserts (reactivates) an expired row that is seen again (#242)", async () => {
      const seenAgain = makeJob({ sourceJobId: "exp-1" });
      const { client, builders } = queuedSupabaseClient([
        { data: [{ source_job_id: "exp-1", inactive_reason: "expired" }], error: null }, // existing-key lookup
        { data: null, error: null }, // upsert
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([seenAgain]);

      expect(result).toEqual({ inserted: 0, updated: 1, duplicates: 0 });
      expect(builders).toHaveLength(2);
      const rows = (builders[1]!.upsert!.mock.calls[0] as unknown[])[0] as Record<string, unknown>[];
      expect(rows).toEqual([expect.objectContaining({ source_job_id: "exp-1", is_active: true })]);
    });

    it("never picks a duplicate-deactivated row as the cross-source canonical (#242)", async () => {
      const otherSource = makeJob({ source: "wellfound", sourceJobId: "w-1", url: "https://wellfound.com/jobs/w-1" });
      const fingerprint = computeFingerprint(otherSource);
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        {
          data: [
            { id: "dup-row", fingerprint, inactive_reason: "duplicate" },
            { id: "kept-row", fingerprint, inactive_reason: null },
          ],
          error: null,
        },
        { data: null, error: null },
        { data: null, error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.upsertMany([otherSource]);

      expect(builders[3]!.in).toHaveBeenCalledWith("id", ["kept-row"]);
    });

    it("records a same-batch repost (same source, fingerprint and description) as a duplicate of the inserted row (#242)", async () => {
      const first = makeJob({ source: "mycareersfuture", sourceJobId: "aaa", description: "Same text" });
      const repost = makeJob({ source: "mycareersfuture", sourceJobId: "bbb", description: "Same text\n", url: "https://example.com/jobs/bbb" });
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null }, // existing-key lookup
        { data: [], error: null }, // fingerprint lookup (no match)
        { data: null, error: null }, // jobs upsert
        { data: { id: "inserted-id" }, error: null }, // inserted canonical id lookup
        { data: null, error: null }, // job_duplicates upsert
        { data: null, error: null }, // canonical touch
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([first, repost]);

      expect(result).toEqual({ inserted: 1, updated: 0, duplicates: 1 });
      const upsertRows = (builders[2]!.upsert!.mock.calls[0] as unknown[])[0] as Record<string, unknown>[];
      expect(upsertRows).toHaveLength(1);
      expect(upsertRows[0]).toHaveProperty("source_job_id", "aaa");
      expect(builders[3]!.eq).toHaveBeenCalledWith("source_job_id", "aaa");
      const duplicateRows = (builders[4]!.upsert!.mock.calls[0] as unknown[])[0] as Record<string, unknown>[];
      expect(duplicateRows).toEqual([
        expect.objectContaining({
          canonical_job_id: "inserted-id",
          source: "mycareersfuture",
          source_job_id: "bbb",
          url: "https://example.com/jobs/bbb",
        }),
      ]);
    });

    it("inserts both jobs when the fingerprint matches but the descriptions differ (#242)", async () => {
      const sde1 = makeJob({ sourceJobId: "1", title: "SDE I", description: "Junior duties" });
      const sde2 = makeJob({ sourceJobId: "2", title: "SDE II", description: "Senior duties" });
      expect(computeFingerprint(sde1)).toBe(computeFingerprint(sde2));
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        { data: [], error: null },
        { data: null, error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.upsertMany([sde1, sde2]);

      expect(result).toEqual({ inserted: 2, updated: 0, duplicates: 0 });
      expect(builders).toHaveLength(3);
      const upsertRows = (builders[2]!.upsert!.mock.calls[0] as unknown[])[0] as unknown[];
      expect(upsertRows).toHaveLength(2);
    });
  });

  describe("findUnscored", () => {
    it("uses an OR filter to exclude fully-scored and keyword-skipped jobs via set difference", async () => {
      // Three queries: (1) done IDs, (2) candidate IDs, (3) full rows for eligible IDs.
      // job-2 is "done"; job-1 is the only eligible candidate.
      const { client, builders } = queuedSupabaseClient([
        { data: [{ job_id: "job-2" }], error: null }, // Query 1: done IDs
        { data: [{ id: "job-1", title: "React Developer" }], error: null },      // Query 2: candidate IDs
        { data: [jobRow], error: null },                // Query 3: chunk fetch for job-1
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", ["React Developer", "Frontend Engineer"], 1, 0.25, 3);

      expect(result).toEqual([
        {
          id: "job-1",
          source: "greenhouse",
          sourceJobId: "1",
          companyId: "company-1",
          companyName: "Acme",
          title: "Senior React Developer",
          locationRaw: "Remote",
          locationTags: ["remote"],
          description: "Build things",
          url: "https://example.com/jobs/1",
          postedAt: "2026-01-01T00:00:00Z",
          firstSeenAt: "2025-12-01T00:00:00Z",
          lastSeenAt: "2026-06-01T00:00:00Z",
          updatedAt: "2025-12-01T00:00:00Z",
          isActive: true,
          inactiveReason: null,
          ineligibleReason: null,
          minYears: null,
          canonicalCompanyName: "Acme",
          fingerprint: "test-fingerprint",
          contactEmail: null,
          contactEmailCategory: null,
          contactEmailConfidence: null,
          salaryCurrency: null,
          salaryMin: null,
          salaryMax: null,
          salaryPeriod: null,
          salaryConfidence: null,
          employmentType: null,
          seniority: null,
          workArrangement: null,
          visaSponsorship: null,
          relocationAssistance: null,
          securityClearance: false,
          urgentHiring: false,
          manualScore: null,
          manualStandout: null,
          manualVerify: null,
          manualRequirements: null,
        },
      ]);

      expect(builders).toHaveLength(3);
      const [doneBuilder, candidatesBuilder, chunkBuilder] = builders as [
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
      ];

      // Query 1: done IDs query uses the scoring-loop-fix OR filter.
      expect(doneBuilder.eq).toHaveBeenCalledWith("role_selection_id", "role-selection-1");
      expect(doneBuilder.eq).toHaveBeenCalledWith("resume_version", 1);
      expect(doneBuilder.or).toHaveBeenCalledWith("ai_score.not.is.null,keyword_score.lt.0.25,retry_count.gte.3");

      // Query 2: candidates query selects only id + title (no large NOT IN in URL).
      expect(candidatesBuilder.select).toHaveBeenCalledWith("id, title");
      expect(candidatesBuilder.eq).toHaveBeenCalledWith("is_active", true);
      expect(candidatesBuilder.or).toHaveBeenCalledWith(
        expect.stringMatching(/^title\.ilike\.%React Developer%,title\.ilike\.%Frontend Engineer%,/),
      );
      expect(candidatesBuilder.not).not.toHaveBeenCalled();

      // Query 3: chunk fetch uses IN, not NOT IN.
      expect(chunkBuilder.in).toHaveBeenCalledWith("id", ["job-1"]);
    });

    it("includes jobs with keyword_score >= threshold and ai_score IS NULL (AI failure retry)", async () => {
      // Jobs where the keyword gate passed but AI failed have ai_score IS NULL.
      // They are NOT in the "done" set and must be retried — they appear in
      // candidateIds and end up in eligibleIds.
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },              // Query 1: no done rows
        { data: [{ id: "job-1", title: "React Developer" }], error: null }, // Query 2: job-1 is a candidate
        { data: [jobRow], error: null },          // Query 3: chunk returns job-1
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      expect(result).toEqual([expect.objectContaining({ id: "job-1" })]);
      expect(builders).toHaveLength(3);

      // The chunk builder uses IN (inclusion), never NOT IN.
      const chunkBuilder = builders[2] as Record<string, ReturnType<typeof vi.fn>>;
      expect(chunkBuilder.in).toHaveBeenCalledWith("id", ["job-1"]);
      expect(chunkBuilder.not).not.toHaveBeenCalled();
    });

    it("excludes rows at the AI retry cap so a deterministically-failing job stops costing tokens", async () => {
      // AD-52: a failed AI call is the only skip reason that spends real
      // tokens on every attempt. retry_count was tracked and reported long
      // before anything enforced it.
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        { data: [{ id: "job-1", title: "React Developer" }], error: null },
        { data: [jobRow], error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      const doneBuilder = builders[0] as Record<string, ReturnType<typeof vi.fn>>;
      expect(doneBuilder.or).toHaveBeenCalledWith(
        "ai_score.not.is.null,keyword_score.lt.0.25,retry_count.gte.3",
      );
    });

    it("constrains candidates to eligible jobs so hard-excluded ones can never be re-queued", async () => {
      // The second scoring loop (AD-51): a hard-excluded job keeps ai_score
      // null by design, but with keyword_score >= threshold it never lands in
      // the done-set either, so before this filter every run re-fetched it,
      // re-wrote the same null and bumped retry_count -- forever.
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        { data: [{ id: "job-1", title: "React Developer" }], error: null },
        { data: [jobRow], error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      const candidatesBuilder = builders[1] as Record<string, ReturnType<typeof vi.fn>>;
      expect(candidatesBuilder.is).toHaveBeenCalledWith("ineligible_reason", null);
    });

    it("excludes routine_agent jobs so the manual routine's matches are never AI-scored (AD-66/67)", async () => {
      // routine_agent rows never get a job_scores row (mapManualMatch.ts
      // never writes one), so without this filter they'd never land in the
      // "done" set and would be re-fetched/AI-scored every run forever.
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        { data: [{ id: "job-1", title: "React Developer" }], error: null },
        { data: [jobRow], error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      const candidatesBuilder = builders[1] as Record<string, ReturnType<typeof vi.fn>>;
      expect(candidatesBuilder.neq).toHaveBeenCalledWith("source", "routine_agent");
    });

    it("returns an empty array without querying when there are no expanded roles", async () => {
      const { client, builders } = queuedSupabaseClient([]);
      const repo = new SupabaseJobRepository(client);

      expect(await repo.findUnscored("role-selection-1", [], 1, 0.25, 3)).toEqual([]);
      expect(builders).toHaveLength(0);
    });

    it("strips PostgREST .or() filter syntax characters from role names", async () => {
      // No eligible jobs — candidateIds returns empty so no chunk query fires.
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null }, // Query 1: done IDs
        { data: [], error: null }, // Query 2: candidate IDs (empty → early return)
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.findUnscored("role-selection-1", ["Engineer, Backend (Remote)"], 1, 0.25, 3);

      expect(builders).toHaveLength(2);
      const candidatesBuilder = builders[1] as Record<string, ReturnType<typeof vi.fn>>;
      expect(candidatesBuilder.or).toHaveBeenCalledWith(
        expect.stringMatching(/^title\.ilike\.%Engineer Backend Remote%,/),
      );
    });

    // Parity with ingest (roleMatch.ts jobMatchesRoles): expanded roles OR
    // TITLE_ALLOWLIST, minus TITLE_DENYLIST. Before this, allowlist-only titles
    // were ingested but never reached scoring.
    it("selects allowlist titles and drops denylist titles like ingest does", async () => {
      const fullStackPack = [
        "Full Stack Engineer",
        "Full Stack Developer",
        "Software Engineer",
        "Frontend Developer",
        "Backend Developer",
        "React Developer",
        "Node.js Developer",
        "Web Developer",
      ];
      const allowed = [
        { id: "dotnet-space", title: "Dot Net Developer" },
        { id: "dotnet", title: ".NET Developer" },
        { id: "fullstack", title: "Fullstack Developer" },
        { id: "full-stack", title: "Full-Stack Developer" },
        { id: "backend-eng", title: "Backend Engineer" },
      ];
      const denied = [
        { id: "senior", title: "Senior Full Stack Developer" },
        { id: "java", title: "Java Developer" },
        { id: "qa", title: "QA Engineer" },
      ];
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },
        { data: [...allowed, ...denied], error: null },
        { data: allowed.map(({ id }) => ({ ...jobRow, id })), error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", fullStackPack, 1, 0.25, 3);

      expect(result.map((j) => j.id)).toEqual(allowed.map(({ id }) => id));
      const candidatesBuilder = builders[1] as Record<string, ReturnType<typeof vi.fn>>;
      const clauses = String(candidatesBuilder.or?.mock.calls[0]?.[0]).split(",");
      expect(clauses).toEqual(
        expect.arrayContaining([
          "title.ilike.%developer%",
          "title.ilike.%.net%",
          "title.ilike.%fullstack%",
          "title.ilike.%full-stack%",
          "title.ilike.%backend%",
        ]),
      );
      const chunkBuilder = builders[2] as Record<string, ReturnType<typeof vi.fn>>;
      expect(chunkBuilder.in).toHaveBeenCalledWith("id", allowed.map(({ id }) => id));
    });

    it("paginates done IDs and candidates past the PostgREST 1,000-row cap", async () => {
      const doneIds = Array.from({ length: 1500 }, (_, i) => `done-${i}`);
      const candidates = [...doneIds, "eligible-1"].map((id) => ({ id, title: "React Developer" }));
      const { client, builders } = queuedSupabaseClient([
        { data: doneIds.slice(0, 1000).map((id) => ({ job_id: id })), error: null }, // Query 1 page 1
        { data: doneIds.slice(1000).map((id) => ({ job_id: id })), error: null },    // Query 1 page 2
        { data: candidates.slice(0, 1000), error: null },                           // Query 2 page 1
        { data: candidates.slice(1000), error: null },                              // Query 2 page 2
        { data: [{ ...jobRow, id: "eligible-1" }], error: null },                   // Query 3 chunk
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      expect(result.map((j) => j.id)).toEqual(["eligible-1"]);
      expect(builders).toHaveLength(5);
      const [done1, done2, cand1, cand2, chunk] = builders as Record<string, ReturnType<typeof vi.fn>>[];
      expect(done1?.range).toHaveBeenCalledWith(0, 999);
      expect(done2?.range).toHaveBeenCalledWith(1000, 1999);
      expect(cand1?.range).toHaveBeenCalledWith(0, 999);
      expect(cand2?.range).toHaveBeenCalledWith(1000, 1999);
      expect(chunk?.in).toHaveBeenCalledWith("id", ["eligible-1"]);
    });

    it("returns an empty array without querying when every role is sanitized to empty", async () => {
      const { client, builders } = queuedSupabaseClient([]);
      const repo = new SupabaseJobRepository(client);

      expect(await repo.findUnscored("role-selection-1", ["(),%*"], 1, 0.25, 3)).toEqual([]);
      expect(builders).toHaveLength(0);
    });

    it("excludes done jobs via in-memory set difference without a NOT IN URL parameter", async () => {
      // Simulates a large done set: 3 done IDs, 2 eligible IDs.
      // The candidates query returns all 5; set difference yields only the 2 eligible.
      const doneIds = ["done-1", "done-2", "done-3"];
      const eligibleJobRows = [
        { ...jobRow, id: "eligible-1" },
        { ...jobRow, id: "eligible-2" },
      ];
      const { client, builders } = queuedSupabaseClient([
        { data: doneIds.map((id) => ({ job_id: id })), error: null },           // Query 1: done IDs
        {                                                                         // Query 2: all 5 candidates
          data: [...doneIds, "eligible-1", "eligible-2"].map((id) => ({ id, title: "React Developer" })),
          error: null,
        },
        { data: eligibleJobRows, error: null },                                   // Query 3: chunk for 2 eligible
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      expect(result.map((j) => j.id)).toEqual(["eligible-1", "eligible-2"]);
      expect(builders).toHaveLength(3);

      // Candidates query must not use NOT IN — that's the URL-bloat root cause.
      const candidatesBuilder = builders[1] as Record<string, ReturnType<typeof vi.fn>>;
      expect(candidatesBuilder.not).not.toHaveBeenCalled();

      // Chunk query receives only the eligible IDs.
      const chunkBuilder = builders[2] as Record<string, ReturnType<typeof vi.fn>>;
      expect(chunkBuilder.in).toHaveBeenCalledWith("id", ["eligible-1", "eligible-2"]);
    });

    it("splits eligible IDs into multiple chunk queries when count exceeds CHUNK_SIZE", async () => {
      // 150 eligible IDs → chunk 1 (ids 0–99) + chunk 2 (ids 100–149) = 2 chunk queries.
      const eligibleIds = Array.from({ length: 150 }, (_, i) => `job-${i}`);
      const chunkRows1 = eligibleIds.slice(0, 100).map((id) => ({ ...jobRow, id }));
      const chunkRows2 = eligibleIds.slice(100).map((id) => ({ ...jobRow, id }));
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null },                                // Query 1: no done IDs
        { data: eligibleIds.map((id) => ({ id, title: "React Developer" })), error: null }, // Query 2: 150 candidates
        { data: chunkRows1, error: null },                        // Query 3: chunk 1 (100 IDs)
        { data: chunkRows2, error: null },                        // Query 4: chunk 2 (50 IDs)
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      expect(result).toHaveLength(150);
      // 4 builders: done, candidates, chunk-1, chunk-2.
      expect(builders).toHaveLength(4);

      const chunk1Builder = builders[2] as Record<string, ReturnType<typeof vi.fn>>;
      const chunk2Builder = builders[3] as Record<string, ReturnType<typeof vi.fn>>;
      expect(chunk1Builder.in).toHaveBeenCalledWith("id", eligibleIds.slice(0, 100));
      expect(chunk2Builder.in).toHaveBeenCalledWith("id", eligibleIds.slice(100));
    });

    it("returns an empty array and skips chunk queries when all candidates are already done", async () => {
      // All candidates are in the done set → eligibleIds is empty → no chunk query.
      const { client, builders } = queuedSupabaseClient([
        { data: [{ job_id: "job-1" }], error: null },  // Query 1: job-1 is done
        { data: [{ id: "job-1", title: "React Developer" }], error: null },       // Query 2: job-1 is the only candidate
        // No Query 3 — eligibleIds is empty after set difference.
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findUnscored("role-selection-1", ["React Developer"], 1, 0.25, 3);

      expect(result).toEqual([]);
      expect(builders).toHaveLength(2);
    });
  });

  describe("findForDashboard", () => {
    it("maps jobs joined with their score and applies location/source filters", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [{ keyword_score: 1, ai_score: 0.85, ai_reasoning: "Strong match" }] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard(
        "role-selection-1",
        { locationTags: ["remote"], sources: ["greenhouse"] },
        50,
        1,
        0.25,
        3,
      );

      expect(result).toEqual({
        jobs: [
          expect.objectContaining({
            id: "job-1",
            keywordScore: 1,
            aiScore: 0.85,
            aiReasoning: "Strong match",
          }),
        ],
        hasMore: false,
        total: 1,
        stats: { scoredCount: 1, weakMatchCount: 0, awaitingAiCount: 0, abandonedCount: 0, lowMatchCount: 0, ineligibleCount: 0, total: 1 },
      });
      expect(builder.eq).toHaveBeenCalledWith("job_scores.role_selection_id", "role-selection-1");
      // Default-on eligibility filter (AD-51): includeIneligible was not set.
      expect(builder.is).toHaveBeenCalledWith("ineligible_reason", null);
      expect(builder.eq).toHaveBeenCalledWith("job_scores.resume_version", 1);
      expect(builder.overlaps).toHaveBeenCalledWith("location_tags", ["remote"]);
      expect(builder.in).toHaveBeenCalledWith("source", ["greenhouse"]);
      // Fetches the bounded set (DASHBOARD_FETCH_CAP), then ranks in memory.
      expect(builder.limit).toHaveBeenCalledWith(1000);
    });

    it("ranks by overall_score desc (nulls last), in memory, regardless of DB row order", async () => {
      const { client, builder } = mockSupabaseClient({
        // Deliberately out of score order to prove the in-memory sort, not DB order.
        data: [
          { ...jobRow, id: "mid", job_scores: [{ keyword_score: 1, ai_score: 0.4, overall_score: 0.4, overall_score_reasons: [] }] },
          { ...jobRow, id: "top", job_scores: [{ keyword_score: 1, ai_score: 0.85, overall_score: 0.9, overall_score_reasons: ["preferred company"] }] },
          { ...jobRow, id: "unscored", job_scores: [] },
          { ...jobRow, id: "high", job_scores: [{ keyword_score: 1, ai_score: 0.7, overall_score: 0.7, overall_score_reasons: [] }] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      // includeWeakMatch so this stays a test about ordering: "mid" sits on
      // the AI's shrug value and the default quality cut (AD-69) would
      // otherwise remove it before the sort could be observed.
      const result = await repo.findForDashboard("role-selection-1", { includeWeakMatch: true }, 50, 1, 0.25, 3);

      // overall_score desc, unscored (null) last.
      expect(result.jobs.map((j) => j.id)).toEqual(["top", "high", "mid", "unscored"]);
      expect(result.jobs[0]).toEqual(
        expect.objectContaining({ overallScore: 0.9, overallScoreReasons: ["preferred company"] }),
      );
      // posted_at is the DB-side fetch order / tiebreaker; the broken
      // foreignTable overall_score order must NOT be used.
      expect(builder.order).toHaveBeenCalledWith("posted_at", { ascending: false });
      expect(builder.order).not.toHaveBeenCalledWith(
        "overall_score",
        expect.objectContaining({ foreignTable: "job_scores" }),
      );
    });

    it("breaks ties on equal overall_score by posted_at desc", async () => {
      const { client } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "older", posted_at: "2026-01-01T00:00:00Z", job_scores: [{ keyword_score: 1, ai_score: 0.5, overall_score: 0.5, overall_score_reasons: [] }] },
          { ...jobRow, id: "newer", posted_at: "2026-02-01T00:00:00Z", job_scores: [{ keyword_score: 1, ai_score: 0.5, overall_score: 0.5, overall_score_reasons: [] }] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["newer", "older"]);
    });

    it("excludes routine_agent rows by default (origin absent) -- regression guard", async () => {
      const { client, builder } = mockSupabaseClient({ data: [{ ...jobRow, job_scores: [] }], error: null });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(builder.neq).toHaveBeenCalledWith("source", "routine_agent");
      expect(builder.eq).not.toHaveBeenCalledWith("source", "routine_agent");
    });

    it("restricts to routine_agent rows and sorts by manual_score desc when origin='routine_agent'", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "low", source: "routine_agent", manual_score: 40, job_scores: [] },
          { ...jobRow, id: "top", source: "routine_agent", manual_score: 90, job_scores: [] },
          { ...jobRow, id: "unscored", source: "routine_agent", manual_score: null, job_scores: [] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      // includeWeakMatch for the same reason as the ranking test above: "low"
      // is a manual_score of 40, exactly the shrug value once normalised.
      const result = await repo.findForDashboard(
        "role-selection-1",
        { origin: "routine_agent", includeWeakMatch: true },
        50,
        1,
        0.25,
        3,
      );

      expect(builder.eq).toHaveBeenCalledWith("source", "routine_agent");
      expect(builder.neq).not.toHaveBeenCalledWith("source", "routine_agent");
      // manual_score desc, nulls last -- overall_score (always null here) is not used.
      expect(result.jobs.map((j) => j.id)).toEqual(["top", "low", "unscored"]);
    });

    it("returns a job with null score fields when it has no job_scores row", async () => {
      const { client } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs).toEqual([
        expect.objectContaining({ keywordScore: null, aiScore: null, aiReasoning: null }),
      ]);
    });

    it("pushes minAiScore into the query as a gte filter on job_scores.ai_score", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, id: "job-high", job_scores: [{ keyword_score: 1, ai_score: 0.9, ai_reasoning: "Strong" }] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { minAiScore: 0.8 }, 50, 1, 0.25, 3);

      expect(result.jobs).toEqual([expect.objectContaining({ id: "job-high" })]);
      expect(builder.gte).toHaveBeenCalledWith("job_scores.ai_score", 0.8);
    });

    it("sets hasMore when more rows exist than the requested limit", async () => {
      const { client } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "job-1", job_scores: [] },
          { ...jobRow, id: "job-2", job_scores: [] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 1, 1, 0.25, 3);

      expect(result.hasMore).toBe(true);
      expect(result.jobs).toHaveLength(1);
    });

    it("pushes a sanitized search term into an ilike .or() filter on title/company_name", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { search: "react, dev" }, 50, 1, 0.25, 3);

      expect(builder.or).toHaveBeenCalledWith("title.ilike.%react dev%,company_name.ilike.%react dev%");
    });

    it("excludes jobs whose company matches any muted company via chained .not() ilike filters", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { excludeCompanies: ["Acme", "Globex"] }, 50, 1, 0.25, 3);

      expect(builder.not).toHaveBeenCalledWith("company_name", "ilike", "%Acme%");
      expect(builder.not).toHaveBeenCalledWith("company_name", "ilike", "%Globex%");
    });

    it("excludes jobs whose title matches any muted keyword via chained .not() ilike filters", async () => {
      // Regression: excludeKeywords (Settings -> Notifications "Muted
      // keywords") previously only suppressed Telegram alerts -- muted jobs
      // still showed up on the dashboard, inconsistent with excludeCompanies
      // which already hides muted-company jobs everywhere.
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { excludeKeywords: ["intern", "staffing"] }, 50, 1, 0.25, 3);

      expect(builder.not).toHaveBeenCalledWith("title", "ilike", "%intern%");
      expect(builder.not).toHaveBeenCalledWith("title", "ilike", "%staffing%");
    });

    it("excludes jobs whose employment_type is muted, without excluding unknown-type jobs", async () => {
      // Regression: excludeEmploymentTypes previously only suppressed
      // Telegram alerts. The dashboard filter must keep the same "unknown
      // type is never excluded" rule NotificationPreferences already uses --
      // a naive `.not(...in...)` would drop NULL rows too (SQL three-valued
      // logic: NOT (NULL IN (...)) is NULL, not true).
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { excludeEmploymentTypes: ["internship", "contract"] }, 50, 1, 0.25, 3);

      expect(builder.or).toHaveBeenCalledWith("employment_type.is.null,employment_type.not.in.(internship,contract)");
    });

    it("maps the joined status and excludes Archived jobs by default", async () => {
      const { client, builders } = queuedSupabaseClient([
        { data: [{ job_id: "job-9" }], error: null }, // job ids currently Archived (single joined lookup)
        {
          data: [
            {
              ...jobRow,
              job_scores: [{ keyword_score: 0.5, ai_score: 0.8, ai_reasoning: "x" }],
              job_state: [{ status_id: "s1", job_statuses: { id: "s1", label: "Applied", color: "#DCFCE7" } }],
            },
          ],
          error: null,
        },
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs).toEqual([
        expect.objectContaining({ id: "job-1", statusId: "s1", statusLabel: "Applied", statusColor: "#DCFCE7" }),
      ]);

      const [archivedBuilder, mainBuilder] = builders as [
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
      ];
      expect(archivedBuilder.eq).toHaveBeenCalledWith("job_statuses.label", "Archived");
      expect(mainBuilder.not).toHaveBeenCalledWith("id", "in", "(job-9)");
    });

    it("maps job_state when PostgREST returns a single 1-to-1 object instead of an array", async () => {
      const { client } = mockSupabaseClient({
        data: [
          {
            ...jobRow,
            job_scores: [{ keyword_score: 0.5, ai_score: 0.8, ai_reasoning: "x" }],
            job_state: { status_id: "s1", job_statuses: { id: "s1", label: "Applied", color: "#DCFCE7" } },
          },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { includeArchived: true }, 50, 1, 0.25, 3);

      expect(result.jobs).toEqual([
        expect.objectContaining({ id: "job-1", statusId: "s1", statusLabel: "Applied", statusColor: "#DCFCE7" }),
      ]);
    });

    it("restricts to jobs in the requested statuses when statusIds is given", async () => {
      const { client, builders } = queuedSupabaseClient([
        { data: [{ job_id: "job-1" }], error: null }, // job ids in status s1
        { data: [{ ...jobRow, job_scores: [], job_state: [] }], error: null }, // main query
      ]);
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { statusIds: ["s1"] }, 50, 1, 0.25, 3);

      const [stateBuilder, mainBuilder] = builders as [
        Record<string, ReturnType<typeof vi.fn>>,
        Record<string, ReturnType<typeof vi.fn>>,
      ];
      expect(stateBuilder.in).toHaveBeenCalledWith("status_id", ["s1"]);
      expect(mainBuilder.in).toHaveBeenCalledWith("id", ["job-1"]);
    });

    it("returns no jobs without a main query when no job is in the requested statuses", async () => {
      const { client, builders } = queuedSupabaseClient([
        { data: [], error: null }, // no job ids in the requested statuses
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { statusIds: ["s1"] }, 50, 1, 0.25, 3);

      expect(result).toEqual({
        jobs: [],
        hasMore: false,
        total: 0,
        stats: { scoredCount: 0, weakMatchCount: 0, awaitingAiCount: 0, abandonedCount: 0, lowMatchCount: 0, ineligibleCount: 0, total: 0 },
      });
      expect(builders).toHaveLength(1);
    });

    it("skips the Archived-exclusion lookups when includeArchived is true", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [], job_state: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { includeArchived: true }, 50, 1, 0.25, 3);

      expect(builder.eq).not.toHaveBeenCalledWith("label", "Archived");
    });

    // AD-51: this is the only filter whose *absence* narrows the result set.
    it("stops filtering on ineligible_reason when includeIneligible is set", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ ...jobRow, job_scores: [], job_state: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      await repo.findForDashboard("role-selection-1", { includeIneligible: true }, 50, 1, 0.25, 3);

      expect(builder.is).not.toHaveBeenCalledWith("ineligible_reason", null);
    });

    it("reports stats over the whole filtered set, not just the returned page", async () => {
      const { client } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "scored", job_scores: [{ keyword_score: 0.9, ai_score: 0.8, overall_score: 0.8 }] },
          { ...jobRow, id: "queued", job_scores: [{ keyword_score: 0.9, ai_score: null }] },
          { ...jobRow, id: "low", job_scores: [{ keyword_score: 0.1, ai_score: null }] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { includeLowMatch: true }, 1, 1, 0.25, 3);

      expect(result.jobs).toHaveLength(1);
      expect(result.total).toBe(3);
      expect(result.stats).toEqual({
        scoredCount: 1,
        weakMatchCount: 0,
        awaitingAiCount: 1,
        abandonedCount: 0,
        lowMatchCount: 1,
        ineligibleCount: 0,
        total: 3,
      });
    });

    // AD-52: filtered in memory, since a PostgREST filter on the embedded
    // job_scores.keyword_score would only null the embedding.
    it("hides jobs below the keyword gate by default, but still counts them in stats", async () => {
      const { client } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "good", job_scores: [{ keyword_score: 0.9, ai_score: 0.8, overall_score: 0.8 }] },
          { ...jobRow, id: "low", job_scores: [{ keyword_score: 0.1, ai_score: null }] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["good"]);
      expect(result.total).toBe(1);
      // stats still describe the pre-cut set -- lowMatchCount is what explains
      // the gap between stats.total and total.
      expect(result.stats.lowMatchCount).toBe(1);
      expect(result.stats.total).toBe(2);
    });

    it("keeps a job with no score row at all when hiding low matches -- unscored is not low-match", async () => {
      const { client } = mockSupabaseClient({
        data: [{ ...jobRow, id: "unscored", job_scores: [] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["unscored"]);
    });

    // AD-69: cut in memory alongside the low-match cut, not via minAiScore's
    // SQL gte -- that would force the !inner join and drop unscored rows too.
    it("hides jobs scored at the AI's shrug value by default", async () => {
      const { client } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "real", job_scores: [{ keyword_score: 0.9, ai_score: 0.6, overall_score: 0.6 }] },
          { ...jobRow, id: "shrug", job_scores: [{ keyword_score: 0.9, ai_score: 0.4, overall_score: 0.4 }] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["real"]);
      expect(result.total).toBe(1);
      // Reported, not silently dropped -- this is what the dashboard chip says.
      expect(result.stats.weakMatchCount).toBe(1);
      expect(result.stats.total).toBe(2);
    });

    it("shows weak matches when includeWeakMatch is set", async () => {
      const { client } = mockSupabaseClient({
        data: [{ ...jobRow, id: "shrug", job_scores: [{ keyword_score: 0.9, ai_score: 0.4, overall_score: 0.4 }] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { includeWeakMatch: true }, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["shrug"]);
    });

    it("keeps an unscored job when hiding weak matches -- no judgement is not a bad one", async () => {
      // The queue must stay visible: hiding it behind a quality filter would
      // make a scoring outage look like an empty job market.
      const { client } = mockSupabaseClient({
        data: [{ ...jobRow, id: "queued", job_scores: [{ keyword_score: 0.9, ai_score: null }] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", {}, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["queued"]);
      expect(result.stats.weakMatchCount).toBe(0);
    });

    it("applies the weak cut to routine_agent rows via manual_score, which carry no ai_score", async () => {
      const { client } = mockSupabaseClient({
        data: [
          { ...jobRow, id: "strong", source: "routine_agent", manual_score: 80, job_scores: [] },
          { ...jobRow, id: "weak", source: "routine_agent", manual_score: 40, job_scores: [] },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { origin: "routine_agent" }, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["strong"]);
      expect(result.stats.weakMatchCount).toBe(1);
    });

    it("shows low-match jobs when includeLowMatch is set", async () => {
      const { client } = mockSupabaseClient({
        data: [{ ...jobRow, id: "low", job_scores: [{ keyword_score: 0.1, ai_score: null }] }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findForDashboard("role-selection-1", { includeLowMatch: true }, 50, 1, 0.25, 3);

      expect(result.jobs.map((j) => j.id)).toEqual(["low"]);
    });
  });

  describe("listStatuses", () => {
    it("maps status rows ordered by sort_order", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [
          { id: "s0", label: "New", color: "#E5E7EB", sort_order: 0 },
          { id: "s1", label: "Applied", color: "#DCFCE7", sort_order: 2 },
        ],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.listStatuses();

      expect(result).toEqual([
        { id: "s0", label: "New", color: "#E5E7EB", sortOrder: 0 },
        { id: "s1", label: "Applied", color: "#DCFCE7", sortOrder: 2 },
      ]);
      expect(builder.order).toHaveBeenCalledWith("sort_order", { ascending: true });
    });
  });

  describe("setJobStatus", () => {
    it("upserts a job_state row per id on conflict of job_id", async () => {
      const { client, builder } = mockSupabaseClient({ data: null, error: null });
      const repo = new SupabaseJobRepository(client);

      await repo.setJobStatus(["job-1", "job-2"], "s1");

      const upsertCall = builder.upsert!.mock.calls[0] as unknown[];
      const rows = upsertCall[0] as Record<string, unknown>[];
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ job_id: "job-1", status_id: "s1" });
      expect(rows[1]).toMatchObject({ job_id: "job-2", status_id: "s1" });
      expect(rows[0]).toHaveProperty("updated_at");
      expect(upsertCall[1]).toEqual({ onConflict: "job_id" });
    });
  });

  describe("markExpiredJobs", () => {
    it("updates active jobs older than the cutoff and returns the count", async () => {
      const { client, builder } = mockSupabaseClient({
        data: [{ id: "job-old-1" }, { id: "job-old-2" }],
        error: null,
      });
      const repo = new SupabaseJobRepository(client);

      const count = await repo.markExpiredJobs(14);

      expect(count).toBe(2);
      expect(builder.update).toHaveBeenCalledWith({ is_active: false, inactive_reason: "expired" });
      expect(builder.eq).toHaveBeenCalledWith("is_active", true);
      expect(builder.lt).toHaveBeenCalledWith("last_seen_at", expect.any(String));
      expect(builder.select).toHaveBeenCalledWith("id");
    });

    it("returns 0 when no jobs meet the expiration threshold", async () => {
      const { client } = mockSupabaseClient({ data: [], error: null });
      const repo = new SupabaseJobRepository(client);

      const count = await repo.markExpiredJobs(14);

      expect(count).toBe(0);
    });
  });

  describe("findCompanyHistory", () => {
    it("ranges over offset..offset+limit and reports hasMore when the extra row comes back", async () => {
      const rows = [{ ...jobRow, id: "job-1", job_scores: [], job_state: [] }, { ...jobRow, id: "job-2", job_scores: [], job_state: [] }];
      const { client, builder } = mockSupabaseClient({ data: rows, error: null });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findCompanyHistory("Acme", 0, 1);

      expect(builder.eq).toHaveBeenCalledWith("company_name", "Acme");
      expect(builder.order).toHaveBeenCalledWith("posted_at", { ascending: false });
      expect(builder.range).toHaveBeenCalledWith(0, 1);
      expect(result.hasMore).toBe(true);
      expect(result.jobs).toHaveLength(1);
      expect(result.jobs[0]?.id).toBe("job-1");
    });

    it("reports hasMore false when fewer rows than limit+1 come back", async () => {
      const rows = [{ ...jobRow, id: "job-1", job_scores: [], job_state: [] }];
      const { client } = mockSupabaseClient({ data: rows, error: null });
      const repo = new SupabaseJobRepository(client);

      const result = await repo.findCompanyHistory("Acme", 0, 10);

      expect(result).toEqual({ jobs: [expect.objectContaining({ id: "job-1" })], hasMore: false });
    });
  });

  describe("listGateRows", () => {
    const scoreRow = { keyword_score: 0.4, ai_score: 0.8, retry_count: 0, role_selection_id: "role-selection-1" };
    const gateRow = (id: string, job_scores: (typeof scoreRow)[] = [scoreRow]) => ({
      id,
      title: "React Developer",
      company_name: "Acme",
      url: `https://example.com/jobs/${id}`,
      is_active: true,
      manual_score: null,
      ineligible_reason: null,
      job_scores,
    });

    it("pages with range() until a short page and concatenates both pages", async () => {
      const page1 = Array.from({ length: 1000 }, (_, i) => gateRow(`job-${i}`));
      const page2 = [gateRow("job-1000")];
      const { client, builders } = queuedSupabaseClient([
        { data: page1, error: null },
        { data: page2, error: null },
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.listGateRows("role-selection-1", 3);

      expect(result).toHaveLength(1001);
      expect(result[1000]?.id).toBe("job-1000");
      expect(builders).toHaveLength(2);
      const [first, second] = builders as Record<string, ReturnType<typeof vi.fn>>[];
      expect(first?.range).toHaveBeenCalledWith(0, 999);
      expect(second?.range).toHaveBeenCalledWith(1000, 1999);
      for (const builder of [first, second]) {
        // Option A (2026-12-04): expired jobs count in n; the sampler drops them.
        expect(builder?.eq).not.toHaveBeenCalledWith("is_active", expect.anything());
        expect(builder?.eq).toHaveBeenCalledWith("job_scores.role_selection_id", "role-selection-1");
        expect(builder?.eq).toHaveBeenCalledWith("job_scores.resume_version", 3);
        expect(builder?.order).toHaveBeenCalledWith("id", { ascending: true });
      }
    });

    it("maps scores, and gives null scores to rows with no score for this resume version", async () => {
      const { client } = queuedSupabaseClient([
        {
          data: [
            { ...gateRow("scored"), is_active: false, manual_score: 70, ineligible_reason: "geo_locked" },
            gateRow("other-version", []),
          ],
          error: null,
        },
      ]);
      const repo = new SupabaseJobRepository(client);

      const result = await repo.listGateRows("role-selection-1", 3);

      expect(result).toEqual([
        {
          id: "scored",
          title: "React Developer",
          companyName: "Acme",
          url: "https://example.com/jobs/scored",
          isActive: false,
          keywordScore: 0.4,
          aiScore: 0.8,
          manualScore: 70,
          ineligibleReason: "geo_locked",
          retryCount: 0,
        },
        {
          id: "other-version",
          title: "React Developer",
          companyName: "Acme",
          url: "https://example.com/jobs/other-version",
          isActive: true,
          keywordScore: null,
          aiScore: null,
          manualScore: null,
          ineligibleReason: null,
          retryCount: null,
        },
      ]);
    });

    it("makes no write call on the client", async () => {
      const { client, builders } = queuedSupabaseClient([{ data: [gateRow("job-1")], error: null }]);
      const repo = new SupabaseJobRepository(client);

      await repo.listGateRows("role-selection-1", 3);

      expect(client.from).toHaveBeenCalledWith("jobs");
      expect(client.rpc).not.toHaveBeenCalled();
      for (const builder of builders) {
        for (const write of ["insert", "update", "upsert", "delete"]) {
          expect(Object.keys(builder)).not.toContain(write);
        }
      }
    });

    it("throws when a page query errors", async () => {
      const { client } = queuedSupabaseClient([{ data: null, error: { message: "boom" } }]);
      const repo = new SupabaseJobRepository(client);

      await expect(repo.listGateRows("role-selection-1", 3)).rejects.toThrow();
    });
  });
});
