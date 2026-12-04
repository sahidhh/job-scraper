# API Reference

## 1. Server Actions

All server actions are defined with `"use server"` and return `ActionResult<T>`:

```typescript
type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string }
```

Actions **never throw** to the client. On success they call `revalidatePath()` to refresh RSC cache.

---

### Jobs & Status

#### `setJobStatusAction(jobId, statusId)`
**File:** `src/features/jobs/actions.ts`  
**Description:** Assigns a workflow status to a single job. Upserts `job_state` row.

| Param | Type | Description |
|---|---|---|
| jobId | string (UUID) | Target job ID |
| statusId | string (UUID) | Target status ID |

**Returns:** `ActionResult<undefined>`

---

#### `setJobStatusBulkAction(jobIds, statusId)`
**File:** `src/features/jobs/actions.ts`  
**Description:** Assigns the same workflow status to multiple jobs in one operation.

| Param | Type | Description |
|---|---|---|
| jobIds | string[] | Array of job UUIDs |
| statusId | string (UUID) | Target status ID |

**Returns:** `ActionResult<undefined>`

---

#### `createStatusAction(label, color)`
**File:** `src/features/jobs/actions.ts`  
**Description:** Creates a new workflow status.

| Param | Type | Description |
|---|---|---|
| label | string | Display label |
| color | string | CSS color string (e.g. `#22c55e`) |

**Returns:** `ActionResult<JobStatus>`

---

#### `updateStatusAction(id, label, color)`
**File:** `src/features/jobs/actions.ts`  
**Description:** Updates an existing workflow status label and/or color.

| Param | Type | Description |
|---|---|---|
| id | string (UUID) | Status to update |
| label | string | New label |
| color | string | New color |

**Returns:** `ActionResult<JobStatus>`

---

#### `deleteStatusAction(id)`
**File:** `src/features/jobs/actions.ts`  
**Description:** Deletes a workflow status. Fails if any job_state rows reference it.

| Param | Type | Description |
|---|---|---|
| id | string (UUID) | Status to delete |

**Returns:** `ActionResult<undefined>`

---

### Resume

#### `uploadResumeAction(formData)`
**File:** `src/features/resume/actions.ts`  
**Description:** Uploads a PDF or DOCX resume, extracts text (pdfjs-dist / mammoth) and skills, and sets it as the active resume via `set_active_resume` RPC. The file's sha256 hash is checked against `resumes.content_hash` first (`ResumeRepository.findByContentHash`) — on a match, parsing is skipped entirely and the cached `parsed_text` is reused (decisions.md AD-30). Storage path is `<sha256>.<pdf|docx>`, so re-uploading identical bytes overwrites the same object. Empty/near-empty extracted text (e.g. a scanned PDF) is rejected with an error and no resume row is created.

| Param | Type | Description |
|---|---|---|
| formData | FormData | Must contain `file` key with a PDF or DOCX blob |

**Returns:** `ActionResult<Resume>`

---

#### `updateResumeSkillsAction(resumeId, skills)`
**File:** `src/features/resume/actions.ts`  
**Description:** Overrides the skills list on the specified resume.

| Param | Type | Description |
|---|---|---|
| resumeId | string (UUID) | Resume to update |
| skills | string[] | Full replacement skill list |

**Returns:** `ActionResult<Resume>`

---

