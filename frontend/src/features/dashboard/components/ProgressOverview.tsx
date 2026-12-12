import { useState } from "react";
import {
    Bar,
    BarChart,
    CartesianGrid,
    Cell,
    LabelList,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import type { ApiResult } from "../../../services/api-client.ts";
import type { ProgressEntry, ProgressPage } from "../../../types/contracts.ts";
import {
    describeApiFailure,
    formatConfidence,
    formatScoreDelta,
    formatUtcShort,
} from "../dashboardModel.ts";
import type { DualVerifyEvaluation } from "../types.ts";

interface ProgressOverviewProps {
    progressResult: ApiResult<ProgressPage>;
    dualVerify: DualVerifyEvaluation;
    isHoldActive: boolean;
}

interface ChartPoint {
    label: string;
    score: number;
    kind: "baseline" | "latest";
}

export function ProgressOverview({
    progressResult,
    dualVerify,
    isHoldActive,
}: ProgressOverviewProps) {
    const [selectedBar, setSelectedBar] = useState<string>("latest");

    if (progressResult.status === "cancelled") {
        return null;
    }

    const failure = describeApiFailure(progressResult, "Movement progress");
    if (failure) {
        return (
            <section className="sm-card" aria-label="Movement progress and reassessment">
                <div className="sm-card-header">
                    <div>
                        <span className="sm-eyebrow">VERIFY-X &amp; PROGRESS-AI</span>
                        <h2 className="sm-card-title">Movement Progress &amp; Reassessment</h2>
                    </div>
                </div>
                <div className="sm-callout sm-callout--danger" role="status">
                    {failure}
                </div>
            </section>
        );
    }

    const items: ReadonlyArray<ProgressEntry> =
        progressResult.status === "success" ? progressResult.data.items : [];
    const latest = items[0] ?? null;

    if (!latest) {
        return (
            <section className="sm-card" aria-label="Movement progress and reassessment">
                <div className="sm-card-header">
                    <div>
                        <span className="sm-eyebrow">VERIFY-X &amp; PROGRESS-AI</span>
                        <h2 className="sm-card-title">Movement Progress &amp; Reassessment</h2>
                    </div>
                    <span className="sm-pill">EMPTY</span>
                </div>
                <div className="sm-empty">
                    No completed movement progress records are available yet. Complete an eligible
                    assessment to establish your baseline score.
                </div>
            </section>
        );
    }

    const score = latest.score;
    const comparison = latest.comparison;
    const delta = formatScoreDelta(comparison);
    const abstained = score === null;

    const chartData: ChartPoint[] = [];
    if (comparison?.before_score !== null && comparison?.before_score !== undefined) {
        chartData.push({ label: "Baseline", score: comparison.before_score, kind: "baseline" });
    }
    if (score?.value !== null && score?.value !== undefined) {
        chartData.push({ label: "Latest", score: score.value, kind: "latest" });
    } else if (comparison?.after_score !== null && comparison?.after_score !== undefined) {
        chartData.push({ label: "Latest", score: comparison.after_score, kind: "latest" });
    }

    return (
        <section className="sm-card" aria-label="Movement progress and reassessment">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">VERIFY-X &amp; PROGRESS-AI · {latest.movement.toUpperCase()}</span>
                    <h2 className="sm-card-title">Movement Progress &amp; Reassessment</h2>
                </div>
                <div className="sm-pill-group">
                    <span className="sm-pill sm-pill--amber">{latest.data_mode.toUpperCase()}</span>
                    <span className="sm-pill">{abstained ? "ABSTAINED" : "MEASURED"}</span>
                </div>
            </div>

            {abstained ? (
                <div className="sm-callout sm-callout--danger" role="status">
                    <strong>Score withheld (low tracking confidence or safety restriction):</strong>{" "}
                    SafeMove abstains rather than guessing an unreliable movement score.
                </div>
            ) : (
                <div className="sm-kpi-grid">
                    <div className="sm-kpi-well sm-kpi-well--hero">
                        <span className="sm-kpi-label">Latest Movement Index</span>
                        <span className="sm-kpi-value sm-kpi-value--hero">
                            {score.value !== null ? `${score.value}/100` : "Unavailable"}
                        </span>
                        <span className="sm-kpi-sub">
                            Origin: {score.origin} · Confidence: {formatConfidence(score.confidence)}
                        </span>
                    </div>

                    <div className="sm-kpi-well">
                        <span className="sm-kpi-label">Baseline Score</span>
                        <span className="sm-kpi-value sm-kpi-value--amber">
                            {comparison?.before_score !== null && comparison?.before_score !== undefined
                                ? `${comparison.before_score}/100`
                                : "Unavailable"}
                        </span>
                        <span className="sm-kpi-sub">
                            {comparison
                                ? `Recorded ${formatUtcShort(comparison.measured_at)}`
                                : "Awaiting reassessment"}
                        </span>
                    </div>

                    <div className="sm-kpi-well">
                        <span className="sm-kpi-label">Absolute Score Change</span>
                        <span
                            className={`sm-kpi-value ${
                                delta.isPositive ? "sm-kpi-value--amber" : "sm-kpi-value--scarlet"
                            }`}
                        >
                            {delta.pointsLabel}
                        </span>
                        <span className="sm-kpi-sub">Score-point difference (0–100 scale)</span>
                    </div>

                    <div className="sm-kpi-well">
                        <span className="sm-kpi-label">Relative % Change</span>
                        <span className="sm-kpi-value">{delta.percentLabel}</span>
                        <span className="sm-kpi-sub">
                            Relative to baseline (distinct from score points)
                        </span>
                    </div>
                </div>
            )}

            {chartData.length > 0 && (
                <div className="sm-chart-panel">
                    <div className="sm-chart-header">
                        <span className="sm-kpi-label">Before vs. After Movement Index Trace</span>
                        <span className="sm-meta-timestamp">
                            Active view: {selectedBar === "baseline" ? "Baseline" : "Latest"}
                        </span>
                    </div>
                    <div className="sm-chart-wrap">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={chartData} margin={{ top: 24, right: 20, left: -12, bottom: 4 }}>
                                <CartesianGrid
                                    vertical={false}
                                    stroke="rgba(169, 131, 95, 0.35)"
                                    strokeDasharray="3 3"
                                />
                                <XAxis
                                    dataKey="label"
                                    axisLine={{ stroke: "#9c7554" }}
                                    tickLine={false}
                                    tick={{ fill: "#2e1912", fontSize: 13, fontWeight: 700 }}
                                    dy={4}
                                />
                                <YAxis
                                    domain={[0, 100]}
                                    axisLine={false}
                                    tickLine={false}
                                    tick={{ fill: "#694838", fontSize: 11 }}
                                />
                                <Tooltip
                                    cursor={{ fill: "rgba(146, 44, 32, 0.08)" }}
                                    contentStyle={{
                                        backgroundColor: "#fff8e7",
                                        border: "1px solid #a9835f",
                                        borderRadius: "0px",
                                        color: "#2e1912",
                                        fontSize: "12px",
                                        boxShadow: "3px 3px rgba(103, 50, 31, 0.25)",
                                    }}
                                />
                                <Bar
                                    dataKey="score"
                                    name="Descriptive Index"
                                    maxBarSize={84}
                                    radius={[2, 2, 0, 0]}
                                    onClick={(_bar, index) => {
                                        const item = chartData[index];
                                        if (item) setSelectedBar(item.kind);
                                    }}
                                >
                                    <LabelList
                                        dataKey="score"
                                        position="top"
                                        offset={8}
                                        fill="#2e1912"
                                        fontSize={13}
                                        fontWeight={700}
                                    />
                                    {chartData.map(entry => (
                                        <Cell
                                            key={entry.kind}
                                            cursor="pointer"
                                            fill={
                                                selectedBar === entry.kind
                                                    ? "#922c20"
                                                    : "#b67b50"
                                            }
                                        />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            )}

            <div
                className={`sm-callout ${
                    dualVerify.safetyOverridesProgress || isHoldActive ? "sm-callout--danger" : ""
                }`}
            >
                <div className="sm-callout-head">
                    <strong style={{ color: "var(--sm-white)" }}>
                        DUAL-VERIFY: {dualVerify.headline}
                    </strong>
                    <span className="sm-pill sm-pill--amber">
                        Movement: {dualVerify.movementDirection} · Pain: {dualVerify.painTrend}
                    </span>
                </div>
                <p className="sm-callout-body">{dualVerify.detail}</p>
            </div>

            <div className="sm-disclaimer">
                Descriptive movement quality index only ({formatUtcShort(latest.measured_at)}). Not a
                clinical injury probability or return-to-sport clearance.
            </div>
        </section>
    );
}
