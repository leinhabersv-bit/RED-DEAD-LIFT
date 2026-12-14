# P1 ADAPT-DATA synthetic evidence

Dataset version `1.0` lives in
`backend/tests/fixtures/p1_adaption_eval_cases.json`. Its 57 cases combine
authored facts, allowed source IDs, expected authority and withholding states,
prohibited claim categories and deterministic replay scenarios. Expected
values and labels are fixed independently of the validator. Each movement
includes a valid measurement, a missing-evidence case and an invented value.
The corpus is deliberately weighted toward squat for authority and malformed
response cases. It is a regression corpus with correlated fixtures. It does
not estimate population performance.

`adapt_data.build_envelope()` takes an owner/scoped synthetic observation, its
exact SAMIE capture binding, a synthetic approval allowlist, and a current
EDGE-SAFE authority snapshot. INTERVENE-AI eligibility, invalidated evidence,
reference revisions and a short freshness window bound which facts can enter
the envelope. EXPLAIN-X provides baseline wording. A WHAT-IF fact is separately
classified and must be explicitly approved; an experimental PRECOG fact
retains its forecast classification and target timestamp.

The envelope carries case-local aliases, movement, protocol, a coarse quality
state, sanitized availability codes, and permitted scalar facts with units,
metric definition and version, anatomy, source ancestry and applicable
reference revision. It carries minimal authority metadata; explicit fixture
approval controls whether restriction codes are included. Case-scoped SHA-256
aliases support deterministic synthetic provenance checks. They are neither a
privacy transformation for real users nor proof of consent.

No video, landmarks, raw identifier, credential, medical record, or provider
request is required. Serialize only `EvidenceEnvelope` to a future reviewed
adapter; `AdaptedEvidence.baseline` is a separate local presentation structure.

Future live use requires P2 approval of the provider policy and a separate
explicit consent and data authorization decision covering purpose, permitted
fields, retention and withdrawal. P5 must review the contract, authorization,
provider egress and storage boundaries. Keep real recordings, sensitive data
and server credentials out of evaluation fixtures and frontend bundles.
Retain only the versioned synthetic corpus, small local reports and redacted
reason codes. Avoid logging raw responses or source payloads in any later
integration. No provider-side retention or data handling behavior was tested.
