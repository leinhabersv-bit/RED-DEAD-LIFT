# REPAIR capture evidence diagnostics

`repair.diagnose(offline_evidence, safety=..., profile=...)` converts
protocol and analyzer diagnostics into typed evidence gaps. The optional
SAMIE profile adds availability and comparison diagnostics. The report
identifies affected metrics, a concrete reason and whether the gap could
benefit from improved capture. It distinguishes protocol and camera view,
landmark visibility, tracking and occlusion, anatomical identity, incomplete
phase sequences, discontinuity, duration, reference eligibility, bilateral
evidence, trend support, forecast support and uncalibrated confidence.

For an authorized capture workflow, suggestions are limited to camera
perspective and stability, framing, lighting, occlusion, and recording the
supported interval where P2 permits it. A missing baseline, an unsupported
measurement, and uncalibrated confidence are evidence limitations with no
camera suggestion. Diagnosis remains deterministic with missing optional
profile information. Unknown analyzer abstentions retain a withheld reason.

The default safety snapshot suppresses reacquisition. Urgent or consultation
decisions, restricted movement, persistent or worsening pain, missing or
withdrawn consent, inactive or expired sessions, stale assessment authority
and revision mismatches all suppress suggestion text and preserve diagnostics.
An otherwise eligible snapshot yields only conditional capture-quality
options. P2 retains current assessment and coaching authority.
