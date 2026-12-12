import type { Movement } from "../../types/contracts.ts";

/**
 * Window CustomEvent names matching the Red Dead Lift Frontier P3 -> P4 bridge
 * observed on https://red-dead-lift-frontier.vercel.app/.
 */
export const SAFEMOVE_EVENTS = {
    assessmentComplete: "safemove:assessment-complete",
    voiceCue: "safemove:voice-cue",
    voiceStop: "safemove:voice-stop",
} as const;

export interface AssessmentCompleteDetail {
    assessment_id: string;
    session_id: string;
    movement: Movement;
}

export interface VoiceCueDetail {
    text: string;
    priority?: "routine" | "urgent";
    language?: string;
}

const VALID_MOVEMENTS: ReadonlySet<string> = new Set([
    "squat",
    "lunge",
    "running",
    "jump",
    "deadlift",
]);

export function parseAssessmentCompleteDetail(raw: unknown): AssessmentCompleteDetail | null {
    if (!raw || typeof raw !== "object") return null;
    const obj = raw as Record<string, unknown>;
    if (
        typeof obj.assessment_id !== "string" ||
        typeof obj.session_id !== "string" ||
        typeof obj.movement !== "string" ||
        !VALID_MOVEMENTS.has(obj.movement)
    ) {
        return null;
    }
    return {
        assessment_id: obj.assessment_id,
        session_id: obj.session_id,
        movement: obj.movement as Movement,
    };
}

export function emitAssessmentComplete(detail: AssessmentCompleteDetail): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(SAFEMOVE_EVENTS.assessmentComplete, { detail }));
}

export function emitVoiceCueEvent(detail: VoiceCueDetail): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(SAFEMOVE_EVENTS.voiceCue, { detail }));
}

export function emitVoiceStopEvent(): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(SAFEMOVE_EVENTS.voiceStop));
}
