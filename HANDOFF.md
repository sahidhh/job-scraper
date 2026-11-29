# Handoff — Pipeline Remediation & #229 Verification, 2026-11-29

## Status
- **Closed (`#229`):** All 5 checks green, Track A + Track B (`2dde914`) deployed, and Telegram webhook verified live end-to-end. No work remains open.

## State
- **Repo `main` (`2dde914` + docs):** `verified` (`npm run verify` 145/145 Vitest files / 1,258 tests / `tsc --noEmit` / `eslint .` / `next build` 23/23 pages + `npm run check:service-role-boundary` passed).
- **DietPi `/opt/job-scraper`:** `verified` (`job-scraper.timer` active at `08:30 IST`; 14 `.bak-20261126-*` files cleaned; `OPENROUTER_MAX_TOKENS=600`, `APP_URL`, and `TELEGRAM_CALLBACK_SECRET` set; `npm run doctor` `0 failing, 1 warning`).
- **Live pipeline & webhook:** `verified` (`Full Stack Pack` 8 -> 16; 7 sources active; `npm run score` `56/56` with `53/53` AI ok / `0` failed; `70/70` Nov 25–29 jobs scored; `#229` Check 4 Gulf `0.40` cap verified on Saudi + UAE; `npm run setup:webhook` registered `https://job-scraper-liart.vercel.app/api/telegram/webhook`; live button taps updated `job_state` for `46836c69...` [`Applied`] and `8439772f...` [`Not Interested`]).
- **Investigation report:** `docs/investigations/2026-11-29-pipeline-abnormalities-and-remediation.md` (mirrored to `~/kb/investigations/job-scraper-pipeline-abnormalities-2026-11-29.md` and `~/kb/projects/job-scraper-overview.md`).

## Optional Next Tuning
1. Lower `NOTIFY_THRESHOLD` from `0.75` to `0.70` on `worker:/opt/job-scraper/.env` (9 active scored jobs sit at `0.70`), or run `npm run validate-sources -- --include-disabled` to re-probe the 24 disabled ATS boards.

## Gotchas
- `scripts/rescore.ts` deletes all `job_scores` rows for the active `(role_selection_id, resume_version)` including inactive history (`1,101` rows) and `notify.ts` has no age filter; always scope SQL deletes narrowly when recovering prompt bugs.
- `telegramWebhookCheck` and `doctor.ts` enforce `APP_URL`, `TELEGRAM_CALLBACK_SECRET`, and `getWebhookInfo` when `NOTIFY_MODE=cards` (or `digest`).
- `ssh worker` lands in `fish` shell; wrap multi-statement remote commands in `bash -s`.

## Uncommitted/leftovers
- `C:\Users\sahid\repos\GitHub\job-scraper`: `scripts/outreach/apply_copilot.py` (pre-existing untracked, leave untouched).
- `worker:/opt/job-scraper`: `.env.bak-20261129-trackA` (pre-Track-A `.env` backup, mode `0600`).
