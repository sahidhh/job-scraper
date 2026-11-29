# Project State

Snapshot of what this repository is and does, updated through the DietPi Apify migration, `#226` Gulf/India tuning, and the `2026-11-29` pipeline remediation (`2dde914`). This is the **first document to read** for a human or AI session picking this project up cold — it summarizes and cross-references the deeper docs rather than duplicating them. For a faster, terser AI-specific version, see `AI_HANDOFF.md`.

## 1. What This Is

A single-user, self-hosted job discovery platform. It scrapes postings from six job sources, filters them to a user's chosen geography and role, scores them against the user's resume (cheap keyword pass, then a gated AI pass), and pushes high-match alerts to Telegram. A Next.js web app provides the dashboard, resume/role/company configuration, and analytics.

Full product scope, actors, and use cases: `design/scope.md`, `design/use-cases.md`. Full user-facing walkthrough: `design/user-guide.md`.

## 2. Repository Layout

```
src/
  app/            Next.js App Router pages + server actions (composition root)
    (auth)/login, (protected)/{dashboard,roles,resume,settings,analytics,insights}
  features/       One folder per feature, each with domain/ application/ infrastructure/ (+ actions.ts)
    sources/ jobs/ filtering/ resume/ roles/ scoring/ notifications/ insights/ companies/ settings/ auth/
  shared/         HTTP utils, Supabase clients, skills dictionary, cross-feature domain primitives
  components/     shadcn/ui + feature-specific UI components
supabase/
  migrations/     36 forward-only SQL files (AD-11) — no down-migrations
  database.types.ts   Manually-kept-in-sync generated types (see §11 caveat)
  seed.sql        role_expansion_map seed rows
scripts/          13 standalone tsx entry points — cron pipeline + one-off/manual utilities
.github/workflows/  ci.yml, scrape.yml, validate-sources.yml, migrate.yml
design/           Canonical, actively-maintained technical design docs (architecture, ERD, API reference, security, scope, limitations, user guide, tech stack)
docs/             Historical decision log (decisions.md), operational deep-dives (scrapers/scoring/repositories), and point-in-time reports/reviews/research
docs/reviews/     Dated post-phase review reports (one subfolder per session)
```

