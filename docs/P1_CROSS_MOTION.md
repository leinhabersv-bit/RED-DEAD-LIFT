# P1.13 CROSS-MOTION

The versioned `FEATURES` registry selects synthetic BIO-MEMORY observations
from the five supported side-view protocols. Each feature defines units,
phase, anatomical requirement, source metric and availability. The registry
reuses native scalar measurements, setup-to-completion squat anchors, ASYM-X
aligned stance differences, and CHAIN-X hip/knee onset lag. The minimum
tracking coverage is 80%, an engineering choice for synthetic evaluation. The caller supplies explicit anatomical
verification for side-specific features or ASYM-X pairs.

| Movement | Supported feature families |
| --- | --- |
| Squat | Setup-to-completion time, clip minimum projected knee angle |
| Lunge | Step-to-completion time, lead-knee range, trunk inclination, compatible lead-leg consistency |
| Treadmill running | Cycle and stance duration, projected knee range, matched bilateral stance difference |
| Jump | Repetition, flight and stabilization time, projected knee flexion at landing |
| Unloaded deadlift | Lift-to-completion time, hip range, trunk inclination and hip/knee onset lag |

Numeric compatibility requires identical feature, measurement and analyzer
versions, protocol, view, side, owner, and reviewed capture context. Sharing
degrees or milliseconds does not make two features comparable. Availability
is reported per request and observation, including requested movements with
no input. Absent metrics retain an unavailable reason.

`summarize` accepts observations for one subject and optional BIO-TWIN
baselines keyed by feature identifier. Each reference recomputes that feature's
median over the same selected metric in compatible prior sessions.
Reference comparison preserves the baseline ID, revision, count, and
contributing observation IDs. Current-session leakage and incompatible
references are rejected by BIO-TWIN. A recurring pattern requires at least
two movement types in the same family with a change in the same direction
relative to each movement's own reference. Raw values and standardized
deviations are kept separate. The test fixture independently verifies jump
flight +40 ms and treadmill stance +20 ms as a recurring above-reference
timing observation. It carries no medical or performance interpretation.

The typed series, reference results and availability can support future
PRECOG, SAMIE, RISK-MAP, EXPLAIN-X, WHAT-IF, REPAIR and INTERVENE-AI.
Those algorithms remain pending. P2 retains SAFE-GATE, and current consent,
authority and safety revision are prerequisites to any trusted integration.
