import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
    SEVEN_DAY_PROGRAMME,
    buildGhostOverlayFrames,
    buildJointVisibilityMetrics,
    buildTimestampFindings,
    canAdvanceProgramme,
    deriveCoachingState,
    findNearestFrameIndex,
    formatElapsedTime,
} from "../src/features/coaching/coachingModel.ts";
import type {
    CoachingResponse,
    ExplainResponse,
    ProgressPage,
} from "../src/types/contracts.ts";

const coachingFixtures = JSON.parse(
    readFileSync(new URL("../../contracts/fixtures/coaching.json", import.meta.url), "utf-8"),
).cases as Record<string, { value: unknown }>;

const availableCoaching = coachingFixtures.personalized_recommendations.value as CoachingResponse;
const heldCoaching = coachingFixtures.coaching_hold.value as CoachingResponse;
const fallbackCoaching = coachingFixtures.coaching_provider_fallback.value as CoachingResponse;
const explanation = coachingFixtures.explanation.value as ExplainResponse;
const baseProgress = coachingFixtures.progress.value as ProgressPage;

test("permitted coaching surfaces recommendations, training plan, and explanation", () => {
    const state = deriveCoachingState({
        coaching: { status: "success", data: availableCoaching },
        explain: { status: "success", data: explanation },
        progress: { status: "success", data: baseProgress },
    });

    assert.equal(state.outcome, "available");
    assert.equal(state.isHeld, false);
    assert.equal(state.isFallback, false);
    assert.equal(state.recommendations.length, 1);
    assert.ok(state.plan !== null);
    assert.equal(state.explanationText, "Synthetic finding explanation.");
    assert.deepEqual(state.explanationEvidence, ["Fixture frame zero."]);
    assert.equal(state.activeMovement, "squat");
});

test("urgent and consult holds block actionable recommendations and plans", () => {
    const state = deriveCoachingState({
        coaching: { status: "success", data: heldCoaching },
        explain: { status: "success", data: heldCoaching as ExplainResponse },
        progress: { status: "success", data: baseProgress },
    });

    assert.equal(state.outcome, "blocked");
    assert.equal(state.isHeld, true);
    assert.equal(state.recommendations.length, 0);
    assert.equal(state.plan, null);
    assert.equal(state.safety?.status, "urgent");
    assert.equal(state.blockMessage, "Synthetic safety hold.");
});

test("provider unavailable fallback surfaces policy version and retry info without inventing recommendations", () => {
    const state = deriveCoachingState({
        coaching: { status: "success", data: fallbackCoaching },
        explain: { status: "success", data: fallbackCoaching as ExplainResponse },
        progress: { status: "success", data: baseProgress },
    });

    assert.equal(state.outcome, "fallback");
    assert.equal(state.isFallback, true);
    assert.equal(state.isHeld, false);
    assert.equal(state.recommendations.length, 0);
    assert.equal(state.fallbackCode, "unavailable");
    assert.equal(state.fallbackPolicyVersion, "fixture-1");
    assert.equal(state.retryAfterSeconds, 30);
});

test("low-confidence abstention is flagged when progress score is null or analysis abstains", () => {
    const abstainedProgress: ProgressPage = {
        items: [{ ...baseProgress.items[0], score: null, comparison: null }],
        next_cursor: null,
    };
    const state = deriveCoachingState({
        coaching: { status: "success", data: availableCoaching },
        explain: { status: "success", data: explanation },
        progress: { status: "success", data: abstainedProgress },
    });

    assert.equal(state.isAbstained, true);
    assert.match(state.abstainReason ?? "", /low tracking confidence/i);
});

test("ghost overlay frames, timestamp jump, joint visibility, and timer stay deterministic", () => {
    const frames = buildGhostOverlayFrames("deadlift");
    assert.equal(frames.length, 24);
    assert.equal(frames[0].source, "synthetic_reference");
    assert.match(frames[0].cue, /DEADLIFT/);
    assert.equal(findNearestFrameIndex(frames, 1200), 12);
    assert.equal(findNearestFrameIndex(frames, 9999, 400), null);

    const findings = buildTimestampFindings("deadlift");
    assert.equal(findings.length, 3);
    assert.ok(findNearestFrameIndex(frames, findings[1].timestampMs) !== null);

    const okJoints = buildJointVisibilityMetrics(false);
    assert.equal(okJoints.every(j => j.ok), true);
    const badJoints = buildJointVisibilityMetrics(true);
    assert.equal(badJoints.some(j => !j.ok), true);

    assert.equal(formatElapsedTime(0), "00:00");
    assert.equal(formatElapsedTime(154), "02:34");
    assert.equal(SEVEN_DAY_PROGRAMME.length, 7);
    assert.equal(canAdvanceProgramme("eligible"), true);
    assert.equal(canAdvanceProgramme("caution"), true);
    assert.equal(canAdvanceProgramme("consult"), false);
    assert.equal(canAdvanceProgramme("urgent"), false);
});
