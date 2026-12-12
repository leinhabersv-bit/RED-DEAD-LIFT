import { ChevronDown, Download, FileText } from "lucide-react";
import type { ApiResult } from "../../../services/api-client.ts";
import type { AssessmentReport, IntegrationStatus } from "../../../types/contracts.ts";
import {
    buildReportExportJson,
    describeApiFailure,
    formatConfidence,
    formatUtcShort,
} from "../dashboardModel.ts";

interface ReportAndStatusPanelProps {
    reportResult: ApiResult<AssessmentReport>;
    integrationsResult: ApiResult<IntegrationStatus>;
}

export function ReportAndStatusPanel({
    reportResult,
    integrationsResult,
}: ReportAndStatusPanelProps) {
    const reportFailure = describeApiFailure(reportResult, "Assessment report");
    const integrationsFailure = describeApiFailure(integrationsResult, "Provider status");

    const report = reportResult.status === "success" ? reportResult.data : null;
    const capabilities =
        integrationsResult.status === "success" ? integrationsResult.data.capabilities : [];

    function handleExportJson() {
        if (!report) return;
        const json = buildReportExportJson(report);
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `safemove-report-${report.movement}-${report.id.slice(0, 8)}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
    }

    return (
        <section className="sm-card sm-card--ledger" aria-label="Assessment report and provider capabilities">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">DOC-CONNECT &amp; CAPABILITY TELEMETRY</span>
                    <h2 className="sm-card-title">Consultation Report &amp; Integrations</h2>
                </div>
                {report && (
                    <span className="sm-pill sm-pill--amber">{report.data_mode.toUpperCase()} REPORT</span>
                )}
            </div>

            {reportFailure ? (
                <div className="sm-callout sm-callout--danger" role="status">
                    {reportFailure}
                </div>
            ) : !report ? (
                <div className="sm-empty">Assessment report unavailable.</div>
            ) : (
                <div className="sm-subsection">
                    <div className="sm-report-summary">
                        <span className="sm-report-summary-title">
                            <FileText size={16} color="#922c20" aria-hidden="true" />
                            <span>{report.summary}</span>
                        </span>
                        <span className="sm-meta-timestamp">
                            {report.movement.toUpperCase()} · {formatUtcShort(report.generated_at)}
                        </span>
                    </div>

                    {report.findings.length > 0 && (
                        <div className="sm-subsection">
                            <span className="sm-kpi-label">
                                Observable Findings
                            </span>
                            <ul className="sm-row-list">
                                {report.findings.map(finding => (
                                    <li key={finding.id} className="sm-row-item">
                                        <div>
                                            <div className="sm-pill-group">
                                                <span className="sm-pill">{finding.category}</span>
                                                <strong style={{ color: "var(--sm-white)" }}>
                                                    {finding.observation}
                                                </strong>
                                            </div>
                                            <div className="sm-callout-body">
                                                {finding.explanation}
                                            </div>
                                        </div>
                                        <span className="sm-meta-timestamp">
                                            Confidence: {formatConfidence(finding.confidence)} · {finding.origin}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {report.limitations.length > 0 && (
                        <div className="sm-kpi-sub">
                            <strong style={{ color: "var(--sm-amber)" }}>Limitations:</strong>{" "}
                            {report.limitations.join(" · ")}
                        </div>
                    )}

                    <div className="sm-action-row">
                        <button type="button" className="sm-btn sm-btn--amber" onClick={handleExportJson}>
                            <Download size={14} aria-hidden="true" />
                            <span>Export Record (JSON)</span>
                        </button>

                        {report.pdf ? (
                            <a
                                className="sm-btn sm-btn--primary"
                                href={report.pdf.url}
                                target="_blank"
                                rel="noopener noreferrer"
                            >
                                Download PDF
                            </a>
                        ) : (
                            <span className="sm-pill">PDF Unavailable (Mock JSON Mode)</span>
                        )}
                    </div>
                </div>
            )}

            <details className="sm-details" open>
                <summary className="sm-details-summary">
                    <span className="sm-kpi-label">External Provider Capabilities</span>
                    <ChevronDown size={15} className="sm-details-chevron" aria-hidden="true" />
                </summary>
                <div className="sm-details-body">
                    {integrationsFailure ? (
                        <div className="sm-callout sm-callout--danger" role="status">
                            {integrationsFailure}
                        </div>
                    ) : capabilities.length === 0 ? (
                        <div className="sm-empty">No integration capability diagnostics returned.</div>
                    ) : (
                        <div className="sm-cap-grid">
                            {capabilities.map(cap => {
                                const isUp = cap.availability === "available";
                                return (
                                    <div key={cap.capability} className="sm-cap-item">
                                        <div className="sm-cap-info">
                                            <div className="sm-cap-name">
                                                <span
                                                    className={`sm-status-dot ${
                                                        isUp ? "sm-status-dot--up" : "sm-status-dot--down"
                                                    }`}
                                                    aria-hidden="true"
                                                />
                                                <span className="sm-kpi-label">{cap.capability}</span>
                                            </div>
                                            <span className="sm-kpi-sub">
                                                {cap.provider_name ?? "No provider"}
                                                {cap.failure ? ` · ${cap.failure.message}` : ""}
                                            </span>
                                        </div>
                                        <span
                                            className={`sm-pill ${
                                                isUp ? "sm-pill--ok" : "sm-pill--scarlet"
                                            }`}
                                        >
                                            {cap.availability}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </details>
        </section>
    );
}
