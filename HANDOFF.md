# Handoff — Pipeline Remediation & #229 Verification, 2026-11-29

## Next action (<2 min)
- Open Vercel Dashboard → `job-scraper` → Settings → Environment Variables, confirm/set `TELEGRAM_CALLBACK_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SUPABASE_URL`, and `SUPABASE_SECRET_KEY`, add the matching `TELEGRAM_CALLBACK_SECRET` to `worker:/opt/job-scraper/.env`, and run `npm run setup:webhook` on `worker`.

## State
- **Repo `main` (`2dde914`):** `verified` (`npm run verify` 145/145 Vitest files / 1,258 tests / `tsc --noEmit` / `eslint .` / `next build` 23/23 pages + `npm run check:service-role-boundary` passed).
- **DietPi `/opt/job-scraper` (`2dde914`):** `verified` (`job-scraper.timer` active at `08:30 IST`; 14 `.bak-20261126-*` files cleaned; `OPENROUTER_MAX_TOKENS=600` & `APP_URL` set; `npm run doctor` green except `TELEGRAM_CALLBACK_SECRET` missing).
- **Track A & B pipeline proof:** `verified` (`Full Stack Pack` expanded 8 -> 16; 5 free sources re-enabled in `app_settings.enabled_sources`; 19 pre-fix India `0.40` rows cleared; live `npm run score` scored `56/56` with `53/53` AI calls passing / `0` `malformed_response`; `70/70` jobs since Nov 25 now scored; `#229` Check 4 Gulf `0.40` cap verified on Saudi + UAE jobs; `npm run notify` sent `1` new card).
- **Investigation report:** `docs/investigations/2026-11-29-pipeline-abnormalities-and-remediation.md` (mirrored to `~/kb/investigations/job-scraper-pipeline-abnormalities-2026-11-29.md` and `~/kb/projects/job-scraper-overview.md`).

## Open
1. Register Telegram webhook (`setup:webhook`) after confirming Vercel's 5 webhook server env vars (`TELEGRAM_CALLBACK_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`), then tap one Telegram card button (`Applied`/`Skip`) to verify `job_state` updates.
2. Confirm whether the `2` Nov 27 cards and today's `1` card (`Python Application Developer`) arrived in Telegram to close `#229`.
3. Optional tuning: lower `NOTIFY_THRESHOLD` from `0.75` to `0.70` on `worker:/opt/job-scraper/.env` (9 active scored jobs sit at `0.70`), or run `npm run validate-sources -- --include-disabled` to re-probe the 24 disabled Greenhouse/Lever/Ashby boards.

## Gotchas
- `scripts/rescore.ts` deletes all `job_scores` rows for the active `(role_selection_id, resume_version)` including inactive history (`1,101` rows) and `notify.ts` has no age filter; always scope SQL deletes narrowly when recovering prompt bugs.
- `telegramWebhookCheck` and `doctor.ts` now fail/warn when `NOTIFY_MODE=cards` (or `digest`) lacks `APP_URL`, `TELEGRAM_CALLBACK_SECRET`, or a matching `getWebhookInfo` URL.
- `ssh worker` lands in `fish` shell; wrap multi-statement remote commands in `bash -s`.

## Uncommitted/leftovers
- `C:\Users\sahid\repos\GitHub\job-scraper`: `scripts/outreach/apply_copilot.py` (pre-existing untracked, leave untouched).
- `worker:/opt/job-scraper`: `.env.bak-20261129-trackA` (pre-Track-A `.env` backup, mode `0600`).
