# Job-Scraper Pipeline Abnormalities — Synthesized Investigation & Remediation (2026-11-29)

> **Status:** Resolved (`2026-11-29`). Track A (DB/config fixes), Track B (`2dde914`, TDD code fixes), and Telegram webhook registration (`setup:webhook`) are deployed and verified live on DietPi (`/opt/job-scraper`) and Vercel. Task `#229` is closed.

---

## 1. Executive Summary

Between `2026-11-25` and `2026-11-29`, the daily `job-scraper` pipeline exited `0` yet delivered only `1–2` Telegram cards per run and ignored inline `Applied` / `Skipped` / `Closed` button taps. Five parallel root-cause investigations isolated five distinct defects across ingest-to-scoring parity, Telegram webhook registration, pre-`#226` India score caps, disabled sources, and OpenRouter JSON stability.

| # | Abnormality | Root Cause | Track A (DB/Env) | Track B (`2dde914`, TDD) | Live Proof (2026-11-29) |
|---|---|---|---|---|---|
| **1** | **53% (`37/70`) jobs never scored** | `c32ac08` added `TITLE_ALLOWLIST` to ingest (`roleMatch.ts`), while `buildRoleFilter()` / `findUnscored()` checked only the 8 literal phrases in `Full Stack Pack`; `findUnscored()` Query 1 also hit PostgREST's `1,000`-row cap (`1,134` rows). | Expanded `role_selections` (`9cdbfd47…`) and `role_pack_roles` from `8 -> 16` terms. | Moved pure `jobMatchesRoles` to `src/shared/domain/roleMatch.ts`; added `TITLE_ALLOWLIST` + `TITLE_DENYLIST` parity to `roleFilter.ts`, `SupabaseJobRepository.ts`, and `SupabaseMatchedJobsRepository.ts`; paginated `findUnscored()` with `.range()`. | `70/70` jobs since Nov 25 now have `job_scores` rows (`0` missing). |
| **2** | **Telegram `Applied` button no-op** | `getWebhookInfo` returned `url: ""`; `APP_URL` and `TELEGRAM_CALLBACK_SECRET` were absent in `worker:/opt/job-scraper/.env`; `telegramWebhookCheck` skipped `NOTIFY_MODE=cards`. | Added `APP_URL=https://job-scraper-liart.vercel.app` on DietPi. `TELEGRAM_CALLBACK_SECRET` still pending Vercel check. | Extended `telegramWebhookCheck.ts` and `envCheck.ts` / `scripts/doctor.ts` to enforce `APP_URL`, `TELEGRAM_CALLBACK_SECRET`, and `getWebhookInfo` in `cards` mode. | `npm run doctor` now catches missing `TELEGRAM_CALLBACK_SECRET` (`1 failing`). |
| **3** | **21 Nov 25–26 jobs stuck at `0.40`** | `19` were India jobs scored before `9fefdfa` (Nov 26 `21:40 IST`) falsely capped onsite roles (`9` pure false caps, `10` + stack/seniority); `2` were valid (`talabat` UAE, `Equafusion` Remote PHP). `scripts/rescore.ts` wipes all `1,134` rows (`1,101` inactive). | Targeted delete of only the `19` pre-fix India `0.40` rows (`job_scores`). | Kept `rescore` untouched; targeted `score.ts` re-scored only the `19` cleared rows + newly eligible queue. | All `19` re-scored cleanly; `Python Application Developer` scored `0.80` -> card sent. Gulf `0.40` cap verified live (`saudi`, `uae`). |
| **4** | **10/12 sources off + weekend gap** | Migration `20261119000001` (Nov 24) seeded `app_settings.enabled_sources` to `["naukri","naukrigulf"]` only. Sat/Sun IST skips left `0` Sat jobs and `2` Sun inserts. | Re-enabled 5 verified `HTTP 200` free sources: `greenhouse`, `lever`, `mycareersfuture`, `remotive`, `himalayas`. | Left `remoteok`, `wellfound`, `adzuna` (no keys), and `jsearch` (no `RAPIDAPI_KEY`, failed Nov 12–17) disabled. | `app_settings.enabled_sources` updated to 7 sources; Apify MTD spend `$0.623 / $5.00`. |
| **5** | **`malformed_response` (`9%`) + `kw=0.00`** | **(a)** Nov 26–27 failures (`46836c69`, `7588b269`) hit exact `tokens_output=450` because `temperature` was unset and `reasoning` lacked `maxLength`. **(b)** 4 `kw=0.00` jobs: `1` 110-char `fetchDetails: false` snippet, `1` SAP/GenAI dict gap, `1` stackless JD, `1` C/C++ mismatch. | Bumped `OPENROUTER_MAX_TOKENS=600` in `worker:/opt/job-scraper/.env`. | Set `temperature: 0`, `DEFAULT_MAX_TOKENS=600`, `reasoning.maxLength=600`, and `finish_reason`/`content_prefix` error logging in `openrouterClient.ts` / `OpenRouterAiScoreProvider.ts`; added `NAUKRI_FETCH_DETAILS` env flag (`false` default) in `NaukriScraper.ts`. | Live `npm run score`: **`56/56` scored (`53` AI ok, `0` failed, `3` below `kw` gate)**; `6,411` output tokens (`~121`/call). |