#### `restoreResumeVersionAction(resumeId)`
**File:** `src/features/resume/actions.ts`  
**Description:** Restores an old, inactive resume version as the new active version (audit finding #1 — old versions were preserved in Postgres via `set_active_resume`'s deactivate-not-delete semantics but had no reachable undo path). Never mutates the old row in place — re-runs `set_active_resume` seeded with the target version's exact `filePath`/`parsedText`/`skills`/`contentHash`, producing a brand new version with identical content. Fails if the version doesn't exist or is already active.

| Param | Type | Description |
|---|---|---|
| resumeId | string (UUID) | The inactive version's row id, from `ResumeRepository.listVersions()` |

**Returns:** `ActionResult<Resume>` (the new version)

---

#### `suggestResumeImprovementsAction(targetRole)`
**File:** `src/features/resume/actions.ts`  
**Description:** Generates AI coaching suggestions for the active resume (decisions.md AD-32/AD-33/AD-42) via `LlmResumeSuggestionProvider` (OpenRouter default, Gemini/Anthropic direct optional per `LLM_PROVIDER`). Long resumes are chunked (not truncated — jobhunt bug #2) so every part gets analyzed; suggestions from all chunks are merged and persisted as one new `resume_suggestions` row scoped to the active resume's exact version. Never mutates the resume itself. Called from `/resume`'s "AI suggestions" card (`ResumeSuggestionsCard`, decisions.md AD-38).

| Param | Type | Description |
|---|---|---|
| targetRole | string | Optional context for the AI coach; pass `""` for none |

**Returns:** `ActionResult<ResumeSuggestionSet>`

---

#### `applyResumeSuggestionsAction(suggestionSetId, chosenIds)`
**File:** `src/features/resume/actions.ts`  
**Description:** Rewrites the active resume applying only the chosen suggestions (chunked the same way as suggest, `AD-33`), then creates a brand NEW resume version via the existing `set_active_resume` versioning path (`ResumeRepository.create`) — **never overwrites** the current version. The new version's `content_hash` is `null` (no backing uploaded file). Fails without creating anything if the suggestion set doesn't exist, was generated against a different resume version, no ids are chosen, or the AI call fails partway through.

| Param | Type | Description |
|---|---|---|
| suggestionSetId | string (UUID) | A `resume_suggestions` row id from a prior `suggestResumeImprovementsAction` call |
| chosenIds | string[] | Subset of that set's suggestion `id`s to apply |

**Returns:** `ActionResult<Resume>` (the new version)

---

### Applications

#### `draftApplicationAction(jobId, kind?)`
**File:** `src/features/applications/actions.ts`  
**Description:** Drafts (or redrafts) an email/cover-letter application for one job against the active resume, via `LlmApplicationDraftProvider` (the same provider-agnostic `llmClient`/`LLM_PROVIDER` as resume suggestions, decisions.md AD-32/AD-34). Job description and resume text are truncated to the same caps jobhunt's `apply.py` used (4000/8000 chars — AD-23 prompt-cost precedent, not a bug). Persists as an upsert on the `(job_id, kind)` unique constraint, resetting status to `draft`. Redrafting an already-`sent` application is rejected — a sent application is a permanent record. The `/dashboard` review dialog exposes an Email / Cover letter toggle that passes `kind` through (decisions.md AD-38) — previously the dialog only ever called this with `kind: "email"`.

| Param | Type | Description |
|---|---|---|
| jobId | string (UUID) | Job to draft an application for |
| kind | `"email" \| "coverletter"` | Optional, defaults to `"email"` |

**Returns:** `ActionResult<Application>`

---

#### `getApplicationForJobAction(jobId, kind?)`
**File:** `src/features/applications/actions.ts`  
**Description:** Fetches the existing `(job_id, kind)` application row, if any, without generating a new draft. Used by the review UI to show a prior draft/sent/dismissed application on open.

| Param | Type | Description |
|---|---|---|
| jobId | string (UUID) | Job to look up |
| kind | `"email" \| "coverletter"` | Optional, defaults to `"email"` |

**Returns:** `ActionResult<Application | null>`

---

#### `updateApplicationContentAction(id, subject, body)`
**File:** `src/features/applications/actions.ts`  
**Description:** User edits to a draft's subject/body during review. Only a `draft`-status application can be edited.

| Param | Type | Description |
|---|---|---|
| id | string (UUID) | Application row id |
| subject | string | Replacement subject line |
| body | string | Replacement body text (cannot be empty) |

**Returns:** `ActionResult<Application>`

---

#### `markApplicationSentAction(id)`
**File:** `src/features/applications/actions.ts`  
**Description:** Records that the user opened the `mailto:` link (`buildMailtoLink.ts`) and sent the message themselves — this app never sends email on its own behalf (scope.md's "Auto-apply / auto-send" exclusion). Transitions `draft` → `sent` and stamps `sent_at`; `sent` is terminal.

| Param | Type | Description |
|---|---|---|
| id | string (UUID) | Application row id |

**Returns:** `ActionResult<Application>`

---

#### `markApplicationDismissedAction(id)`
**File:** `src/features/applications/actions.ts`  
**Description:** User decided not to send this draft. Transitions `draft` → `dismissed`; a dismissed application can later be redrafted via `draftApplicationAction`.

| Param | Type | Description |
|---|---|---|
| id | string (UUID) | Application row id |

**Returns:** `ActionResult<Application>`

---

### Roles

#### `expandRoleAction(primaryRole)`
**File:** `src/features/roles/actions.ts`  
**Description:** Looks up or generates expanded roles for the given primary role. Cache-first: checks `role_expansion_map`; on miss, calls OpenRouter and caches the result.

| Param | Type | Description |
|---|---|---|
| primaryRole | string | User's primary target role |

**Returns:** `ActionResult<{ primaryRole: string; expandedRoles: string[] }>`

---

#### `confirmRoleSelectionAction(primaryRole, expandedRoles)`
**File:** `src/features/roles/actions.ts`  
**Description:** Atomically creates a new role_selection and deactivates the previous one via `set_active_role_selection` RPC.

| Param | Type | Description |
|---|---|---|
| primaryRole | string | Primary role label |
| expandedRoles | string[] | Related roles to include in matching |

**Returns:** `ActionResult<RoleSelection>`

---

#### `getRolePacksAction()`
**File:** `src/features/roles/actions.ts`  
**Description:** Returns all seeded role packs with their ordered role lists.

**Returns:** `ActionResult<RolePack[]>`

---

#### `activateRolePackAction(packId)`
**File:** `src/features/roles/actions.ts`  
**Description:** Loads the pack's roles from `role_pack_roles` and calls `set_active_role_selection` with the pack name as `primary_role`. Revalidates `/dashboard` and `/roles`.

| Param | Type | Description |
|---|---|---|
| packId | string (UUID) | ID of the role pack to activate |

**Returns:** `ActionResult<RoleSelection>`

---

### Companies

#### `setCompanyAction(name, source, boardToken)`
**File:** `src/features/companies/actions.ts`  
**Description:** Creates or updates a company board-token configuration.

| Param | Type | Description |
|---|---|---|
| name | string | Company display name |
| source | `"greenhouse" \| "lever" \| "ashby"` | ATS type |
| boardToken | string | ATS board token |

**Returns:** `ActionResult<Company>`

---

#### `deleteCompanyAction(id)`
**File:** `src/features/companies/actions.ts`  
**Description:** Soft-deletes a company (sets `active = false`). Company's jobs remain in the database.

| Param | Type | Description |
|---|---|---|
| id | string (UUID) | Company to deactivate |

**Returns:** `ActionResult<undefined>`

---

### Settings

#### `setDesiredExperienceAction(years)`
**File:** `src/features/settings/actions.ts`  
**Description:** Stores the user's desired experience range in `app_settings`.

| Param | Type | Description |
|---|---|---|
| years | `{ min: number; max: number }` | Target experience range |

**Returns:** `ActionResult<undefined>`

#### `setSkipUnsponsoredForeignJobsAction(enabled)`
**File:** `src/features/settings/actions.ts`  
**Description:** Stores the `skip_unsponsored_foreign_jobs` flag in `app_settings` (AD-51). When on, the next scrape run discards UAE/Singapore onsite/hybrid postings that *explicitly* refuse visa sponsorship instead of storing them. Ingest-time only — nothing already in the database changes.

| Param | Type | Description |
|---|---|---|
| enabled | `boolean` | `true` to drop those postings on future scrapes |

**Returns:** `ActionResult<undefined>`

#### `setShowStatusDropdownAction(enabled)`
**File:** `src/features/settings/actions.ts`  
**Description:** Stores the `show_status_dropdown` flag in `app_settings`. Defaults to `true` (on) when unset. When off, the dashboard's per-job status control (`JobStatusSelect`/`JobStatusSheet`) renders as a read-only `StatusBadge` instead — the quick-action buttons (Not Interested/Viewed/Applied/Archive) remain the only way to change status.

| Param | Type | Description |
|---|---|---|
| enabled | `boolean` | `true` shows the interactive dropdown/sheet |

**Returns:** `ActionResult<undefined>`

---

### Notification Preferences

#### `getNotificationPreferencesAction()`
**File:** `src/features/notifications/actions.ts`  
**Description:** Returns the current notification filter preferences, or `null` if none are set (notify-all behaviour).

**Returns:** `ActionResult<NotificationPreferences | null>`

---

#### `setNotificationPreferencesAction(prefs)`
**File:** `src/features/notifications/actions.ts`  
**Description:** Validates (`validateNotificationPreferences`) and persists notification filter preferences. Pass `null` to clear preferences and revert to notify-all. Include filters are ANDed with each other (any single match within a filter is sufficient — OR logic within the filter); the exclude filters (v1.2) further narrow the result after the include filters pass. Editable from `/settings/notifications` (previously only settable programmatically).

| Param | Type | Description |
|---|---|---|
| prefs | `NotificationPreferences \| null` | Preferences to save, or null to clear |

`NotificationPreferences`:

| Field | Type | Description |
|---|---|---|
| `roles` | `string[]` (optional) | Title must contain at least one (case-insensitive substring) |
| `skills` | `string[]` (optional) | Description must match at least one skill (canonical or alias from dictionary) |
| `locations` | `LocationTag[]` (optional) | `locationTags` must include at least one |
| `minExperience` | `number` (optional) | `min_years` must be ≥ this; null `min_years` always passes |
| `maxExperience` | `number` (optional) | `min_years` must be ≤ this; null `min_years` always passes |
| `sources` | `JobSource[]` (optional) | Source must be one of these |
| `blockedCompanies` | `string[]` (optional, v1.2) | Company name must NOT contain any of these (case-insensitive substring) -- also enforced on the dashboard job list, not just Telegram (shared via the same setting, see `JobFilters.excludeCompanies`) |
| `excludeEmploymentTypes` | `EmploymentType[]` (optional, v1.2) | `employmentType` must NOT be one of these; null (unrecognized) always passes -- also enforced on the dashboard job list (`JobFilters.excludeEmploymentTypes`) |
| `excludeKeywords` | `string[]` (optional) | Title must NOT contain any of these (case-insensitive substring) -- also enforced on the dashboard job list (`JobFilters.excludeKeywords`) |

**Validation:** `validateNotificationPreferences` (throws `DomainValidationError`, surfaced as `ActionResult.error`) rejects unknown `locations`/`sources`/`excludeEmploymentTypes` values and an inverted min/max experience range.

**Returns:** `ActionResult<undefined>`

---

### Ranking Preferences

#### `getRankingPreferencesAction()`
**File:** `src/features/scoring/actions.ts`
**Description:** Returns the current composite-ranking-score preferences, or `null` if none are set (aiScore-only ranking).

**Returns:** `ActionResult<RankingPreferences | null>`

---

#### `setRankingPreferencesAction(prefs)`
**File:** `src/features/scoring/actions.ts`
**Description:** Persists ranking preferences. Pass `null` to clear and revert to aiScore-only ranking. Bonuses are additive on top of `aiScore` and computed once per job at scoring time (`computeOverallScore.ts`), not recomputed at dashboard read time.

| Param | Type | Description |
|---|---|---|
| prefs | `RankingPreferences \| null` | Preferences to save, or null to clear |

`RankingPreferences`:

| Field | Type | Description |
|---|---|---|
| `preferredCompanies` | `string[]` (optional) | Company name (case-insensitive substring against `canonicalCompanyName`) earns `companyBonus` |
| `preferRemote` | `boolean` (optional) | When true, jobs tagged `remote` earn `remoteBonus` |
| `companyBonus` | `number` (optional) | Default `0.05` |
| `remoteBonus` | `number` (optional) | Default `0.03` |
| `salaryBonus` | `number` (optional) | Applied when the job has a parsed salary (min or max). Default `0.02` |

**Returns:** `ActionResult<undefined>`

---

## 2. Next.js App Routes

| Route | Method | Auth | Description |
|---|---|---|---|
| `/login` | GET | Public | Login page |
| `/auth/callback` | GET | Public | Supabase OAuth callback |
| `/dashboard` | GET | Required | Job table page |
| `/roles` | GET | Required | Role selection page |
| `/resume` | GET | Required | Resume management page |
| `/settings` | GET | Required | Sources tab — company config, desired experience, thresholds, ranking |
| `/settings/workflow` | GET | Required | Workflow tab — job status management |
| `/settings/notifications` | GET | Required | Notifications tab — notification filter preferences |
| `/settings/activity` | GET | Required | Activity tab — recent scrape runs + notification log |
| `/analytics` | GET | Required | Overview tab — pipeline, scoring queue, token stats |
| `/analytics/scraping` | GET | Required | Scraping & Scoring tab |
| `/analytics/breakdown` | GET | Required | Job Breakdown tab |
| `/analytics/sources` | GET | Required | Sources tab — source health |
| `/insights` | GET | Required | Skill gap + demand insights |

All routes except `/login` and `/auth/callback` are protected by `middleware.ts` which redirects unauthenticated requests to `/login`.

---

## 3. External APIs

### 3.1 OpenRouter Chat Completions

**Endpoint:** `POST https://openrouter.ai/api/v1/chat/completions`  
**Auth:** `Authorization: Bearer <OPENROUTER_API_KEY>`  
**Timeout:** 15 seconds  
**Retry:** 1 retry on 5xx / 429 / timeout, 2s delay

**Request (AI Scoring):**
```json
{
  "model": "<OPENROUTER_MODEL>",
  "messages": [
    { "role": "system", "content": "You are a job relevance scorer..." },
    { "role": "user", "content": "<job + resume context>" }
  ],
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "job_score",
      "strict": true,
      "schema": {
        "type": "object",
        "properties": {
          "score": { "type": "number" },
          "reasoning": { "type": "string" },
          "sponsorshipConfirmed": { "type": "boolean" }
        },
        "required": ["score", "reasoning", "sponsorshipConfirmed"]
      }
    }
  }
}
```

**Response:** JSON `{ score: number [0-1], reasoning: string, sponsorshipConfirmed: boolean }`. `sponsorshipConfirmed` (AD-53) is the model's classification of whether the posting *explicitly* offers visa sponsorship/relocation; `scoreJob` uses it to apply the deterministic eligibility cap (`capAiScoreForEligibility`, ceiling 0.40) for onsite foreign roles. Defaults to `false` when the model omits or mistypes it (the conservative direction).

**Request (Role Expansion):**
```json
{
  "model": "<OPENROUTER_MODEL>",
  "messages": [
    { "role": "system", "content": "You expand job roles..." },
    { "role": "user", "content": "Expand: <primaryRole>" }
  ],
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "role_expansion",
      "strict": true,
      "schema": {
        "type": "object",
        "properties": {
          "relatedRoles": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["relatedRoles"]
      }
    }
  }
}
```

**Response:** JSON `{ relatedRoles: string[] }`

---

### 3.1b OpenRouter (default) / Gemini / Anthropic (resume suggestions, application drafts, careers extraction)

**File:** `src/shared/infrastructure/llmClient.ts` — a distinct abstraction from `openrouterClient.ts`'s schema-constrained `callOpenRouterJson` (§3.1, used only by job scoring/role expansion), but its **default** provider (`openrouter`) now routes through that same `openrouterClient.ts` module (`callOpenRouterCompletion`, a plain non-schema chat completion) and the same `OPENROUTER_API_KEY` (decisions.md AD-42, supersedes AD-32's "Gemini default" for the default case only — the two-abstraction split itself, and the `gemini`/`anthropic` direct-REST options, are unchanged).
**Timeout:** 30 seconds. **Retry:** 1 retry on 5xx / 429 / timeout, 2s delay (same `fetchWithRetry` as OpenRouter).
**Provider switch:** `LLM_PROVIDER` env var (`openrouter` default, `gemini` or `anthropic` optional); `LLM_MODEL` overrides the per-provider default model (`openrouter`'s default model is `google/gemini-2.5-flash`).

**OpenRouter (default)** — same endpoint/request shape as §3.1's `callOpenRouterJson`, but without `response_format: json_schema` (uses `json_object` mode when the caller requests JSON, or no `response_format` at all) — see §3.1 for the request shape.

**Gemini** (`LLM_PROVIDER=gemini`) — `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`, header `x-goog-api-key: <GEMINI_API_KEY>`:
```json
{
  "systemInstruction": { "parts": [{ "text": "<system prompt>" }] },
  "contents": [{ "role": "user", "parts": [{ "text": "<user prompt>" }] }],
  "generationConfig": {
    "maxOutputTokens": 2000,
    "responseMimeType": "application/json",
    "thinkingConfig": { "thinkingBudget": 0 }
  }
}
```
`responseMimeType`/`thinkingConfig` are only sent when the caller requests JSON mode (`suggest()`, not `rewrite()`). Thinking is disabled for JSON calls because `gemini-2.5-*` are thinking models whose thinking tokens eat into `maxOutputTokens`, same reasoning as jobhunt/llm.py's `_gemini`.

**Anthropic** (`LLM_PROVIDER=anthropic`) — `POST https://api.anthropic.com/v1/messages`, headers `x-api-key: <ANTHROPIC_API_KEY>`, `anthropic-version: 2023-06-01`:
```json
{
  "model": "<model>",
  "max_tokens": 2000,
  "system": "<system prompt>",
  "messages": [{ "role": "user", "content": "<user prompt>" }]
}
```
Anthropic has no native JSON-schema response mode; both providers' text output is parsed via `src/shared/infrastructure/lenientJson.ts` (strips markdown code fences, falls back to extracting the first balanced array/object).

---

### 3.2 Telegram Bot API

**Endpoint:** `POST https://api.telegram.org/bot<token>/sendMessage`  
**Rate limit:** ~30 msg/s globally; 20 msg/min per chat; `retry_after` respected (capped 30s)

**Request — plain message:**
```json
{
  "chat_id": "<TELEGRAM_CHAT_ID>",
  "text": "<HTML-formatted message>",
  "parse_mode": "HTML"
}
```

**Request — message with inline keyboard (`sendMessageWithButtons`):**
```json
{
  "chat_id": "<TELEGRAM_CHAT_ID>",
  "text": "<HTML-formatted message>",
  "parse_mode": "HTML",
  "disable_web_page_preview": true,
  "reply_markup": {
    "inline_keyboard": [
      [{ "text": "Apply #1", "url": "https://..." }, { "text": "Apply #2", "url": "https://..." }],
      [{ "text": "\u2713 Worth Reviewing (4)", "callback_data": "wr:0" }],
      [{ "text": "\ud83d\udcca Dashboard", "url": "https://app.example.com/dashboard?minScore=0.80" }]
    ]
  }
}
```

**Message format — individual mode (`NOTIFY_MODE=individual`, default):**
```
🎯 New match (92%)
Senior Backend Engineer @ Stripe
📍 Singapore
Strong match — candidate's Node.js, PostgreSQL, and distributed systems experience aligns well with the role requirements.
https://boards.greenhouse.io/stripe/jobs/...
```

**Message format — digest MVP mode (`NOTIFY_MODE=digest`):**
```
📌 Job Matches

⭐ Strong Match: 2   ✓ Worth Reviewing: 3

Showing Top 2 Strong Match(es):

1. Senior Backend Engineer @ Stripe
   📍 Singapore | 3+ yrs

2. Staff Engineer @ Shopify
   📍 Remote
```

Inline keyboard buttons are attached to this single message. No text splitting — the digest
always fits in one Telegram message (top-5 display limit).

**Message format — legacy digest mode (`NOTIFY_MODE=digest_legacy`):**
```
📋 Jobs Digest

High Match (≥85%)

🎯 92% — Senior Backend Engineer @ Stripe
📍 Singapore · https://boards.greenhouse.io/stripe/jobs/...

Medium Match

🎯 78% — Full Stack Developer @ Shopify
📍 Remote · https://example.com/shopify/jobs/789

Summary

2 jobs processed
1 high-value job
```

Legacy digest messages longer than 4 096 characters are split into multiple sequential sends.

---

### 3.3 Telegram Webhook Route

**Endpoint:** `POST /api/telegram/webhook`  
**Auth:** `X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_CALLBACK_SECRET>` header (set via `setWebhook`)  
**Registration:** Run `npm run setup:webhook` once after deploying to register this URL with Telegram.

Handles `callback_query` updates sent by Telegram when users tap inline keyboard buttons.

**Supported `callback_data` values:**

| Value | Action |
|---|---|
| `wr:N` | Show page N (0-indexed) of the worth-reviewing job list (5 jobs per page) |

**Flow for `wr:0` (first tap):**
1. Validate secret token header (401 if mismatch)
2. `answerCallbackQuery` immediately (clears Telegram loading spinner before any DB work)
3. Fetch latest `digest_sessions` row → get `worth_reviewing_job_ids` + `resume_version`
4. Query jobs + scores from Supabase scoped to `(role_selection_id, resume_version)` — ensures scores match the digest that triggered the tap
5. `sendMessage` with page 0 + Prev/Next + Dashboard buttons → save `message_id` to `digest_sessions.pagination_message_id`

**Flow for `wr:N` (subsequent taps):**  
Same as above steps 1–5, then `editMessageText` on the stored `pagination_message_id` (in-place pagination, no new messages).

**Success (200):** `OK`  
**Error (401):** Invalid or missing secret token

**Pagination message format:**
```
📋 Worth Reviewing — Page 1/4 (17 total)

1. Senior Backend Engineer — Stripe
   Score: 76% | Apply

2. Full Stack Developer — Shopify
   Score: 72% | Apply
...
```
Buttons: `[← Prev]` `[Next →]` (conditional) · `[📊 Dashboard]`

---

### 3.4 ATS Board APIs

#### Greenhouse
**Endpoint:** `GET https://boards-api.greenhouse.io/v1/boards/<board_token>/jobs`  
**Auth:** None (public)  
**Returns:** `{ jobs: GreenhouseJob[] }`

#### Lever
**Endpoint:** `GET https://api.lever.co/v0/postings/<board_token>`  
**Auth:** None (public)  
**Returns:** `LeverPosting[]`

#### Ashby
**Endpoint:** `POST https://api.ashbyhq.com/posting-api/job-board/<board_token>`  
**Auth:** None (public)  
**Returns:** `{ jobPostings: AshbyPosting[] }`

#### Wellfound (Feed)
**Endpoint:** `GET <WELLFOUND_FEED_URL>`  
**Auth:** None (custom feed URL contains auth token)  
**Returns:** JSON feed of job listings

#### RemoteOK
**Endpoint:** `GET https://remoteok.com/api`  
**Auth:** None (public)  
**Returns:** `RemoteOkJob[]` (RSS-style JSON)

#### Remotive
**Endpoint:** `GET https://remotive.com/api/remote-jobs`  
**Auth:** None (public)  
**Returns:** `{ jobs: RemotiveJob[] }` — the envelope also carries two leading string notices (`0-legal-notice`, `00-warning`), which the adapter ignores.  
**Notes:** Remote-global board. The adapter pulls the full feed once per run (Remotive asks callers to fetch ≤ a few times/day and to keep the posting `url` + "Remotive" attribution, both honoured) and filters client-side by role. `candidate_required_location` is normalized to a `"Remote - <X>"` `locationRaw` so single-country-locked postings are geo-excluded downstream (`classifyEligibility`).

#### Himalayas
**Endpoint:** `GET https://himalayas.app/jobs/api?limit=1000&offset=0`  
**Auth:** None (public)  
**Returns:** `{ jobs: HimalayasJob[] }` — each job's stable id/URL is `guid`; `pubDate` is a Unix timestamp in **seconds**.  
**Notes:** Remote-global board. The API ignores `search`, so the adapter pulls one recent page and filters client-side by role. `locationRestrictions[]` is joined and normalized to `"Remote - <X>"`, same downstream geo-lock handling as Remotive.

#### MyCareersFuture
**Endpoint:** `GET https://api.mycareersfuture.gov.sg/v2/jobs`  
**Auth:** None (public)  
**Query params:** `search`, `limit`, `page`

---

## 4. Supabase RPC Functions

### `set_active_resume`
```sql
SELECT * FROM set_active_resume(
  p_file_path    TEXT,
  p_parsed_text  TEXT,
  p_skills       TEXT[],
  p_content_hash TEXT  -- nullable (AD-33)
) RETURNS SETOF resumes
```
`RETURNS SETOF resumes`, not a bare `resumes` composite — PostgREST serializes a `SETOF` result as a JSON array, matching `database.types.ts`'s generated `Returns: ...[]` and `SupabaseResumeRepository.create`'s `data?.[0]`. Two later migrations (`20260618000002`, `20260710000001`) redeclared this as a bare `resumes` return while adding versioning/content-hash columns, which silently broke restore (`"set_active_resume returned no row"` even though the insert succeeded) — fixed by `20260715000002_fix_set_active_resume_setof_regression.sql` (AD-39). This doc previously documented the broken bare-`resumes` shape as if it were correct; keep this note in sync with the migration's actual `returns` clause going forward.
Atomically deactivates all resumes and inserts a new active one. `p_content_hash` is the sha256 of the uploaded file's bytes (parse-once cache key, decisions.md AD-30) — `NULL` when the new version has no backing uploaded file, e.g. a resume-suggestions apply (`AD-33`), so it's never accidentally picked up by the parse-once cache lookup.

### `set_active_role_selection`
```sql
SELECT * FROM set_active_role_selection(
  p_primary_role    TEXT,
  p_expanded_roles  TEXT[]
) RETURNS role_selections
```
Atomically deactivates all role_selections and inserts a new active one.

---

## 5. Repository Methods (Internal)

### `JobRepository.countJobStats`

**File:** `src/features/jobs/domain/JobRepository.ts` / `SupabaseJobRepository.ts`

```typescript
countJobStats(
  roleSelectionId: string,
  filters: JobFilters,
  resumeVersion: number
): Promise<JobStats>
```

Returns dataset-level scoring statistics for the dashboard stat line. Runs two COUNT queries against `job_scores` directly (not against the paged `findForDashboard` result), so counts are accurate regardless of `DEFAULT_JOBS_LIMIT`.

| Field | Description |
|---|---|
| `scoredCount` | Jobs with `ai_score IS NOT NULL` for the given role + version |
| `awaitingReviewCount` | Jobs with `keyword_score IS NOT NULL AND ai_score IS NULL` |
| `notEligibleCount` | Active jobs with no qualifying score row (`total - scored - awaiting`) |
| `pendingCount` | `awaitingReviewCount + notEligibleCount` |
| `total` | Total active jobs in the `jobs` table |

Called by `/dashboard` after `findForDashboard`; falls back to page-derived counts on query failure.

### `JobRepository.listGateRows`

**File:** `src/features/jobs/domain/JobRepository.ts` / `SupabaseJobRepository.ts`

```typescript
listGateRows(
  roleSelectionId: string,
  resumeVersion: number
): Promise<GateSampleRow[]>
```

Read-only. Returns every job, active and expired, joined with `job_scores` for the given role + version, paged with `.range()` past the PostgREST 1,000-row cap (no row limit). Same score rule as `findForDashboard`: jobs scored only against another resume version come back with null scores. Row = `GateRow` (`id`, `keywordScore`, `aiScore`, `manualScore`, `ineligibleReason`, `retryCount`) plus `title`, `companyName`, `url`, `isActive` (`domain/types.ts`). Expired jobs count in the gate metrics; the labelling sample skips them.

Used only by the offline gate-metrics scripts (keyword-gate skip rate and labelling sample); no page or action calls it.

---

## 6. Shared HTTP Utility

**File:** `src/shared/infrastructure/http.ts`

```typescript
fetchWithRetry(
  url: string,
  init?: RequestInit,
  options?: {
    retries?: number      // default: 1
    retryDelayMs?: number // default: 2000 ms
  }
): Promise<Response>

delay(ms: number): Promise<void>
```

`fetchWithRetry` retries on: network errors, HTTP 5xx, HTTP 429. Used by all scrapers and external API clients.

`delay` is the canonical sleep helper — re-exported by `rateLimit.ts` (scrapers) and used directly by `TelegramBotSender`.

---

## 7. Dashboard Job List Contract

The dashboard is the only screen whose read path is driven entirely by URL parameters rather than by a
server action, so it has a contract of its own. Sections 1–6 cover mutations; this covers the read.

### 7.1 URL parameters (`/dashboard`)

Parsed by `parseFilters()` in `src/app/(protected)/dashboard/page.tsx`. Every parameter is optional;
an absent parameter means "no constraint", **except** the two inverted flags noted below.

| Param | Type | Maps to `JobFilters` | Control |
|---|---|---|---|
| `q` | string (trimmed) | `search` — title OR company, case-insensitive substring | Search input |
| `location` | `LocationTag` | `locationTags` | Location select |
| `source` | `JobSource` | `sources` | Source select |
| `status` | uuid | `statusIds` | Status select |
| `minScore` | int 0–100 | `minAiScore` (÷100 → 0–1 float) | Min AI score input |
| `maxYears` | int 0–50 | `maxYears`; falls back to the Settings desired-experience value when absent | Max experience input |
| `remote` | `"1"` | `remoteOnly` | "Remote only" checkbox |
| `ineligible` | `"1"` | `includeIneligible` | **Inverted** — "Hide jobs I can't apply to", default ON (AD-51) |
| `lowmatch` | `"1"` | `includeLowMatch` | **Inverted** — "Hide low keyword matches", default ON (AD-52) |
| `weak` | `"1"` | `includeWeakMatch` | **Inverted** — "Worth applying" / "Hide weak AI matches", default ON (AD-69) |
| `archived` | `"1"` | `includeArchived` | "Show archived jobs", default OFF |
| `limit` | int | page size | Not a control — "Load more" rewrites it |

The three inverted flags are the only ones whose *absence* narrows the result set. All are named for
what the checkbox says (`Hide …`), not for what the field means (`include…`), which is why the mapping
is written out here.

`lowmatch` and `weak` are easy to confuse and are not the same cut: `lowmatch` hides jobs the AI was
**never asked about** (below the keyword gate), `weak` hides jobs it **was** asked about and declined
to rate (AD-69).

**Always applied, never user-facing:** `excludeCompanies`, `excludeEmploymentTypes`, and
`excludeKeywords` are read from Notification Preferences (§ Notification Preferences) and injected into
every dashboard query. A company muted for Telegram is muted on the dashboard too — one mute, enforced
everywhere.

### 7.2 Sorting

**Fixed, not user-selectable.** `overall_score` descending, nulls last, `posted_at` descending as the
tiebreaker. There is no column-header sort.

The ranking is applied **in memory**, not in SQL: PostgREST cannot order parent `jobs` rows by the
embedded one-to-many `job_scores.overall_score`, and attempting it is a silent no-op that leaves the
list ordered by recency instead. `findForDashboard` therefore fetches the filtered set ordered by
`posted_at`, bounded by `DASHBOARD_FETCH_CAP = 1000`, and sorts with the comparator above
(decisions.md AD-49, limitations.md §3.12). Anything past that cap is not ranked — the ceiling, and
the RPC that would remove it, are tracked as a limitation.

### 7.3 Pagination

**Grow-the-page, not discrete pages.** `DEFAULT_JOBS_LIMIT = 50`; the "Load more" control is a link
that rewrites `?limit` to `limit + 50`, re-runs the server query, and re-renders a longer list. It is
not infinite scroll (no observer, no auto-fetch) and it is not a numbered pager (there is no page 2 —
page 1 simply gets longer). Server-side `limit` is clamped to a maximum of 500. `hasMore` from the
repository decides whether the control renders at all.

Consequences worth knowing before changing this: the URL always fully describes the visible list, so
back/forward and link-sharing work without extra machinery; and raising `limit` re-fetches from the
top rather than fetching a delta, which is acceptable at single-user scale and is the reason the
simpler shape was chosen.

### 7.4 Stats row

`countJobStats` (§5) returns five buckets computed over the filtered set **before** the low-match,
weak-match and eligibility cuts, so the row can honestly report "N low match (hidden)" and "N weak
(hidden)". This means `stats.total` can legitimately exceed the number of rows rendered; the gap is
exactly `lowMatchCount + weakMatchCount` (decisions.md AD-52, AD-69). `weakMatchCount` is a **sixth**
field but not a sixth bucket — it is a subset of `scoredCount`, so it is excluded from the partition
sum on purpose. The chips render only when non-zero, except the AI-scored chip,
which is always shown and is the one carrying accent tint as the row's key metric.
