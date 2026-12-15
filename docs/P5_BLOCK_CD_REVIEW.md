# P5 review of P2 Blocks C and D

Reviewed 2026-12-15 against main 960133b88bc5c11fdad3c08a9c049acf5f223ac8.
No change to production routes, contracts, credentials or databases.

| Candidate | Simulated Git tree before adding the two local P5 test files | Windows Python 3.13 results |
| --- | --- | --- |
| C 8e74a4a4f886a8a05545bf5a501f0219dbe268a7 | 3bdcfc6cafe13f2b4d7b2dccf1f656e96de5790a | Block C, delivery and P5 boundary tests 144 passed, 5 skipped |
| D 8d3547145706722eae8bdcfd40f5b25e36b3d4f9 including C | 48ca0d5fdf52c9761a94a9ddb40982801be76c25 | Full backend 1029 passed, 40 skipped |

Both trees were created with git merge-tree --write-tree and tested from disposable archives
with backend/tests/p5_fixture_worker.py and backend/tests/test_p5_boundary.py copied in.
Counts overlap. No database acceptance or hosted integration pass is implied.

[Block C CI](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49427320192) passed.
[Block D CI](https://github.com/leinhabersv-bit/RED-DEAD-LIFT/actions/runs/49435610722) failed.
Six jobs passed. Neither macOS job acquired a hosted runner. Rerun both on the exact SHA.

## Questions for P2 before integration

1. Are the two SHAs above frozen for offline integration, or is a replacement pending?
2. Confirm that persisted synthetic bodyweight_v1 squat remains the only delivery input.
   Keep P1 side_unloaded_squat_v1 and all other P1 protocols descriptive only.
   No conversion of tracking coverage to confidence or practice eligibility.
3. Confirm separate provider-processing and voice opt-in consent, revision invalidation,
   and the owner of durable request reservations before proposing any public route.
4. Confirm the Block E/F checkpoints when published.

## P5 recommendation

Review C first, then D on the same base. D includes C. Keep both private and offline.
Block C resolves repository authority before and after scripted selection. D uses
worker-local request IDs and conversation state. Restart or unknown context requires
fresh authority. No cross-worker duplicate protection has been demonstrated.
Use only reviewed static cues, never free-form synthesis. Do not expose a client
authority snapshot, publisher or provider transport. A future authenticated response
must be private and no-store. Coordinate the exact revision token with P4 before wiring.
Stop, symptoms, changed consent, expiry and navigation must invalidate pending text
and audio and stop playback. A final server read cannot retract delivered bytes.

Before release, exercise fresh and upgraded disposable databases, owner isolation,
withdrawal during replay and synthesis, and browser invalidation. Require green CI
on the final candidate. Keep live providers disabled pending separate approval.
