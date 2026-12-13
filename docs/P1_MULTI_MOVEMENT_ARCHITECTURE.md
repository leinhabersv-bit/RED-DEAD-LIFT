# P1 internal movement evidence and five-movement roadmap

`backend/app/movement/evidence.py` defines an internal typed envelope and
`MovementAnalyzer[Batch]`. A movement adapter owns its input batch and verifies
movement, camera view and protocol before returning evidence. The envelope is
separate from the public contract and the P2 squat-specific projection.

| Part | Contents |
| --- | --- |
| Capture binding | Opaque server capture attempt, owner, session, safety decision and revision; movement, protocol, view, data mode, UTC capture start and end. |
| Analysis identity | Server-generated UUID and UTC analysis time. A pure analyzer produces the observation; a trusted invocation and write boundary supply the identity and authority. |
| Conditions | Model, analysis and optional scoring versions, provenance, elapsed first/last sample ms, reference aspect and tracking coverage/gaps. Future protocols can require explicit calibration or transform metadata before activation. |
| Outcome | Either measured metrics with units, origin, optional anatomical side, timed phase events and optional findings, or an abstention reason. Both can carry optional calibrated confidence. A finding can cite elapsed evidence timestamps without retaining raw frames. |

The only analyzer shipped here is the synthetic side-view unloaded squat.
There is no default successful analyzer for any other movement. All future
adapters preserve coordinate/side provenance and missingness, and emit only
observations validated for their protocol. Shared comparison and confidence
rules must be reviewed before cross-movement use.

| Movement | Proposed capture and supported observations after validation | Candidate phases and quality exits |
| --- | --- | --- |
| Squat | Stable side view, locked anatomical side, visible hip/knee/ankle; projected knee-angle extrema and complete repetitions. | Setup, descent, bottom, ascent, completion. Withhold for insufficient joints, gaps, uncertain phase or incompatible view. |
| Lunge | Full step path and both feet visible; retain lead/return leg identity and review front and side protocols independently. Candidate observations include projected knee extrema and step/descent timing. | Setup, step, descent, lowest observed position, return. Withhold for occluded feet, side swaps, truncated path or uncertain lead leg. |
| Running | Side-view track with usable foot/hip landmarks, reliable timebase and several cycles. Cadence and projected joint timing are candidates, with speed and camera conditions recorded. | Candidate strike, stance, toe-off and swing. Withhold event estimates when foot contact is ambiguous, frame cadence is too low, or the track is truncated. |
| Jump | Fixed camera with full takeoff and landing region; explicit dimension/calibration policy. Candidate observations are image-position changes and independently validated event timing. | Setup, countermovement, takeoff, flight, landing, recovery. Withhold when feet leave view or takeoff/contact is uncertain. Image displacement supplies no ground reaction force or uncalibrated real-world height. |
| Unloaded deadlift | Fixed side view with shoulder, hip, knee and ankle evidence. Candidate observations include projected hip/trunk and knee angles with an agreed segment convention. Verify unloaded protocol independently. | Setup, hinge, bottom, return, completion. Withhold when load is unknown, projection is ambiguous, or torso/hip tracking is unreliable. |

## Product roadmap kept in scope

- **P1 movement evidence:** PHASE-X event labeling, ASYM-X comparable sides,
  CHAIN-X coordinate-aware chain observations, CROSS-MOTION AI protocol
  compatibility, and PRECOG separately labeled forecasts. BIO-TWIN and
  BIO-MEMORY require meaningful baselines and consented versioned history.
  SAMIE scope must be agreed before implementation and evaluated against
  observable evidence. TRUST-GATE binds that evidence to owner, capture and
  active authority.
- **P2 and interface collaboration:** ASPG, SAFE-GATE and DUAL-VERIFY retain
  safety and practice authority. GHOST-FIT keeps observed and predicted
  content distinct. FUSION-X and VERIFY-X require provenance and verification
  for each approved source. EXPLAIN-X, PROGRESS-AI and DOC-CONNECT depend on
  scoped, comparable or appropriately withheld observations.
- **Optional services:** Adaption AI and ElevenLabs remain subject to separate
  provider permissions, spending, privacy and fallback gates. This milestone
  uses no live providers. Neither service supplies clinical ground truth or
  trusted capture provenance.

Build each of the remaining analyzers with movement-specific fixtures,
acceptance tests and an abstention path. Clinical validation and injury
prediction are outside this milestone.
