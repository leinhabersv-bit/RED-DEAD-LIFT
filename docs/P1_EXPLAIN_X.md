# EXPLAIN-X structured explanations

`explain_profile(profile)` yields deterministic `Explanation` objects.
Display text describes the kind, measurement definition, anatomical side,
movement, protocol, applicable phase, value, units and revision. Forecast
templates also identify the forecast target time. The technical evidence
object retains source IDs, time support, model and algorithm versions, and
exact historical contributors. Missing requirements, conflict and rejection
codes and interpretation limits are separate typed fields.

Examples from the synthetic tests include the squat setup-to-completion
duration of 1200 ms and a PRECOG knee-angle forecast of 64 degrees at 800 ms,
supported by samples up to 500 ms. In the phase-offset conflict cases, the
current value is 5 degrees above one historical phase median while the
forecast is 6 degrees below the later phase median. Another fixture produces
the reverse direction. The structured records retain the two values
independently. Missing exposure produces an availability explanation
without manufacturing an exposure value.

Use the display text with the corresponding availability, conflict and
limitation fields. A transcript or template gives no authorization and
carries no clinical interpretation.
