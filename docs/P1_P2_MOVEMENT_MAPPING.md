# P1 to P2 movement mapping requirements

| Movement | Reviewed input to agree | P2 change needed before enabling |
| --- | --- | --- |
| Squat | Map projected knee extrema in degrees, count, and capture conditions through the existing squat projection. Preserve null score/findings and uncalibrated abstention. | Keep the current synthetic harness and existing acceptance confidence threshold. Approved persistent producer and session authority remain separate. |
| Lunge | Bind anatomical lead and metric side. Distinguish projected knee/hip/trunk angles, timing and image-height displacement. | Approve lunge-specific evidence and findings codes, lead-side comparability and completion semantics. |
| Running | Bind anatomical side, treadmill protocol, estimated contact times and gait-cycle ID. Preserve absence of cadence or bilateral comparison. | Approve treadmill-specific evidence, cycle aggregation and duration/cadence units. Keep overground unavailable. |
| Jump | Bind takeoff/landing estimates, flight and absorption timing, projected geometry and image-height displacement. | Approve jump projection, event-quality rules and landing observation codes with optional geometry. |
| Deadlift | Bind unloaded bottom-start protocol, one anatomical side, projected geometry and return-completion anchors. | Approve hinge-specific finding codes and completion conditions. Do not translate projected pattern into spinal load or clinical judgment. |

For every movement, bind owner, attempt, session, decision, consent, safety
revision, mode, protocol, view, versions, capture time and provenance before
publication. Preserve elapsed anchor times, nullable metrics and units. P1
owns observation semantics. P2 owns curated finding mapping, practice
contraindications and current safety authority. P5 owns approval of auth,
persistence and any shared wire changes. Untested score or finding mappings
remain absent. Tracking coverage and synthetic fixture agreement do not supply
confidence. No current offline result can authorize coaching, and no new
public ingestion route or persistence operation is introduced.
