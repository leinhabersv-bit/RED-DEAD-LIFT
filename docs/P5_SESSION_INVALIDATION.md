# Session invalidation review, 2026-12-15

The assessment route includes a local end control. Ending a tab clears its
unsaved capture, conversation, pending playback and rendered practice options.
It leaves the account signed in. It cannot revoke a database session or delete
records. Stop audio only cancels playback. Discomfort Stop retains its own
P3 symptom reporting and safety hold path.

The shared expiry timer checks the earlier JWT and SDK expiry and rechecks on
visibility changes. A persisted pagehide clears the assessment before browser
history restoration. The shared real API client cancels pending guidance for
sign-out, injury, pain and profile writes. It treats 401 and 409 guidance errors
conservatively. P3 and P4 direct fetches rely on their own guards and component
cleanup. The shared client cannot intercept those requests.

## Integration still required

P2, P3 and P4 should coordinate the authenticated server revision and consent
events before enabling trusted delivery. Call invalidateSession from the shared
sessionInvalidation module when withdrawal, deterioration or a changed revision
is known. Do not send patient details, IDs or tokens in browser events. Keep the
current visual hold available independently of the revoked conversation.
A fresh practice request must recheck persisted owner, consent, session, safety
revision, attempt and evidence. Hiding a card cannot enforce this on the server.

No live subscription or cross-tab revocation exists here. Content can arrive
between the last server check and a local invalidation. A paused tab may receive
notifications late. Bytes already seen or heard cannot be retracted. Cancelling
a fetch cannot undo an admitted provider operation or committed write.

## Local checks

- 124 frontend tests passed. Production build and lint passed.
- Chrome fixture tests exercised delayed chat, invalidated practice cards,
  pending speech, playback pause, page suspension, explicit local Stop, expired
  conversations, fresh context and dashboard restrictions. Consent, symptom,
  revision and expiry events were injected. Audio playback used a test double.
- Fresh disposable PostgreSQL with ten migrations passed five SQL suites and
  891 backend tests. The migration-seven-only test was deselected.
- Separate P2 review snapshot 48ca0d5fdf52c9761a94a9ddb40982801be76c25
  passed 243 focused tests with the same migration set on a second cluster.
  Suites covered offline coaching, Adaption selection and delivery, Block B and
  squat publication. These overlap the backend suite. No hosted or live calls.
