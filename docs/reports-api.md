# SafeMove assessment PDF

Use `GET /api/report/{id}` with the `assessment.session_id` returned by `POST /api/assessment/complete` or a completed session from `GET /api/progress`. Send a permanent account’s Supabase access token in the `Authorization: Bearer <token>` header. A successful request downloads `safemove-report-{id}.pdf` as `application/pdf` with private, no-store caching.

The report is generated on demand in memory. Its movement comparisons and charts end at the selected assessment. Profile and injury information, recent symptom logs, and safety alerts reflect the records available at generation. The report identifies missing measurements and excludes invalid changes from the comparison. The PDF is not a medical diagnosis or medical clearance.

| Status | Meaning |
| --- | --- |
| 401 | A verified Supabase access token is required. The shared local demo identity cannot download reports. |
| 403 | A permanent SafeMove account is required. |
| 404 | The report is unavailable for this account. |
| 422 | The assessment ID is invalid. |
| 500 | PDF rendering failed. |
| 503 | SafeMove data is temporarily unavailable. |

## Synthetic sample

From `backend/`, use the project’s Python environment to run:

```sh
python -m scripts.generate_sample_report
python -m pytest -q tests/test_reports.py
```

The command writes `output/pdf/safemove-sample-report.pdf` relative to the repository root. Git ignores this output directory. The sample generator uses synthetic data only.
