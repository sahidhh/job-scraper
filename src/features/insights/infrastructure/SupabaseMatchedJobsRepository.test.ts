import { describe, expect, it } from "vitest";
import { mockSupabaseClient, queuedSupabaseClient } from "@/shared/infrastructure/testing/supabaseQueryMock";
import { SupabaseMatchedJobsRepository } from "./SupabaseMatchedJobsRepository";

describe("SupabaseMatchedJobsRepository", () => {
  it("returns an empty array without querying when there are no expanded roles", async () => {
    const { client, builders } = queuedSupabaseClient([]);
    const repo = new SupabaseMatchedJobsRepository(client);

    expect(await repo.findRoleMatchedJobs("role-1", [])).toEqual([]);
    expect(builders).toHaveLength(0);
  });

  it("maps rows to MatchedJob, taking the scoped ai_score or null", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [
        { title: "React Dev", description: "React, Node", job_scores: [{ ai_score: 0.8, role_selection_id: "role-1" }] },
        { title: "Backend Dev", description: "Go", job_scores: [] },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);

    const result = await repo.findRoleMatchedJobs("role-1", ["React Dev"]);

    expect(result).toEqual([
      { title: "React Dev", description: "React, Node", aiScore: 0.8 },
      { title: "Backend Dev", description: "Go", aiScore: null },
    ]);
    expect(builder.eq).toHaveBeenCalledWith("job_scores.role_selection_id", "role-1");
    expect(builder.or).toHaveBeenCalledWith(expect.stringMatching(/^title\.ilike\.%React Dev%,/));
  });

  it("matches titles the same way ingest does: allowlist in, denylist out", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [
        { title: "Dot Net Developer", description: "", job_scores: [] },
        { title: "Backend Engineer", description: "", job_scores: [] },
        { title: "Senior Full Stack Developer", description: "", job_scores: [] },
        { title: "QA Engineer", description: "", job_scores: [] },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);

    const result = await repo.findRoleMatchedJobs("role-1", ["Full Stack Developer"]);

    expect(result.map((j) => j.title)).toEqual(["Dot Net Developer", "Backend Engineer"]);
    const clauses = String(builder.or?.mock.calls[0]?.[0]).split(",");
    expect(clauses).toEqual(expect.arrayContaining(["title.ilike.%developer%", "title.ilike.%backend%"]));
  });

  it("getScrapeRuns maps scrape_run rows to ScrapeRunDataPoint", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [
        { run_at: "2026-06-01T10:00:00Z", found_count: 12, source: "greenhouse" },
        { run_at: "2026-06-02T10:00:00Z", found_count: 8, source: "lever" },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getScrapeRuns();
    expect(result).toEqual([
      { runAt: "2026-06-01T10:00:00Z", jobsFound: 12, source: "greenhouse" },
      { runAt: "2026-06-02T10:00:00Z", jobsFound: 8, source: "lever" },
    ]);
    expect(builder.eq).toHaveBeenCalledWith("status", "success");
    expect(builder.order).toHaveBeenCalledWith("run_at", { ascending: true });
  });

  it("getAiScores returns non-null ai_score values for the role", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [{ ai_score: 75 }, { ai_score: 90 }],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getAiScores("role-1");
    expect(result).toEqual([75, 90]);
    expect(builder.eq).toHaveBeenCalledWith("role_selection_id", "role-1");
    expect(builder.not).toHaveBeenCalledWith("ai_score", "is", null);
  });

  it("getTokenUsageStats aggregates tokens and cost, counting AI-scored rows", async () => {
    const { client } = mockSupabaseClient({
      data: [
        { tokens_input: 100, tokens_output: 50, estimated_cost_usd: "0.0010", ai_score: 0.8 },
        { tokens_input: 200, tokens_output: 80, estimated_cost_usd: "0.0020", ai_score: null },
        { tokens_input: null, tokens_output: null, estimated_cost_usd: null, ai_score: null },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getTokenUsageStats();
    expect(result.totalTokensInput).toBe(300);
    expect(result.totalTokensOutput).toBe(130);
    expect(result.totalCostUsd).toBeCloseTo(0.003);
    expect(result.jobsScoredByAi).toBe(1);
  });

  it("getScoredJobsBySource groups scored jobs by source, sorted by count desc", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [
        { jobs: { source: "greenhouse" } },
        { jobs: { source: "lever" } },
        { jobs: { source: "greenhouse" } },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getScoredJobsBySource("role-1");
    expect(result).toEqual([
      { source: "greenhouse", count: 2 },
      { source: "lever", count: 1 },
    ]);
    expect(builder.eq).toHaveBeenCalledWith("role_selection_id", "role-1");
    expect(builder.not).toHaveBeenCalledWith("ai_score", "is", null);
  });

  it("getStatusBreakdown counts statuses and adds New for unassigned jobs", async () => {
    const { client } = queuedSupabaseClient([
      {
        data: [
          { job_statuses: { label: "Interested", color: "#DBEAFE" } },
          { job_statuses: { label: "Applied", color: "#DCFCE7" } },
          { job_statuses: { label: "Interested", color: "#DBEAFE" } },
        ],
        error: null,
      },
      { data: null, error: null, count: 10 },
    ]);
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getStatusBreakdown();
    expect(result).toEqual(
      expect.arrayContaining([
        { label: "Interested", color: "#DBEAFE", count: 2 },
        { label: "Applied", color: "#DCFCE7", count: 1 },
        { label: "New", color: "var(--muted)", count: 7 },
      ]),
    );
    expect(result[0]!.count).toBeGreaterThanOrEqual(result[1]!.count);
  });

  it("getJobsCompanyData maps company_name for active jobs only", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [{ company_name: "Acme" }, { company_name: "Beta" }],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getJobsCompanyData();
    expect(result).toEqual([{ companyName: "Acme" }, { companyName: "Beta" }]);
    expect(builder.eq).toHaveBeenCalledWith("is_active", true);
  });

  it("getJobsSalaryData maps salary_currency/min/max", async () => {
    const { client } = mockSupabaseClient({
      data: [{ salary_currency: "USD", salary_min: 100_000, salary_max: 120_000 }],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getJobsSalaryData();
    expect(result).toEqual([{ currency: "USD", min: 100_000, max: 120_000 }]);
  });

  it("getScrapeRunStats maps status/duration_ms/duplicate_count for every run", async () => {
    const { client } = mockSupabaseClient({
      data: [
        { status: "success", duration_ms: 1000, duplicate_count: 1 },
        { status: "failed", duration_ms: null, duplicate_count: null },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getScrapeRunStats();
    expect(result).toEqual([
      { status: "success", durationMs: 1000, duplicateCount: 1 },
      { status: "failed", durationMs: null, duplicateCount: null },
    ]);
  });

  it("getManualMatchStats counts routine_agent jobs by day and finds the latest", async () => {
    const { client, builder } = mockSupabaseClient({
      data: [
        { first_seen_at: "2026-08-05T09:34:00Z" },
        { first_seen_at: "2026-08-05T09:35:00Z" },
        { first_seen_at: "2026-08-06T09:34:00Z" },
      ],
      error: null,
    });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getManualMatchStats();
    expect(result).toEqual({
      totalCount: 3,
      lastAddedAt: "2026-08-06T09:34:00Z",
      recentDays: [
        { date: "2026-08-06", count: 1, runCount: 1 },
        { date: "2026-08-05", count: 2, runCount: 2 },
      ],
    });
    expect(builder.eq).toHaveBeenCalledWith("source", "routine_agent");
  });

  it("getManualMatchStats returns zero/null defaults when there are no routine_agent jobs", async () => {
    const { client } = mockSupabaseClient({ data: [], error: null });
    const repo = new SupabaseMatchedJobsRepository(client);
    const result = await repo.getManualMatchStats();
    expect(result).toEqual({ totalCount: 0, lastAddedAt: null, recentDays: [] });
  });
});
