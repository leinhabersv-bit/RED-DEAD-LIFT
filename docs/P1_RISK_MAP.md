# RISK-MAP anatomical evidence

`map_evidence(profile)` returns a typed `AnatomicalMap`. Each populated region
is grouped by anatomical side and retains its movement and capture protocol.
Observed and derived measures, eligible reference differences and trends, and
experimental forecasts occupy separate fields. Each entry includes evidence
and EXPLAIN-X IDs. An unspecified side stays unspecified. Whole-movement
timings and coordination spanning joints remain in SAMIE.

Use the neutral categories supplied by the map. A squat can show a supported
left-knee angle and a separate left-knee forecast. Two comparable but
conflicting knee values can be shown together with the conflict category.
The jump fixture shows hip displacement in image heights. Ankle remains in
`unavailable_regions` whenever the profile lacks an ankle measurement. A
landmark used in another joint's geometry does not establish an ankle metric.
Unlocalized notices remain separate so the UI can show them without assigning
them to a body part.

The intended display is observable, synthetic movement evidence. Preserve
units, side, protocol and missingness. Display restrictions from P2 through
its existing interface. Geometry supplies no pain location, tissue condition
or clinical severity.