---

## 2. Detailed Findings & Evidence

### 2.1 Abnormality #1 — `roleFilter` vs `roleMatch` Mismatch + `1,000`-Row Truncation
- **Ingest vs scoring split:** `roleMatch.ts` admitted titles matching `expanded_roles` OR `TITLE_ALLOWLIST` (`software engineer`, `sde`, `full stack`, `full-stack`, `fullstack`, `.net`, `c#`, `backend`, `developer`) minus `TITLE_DENYLIST`. `buildRoleFilter()` only checked the 8 phrases in `Full Stack Pack` (`role_selections` `9cdbfd47-c866-496e-88b7-2a4e5db5c4b3`).
- **37 missed jobs (`2026-11-25` to `2026-11-29`):** `16` `Dot Net` (space), `5` `.NET`, `4` `Fullstack`/`Full-Stack`, `3` `Software Developer`, `2` `Python Developer`, `2` `Application Developer`, `1` `Backend Engineer`, `4` other `* Developer`. `0` were inactive or ineligible.
- **Nov 27 `naukrigulf` `12 -> 0` drop:** Apify returned `12` items (`9` unique + `3` duplicates); all `9` dropped inside `NaukriGulfScraper.fetchJobs()` (`4` hit `TITLE_DENYLIST` [`java`, `qa`, `senior`, `lead`], `5` missed `TITLE_ALLOWLIST`).
- **Latent PostgREST cap:** `(9cdbfd47…, v6)` held `1,134` `job_scores` rows while `findUnscored()` Query 1 fetched max `1,000` (`134` inactive rows truncated; `0` active rows affected before fix).

### 2.2 Abnormality #2 — Telegram Inline Buttons No-Op
- **`getWebhookInfo`:** Returned `url: ""`, `pending_update_count: 0`. `job_state` had `0` updates since `2026-11-18`.
- **Env & check blind spots:** `worker:/opt/job-scraper/.env` lacked `APP_URL` and `TELEGRAM_CALLBACK_SECRET`. `telegramWebhookCheck.ts` returned `pass` ("Not applicable") for `NOTIFY_MODE=cards`, and `scripts/doctor.ts` skipped webhook vars.
- **Vercel Deployment (`2dde914` / `1e64333`):** `POST https://job-scraper-liart.vercel.app/api/telegram/webhook` responds `HTTP 401` when unsigned (`worth-reviewing/route.ts` was removed in `8fcd8ee`). Server env vars (`TELEGRAM_CALLBACK_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`) remain unverified without `vercel` CLI access.

