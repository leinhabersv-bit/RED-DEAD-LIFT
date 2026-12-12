import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
    buildPainCheckInRequest,
    buildReportExportJson,
    deriveDashboardSummary,
    derivePainCheckInSafetyFloor,
    describeApiFailure,
    evaluateDualVerify,
    formatScoreDelta,
    isSafetyHold,
    pickHighestSafetyStatus,
} from "../src/features/dashboard/dashboardModel.ts";
import { parseAssessmentCompleteDetail } from "../src/features/dashboard/p4Events.ts";
import type { DashboardDataBundle } from "../src/features/dashboard/types.ts";
import type {
    AlertsPage,
    AssessmentReport,
    IntegrationStatus,
    PainPage,
    ProgressEntry,
    ProgressPage,
} from "../src/types/contracts.ts";

const coachingFixtures = JSON.parse(
    readFileSync(new URL("../../contracts/fixtures/coaching.json", import.meta.url), "utf-8"),
).cases as Record<string, { value: unknown }>;

const baseProgress = coachingFixtures.progress.value as ProgressPage;
const baseReport = coachingFixtures.report.value as AssessmentReport;
const baseIntegration = coachingFixtures.integration_status.value as IntegrationStatus;

function clone<T>(value: T): T {
    return structuredClone(value);
}

function makeBundle(overrides: Partial<DashboardDataBundle> = {}): DashboardDataBundle {
    const emptyAlerts: AlertsPage = { items: [], next_cursor: null };
    const emptyPain: PainPage = { items: [], next_cursor: null };
    return {
        progress: { status: "success", data: clone(baseProgress) },
        alerts: { status: "success", data: emptyAlerts },
        pain: { status: "success", data: emptyPain },
        report: { status: "success", data: clone(baseReport) },
        integrations: { status: "success", data: clone(baseIntegration) },
        ...overrides,
    };
}

test("score delta distinguishes score-point change from relative percent and handles nulls", () => {
    const entry = baseProgress.items[0];
    assert.deepEqual(formatScoreDelta(entry.comparison), {
        pointsLabel: "+12 score pts",
        percentLabel: "+20% relative",
        isPositive: true,
    });
    assert.deepEqual(
        formatScoreDelta({
            ...entry.comparison!,
            before_score: 0,
            after_score: 12,
            score_point_change: 12,
            percent_change: null,
        }),
        {
            pointsLabel: "+12 score pts",
            percentLabel: "Relative % unavailable",
            isPositive: true,
        },
    );
    assert.deepEqual(formatScoreDelta(null), {
        pointsLabel: "Unavailable",
        percentLabel: "Unavailable",
        isPositive: null,
    });
});

test("safety precedence prioritizes urgent and consult holds even when providers fail", () => {
    assert.equal(pickHighestSafetyStatus(["eligible", "caution", "consult"]), "consult");
    assert.equal(pickHighestSafetyStatus(["caution", "urgent", "consult"]), "urgent");
    assert.equal(isSafetyHold("consult"), true);
    assert.equal(isSafetyHold("urgent"), true);
    assert.equal(isSafetyHold("caution"), false);
    assert.equal(isSafetyHold("eligible"), false);

    const urgentWithProviderOutage = makeBundle({
        alerts: {
            status: "success",
            data: {
                items: [
                    {
                        id: "00000000-0000-4000-8000-000000000012",
                        created_at: "2026-01-15T12:00:00Z",
                        severity: "urgent",
                        message: "Synthetic urgent alert.",
                        action: "Seek urgent review.",
                        session_id: null,
                        data_mode: "synthetic",
                    },
                ],
                next_cursor: null,
            },
        },
    });

    const summary = deriveDashboardSummary(urgentWithProviderOutage);
    assert.equal(summary.effectiveSafetyStatus, "urgent");
    assert.equal(summary.isHoldActive, true);
    assert.equal(summary.isUrgent, true);
    assert.equal(summary.isProviderDegraded, true);
    assert.equal(summary.dualVerify.safetyOverridesProgress, true);
});

test("DUAL-VERIFY prevents score improvement from overriding worsening pain", () => {
    const entry = clone(baseProgress.items[0]);
    const pain = entry.recovery!.pain!;
    const evalResult = evaluateDualVerify(entry, pain, "caution");
    assert.equal(evalResult.movementDirection, "improving");
    assert.equal(evalResult.painTrend, "worsening");
    assert.equal(evalResult.safetyOverridesProgress, true);
    assert.match(evalResult.headline, /pain requires caution/i);
});

