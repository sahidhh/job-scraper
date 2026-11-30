# Limitations

## 1. Data & Coverage

### 1.1 Job Source Coverage
Sources are gated by `enabled_sources` in `app_settings` (`/settings`) plus env disables. Built-in adapters include Greenhouse, Lever, Ashby, Wellfound, RemoteOK, MyCareersFuture, JSearch, Adzuna, Remotive, Himalayas, Naukri (`#197`), and NaukriGulf (`#197`), plus one manual-trigger source (`careers_url`, §1.1a). LinkedIn, Indeed, and Glassdoor listings still reach the platform only indirectly via JSearch.

**Naukri / NaukriGulf runtime block (verified `2026-11-24`):**
- `NaukriScraper` calls `https://www.naukri.com/jobapi/v3/search` using synced Chrome cookies (`/home/dietpi/.cookies/naukri.json`). Even from a residential DietPi IP with 20 valid session cookies (`chmod 600`), the endpoint rejects direct HTTP requests with HTTP `406` (`{"message":"recaptcha required","statusCode":406,"validationErrors":[],"data":null}`). Direct API scraping of Naukri is therefore blocked by Akamai WAF + invisible reCAPTCHA challenges.
- `NaukriGulfScraper` is a placeholder stub (`TODO`) and returns a stubbed failure.
- Production `enabled_sources` should use working API/ATS sources rather than relying on `naukri`/`naukrigulf` unless a real user-operated browser session solves challenges manually.

Of the 38 ATS company boards currently configured, **13 are confirmed healthy** and **25 are broken** as of the June 2026 validation run (run ID 27865212149). Three DB migrations (`20260620000001–3`) are code-complete and will raise the healthy count to ≥ 20 once applied. See `reports/source-validation-2026-06-22.md` for the full breakdown and `docs/research/source-strategy-review.md` for the expansion plan.

RemoteOK and Wellfound are disabled (zero effective yield). MyCareersFuture is healthy (Singapore-specific, small volume).