### 2.3 Abnormality #3 — Pre-Fix `0.40` India Jobs & `rescore.ts` Hazard
- **Pre-`9fefdfa` breakdown:** Of `21` Nov 25–26 `ai_score = 0.40` rows, `19` were India jobs citing the pre-fix onsite sponsorship cap (`9` pure false caps, `10` alongside stack/seniority notes); `2` were valid (`talabat` UAE, `Equafusion` Remote PHP).
- **`rescore.ts` blast radius:** `npm run rescore` has no filters and deletes all `1,134` rows for `(role_selection_id, resume_version=6)` — erasing `1,101` inactive historical rows that `score.ts` never re-creates.
- **Targeted recovery & `#229` Check 4:** Deleting only the `19` India `0.40` rows + deploying `2dde914` yielded `56` queued jobs. Post-fix `score.ts` scored `2c9b2f70` (`Junior Newgen Developer`, `Riyadh`, `["saudi"]`) and `5fc33855` (`Backend Engineer - Python, Trading Systems`, `UAE`, `["uae"]`) at `0.40` with explicit foreign onsite sponsorship-cap reasoning, verifying `#229` Check 4 live. Nine active jobs reached `0.70` and `Python Application Developer` reached `0.80` (notified via Telegram).

### 2.4 Abnormality #4 — Disabled Sources & Weekend Starvation
- **Why 10 sources were off:** `20261119000001_naukri_box_pipeline.sql` seeded `enabled_sources = ["naukri","naukrigulf"]` on `2026-11-24`, expiring `247` unseen postings.
- **Viability check from DietPi:** `greenhouse` (`16` active / `20` disabled boards), `lever` (`8`/`2`), `mycareersfuture`, `remotive`, and `himalayas` all returned `HTTP 200` and `97–99%` historical success. `ashby` (`4`/`2`) returned `200` (`0` kept recently); `adzuna` lacks `ADZUNA_APP_ID`/`ADZUNA_APP_KEY`; `jsearch` lacks `RAPIDAPI_KEY` and failed its last 10 runs (`Nov 12–17`); `remoteok`/`wellfound` remain disabled (`0` yield / no feed URL).
- **Apify spend:** `$0.623 / $5.00` MTD (`$0.076` max run, never hit `$0.10` `maxTotalChargeUsd`; `2` India runs hit `maxJobs=50`).

### 2.5 Abnormality #5 — `malformed_response` & `keyword_score = 0.00`
- **`450`-token truncation:** Both Nov 26–27 failures consumed `tokens_output=450` (vs `83–164` on `29` valid calls, median `118`) with unset `temperature` and unbounded `SCHEMA.properties.reasoning`. After pinning `temperature: 0`, `maxLength: 600`, and `OPENROUTER_MAX_TOKENS=600`, `53/53` live calls succeeded (`0` failures).
- **`kw=0.00` causes:** Across the `4` Nov 25–27 `kw=0.00` `naukri` jobs (`fetchDetails: false`), `1` (`19019e0f`) was a 110-char truncated snippet, `1` (`4f318a66`) was SAP/GenAI (not in `SKILLS_DICTIONARY`), `1` (`f1687e70`) listed zero concrete stack terms, and `1` (`1e632d54`) was C/C++ (`0` overlap with resume v6).

---

## 3. Verification & Remaining Open Action
- **Code gates (`2dde914`):** `npm run verify` (`tsc --noEmit`, `eslint .`, Vitest `145` files / `1,258` tests, `next build` `23/23` pages) and `npm run check:service-role-boundary` passed.
- **DietPi live gates (`2dde914`):** `14` stale `*.bak-20261126-*` files removed; `npm run doctor` (`0` failing, `1` warning for optional `WELLFOUND_FEED_URL`); `npm run score` (`56/56` scored, `53` AI ok, `0` failed); `npm run notify` sent `1` new card; `0/70` Nov 25–29 jobs remain unscored.
- **Telegram webhook live (`21:55 IST`):** `npm run setup:webhook` registered `https://job-scraper-liart.vercel.app/api/telegram/webhook`; Telegram flushed `pending_update_count: 2 -> 0` and updated `job_state` (`Applied` on `46836c69...`, `Not Interested` on `8439772f...`). Task `#229` closed.
