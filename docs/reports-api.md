# SafeMove DOC-CONNECT PDF downloads

## Direct delivery on the P2 branch

Use `GET /api/report/{report_id}/pdf` with the server-issued `report_id` in the `POST /api/assessment/complete` response or `assessments[].assessment.report_id` from `GET /api/progress`. The ID lives with the owned assessment and is stable across completion retries. The database migration assigns report IDs to existing assessments as well. Clients can send the old `assessment.session_id` to the deprecated `GET /api/report/{id}` during cutover. Each route resolves its own ID type.

Send the permanent account’s current Supabase access token in `Authorization: Bearer <token>`. The server verifies the token and looks up the completed assessment for that owner. A successful download returns `200`, `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="safemove-report-{report_id}.pdf"`, and `X-Content-Type-Options: nosniff`. Success and handled errors use `Cache-Control: private, no-store`. A direct request generates the PDF in memory. Each attempt needs a valid token, including retries. Supabase controls access-token expiry. The report reference itself persists, and the URL carries no token or download grant.

The shared `1.0.0-draft.1` describes JSON metadata with a short-lived PDF URL. P5 confirmation is pending. The P2 direct-download contract and migration are ready for coordinated staging verification. P3 and P4 can exercise the direct route with synthetic fixtures while P5 confirms the integration contract and cutover. [Shared contract draft](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/blob/main/contracts/API_CONTRACTS.md)

## P4 download, retry, and unavailable states

1. Show **Download PDF** for a completed assessment with a `report_id` while a permanent account is signed in. If the reference is missing, show **Report unavailable** and refresh progress when the view is reloaded. Use the availability reported by the server and the same report ID for retries.
2. On click, fetch the same-origin HTTPS route with `Authorization`, `Accept: application/pdf`, `cache: "no-store"`, and `redirect: "error"`. While pending show **Preparing PDF…** and disable duplicate clicks. On a `200` with PDF media type, create a temporary blob URL and download with the attachment filename or the equivalent filename built from the report ID. Revoke the blob URL when the download has been handed off. Abort pending fetches on sign-out or account change, and discard any late response or temporary URL. Keep the report bytes out of browser storage, telemetry, and service-worker caches.

| Result | P4 behavior |
| --- | --- |
| `401` | If the same account still has a session, refresh its token once and retry the identical GET once. If refresh or the retry returns an auth failure, show **Sign in to download this report**. |
| `403` | Show **Sign in to a permanent account to download this report**. |
| `404` or `422` | Show **Report unavailable**. Stop retries. Missing, unfinished, and foreign assessments share the same `404` response. |
| `503 report_busy` | Show **Report generation is busy. Try again shortly.** Enable **Retry download** after `Retry-After` seconds. If the header is unavailable, use two seconds. |
| `500 report_generation_failed`, other `503`, network failure, or unexpected response | Show **Couldn’t download the report. Try again.** Offer **Retry download**. Keep the button idle until the user retries. |

Every retry reads current download-time data. Pending and failed requests leave the dashboard available.

## Report dates and coverage

- **Assessment-time screening and movement observations** come from the completed assessment. The report identifies available measurement timestamps, analysis reference, model, data mode, and abstention reason. Scores describe movement performance, and pose-derived angles are estimates. Like-for-like comparison requires recorded matching conditions and the configured confidence threshold. Missing or incompatible inputs yield unavailable deltas.
- **Records at download** include the profile, recent injury records, and pending or derived safety alerts. **Self-reported symptoms at download** use the configured symptom lookback of 30 days by default. The PDF identifies which data came from the user and when the report was generated.
- Each download uses the selected assessment and up to 39 earlier assessments, 20 injuries, 60 symptom records, and 25 displayed alerts. An additional row per history detects truncation. Omission is visible in the PDF. The movement baseline is chosen within the included window. A truncated symptom window suppresses trend conclusions. Two downloads can generate per API process at once. ReportLab output is capped at 36 pages and 2 MiB.

## Synthetic desktop and mobile review

From `backend/` in the project Python environment:

```sh
python -m scripts.generate_sample_report
python -m pytest -q
```

The script writes `output/pdf/safemove-sample-report.pdf` at the repository root. Git ignores the output directory. Open the synthetic sample in a desktop PDF reader at fit width and in a phone PDF viewer in portrait. Check that the first page identifies the sample and both IDs, the movement tables and chart stay legible when zoomed, and headers and page numbers repeat. Check that post-assessment symptoms read as self-reports and that each measurement limit is visible with its comparison. Keep any downloaded personal reports out of the repository.