### 1.1a JSearch, Adzuna, and the Careers-URL Fetcher (merge-workspace Phase 5)
JSearch and Adzuna both auto-disable (clean skip, no error) when their API credentials (`RAPIDAPI_KEY`; `ADZUNA_APP_ID`/`ADZUNA_APP_KEY`) are unset -- neither is enabled out of the box. Both are bounded to a small, fixed number of `(search term x country)` requests per run (`MAX_SEARCH_TERMS = 2`) to stay within typical free-tier rate limits; this trades completeness for a small, predictable request volume rather than exhaustively covering every expanded role. **Adzuna does not cover the UAE** -- only India and Singapore of this platform's three target regions are reachable through it (`ADZUNA_COUNTRIES` default `in,sg`); UAE coverage still comes from JSearch and the ATS adapters. The static careers-URL fetcher is best-effort, static HTML only (no headless browser, same limitation jobhunt-app's own reference implementation states) -- a JS-rendered careers page will extract no jobs. It is manual-trigger only (`npm run scrape:careers-url -- <url>`), not part of any cron/workflow, and its extraction quality depends on the configured LLM the same way resume suggestions/application drafts do (`design/limitations.md` §2.5's caveats about LLM output quality apply here too).

### 1.1b Remotive and Himalayas (remote/visa-sponsorship refocus, AD-47)
Both are remote-global boards fetched once per run with no server-side keyword search (Remotive advises sparse fetching; Himalayas' `search` param is a verified no-op), so role filtering is client-side — the same completeness-vs-request-volume tradeoff as the other feed sources. **Himalayas considers only its most-recent page per run** (`limit=1000`, `offset=0`): if it ever posts more than ~1000 relevant jobs between two scrape runs, the overflow is not seen until they age into that window — acceptable for a personal single-user cadence, not a completeness guarantee. Both boards expose only a plain location/restriction string, normalized to a `"Remote - <X>"` `locationRaw`; single-country-locked postings (e.g. "Remote - Netherlands") are tagged `remote` at scrape time but then hard-excluded by `classifyEligibility` (§3.11 / AD-46). Region-name qualifiers those boards use ("Americas", "Europe", "EMEA") are subject to the same "not parsed" gap as §3.11 — a region that happens to exclude India is not always caught, so a few India-inapplicable remote rows can still reach scoring (where the AI prompt caps them).

### 1.1c Claude-Routine (Manual) Matches (docs/tasks/manual-job-matches.md, AD-65)
`claude_routine` is a manual-trigger-only source, same category as `careers_url` -- rows are written only by `npm run import:manual-matches -- <state.json>`, never by any cron. `minAiScore` has no effect combined with `origin=claude_routine` on `/dashboard`: those rows never have a `job_scores` row (the automated pipeline never scores them), so a `minAiScore` filter forces the inner join used elsewhere and returns zero rows rather than silently ignoring the filter. This is accepted rather than special-cased in the UI -- add a per-origin filter-hiding rule only if it proves confusing in practice.

### 1.2 Wellfound Dependency
The Wellfound adapter requires a custom feed URL (`WELLFOUND_FEED_URL`) because Wellfound has no documented public API. If the URL is not configured, the adapter auto-disables and returns zero results. `WELLFOUND_DISABLED=true` is set explicitly in `scrape.yml` to suppress any residual log noise. Users without a Wellfound feed receive no Wellfound data. See `docs/sources/wellfound.md` for setup instructions.

### 1.3 Scrape Cadence
Since `#197` (`2026-11-24`), automated scraping runs once daily at `08:30 IST` (`03:00 UTC`) via the DietPi systemd timer (`deploy/job-scraper.timer` -> `job-scraper.service`), chaining `scrape -> score -> notify`. `.github/workflows/scrape.yml` has its `schedule:` trigger commented out and remains available as a manual `workflow_dispatch` fallback. There is no webhook or push mechanism from any ATS source.

### 1.4 Geographic Coverage
Location tagging is hardcoded to four tags: India, Singapore, UAE, Remote. Jobs from other geographies are dropped during filtering. Expanding to new regions requires a database migration (extending the `location_tag` enum) and code changes.

### 1.5 Historical Job Data
Only jobs seen after the platform was set up are stored. There is no backfill of historical postings from ATS sources.

### 1.6 Job Expiration
Jobs not seen in recent scrapes are soft-deactivated after `JOB_EXPIRATION_DAYS` (default 14). Inactive jobs are excluded from the dashboard, scoring, and notifications but are never deleted. Jobs may reactivate automatically if they reappear on the source board (upsert sets `is_active = true` and refreshes `last_seen_at`).

### 1.7 Cross-Source Duplicate Detection Scope
Fingerprint-based dedup (`docs/decisions.md` AD-16) only checks a new job against rows already persisted in the DB — within the *same* upsert batch it dedupes only identical reposts: same source, same fingerprint and an identical trimmed description (#242, 2026-11-30, `9e85061`; found as 3 MyCareersFuture recruiter repost pairs). The later job goes to `job_duplicates` with the first job's new id as canonical. Same-batch collisions with a different description (e.g. SDE I vs SDE II, which share a fingerprint because levels are stripped) are still inserted as separate jobs. A row deactivated as `duplicate` stays inactive on re-scrape: `upsertMany` does not upsert an existing (source, source_job_id) whose `inactive_reason = 'duplicate'`. It counts the sighting as a duplicate of the canonical job from `job_duplicates` and refreshes that canonical row; if no `job_duplicates` row exists it skips the job. A `duplicate` row is also never picked as the cross-source canonical (fixed in #242 follow-up, `b2c8411`). Rows with `inactive_reason = 'expired'` still reactivate when seen again. Existing jobs ingested before the fingerprint migration have `fingerprint = ''` until `npm run backfill:fingerprints` is run once; until then they are not matched against by the cross-source check (fails safe — no false merges, just temporarily un-deduped). Title normalization also deliberately strips seniority modifiers (senior/sr/junior/jr/lead/staff/principal), so a Senior and non-senior posting for the same title/company/location are treated as the same logical job — acceptable for the stated use case, but worth knowing if it ever needs to change.

### 1.8 Career Page Discovery Coverage
Only board-token companies (greenhouse/lever/ashby) get a `company_career_pages` entry (deterministic, from `source`+`board_token`). Aggregator-sourced companies (wellfound/remoteok/mycareersfuture — see §1.1, these carry the bulk of job volume) have no career page discovered; guessing a company's domain from its name alone was deliberately not attempted this pass (`docs/decisions.md` AD-20) because it can't be verified reliably without a search API or live network validation against real companies.

### 1.9 Contact Email Extraction Coverage
`extractContactEmail` (`docs/decisions.md` AD-21) only sees the plain text left after each scraper's `stripHtml()` runs — an email address that exists only inside a `mailto:` href with non-email link text (e.g. `<a href="mailto:jane@co.com">Apply now</a>`) is invisible to it and `contact_email` stays null for that job, even though a real contact address exists. Categorization (recruiter/hr/hiring_manager/company_contact) is a local-part keyword match only, not text-proximity or NLP — most personal-name addresses (the common case) fall back to `company_contact`/`low` confidence rather than a more specific guess. The extraction regex's local-part character class is ASCII-only, so an address with an accented/non-Latin local part (e.g. `josé@company.com`) is not matched at all.

### 1.11 Job Attributes Extraction Coverage

`extractJobAttributes` (v1.2) recognizes a fixed set of keyword patterns for employment type, seniority, work arrangement, visa sponsorship, relocation assistance, security clearance, and urgent hiring -- regex-only, no AI, same tradeoff philosophy as `extractSalary`/`extractContactEmail`. Known gaps, deliberately not handled this pass:
- **Notice period, shift work, travel requirements, and graduate-program-as-a-distinct-category** are not extracted at all (out of scope for v1.2; see the v2.0 roadmap).
- Seniority's `lead` value only fires on explicit phrases (`tech lead`, `team lead`, `lead engineer`, `lead developer`) -- a bare "Lead" in a title without one of those phrases is not detected, to avoid false positives like "Sales Lead Generation".
- `workArrangement` only distinguishes `hybrid`/`onsite` for postings that use those words explicitly; a job with no work-arrangement text at all (common for onsite-only regional postings) returns `null`, indistinguishable from "not mentioned". Fully-remote jobs are already covered by `jobs.location_tags` (the `remote` tag), not by this field.
- `visaSponsorship`/`relocationAssistance` are tri-state (`null` = not mentioned, `true`/`false` = explicit) but the negative-phrase pattern list is small; an unusual negative phrasing not in the list will be misread as `null` (not mentioned) rather than `false` (explicitly ruled out).

### 1.10 Salary Extraction Coverage
`extractSalary` (`docs/decisions.md` AD-22) only recognizes a fixed set of formats (₹/$/S$/Rs symbols; USD/INR/SGD/AED codes; India-specific LPA/lakh units; `/year`, `/month`, `/hour`-style periods). Postings that state salary in an unrecognized format (spelled-out numbers, other currencies/regions, a link to a separate compensation page) are not extracted — `jobs.salary_*` stays null, indistinguishable from "no salary mentioned at all." This is a deliberate false-negative-over-false-positive tradeoff (a bare number is never guessed as a salary without a currency/unit/period signal attached), not a bug. A range that repeats a currency *code* as a prefix on both bounds (e.g. "INR 800000 - INR 1200000 per annum") also collapses to a single figure (the first number only, `medium` confidence, no period) — the equivalent case for a repeated currency *symbol* ("$50,000 - $70,000 per year") is handled correctly; see the comment above `PATTERNS` in `extractSalary.ts`.

---

## 2. Resume & Skill Extraction

### 2.1 PDF and DOCX Only
PDF and DOCX resumes are supported (via pdfjs-dist and mammoth respectively). Plain text, HTML, or other formats are not accepted. A scanned/image-only PDF (no embedded text layer) is rejected with an error rather than silently creating a resume with no extracted skills.

### 2.1a Parse-Once Cache
Re-uploading a file with identical bytes (by sha256 hash) reuses the previously parsed text instead of re-running pdfjs-dist/mammoth — this only skips the parse step; a new resume version row is still created on every upload.

### 2.2 Skill Dictionary Dependency
Skills are matched against a fixed canonical dictionary (`skillsDictionary.ts`). Skills not in the dictionary are not detected, even if clearly stated in the resume. Users can manually add skills after upload.

### 2.3 No Semantic Matching
Skill extraction uses exact or near-exact string matching against the dictionary — not semantic embeddings or NLP. "Node.js" and "NodeJS" may or may not both match depending on dictionary normalization.

### 2.4 Single Active Resume
Only one resume can be active at a time. Switching resumes invalidates all existing scores for the new active role (scores are role_selection-scoped, so they remain, but skill-based keyword scores become stale until the next scoring run).

### 2.5 Resume Suggestions: Stale Sets, and General LLM Output Quality (`docs/decisions.md` AD-33/AD-38)
`/resume`'s "AI suggestions" card calls `suggestResumeImprovementsAction`/`applyResumeSuggestionsAction` end-to-end (UI wired in the post-audit closure session, AD-38 — previously backend-only). A suggestion set becomes unusable (never appliable) once its resume version is superseded by a newer upload or another apply — `applyResumeSuggestions` rejects a mismatched `resumeId` rather than silently applying against stale text; the UI's only recourse is to discard it and request a fresh set. As with any LLM-generated content in this app (resume suggestions, application drafts, careers-page extraction), output quality depends on the configured model and prompt, and the app cannot guarantee suggestions are always useful or well-formed — only that they are never fabricated (prompts explicitly forbid inventing experience, skills, or metrics).

---

## 3. Scoring

### 3.1 Keyword Score Is Approximate
The keyword stage counts skill overlap between resume skills and job description tokens — it does not understand context (e.g., "experience with React is preferred" vs "must have 5 years React").

### 3.2 AI Score Latency
The AI scoring stage adds 1–15 seconds per job (OpenRouter call). Scoring thousands of jobs can take tens of minutes. There is no parallel/batch AI scoring — jobs are scored sequentially.

### 3.3 AI Score Nullability
If the OpenRouter call fails (timeout, 5xx, or invalid response), `ai_score` is left null. The job appears in the dashboard but without an AI score. The next cron run will attempt rescoring automatically.

### 3.6 `findUnscored` URL Size — Resolved
The original `findUnscored` implementation excluded "done" jobs by placing all their IDs into a PostgREST `NOT IN (...)` URL query parameter. As the done-set grew past ~200 entries the request URI exceeded the 8 KB Supabase API gateway limit, producing a 414 URI Too Long error. This was resolved by switching to a three-step pattern: (1) fetch done IDs as a response body, (2) fetch candidate job IDs as a response body, (3) compute the set difference in memory and fetch full rows in bounded IN chunks of ≤ 100 IDs. The URL size is now permanently bounded regardless of database growth. See `docs/reports/findUnscored-regression-fix.md`.

### 3.4 AI Model Dependency
Scoring quality depends entirely on the configured `OPENROUTER_MODEL`. Changing the model may alter score distributions and require re-scoring existing jobs (no automatic re-score on model change).

### 3.4b Eligibility Score Cap — Residual Gaps (`docs/decisions.md` AD-53)
The onsite-foreign-unconfirmed-sponsorship cap (`capAiScoreForEligibility`, ceiling 0.40) is enforced deterministically in code precisely because the model won't reliably obey a qualitative cap in the prompt. Two residuals remain by design: (1) an **onsite role with no `singapore`/`uae` location tag** (an untagged/unknown-location posting) is *not* capped — there is no positive signal that it needs sponsorship, so it passes through rather than risk a false cap, mirroring `classifyEligibility`'s explicit-signal-only philosophy (§3.11); (2) the cap keys off the model's `sponsorshipConfirmed` classification, which **defaults to `false` when the model omits it** — safe (a silent posting caps rather than frees), but a genuinely-sponsoring role the model fails to flag `true` is under-scored until manually reviewed. Separately, the **seniority and primary-stack caps remain prompt-enforced** (numeric ceilings of 0.50), so unlike the sponsorship cap they are not code-guaranteed and can still be imperfectly obeyed by a weaker model. Like all scoring changes, the cap applies to future scoring only — existing `job_scores` need a re-score (§3.5).

### 3.5 No Score Invalidation on Resume Change
Existing `job_scores` rows are not deleted when a new resume is activated. The new resume's skills will affect only newly scored jobs. The user must understand that old scores reflect the previous resume.

### 3.7 AI Prompt Truncation
Resume text and job descriptions are capped (`OPENROUTER_MAX_RESUME_PROMPT_CHARS`/`OPENROUTER_MAX_DESCRIPTION_PROMPT_CHARS`, defaults 4000/2000 chars) before being sent to the AI stage (`docs/decisions.md` AD-23) to control token cost. A resume or posting whose single most relevant detail appears only after the cap will lose that signal to the AI score/reasoning — a real, deliberate tradeoff, not a bug. The free keyword-gate stage (`extractSkills`) always sees the full untruncated text, so this never affects which jobs reach the AI stage, only what the AI sees once there.

### 3.8 Ranking Preferences Don't Retroactively Re-Rank (`docs/decisions.md` AD-26)
`overall_score` is computed once, at scoring time, from whatever `RankingPreferences` are in effect then. Changing preferences (e.g. adding a new preferred company) does not recompute `overall_score` for jobs already scored — it only takes effect for jobs scored from that point on (new scrapes, or the AI-retry queue). This mirrors §3.5's existing "no retroactive rescoring" behavior rather than introducing a new kind of staleness.

### 3.9 `embedding_score` Is Informational Only, With No Dashboard Surface (`docs/decisions.md` AD-31)
`job_scores.embedding_score` (local, offline resume/job cosine similarity) is computed and persisted at stage 2 but is not shown anywhere in the UI and does not affect `overall_score`/dashboard sort order. It is also not backfilled for scores written before this column existed, and not recomputed retroactively (same staleness shape as §3.5/§3.8). A cold environment with no cached model (a fresh CI runner or serverless cold start, not this project's persistent-cron deployment shape) downloads the ~90 MB model on the first `score.ts` invocation, adding latency to that one run; every failure mode (no cache, no network, model error) degrades to a logged null rather than blocking scoring.

### 3.10 The Stored Eligibility Verdict Is An Ingest-Time Snapshot (`docs/decisions.md` AD-51)
**Resolved and replaced.** This section previously recorded that hard-excluded jobs were indistinguishable from AI-call failures on the row (AD-44): `classifyEligibility()`'s exclusions left `job_scores.ai_score` null with no other marker, so the dashboard reported them as "awaiting AI review" forever, and `findUnscored` re-queued them on every cron run. AD-51 fixed both by persisting the verdict as `jobs.ineligible_reason` at ingest.

The remaining limitation is staleness. `ineligible_reason` is written once, when the job is ingested, from the phrase lists in `shared/config/candidate-constraints.ts`. Editing those lists (or the matching logic in `classifyEligibility.ts`) does **not** reclassify jobs already stored — same "no retroactive recomputation" shape as §3.5/§3.8/§3.9. `npm run backfill:eligibility` is the refresh path: it re-classifies every active job and is safe to re-run at any time. A stale verdict is silently wrong in both directions: a job that should now be excluded stays visible and keeps consuming AI budget, and a job that should now be eligible stays hidden behind the default-on dashboard filter and is never queued for scoring.

### 3.11 Remote Geo-Lock Detection Covers Two Shapes Only, Not Every Location String (`docs/decisions.md` AD-46)
`classifyEligibility()`'s remote-country-lock check only fires on (1) explicit phrases in `GEO_LOCK_EXCLUSION_PHRASES`, and (2) `locationRaw` matching the structural leading-token "Remote - &lt;place&gt;" / "Remote (&lt;place&gt;)" pattern against a curated, non-exhaustive `REMOTE_SINGLE_COUNTRY_LOCK_NAMES` list (~40 countries; found gap: a real production job, `"Remote - Poland"`, initially passed shape (1) undetected until this was added). Deliberately NOT covered: region names ("EMEA", "APAC", "LATAM") — ambiguous whether they include India, so treated as open rather than risk a false exclusion; free-form multi-location strings that don't start with the literal word "Remote" (e.g. `"San Francisco, CA, New York, NY, ... or Remote within Canada or United States"`) — too unstructured to regex-parse safely; and any country not in the curated list (a locationRaw naming an uncommon country not yet added will pass through as eligible). A job matching one of these uncovered shapes still reaches stage 2 and is scored by the constraint-aware prompt (`docs/scoring.md` §3), which may or may not independently catch the geography in its reasoning — as seen in the Poland case pre-fix, where the AI's own seniority/stack-mismatch reasoning happened to produce the correct low score anyway, but is not a reliable substitute for the deterministic filter.

### 3.12 Dashboard Ranking Is Sorted In Memory, Bounded by `DASHBOARD_FETCH_CAP` (`docs/decisions.md` AD-49)
The dashboard's "sort by overall score" is applied in application code, not by the database: PostgREST cannot order the parent `jobs` rows by the embedded one-to-many `job_scores.overall_score` column, so `findForDashboard` fetches the filtered set (capped at `DASHBOARD_FETCH_CAP = 1000`, which is also PostgREST's default `max-rows`) ordered by `posted_at desc`, then ranks it in memory (`overall_score desc, nulls last, posted_at desc`). This is correct while the filtered result set is ≤ the cap — true for a single-user corpus. **If the active, filtered job set ever exceeds ~1000 rows, matches older than the cap could be excluded from ranking** (the fetch would return the 1000 most recent, not the 1000 highest-scored). The follow-up when the corpus approaches that size is a Postgres RPC/view that LEFT-joins `jobs` to their score and orders server-side with proper pagination. Until this fix (AD-49), the `.order` on the embedded column was a silent no-op and the dashboard was effectively sorted by recency, not match quality.

---

## 4. Notifications

### 4.1 One-Time Guarantee Only
The `notifications_log` table prevents duplicate sends for jobs already notified (verified Phase 1 Task 4, `docs/decisions.md` AD-17: `markNotified`/`markManyNotified` only run after a successful Telegram send, so a failed send is retried on the next cron run rather than silently dropped). However, if the failure is permanent (bot blocked, chat deleted), every retry keeps failing the same way forever — there is no backoff or dead-letter handling, just an indefinitely-retried, indefinitely-failing job. There is also a narrow at-least-once (not exactly-once) window: if the Telegram send succeeds but the immediately-following `notifications_log` write itself throws, the job is re-sent on the next run. `sendDigest` (digest mode) has a coarser version of the same window: it sends one message per chunk but marks the *entire* batch notified only after every chunk succeeds, so a failure partway through re-sends the whole digest -- including chunks already delivered -- on the next run, rather than resuming from the failed chunk. This is a deliberate simplicity tradeoff (no per-chunk delivery tracking), not a bug.

### 4.2 Telegram Rate Limits
The Telegram Bot API enforces rate limits (approximately 30 messages/second globally, 20 messages/minute per chat). Large batches of high-scoring jobs may experience queuing delays. The platform respects `retry_after` headers (capped at 30s).

### 4.3 No Notification Categories or Filters
All jobs above `NOTIFY_THRESHOLD` are notified unless narrowed by `NotificationPreferences` (role/skill/location/experience/source include filters, plus `blockedCompanies`/`excludeEmploymentTypes` exclude filters as of v1.2), configurable from the `/settings/notifications` "Notification filters" card.

### 4.4 "Why This Job" Highlights Are Best-Effort
The Telegram highlight badges (remote/urgent/salary/employment-type, v1.2) are derived entirely from `extractJobAttributes`/`extractSalary` output already computed at ingest -- they inherit all the coverage gaps documented in §1.11/§1.10 (e.g. a job with an unrecognized salary format shows no salary badge, not an approximate one). There is no "matches preferred company/tech stack" badge yet. `RankingPreferences.preferredCompanies` exists and is used to bias the dashboard's `overall_score` sort (P1.9, `computeOverallScore.ts`), but it is not wired into the digest's highlight badges, and `preferredTechnologies` was never built at all (see `ROADMAP.md`'s Deferred table).

---

## 5. Role Expansion

### 5.1 Cache Miss Latency
If the user's chosen role has no entry in `role_expansion_map`, an OpenRouter call is made synchronously during the role-setting action. This adds 5–15 seconds to the UI response.

### 5.2 AI Expansion Quality
The quality of expanded roles depends on the LLM. For niche or ambiguous roles, the expansion may be too broad or too narrow, affecting scrape and scoring breadth.

### 5.3 Single Active Role
Only one role selection is active at a time. The platform does not support multi-role job hunting (e.g., searching for "Backend Engineer" and "DevOps Engineer" simultaneously).

---

## 6. Infrastructure

### 6.1 Single-User Only
There are no per-user data partitions (no `user_id` columns). All data is shared under one Supabase project. Running a second instance for a second user would require a separate Supabase project and deployment.

### 6.2 Supabase Dependency
The platform is tightly coupled to Supabase (Postgres, Auth, Storage). There is no abstraction layer to swap in a different managed database or storage provider without significant refactoring.

### 6.3 DietPi Self-Hosted Cron vs GitHub Actions
The daily scrape/score/notify pipeline runs via systemd on a self-hosted DietPi worker box (`/opt/job-scraper`, `08:30 IST` daily) rather than GitHub Actions `schedule:`. GitHub Actions still handles CI, remote Supabase migrations (`migrate.yml` via `supabase db push --remote --yes`), weekly source validation (`validate-sources.yml`), maintenance, and manual `workflow_dispatch` runs.

### 6.4 Cold Start Latency
Vercel serverless functions experience cold starts, which can add 1–3 seconds to the first request after a period of inactivity.

The app now loads one webfont, IBM Plex Sans, which adds a font file to that first paint. It is kept deliberately cheap — self-hosted by `next/font` (no third-party connection to open), latin subset only, and the variable cut so one file covers every weight the design system uses — and `display: "swap"` means text paints immediately in a metric-adjusted fallback rather than waiting on it. A **second** family would double that cost and should not be added without re-measuring (`design/tech-stack.md` §8).

### 6.5 Elevated Secret Key Exposure Risk
If `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) is ever accidentally added to Vercel env vars, it could be exposed in Next.js server bundles. The CI boundary check (`check:service-role-boundary`) blocks references to both key names in app code, but Vercel env var configuration must still be managed carefully.

---

## 7. Analytics & Insights

### 7.1 In-Memory Computation
All analytics (score histograms, skill gaps, job counts) are computed in the application layer from raw data fetched from the database — not via aggregation queries or materialized views. For large datasets (10,000+ jobs), this may be slow.

### 7.2 Insights Require Active Resume and Role
Skill gap and skill demand insights are meaningful only when both an active resume and an active role_selection exist with scored jobs. A fresh setup shows empty insights.

---

## 8. Applications (`docs/decisions.md` AD-34)

### 8.1 Pending-Drafts Reminder Repeats Until Resolved
The Telegram reminder for draft applications (`notifyPendingDrafts`) is stateless — it lists whatever `applications` rows currently have `status = 'draft'` on every cron run, with no "already reminded" tracking. This is deliberate (see AD-34's Rationale), but it means a draft the user genuinely intends to send "later" will show up in every notify run (twice daily, per the standard cron cadence) until it's sent or dismissed. There is no snooze.

### 8.2 One Application Per (Job, Kind)
`applications` has a `UNIQUE (job_id, kind)` constraint — at most one email draft and one cover-letter draft per job, ever. Redrafting overwrites the existing `draft`/`dismissed` row in place; there is no history of prior draft attempts for the same job+kind, and a `sent` row can never be redrafted or edited (`draftApplication`/`updateApplicationContent`/`markApplicationSent` all reject a non-`draft` status).

---

## 9. Known Technical Debt

| Item | Impact | Priority |
|---|---|---|
| No AI score invalidation on resume change | Stale scores after resume update | P2 |
| Sequential AI scoring (no batching) | Slow for large job backlogs | P2 |
| In-memory analytics aggregation | Slow for large datasets | P3 |
| Manual wellfound feed URL configuration | Non-obvious setup step | P3 |
| June DB migrations not yet applied | 25 broken sources, 10 should be disabled; 13 should be repaired | P0 |
| 7 broken sources without repair/disable plan | Revolut, Grab, BrowserStack, Rippling, Deel, Freshworks, Wise — all returning 404, not in June migration scope | P1 |
| Source-level health summary (`getSourceHealthReport`, Phase 1 Task 5/7) doesn't drive runtime behavior | Now surfaced on `/analytics` (Phase 4 Task 13), but still informational only — `scrape.ts`'s scraper-selection logic (`listActiveHealthy`) still only reads `companies.health_status`, not this summary | P2 |
| Two independent, unreconciled source-health signals | `companies.health_status` (probe-driven, board-token sources only, drives auto-disable via `listActiveHealthy`) and the `scrape_runs`-derived summary (covers all sources, informational only) can disagree — e.g. a source can show `recommendation: "Healthy."` from recent scrape_runs while still `disabled` in `companies` if it hasn't been re-probed yet. `/analytics` now shows both tables side by side rather than merging them, so the disagreement is visible instead of hidden | P3 |
| Scoring queue report (`getScoringQueueReport`, Phase 1 Task 6) has no alerting | Now surfaced on `/analytics` (Phase 4 Task 13) and still logged by `score.ts` every run; there's still no push alerting or auto-remediation for stuck jobs beyond the indefinite-retry behavior that already existed (AD-14) | P2 |

---

## 10. UI & Design System

### 10.1 Settings → Sources (`app_settings.enabled_sources`, `#197`)
Historically, Settings → Sources managed only ATS company board tokens (AD-57). Since `#197`, `/settings` also reads and persists `app_settings.enabled_sources`, allowing aggregator and board sources to be enabled/disabled in DB alongside env flags (`REMOTEOK_DISABLED`, `WELLFOUND_DISABLED`, etc.). Read-only source health remains on `/analytics/sources`.

### 10.2 Error Boundaries Are Not Built From Design Tokens — Resolved

`src/app/error.tsx` and `src/app/global-error.tsx` previously used raw Tailwind palette classes
(`text-gray-500`, `bg-blue-600`) and so did not inherit the accent. Both now use design tokens.
`error.tsx` uses the `Button` primitive; `global-error.tsx` imports `globals.css` itself and uses
token utilities directly rather than the primitive, because it replaces the root layout and must stay
dependency-free — it is the boundary that catches a root-layout crash.

### 10.3 Score Badge Thresholds Are Constants, Not Derived From Env

`AI_SCORE_STRONG = 0.75` and `AI_SCORE_MODERATE = 0.4` are declared in
`src/components/dashboard/jobScore.ts`. The **duplication half of this is resolved** — the desktop
`ScoreBadge` and the mobile `ScorePill` used to carry their own copy of both the thresholds and
`formatScore`, and now import one module (architecture.md §12.1).

What remains is the env drift: `0.75` is meant to track `NOTIFY_THRESHOLD`, an env var read
server-side by `notify.ts` and never passed to the dashboard. If someone changes `NOTIFY_THRESHOLD`,
the green badge silently stops meaning "this would have notified me" and nothing fails. A code
comment points at `docs/scoring.md`; that is the whole enforcement mechanism (`docs/decisions.md`
AD-56).

### 10.4 Two Primary Nav Surfaces, Two Independent Lists — Resolved

`BottomNav` declared its own `BOTTOM_NAV` array and had drifted from `NAV_ITEMS` (labelled Dashboard
"Jobs", omitted Resume entirely, leaving `/resume` reachable only via an unlabelled mobile-header
icon). It now reads `NAV_ITEMS`, so both primary surfaces render the same six destinations from one
list, and the mobile header's resume shortcut has been removed as redundant. The orphaned
`MobileNav.tsx` — implemented but imported nowhere — was deleted rather than left as a third surface.
The desktop sidebar, which previously had no active state at all, now renders one via the new
`SidebarNav` client component. See architecture.md §12.2.

### 10.5 Analytics' Tab Layout Differs From the Design Handoff (`docs/decisions.md` AD-58)

The handoff's Analytics Overview is a 2×2 chart grid (Jobs over time, By source, Score histogram,
Status breakdown). This app's Overview is the *operational* screen — pipeline stats, scoring-queue
depth, token usage — and those four charts live on the Scraping & Scoring and Job Breakdown tabs
instead. Tab names match; contents were designed against a different IA. Deliberately not
reconciled, because moving the charts is a product change rather than a visual one.

Separately, and still open: the handoff's mobile guidance — render only the two highest-priority
charts and leave the rest a tab away — is not implemented on the Breakdown tab, which renders four
charts at every breakpoint. Route-based tabs already give per-tab lazy loading, so nothing is fetched
for a tab you don't open; the gap is only *within* a tab. No measurement yet shows this matters at
current data volume.

### 10.6 No Accessibility Audit

The conventions in architecture.md §12.5 are followed by habit, not verified. There is no axe/Lighthouse
pass in CI, and no contrast check of the accent tints (`/10`, `/12`) used behind small text. Reasonable
for a single-user internal tool; stated so it isn't mistaken for a compliance claim.

The UI/UX audit pass closed the defects it found by inspection — a checkbox nested inside a
`<button>` on `JobCard`, icon buttons named only by `title`, a missing `aria-expanded` on the desktop
row, an anchor that stayed clickable under `disabled` — and the dashboard table now has component
tests covering its keyboard path. That is a walkthrough of *one* surface, not an audit of the app:
Resume, Roles, Settings and Analytics have had no equivalent pass.

### 10.7 Resume Screen: Dropzone Resolved, "Reprocess" Deliberately Absent

`ResumeUploadCard` is now a dashed dropzone with drag-and-drop, a "Browse files" fallback, and a
selected-file row with a remove affordance. The file input remains in the DOM (visually hidden, not
removed) so keyboard and assistive-tech users get the real control. Client-side type checking is by
extension, since a dropped file can carry an empty or wrong MIME type; server-side validation is
unchanged and remains the real gate.

The handoff's "Reprocess" button is **not** built — it would promise re-parsing that AD-30's
parse-once cache deliberately never does (`docs/decisions.md` AD-59). The metadata caption beside it
is built, but reads "PDF resume · parsed 3h ago" rather than a filename: storage paths are
content-hash-based, so the original filename is not retained anywhere and inventing one would be
worse than omitting it.

### 10.8 Keyboard Shortcuts Are Desktop-Only, and the Table Is Not a Full ARIA Grid (`docs/decisions.md` AD-60)

The `↑`/`↓`/`R`/`A`/`D` shortcuts and their `<kbd>` legend render only in the desktop table. The
mobile breakpoint renders `JobCard`s, which have **no focused-row concept** for a shortcut to act on,
so there is nothing to scope a keystroke to — and a phone has no keyboard to press it with. Giving
mobile equivalent reach would mean inventing a selection cursor for a list that is designed to be
tapped. Deliberately not built.

Within the desktop table, the roving-focus implementation is the useful subset of the ARIA grid
pattern, not the whole of it: `↑`/`↓` move, but `Home`/`End`, `PageUp`/`PageDown` and left/right cell
navigation do not, and the table carries no `role="grid"`/`role="row"`/`aria-rowindex` markup — it is
a plain `<table>` whose rows happen to be focusable. Adding grid semantics would change how a screen
reader announces every row for the benefit of navigation keys nobody has asked for. Revisit if the
table ever gains cell-level interaction.

The legend is hidden when the filtered list is empty (there is nothing to act on), so a user whose
first visit lands on an empty dashboard won't learn the shortcuts exist until a job appears.

### 10.9 One Field Still Commits by Hand-Rolled `onKeyDown`

`design/architecture.md` §12.3's rule is that a field writing URL or server state commits through a
real `<form onSubmit>`, so Enter comes from the platform. `ExpandedRolesCard`'s `AddRoleChip` is the
documented exception: it keeps an `onKeyDown` handler because it needs **Escape to clear and close**
as well as Enter to commit, and a form gives you the second but not the first. Wrapping it in a form
would mean carrying both mechanisms for one field. It also sits inside the roles preview card, which
is rendered below `RoleSelectorForm`'s own `<form>` — forms cannot nest, which is why only the
role-input row is wrapped rather than the whole screen.

### 10.10 Dark Mode Has Three Residuals Tokens Cannot Reach (`docs/decisions.md` AD-63)

Light/dark is live and the token set is symmetric, but three things sit outside it and are accepted
rather than fixed.

**Status dot colours are user data.** `job_statuses.color` is a hex string the user picks in
`StatusConfigSection` and stores in the database; it reaches the DOM as an inline `style`, so no CSS
variable can ever reach it. The seeded defaults are Tailwind-100-family pastels chosen against a white
page. This is deliberately not fixed: the rendering is an 8px `rounded-full` dot, a pale pastel is
*more* visible on a dark page than on a light one, and a per-theme colour column would be a data-model
change for a decorative dot. The one value that was ours — the synthetic "New" bucket in
`SupabaseMatchedJobsRepository` — now uses `var(--muted)` and does follow the theme.

**Dark-mode borders do not meet SC 1.4.11.** `--border` was raised from 10% to 16% white, which is
where card outlines and dense-table row separators resolve; 3:1 against `--card` would need roughly
36%, which reads as a harsh outline on every surface at once. Dark mode therefore separates surfaces
by lightness (`--card` 0.205 vs `--background` 0.145) and treats the border as reinforcement.
`--input` went to 22% because a field boundary is a real control boundary and the one border a user
has to find.

**Nothing verifies dark mode *looks* right.** `globals.contrast.test.ts` checks token pairings and
`theme.test.ts` checks the mechanism, but Tailwind v4 resolves `@theme inline` at build time and
there is no compiled stylesheet in the test environment — jsdom will not resolve `var(--card)`, and a
test that hardcoded the values would assert its own copy of the table while the app drifted. The
perceptual failures (a wash that vanishes, a border that dissolves) all pass a class-name assertion,
and FOUC is unobservable in an environment that never paints. The residual check is the manual pass
in `docs/plans/dark-mode-plan.md` Phase 4: all routes in both themes, **hovering at least one point
on every chart**, since Recharts tooltips only exist on hover.