The `design/` vs `docs/` split, and which files in each are current vs. historical, is documented in `docs/reviews/2026-07-04/repository-consolidation-report.md` (this session's audit).

## 3. Pipeline Overview

```
scrape.ts → score.ts → notify.ts     (DietPi systemd timer 08:30 IST; manual GH Actions dispatch)
```

1. **Scrape** — across `app_settings.enabled_sources` (currently `naukri`, `naukrigulf`, `greenhouse`, `lever`, `mycareersfuture`, `remotive`, `himalayas`; `ashby`, `jsearch` [`RAPIDAPI_KEY`], `adzuna` [`ADZUNA_APP_ID`/`ADZUNA_APP_KEY`], `wellfound`, and `remoteok` remain off), normalize to `RawJob[]`, filter by title (`shared/domain/roleMatch.ts`: `expandedRoles` OR `TITLE_ALLOWLIST`, minus token-safe `TITLE_DENYLIST`) + drop `minYears > 3`, tag geography (`tagLocations`: `india | singapore | uae | saudi | qatar | remote`), dedup cross-source by fingerprint (`computeFingerprint.ts`), upsert into `jobs`.
2. **Score** — `findUnscored()` selects active eligible jobs with parity to ingest (`buildRoleFilter` + `jobMatchesRoles`) and paginates `job_scores`/`jobs` in 1,000-row chunks. For each job: cheap keyword overlap score always; if it clears `KEYWORD_THRESHOLD`, one gated OpenRouter AI call (`mistralai/mistral-small-3.2-24b-instruct`, `temperature: 0`, `OPENROUTER_MAX_TOKENS=600`, `reasoning.maxLength=600`).
3. **Notify** — jobs with `ai_score >= NOTIFY_THRESHOLD` not already in `notifications_log`, optionally narrowed by `NotificationPreferences`, sent as Telegram cards (`NOTIFY_MODE=cards` with inline `st:applied|skipped|closed` callbacks via `/api/telegram/webhook`) or digests, then marked notified.

Full diagrams: `design/architecture.md` §3–7. Full data-flow sequence diagrams: `design/technical-design.md` §6. Operational rollout record: `docs/operations/dietpi-deployment-and-model-eval.md`.

**Current live cadence:** Automated `scrape.yml` schedule is commented out (`1c1e21c`); the daily pipeline runs at `08:30 IST` (`03:00 UTC`) on DietPi (`/opt/job-scraper`, `deploy/job-scraper.timer`). `.github/workflows/scrape.yml` remains enabled for manual `workflow_dispatch`. **`SOURCE_STALE_HOURS` (default 36 = 3x cadence) must be re-derived with any future cadence change.**

## 4. Supported Sources

| Source | Config | Notes |
|---|---|---|
| Naukri | `APIFY_TOKEN`, `NAUKRI_*`, `NAUKRI_FETCH_DETAILS` | Enabled; Apify actor (`muhammetakkurtt/naukri-job-scraper`), Mon–Fri IST |
| NaukriGulf | `APIFY_TOKEN`, `NAUKRIGULF_*` | Enabled; UAE/Saudi/Qatar (`country` `17,14,13`), Sun–Fri IST |
| Greenhouse | per-company `board_token` in `companies` | Enabled; 16 active / 20 disabled boards |
| Lever | per-company `board_token` | Enabled; 8 active / 2 disabled boards |
| MyCareersFuture | none (public API) | Enabled; Singapore-specific |
| Remotive | none (public API) | Enabled; remote jobs |
| Himalayas | none (public API) | Enabled; remote jobs |
| Ashby | per-company `board_token` | Disabled (`4` active boards, near-zero recent yield) |
| Adzuna | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Disabled (keys unset on DietPi) |
| JSearch | `RAPIDAPI_KEY` | Disabled (key unset; failed Nov 12–17 in GHA) |
| Wellfound | `WELLFOUND_FEED_URL`, `WELLFOUND_DISABLED=true` | Disabled; degrades to zero jobs if unset (AD-10) |
| RemoteOK | `REMOTEOK_DISABLED=true` | Disabled; near-zero yield for target geos (`docs/remoteok-evaluation.md`) |

Geography supports `india | singapore | uae | saudi | qatar | remote` (`location_tag` enum) — see `design/scope.md` §6 and migration `20261126000001_location_tag_saudi_qatar.sql`.

## 5. AI Pipeline

- **Role expansion** (`/roles`): static seed map + one-time OpenRouter call per distinct role string, cached permanently (AD-06).
- **Scoring** (`score.ts`): two-stage — free keyword overlap gate, then one OpenRouter call per job that clears the gate (15s timeout, 1 retry), with prompt truncation (`OPENROUTER_MAX_*_PROMPT_CHARS`, AD-23) to bound token cost. AI failures leave `ai_score` null and retry indefinitely on future runs (AD-14/AD-19) — never a permanent dead end.
- Everything else (salary, contact email, employment type/seniority/work arrangement/visa/relocation/clearance/urgency, career pages, source-health classification) is **deterministic regex/rule-based, not AI** — a deliberate project-wide bias (AD-16, AD-20, AD-21, AD-22, AD-25) to keep behavior explainable and cost near-zero.

## 6. Analytics

`/analytics` computes, in-memory from raw query results (no materialized views — accepted tradeoff at this scale, `design/limitations.md` §7.1): jobs-over-time, jobs-by-source, jobs-by-company, score histogram, status breakdown, salary stats, remote stats, source health (both the probe-based `companies.health_status` signal and the scrape_runs-derived signal, shown side by side, deliberately not merged — AD-18/AD-24), and scoring-queue depth/stuck-job visibility (AD-19).

## 7. Notification Flow

See §3 above and `design/user-guide.md` §9. Two live delivery modes (`individual` default, `digest` MVP with inline Telegram buttons); a third (`digest_legacy`) exists but is not the default and is not being actively enhanced. `NotificationPreferences` (JSON blob in `app_settings`) is now editable end-to-end via the `/settings` "Notification filters" card (v1.2 — previously backend-only).

## 8. Operational Scripts

See `OPERATIONS.md` for the full command reference and troubleshooting. Quick orientation: `npm run scrape/score/notify` (pipeline stages, also runnable manually), `npm run doctor` (env/connectivity preflight), `npm run health`/`diagnose`/`analytics`/`report:sources` (source-quality visibility), `npm run verify` (typecheck+test+build in one command), `npm run verify:production`/`diagnostics` (v1.4 production verification framework — 26 infrastructure/application/external/data-quality checks, health score, Ready/Needs Attention/Not Ready verdict; see `docs/operations/production-verification.md`), `npm run backfill:fingerprints`/`backfill:min-years` (one-off migrations-adjacent backfills), `npm run discover:career-pages`, `npm run setup:webhook`.

## 9. Deployment Flow

Vercel (Next.js web app) + Supabase (Postgres/Auth/Storage) + DietPi (`/opt/job-scraper`, `08:30 IST` daily systemd timer) + GitHub Actions (CI + `migrate.yml` + weekly validation + manual `workflow_dispatch`). Full setup notes: `deploy/README.md` and `docs/deployment.md`. `migrate.yml` auto-runs `supabase db push --remote --yes` on every push to `main` (explicit `--remote` required for Supabase CLI v3). Env config supports `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_SECRET_KEY` with fallback to legacy `ANON_KEY` / `SERVICE_ROLE_KEY`.

## 10. Database Overview

11 core tables + `job_duplicates`/`digest_sessions`/`company_career_pages`/`app_settings`/`job_statuses`/`job_state`/`role_expansion_map`/`role_packs`/`role_pack_roles` (36 migrations total as of this session). Canonical, current schema reference: `design/erd.md`. **Do not use `docs/database.md`'s inline `create table` listing** — it predates several migrations and is marked stale at the top of that file as of this session.

## 11. Important Design Decisions

The full numbered decision log (28 entries, AD-01 through AD-28) is `docs/decisions.md` — read it before making any architectural change; it explains *why*, not just *what*. Highest-signal ones for a new session: AD-01 (single-user, no multi-tenancy), AD-03 (repository pattern, why), AD-04 (standalone cron scripts, not API routes), AD-07/AD-14 (two-stage scoring, threshold history), AD-16 (fingerprint dedup, not fuzzy/AI), AD-11/AD-12 (forward-only migrations, RLS model), AD-27/AD-28 (production verification framework + its severity/diagnostics refinement).

**A caveat that has applied to every schema-touching phase, including v1.2:** `supabase/database.types.ts` is a generated file **manually kept in sync** in this sandboxed environment (no live Supabase project to run `supabase gen types` against). Anyone applying migrations to a real project should regenerate it and diff against the manual edits.
