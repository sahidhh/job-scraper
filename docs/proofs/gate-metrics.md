# Keyword gate metrics

20.2% of 1,365 scored jobs never reach the LLM (276 skipped by the keyword gate); 0 of 15 sampled skipped jobs were relevant in a blind review.

## Results

Measured 2026-12-04 on the live database: 2,115 jobs, 1,365 eligible with a keyword score for the active role selection and resume version 6.

| Measure | Result |
|---|---|
| Gate skip rate | 20.2% (276 of 1,365 eligible jobs never sent to the LLM) |
| Skipped jobs judged relevant | 0 of 15 sampled |
| Alert precision (score >= 0.75) | 6 of 10 sampled alerts judged relevant |
| Jobs below the alert threshold judged relevant | 12 of 15 sampled |

What the numbers say:

- The keyword gate is safe at 0.25. It removes a fifth of the LLM calls, and none of the sampled skipped jobs was relevant.
- The alert threshold is too strict. 12 of 15 AI-scored jobs below 0.75 were relevant, so the pipeline sends too few alerts. Next step: lower `NOTIFY_THRESHOLD` and re-measure on a fresh sample.

### Method

- The job-scraper runs a keyword gate before the LLM. Each job gets a keyword score first.
- A job is gate-skipped when it has no AI score, no manual score, and a keyword score below the keyword threshold (default 0.25).
- Alert-passing jobs have a judged score at or above the notify threshold (default 0.75).
- Gate skip rate = gate-skipped jobs / eligible jobs, on the full eligible set, active and expired jobs (the gate ran on both).
- The labelling sample takes active jobs only.
- Precision = relevant labelled jobs / labelled alert-passing jobs.

### Sample

Three strata, seeded (seed 255), shuffled together:

- Alert-passing jobs: target 20, only 10 active jobs exist, so all 10 were taken.
- AI-scored below the alert threshold: 15.
- Gate-skipped: 15.

### Blind labelling

- Labels come from an independent LLM judge (not the scoring model), with a written rule: the job is in the target role family, its core stack overlaps the resume skills substantially, and the seniority is plausible. Location and visa are ignored (handled by eligibility).
- The judge saw only the role, the resume skills, and each job's title, company, location and description. It saw no score, no stratum and no order.
- The answer key (stratum per job) is a separate file, joined after labelling.

### Limits

- Small samples: precision has a denominator of 10, the below-gate check 15. These are sample estimates, not population guarantees.
- One judge, and it is a model, not a person. A human spot check of the labels is the next step.
- The three strata are sampled on purpose. Do not pool them into one rate.
- Job descriptions were truncated to 1,800 characters for the judge.

## Re-measure at NOTIFY_THRESHOLD 0.70 (2026-12-14)

The box already ran `NOTIFY_THRESHOLD=0.70`. Fresh seed 301, same method, same blind-judge rule, 1,549 eligible jobs.

| Measure | 2026-12-04 (0.75) | 2026-12-14 (0.70) |
|---|---|---|
| Alert precision | 6 of 10 | 16 of 18 |
| Judged relevant, below the alert threshold | 12 of 15 | 8 of 15 |
| Gate-skipped judged relevant | 0 of 15 | 0 of 15 |
| Gate skip rate | 20.2% | 19.6% |

- The two runs use different seeds and different judge runs. Do not read the precision change as an effect size.
- The sample was drawn at 0.70, so it holds only 4 labelled jobs at 0.75 or higher. It cannot show precision for 0.65.
- Below 0.70, 8 of 15 sampled jobs were relevant. A cut to 0.65 may add some of them. Measure with a sample drawn at 0.65 before the change.
- Still open: a human spot check of 10 labels.

Reproduce: `npm run gate:sample -- --live` and `npm run gate:metrics -- --live --labels <csv>` (or `--rows-json <file>` for an export).
