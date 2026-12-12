import { useState, type FormEvent } from "react";
import { Camera, ChevronDown, HeartPulse, PlusCircle, Watch } from "lucide-react";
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
import type {
    PainPage,
    PainRecord,
    PainTrend,
    Side,
    WearableSnapshot,
} from "../../../types/contracts.ts";
import { describeApiFailure, formatDuration, formatUtcShort } from "../dashboardModel.ts";
import type { DailyPainCheckInDraft } from "../types.ts";
import { BodyPainMap } from "./BodyPainMap.tsx";

interface PainAndWearablePanelProps {
    painResult: ApiResult<PainPage>;
    recoveryPain: PainRecord | null;
    localCheckIns?: ReadonlyArray<PainRecord>;
    wearable: WearableSnapshot | null;
    submittingCheckIn?: boolean;
    checkInStatusMessage?: string | null;
    onSubmitCheckIn?: (draft: DailyPainCheckInDraft) => void;
}

const DEFAULT_DRAFT: DailyPainCheckInDraft = {
    region: "Right knee",
    side: "right",
    intensity: 2,
    durationHours: 2,
    trend: "improving",
    persistent: false,
};

export function PainAndWearablePanel({
    painResult,
    recoveryPain,
    localCheckIns = [],
    wearable,
    submittingCheckIn = false,
    checkInStatusMessage = null,
    onSubmitCheckIn,
}: PainAndWearablePanelProps) {
    const [draft, setDraft] = useState<DailyPainCheckInDraft>(DEFAULT_DRAFT);

    const painFailure = describeApiFailure(painResult, "Pain history");
    const serverRecords: ReadonlyArray<PainRecord> =
        painResult.status === "success" && painResult.data.items.length > 0
            ? painResult.data.items
            : recoveryPain
              ? [recoveryPain]
              : [];

    const painRecords: ReadonlyArray<PainRecord> = [...localCheckIns, ...serverRecords];

    const painChartData = [...painRecords]
        .reverse()
        .map((entry, idx) => ({
            label: `#${idx + 1} ${entry.pain.location.region}`,
            intensity: entry.pain.intensity,
            concerning: entry.pain.trend === "worsening" || entry.pain.persistent === true,
        }));

    function handleCheckInSubmit(event: FormEvent) {
        event.preventDefault();
        if (!onSubmitCheckIn || submittingCheckIn) return;
        onSubmitCheckIn(draft);
    }

    return (
        <section className="sm-card" aria-label="Symptom tracking and optional wearable context">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">PAIN-TRACK &amp; DEVICE-ADAPT</span>
                    <h2 className="sm-card-title">Symptoms &amp; Recovery Context</h2>
                </div>
                <span className={`sm-pill ${wearable ? "sm-pill--amber" : "sm-pill--crimson"}`}>
                    {wearable ? (
                        <>
                            <Watch size={12} aria-hidden="true" />
                            <span>{wearable.source.kind.toUpperCase()} WEARABLE</span>
                        </>
                    ) : (
                        <>
                            <Camera size={12} aria-hidden="true" />
                            <span>CAMERA-ONLY MODE</span>
                        </>
                    )}
                </span>
            </div>

            <div className="sm-subsection">
                <span className="sm-kpi-label">
                    Reported Pain History (0–10 Scale)
                </span>
                {painFailure ? (
                    <div className="sm-callout sm-callout--danger" role="status">
                        {painFailure}
                    </div>
                ) : painRecords.length === 0 ? (
                    <div className="sm-empty">No pain records logged for this assessment cycle.</div>
                ) : (
                    <>
                        <div className="sm-chart-panel">
                            <div className="sm-chart-header">
                                <span className="sm-kpi-label">Pain Intensity Trace (Independent of Movement Score)</span>
                                <span className="sm-meta-timestamp">0 = None · 10 = Worst</span>
                            </div>
                            <div className="sm-chart-wrap sm-chart-wrap--sm">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={painChartData} margin={{ top: 20, right: 12, left: -18, bottom: 2 }}>
                                        <CartesianGrid
                                            vertical={false}
                                            stroke="rgba(169, 131, 95, 0.35)"
                                            strokeDasharray="3 3"
                                        />
                                        <XAxis
                                            dataKey="label"
                                            axisLine={{ stroke: "#9c7554" }}
                                            tickLine={false}
                                            tick={{ fill: "#2e1912", fontSize: 11, fontWeight: 600 }}
                                        />
                                        <YAxis
                                            domain={[0, 10]}
                                            axisLine={false}
                                            tickLine={false}
                                            tick={{ fill: "#694838", fontSize: 11 }}
                                        />
                                        <Tooltip
                                            contentStyle={{
                                                backgroundColor: "#fff8e7",
                                                border: "1px solid #a9835f",
                                                borderRadius: "0px",
                                                color: "#2e1912",
                                                fontSize: "12px",
                                            }}
                                        />
                                        <Bar dataKey="intensity" name="Pain (0–10)" maxBarSize={56} radius={[2, 2, 0, 0]}>
                                            <LabelList
                                                dataKey="intensity"
                                                position="top"
                                                offset={6}
                                                fill="#2e1912"
                                                fontSize={12}
                                                fontWeight={700}
                                            />
                                            {painChartData.map((pt, index) => (
                                                <Cell
                                                    key={`pain-bar-${index}`}
                                                    fill={pt.concerning ? "#922c20" : "#b67b50"}
                                                />
                                            ))}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </div>

                        <ul className="sm-row-list">
                            {painRecords.map(entry => {
                                const p = entry.pain;
                                const isHighConcern = p.trend === "worsening" || p.persistent === true;
                                return (
                                    <li key={entry.id} className="sm-row-item">
                                        <div>
                                            <div className="sm-pill-group">
                                                <HeartPulse size={15} color="#922c20" aria-hidden="true" />
                                                <strong>
                                                    {p.location.region} ({p.location.side}) — {p.intensity}/10
                                                </strong>
                                                <span
                                                    className={`sm-pill ${
                                                        isHighConcern ? "sm-pill--scarlet" : "sm-pill--amber"
                                                    }`}
                                                >
                                                    Trend: {p.trend}
                                                </span>
                                                {p.persistent && (
                                                    <span className="sm-pill sm-pill--scarlet">Persistent</span>
                                                )}
                                            </div>
                                            <div className="sm-kpi-sub" style={{ marginTop: "6px" }}>
                                                Duration: {p.duration_hours !== null ? `${p.duration_hours} h` : "Unavailable"} ·
                                                Measured: {formatUtcShort(p.measured_at)} · {p.data_mode.toUpperCase()}
                                            </div>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
            </div>

            {onSubmitCheckIn && (
                <details className="sm-details">
                    <summary className="sm-details-summary">
                        <span className="sm-kpi-label">Daily Symptom Check-In (POST /api/pain + Safety Gate)</span>
                        <ChevronDown size={15} className="sm-details-chevron" aria-hidden="true" />
                    </summary>
                    <div className="sm-details-body">
                        <form onSubmit={handleCheckInSubmit} className="sm-subsection">
                            <BodyPainMap
                                selectedRegion={draft.region}
                                onSelectRegion={(region, side) =>
                                    setDraft(prev => ({ ...prev, region, side }))
                                }
                            />
                            <div className="sm-form-grid">
                                <label className="sm-field">
                                    <span className="sm-kpi-label">Affected Region</span>
                                    <input
                                        type="text"
                                        className="sm-input"
                                        value={draft.region}
                                        onChange={event =>
                                            setDraft(prev => ({ ...prev, region: event.target.value }))
                                        }
                                        required
                                    />
                                </label>

                                <label className="sm-field">
                                    <span className="sm-kpi-label">Side</span>
                                    <select
                                        className="sm-select sm-select--paper"
                                        value={draft.side}
                                        onChange={event =>
                                            setDraft(prev => ({ ...prev, side: event.target.value as Side }))
                                        }
                                    >
                                        <option value="left">Left</option>
                                        <option value="right">Right</option>
                                        <option value="bilateral">Bilateral</option>
                                        <option value="midline">Midline</option>
                                        <option value="unknown">Unknown</option>
                                    </select>
                                </label>

                                <label className="sm-field">
                                    <span className="sm-kpi-label">Pain Intensity: {draft.intensity}/10</span>
                                    <input
                                        type="range"
                                        min={0}
                                        max={10}
                                        step={1}
                                        className="sm-scrubber"
                                        value={draft.intensity}
                                        onChange={event =>
                                            setDraft(prev => ({
                                                ...prev,
                                                intensity: Number(event.target.value),
                                            }))
                                        }
                                    />
                                </label>

                                <label className="sm-field">
                                    <span className="sm-kpi-label">Symptom Trend</span>
                                    <select
                                        className="sm-select sm-select--paper"
                                        value={draft.trend}
                                        onChange={event =>
                                            setDraft(prev => ({
                                                ...prev,
                                                trend: event.target.value as PainTrend,
                                            }))
                                        }
                                    >
                                        <option value="improving">Improving</option>
                                        <option value="unchanged">Unchanged</option>
                                        <option value="worsening">Worsening</option>
                                        <option value="unknown">Unknown</option>
                                    </select>
                                </label>

                                <label className="sm-field">
                                    <span className="sm-kpi-label">Duration (Hours)</span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={8760}
                                        className="sm-input"
                                        value={draft.durationHours ?? ""}
                                        onChange={event => {
                                            const raw = event.target.value.trim();
                                            setDraft(prev => ({
                                                ...prev,
                                                durationHours: raw === "" ? null : Number(raw),
                                            }));
                                        }}
                                    />
                                </label>

                                <div className="sm-field" style={{ justifyContent: "flex-end" }}>
                                    <label className="sm-check-box">
                                        <input
                                            type="checkbox"
                                            checked={draft.persistent}
                                            onChange={event =>
                                                setDraft(prev => ({
                                                    ...prev,
                                                    persistent: event.target.checked,
                                                }))
                                            }
                                        />
                                        <span>Persistent symptoms</span>
                                    </label>
                                </div>
                            </div>

                            {checkInStatusMessage && (
                                <div className="sm-callout" role="status">
                                    {checkInStatusMessage}
                                </div>
                            )}

                            <div className="sm-action-row">
                                <button
                                    type="submit"
                                    className="sm-btn sm-btn--primary"
                                    disabled={submittingCheckIn}
                                >
                                    <PlusCircle size={15} aria-hidden="true" />
                                    <span>
                                        {submittingCheckIn ? "Logging & Checking Safety..." : "Log Symptom Check-In"}
                                    </span>
                                </button>
                                <span className="sm-kpi-sub">
                                    Persistent or worsening pain immediately triggers a safety hold over coaching.
                                </span>
                            </div>
                        </form>
                    </div>
                </details>
            )}

            <div className="sm-subsection sm-subsection--divided">
                <span className="sm-kpi-label">
                    Optional Wearable &amp; Recovery Snapshot
                </span>
                {wearable === null ? (
                    <div className="sm-callout">
                        <strong>Camera-only mode active:</strong> No wearable device is connected. Core
                        movement screening, coaching, and safety checks operate normally without
                        smartwatch hardware.
                    </div>
                ) : (
                    <div className="sm-subsection">
                        <div className="sm-meta-grid">
                            <div className="sm-meta-cell">
                                <span className="sm-kpi-label">Source</span>
                                <div className="sm-meta-value">
                                    {wearable.source.name ?? `${wearable.source.kind} snapshot`}
                                </div>
                                <div className="sm-meta-timestamp">{wearable.data_mode.toUpperCase()}</div>
                            </div>
                            <div className="sm-meta-cell">
                                <span className="sm-kpi-label">Steps</span>
                                <div className="sm-meta-value">
                                    {wearable.steps !== null ? wearable.steps.toLocaleString() : "Unavailable"}
                                </div>
                            </div>
                            <div className="sm-meta-cell">
                                <span className="sm-kpi-label">Activity</span>
                                <div className="sm-meta-value">
                                    {formatDuration(wearable.activity_seconds)}
                                </div>
                            </div>
                            <div className="sm-meta-cell">
                                <span className="sm-kpi-label">Sleep</span>
                                <div className="sm-meta-value sm-meta-value--amber">
                                    {formatDuration(wearable.sleep_seconds)}
                                </div>
                            </div>
                            <div className="sm-meta-cell">
                                <span className="sm-kpi-label">Heart Rate</span>
                                <div className="sm-meta-value">
                                    {wearable.heart_rate_bpm !== null
                                        ? `${wearable.heart_rate_bpm} bpm`
                                        : "Unavailable"}
                                </div>
                            </div>
                            <div className="sm-meta-cell">
                                <span className="sm-kpi-label">Recovery Index</span>
                                <div className="sm-meta-value">
                                    {wearable.recovery_indicator !== null
                                        ? wearable.recovery_indicator
                                        : "Unavailable"}
                                </div>
                            </div>
                        </div>
                        <div className="sm-kpi-sub">
                            Snapshot timestamp: {formatUtcShort(wearable.measured_at)} · Supplementary context
                            only (never claims native live smartwatch sync).
                        </div>
                    </div>
                )}
            </div>
        </section>
    );
}
