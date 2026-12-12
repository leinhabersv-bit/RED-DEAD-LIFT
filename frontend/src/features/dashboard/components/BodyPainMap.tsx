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
        <div className="sm-bodymap-wrap p4-anatomy" aria-label="Interactive anatomical pain map">
            <div className="sm-bodymap-stage">
                <div className="sm-pill-group p4-map-toggle">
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
                    role="group"
                    aria-label={`${view} anatomical body map`}
                >
                    {/* Stylized anatomical outline. Markers retain the original region coordinates. */}
                    <g fill="#c7aa83" stroke="#5f4431" strokeWidth="1.25" strokeLinejoin="round">
                        <ellipse cx="70" cy="18" rx="11" ry="13" />
                        <path d="M64 30 63 37 49 42 Q43 44 40 52 L29 77 21 101 Q19 106 24 108 L30 105 39 82 49 64 48 84 51 103 47 138 47 151 50 184 47 196 Q47 200 57 199 L63 195 65 165 65 145 70 118 75 145 75 165 77 195 83 199 Q93 200 93 196 L90 184 93 151 93 138 89 103 92 84 91 64 101 82 110 105 116 108 Q121 106 119 101 L111 77 100 52 Q97 44 91 42 L77 37 76 30Z" />
                    </g>
                    <g fill="none" stroke="#806345" strokeWidth="1" opacity=".8" pointerEvents="none">
                        {view === "front" ? <path d="M70 44V83 M52 54Q60 48 70 53Q80 48 88 54 M52 77Q60 83 70 79Q80 83 88 77 M54 97Q62 104 70 104Q78 104 86 97 M54 114 56 138 M86 114 84 138 M55 154 57 180 M85 154 83 180" /> :
                            <path d="M70 41V106 M52 49 60 68 70 72 80 68 88 49 M52 91Q70 83 88 91 M55 111 56 139 M85 111 84 139 M55 154 57 180 M85 154 83 180" />}
                    </g>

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
                                <circle cx={view === "front" ? 140 - item.cx : item.cx} cy={item.cy} r={10} fill="transparent" />
                                <circle
                                    cx={view === "front" ? 140 - item.cx : item.cx}
                                    cy={item.cy}
                                    r={isSelected ? 7 : 5}
                                    fill={isSelected ? "#a91e20" : "#f4e8d0"}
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
                <span className="sm-kpi-label">Select discomfort locations</span>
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
                                {item.region}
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