test("camera-only, low-confidence abstention, and empty progress are represented cleanly", () => {
    const abstainedEntry: ProgressEntry = {
        ...clone(baseProgress.items[0]),
        safety_status: "eligible",
        score: null,
        comparison: null,
        recovery: {
            ...clone(baseProgress.items[0].recovery!),
            pain: null,
            wearable: null,
        },
    };
    const summary = deriveDashboardSummary(
        makeBundle({
            progress: { status: "success", data: { items: [abstainedEntry], next_cursor: null } },
            report: {
                status: "success",
                data: {
                    ...clone(baseReport),
                    safety: {
                        ...clone(baseReport.safety),
                        status: "eligible",
                        restricted_movements: [],
                        restrictions: [],
                        alert: null,
                    },
                },
            },
        }),
    );
    assert.equal(summary.hasLowConfidenceOrAbstention, true);
    assert.equal(summary.isCameraOnly, true);
    assert.equal(summary.isHoldActive, false);

    const emptySummary = deriveDashboardSummary(
        makeBundle({
            progress: { status: "success", data: { items: [], next_cursor: null } },
        }),
    );
    assert.equal(emptySummary.isCameraOnly, true);
});

test("timeout and HTTP failure descriptions plus JSON report export work as expected", () => {
    assert.match(
        describeApiFailure({ status: "unavailable", reason: "timeout" }, "Movement progress") ?? "",
        /timed out/i,
    );
    assert.match(
        describeApiFailure(
            {
                status: "error",
                reason: "http",
                httpStatus: 401,
                error: {
                    code: "unauthenticated",
                    message: "Missing token",
                    request_id: "00000000-0000-4000-8000-000000000001",
                    details: [],
                    retry_after_seconds: null,
                },
            },
            "Safety alerts",
        ) ?? "",
        /unauthenticated/i,
    );

    const exported = JSON.parse(buildReportExportJson(baseReport)) as {
        notice: string;
        report: AssessmentReport;
    };
    assert.match(exported.notice, /not a clinical diagnosis/i);
    assert.equal(exported.report.id, baseReport.id);
    assert.equal(exported.report.pdf, null);
});

test("daily symptom check-in builds valid PainRequest and escalates persistent/worsening pain", () => {
    const req = buildPainCheckInRequest(
        {
            region: "Right knee",
            side: "right",
            intensity: 7,
            durationHours: 48,
            trend: "worsening",
            persistent: true,
        },
        "synthetic",
        "2026-12-12T10:00:00Z",
    );
    assert.equal(req.intensity, 7);
    assert.equal(req.location.region, "Right knee");
    assert.equal(req.trend, "worsening");
    assert.equal(req.persistent, true);
    assert.equal(derivePainCheckInSafetyFloor(req), "consult");

    const severe = buildPainCheckInRequest(
        {
            region: "Right knee",
            side: "right",
            intensity: 9,
            durationHours: 6,
            trend: "worsening",
            persistent: true,
        },
        "synthetic",
        "2026-12-12T10:00:00Z",
    );
    assert.equal(derivePainCheckInSafetyFloor(severe), "urgent");

    const escalatedSummary = deriveDashboardSummary(makeBundle(), {
        latestCheckInPain: {
            id: "00000000-0000-4000-8000-000000000099",
            pain: req,
            recorded_at: "2026-12-12T10:00:00Z",
        },
    });
    assert.equal(escalatedSummary.effectiveSafetyStatus, "consult");
    assert.equal(escalatedSummary.isHoldActive, true);
    assert.equal(escalatedSummary.dualVerify.safetyOverridesProgress, true);
});

test("safemove:assessment-complete parser validates P3 -> P4 handoff payloads", () => {
    assert.deepEqual(
        parseAssessmentCompleteDetail({
            assessment_id: "00000000-0000-4000-8000-000000000022",
            session_id: "00000000-0000-4000-8000-000000000019",
            movement: "squat",
        }),
        {
            assessment_id: "00000000-0000-4000-8000-000000000022",
            session_id: "00000000-0000-4000-8000-000000000019",
            movement: "squat",
        },
    );
    assert.equal(
        parseAssessmentCompleteDetail({ assessment_id: "a", session_id: "s", movement: "invalid" }),
        null,
    );
    assert.equal(parseAssessmentCompleteDetail(null), null);
});
