# Keyword gate metrics

{gateSkipPct}% of {n} jobs never reach the LLM; precision {notifyRelevant}/{notifyLabelled} on hand-labelled jobs

<!-- Fill from gate:metrics output: {gateSkipPct} = gateSkipRate x 100, one decimal; {notifyRelevant}/{notifyLabelled} from the JSON. -->

## Results

### Method

- The job-scraper runs a keyword gate before the LLM. Each job gets a keyword score first.
- A job is gate-skipped when it has no AI score, no manual score, and a keyword score below the keyword threshold (default 0.25).
- Notify-passing jobs have a judged score at or above the notify threshold (default 0.75).
- Gate skip rate = gate-skipped jobs / eligible jobs, measured on the full eligible set, active and expired jobs (the gate ran on both).
- The labelling sample takes active jobs only, so every posting can still be opened.
- Precision = relevant labelled jobs / labelled notify-passing jobs.

### Sample

The labelled sample has three strata:

- 20 notify-passing jobs.
- 15 jobs scored by the AI below the notify threshold.
- 15 gate-skipped jobs.

Sample draw uses a fixed seed (255), so a re-run gives the same sample.

### Blind labelling

- The labelling CSV has these columns only: `jobId,title,company,url,relevant`.
- The CSV has no score and no stratum column.
- Rows are shuffled.
- The answer key (stratum per job) is a separate file, opened after labelling.

### Limits

- The precision denominator is the number of labelled notify-passing jobs (`{notifyLabelled}`), not all notify-passing jobs.
- Below-gate result: {belowGateRelevant} of {belowGateLabelled} below-gate jobs were relevant.
- The three strata are sampled on purpose. Do not pool them into one rate across the sample.
- Labels come from one labeller. Precision is a sample estimate, not a population guarantee.
