# EDGE-SAFE offline capture and authority gate

`inspect_capture()` uses the registered movement protocol and existing pose
normalizer. It preserves distinctions between invalid landmark coordinates,
timestamp discontinuities and other malformed input. `evaluate_edge()`
combines REPAIR gaps, SAMIE provenance checks and a time-bound P2 snapshot
into an `EdgeReport`. A SAMIE profile must carry the exact capture binding
for its evidence to be considered. SAMIE's existing builders now retain that
binding; their evidence calculations and public wire contracts remain as before.

Supported states include evidence available, limited evidence, tracking
degraded, capture unavailable, authorization unavailable, safety restricted,
session invalidated and offline evaluation only. Capabilities are separate
from the state. For example, degraded tracking can retain a capture-quality
notice while withholding descriptive, reference, forecast and hypothetical
review. A measured profile can retain supported descriptive evidence when
reference, bilateral, forecast or trend evidence remains absent.

REPAIR supplies existing tracking and landmark limits, phase and view
restrictions, and stability notices. Coordinate normalization flags invalid
geometry, while missing visibility and continuity flow from the existing
analyzers. Supported stability diagnostics may suggest a stable mount.
Independent camera-motion detection is unavailable.

Authority must bind subject, session, movement, protocol and safety decision
identity and revision. It must be verified as of the review time, inside its
authority and session expiry, and compatible with current consent and
assessment state. Unavailable authority, including network loss that prevents
verification, suppresses downstream review. Provider availability is outside
the gate; these modules are offline. The P2 safety state remains separate
from the engineering quality state. Both authorization fields are false.
