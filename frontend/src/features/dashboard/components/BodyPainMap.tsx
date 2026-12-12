import { useState } from "react";
import type { Side } from "../../../types/contracts.ts";
import { BODY_REGIONS } from "../dashboardModel.ts";

interface BodyPainMapProps {
    selectedRegion: string;
    selectedRegions?: readonly string[];
    onSelectRegion: (region: string, side: Side) => void;
}

export function BodyPainMap({ selectedRegion, selectedRegions, onSelectRegion }: BodyPainMapProps) {
    const [view, setView] = useState<"front" | "back">("front");
    const visibleRegions = BODY_REGIONS.filter(item => item.view === "both" || item.view === view);

    return (
        <div className="sm-bodymap-wrap" aria-label="Interactive anatomical pain map">
            <div className="sm-bodymap-stage">
                <div className="sm-pill-group" style={{ width: "100%", justifyContent: "center" }}>
                    <button
                        type="button"
                        className={`sm-chip ${view === "front" ? "sm-chip--active" : ""}`}
                        aria-pressed={view === "front"}
                        onClick={() => setView("front")}
                    >
                        Front
                    </button>
                    <button
                        type="button"
                        className={`sm-chip ${view === "back" ? "sm-chip--active" : ""}`}
                        aria-pressed={view === "back"}
                        onClick={() => setView("back")}
                    >
                        Back
                    </button>
                </div>

                <svg
                    viewBox="0 0 140 206"
                    width="136"
                    height="200"
                    role="img"
                    aria-label={`${view} anatomical body map`}
                >
                    {/* Frontier parchment silhouette */}
                    <circle cx="70" cy="18" r="12" fill="#e8d4b4" stroke="#8c6239" strokeWidth="1.5" />
                    <path
                        d="M50 42 L90 42 L96 98 L88 190 L76 190 L72 118 L68 118 L64 190 L52 190 L44 98 Z"
                        fill="#e8d4b4"
                        stroke="#8c6239"
                        strokeWidth="1.5"
                    />
                    <path
                        d="M46 44 L28 96 L36 100 L50 62"
                        fill="#e8d4b4"
                        stroke="#8c6239"
                        strokeWidth="1.4"
                    />
                    <path
                        d="M94 44 L112 96 L104 100 L90 62"
                        fill="#e8d4b4"
                        stroke="#8c6239"
                        strokeWidth="1.4"
                    />

                    {/* Clickable anatomical markers */}
                    {visibleRegions.map(item => {
                        const isSelected =
                            (selectedRegions ?? [selectedRegion]).some(region => region.toLowerCase() === item.region.toLowerCase());
                        return (
                            <g
                                key={item.id}
                                role="button"
                                tabIndex={0}
                                aria-label={`Select ${item.region}`}
                                aria-pressed={isSelected}
                                style={{ cursor: "pointer" }}
                                onClick={() => onSelectRegion(item.region, item.side)}
                                onKeyDown={event => {
                                    if (event.key === "Enter" || event.key === " ") {
                                        event.preventDefault();
                                        onSelectRegion(item.region, item.side);
                                    }
                                }}
                            >
                                <circle
                                    cx={item.cx}
                                    cy={item.cy}
                                    r={isSelected ? 8 : 6}
                                    fill={isSelected ? "#922c20" : "#fff8e7"}
                                    stroke={isSelected ? "#2e1912" : "#922c20"}
                                    strokeWidth="2"
                                />
                            </g>
                        );
                    })}
                </svg>
                <span className="sm-meta-timestamp">{view.toUpperCase()} VIEW</span>
            </div>

            <div className="sm-subsection">
                <span className="sm-kpi-label">PAIN-MAP · Where does it hurt?</span>
                <div className="sm-chip-grid">
                    {visibleRegions.map(item => {
                        const isSelected =
                            (selectedRegions ?? [selectedRegion]).some(region => region.toLowerCase() === item.region.toLowerCase());
                        return (
                            <button
                                key={item.id}
                                type="button"
                                className={`sm-chip ${isSelected ? "sm-chip--active" : ""}`}
                                aria-pressed={isSelected}
                                onClick={() => onSelectRegion(item.region, item.side)}
                            >
                                {item.label}
                            </button>
                        );
                    })}
                </div>
                <span className="sm-kpi-sub">
                    Selected: <strong>{selectedRegions ? selectedRegions.join(", ") || "None" : selectedRegion || "None"}</strong>.
                </span>
            </div>
        </div>
    );
}
