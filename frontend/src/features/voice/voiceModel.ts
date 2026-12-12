import type { AudioMetadata } from "../../types/contracts.ts";
import { describeApiFailure } from "../dashboard/dashboardModel.ts";
import type {
    DerivedVoiceState,
    VoiceCueItem,
    VoiceInputBundle,
    VoicePlaybackMode,
} from "./types.ts";

export const SUPPORTED_LANGUAGES: ReadonlyArray<{ tag: string; label: string }> = [
    { tag: "en-US", label: "English (US)" },
    { tag: "en-IN", label: "English (India)" },
    { tag: "en-GB", label: "English (UK)" },
    { tag: "es-ES", label: "Español (ES)" },
];

export const QUICK_ASSISTANT_PROMPTS: ReadonlyArray<string> = [
    "Why was my knee flagged?",
    "What should I improve?",
    "What should I practice today?",
    "Am I improving?",
    "Can I return to competitive sport?",
];

/**
 * Priority cue queue rule (P4 addendum):
 * - Urgent cues cancel any queued routine cues immediately and jump to the front.
 * - Routine cues never overlap or duplicate the exact same queued prompt.
 */
export function enqueueVoiceCue(
    queue: ReadonlyArray<VoiceCueItem>,
    incoming: VoiceCueItem,
): ReadonlyArray<VoiceCueItem> {
    if (incoming.priority === "urgent") {
        const remainingUrgent = queue.filter(
            item => item.priority === "urgent" && item.text !== incoming.text,
        );
        return [incoming, ...remainingUrgent];
    }
    if (queue.some(item => item.priority === "urgent")) {
        return queue;
    }
    if (queue.some(item => item.text === incoming.text && item.language === incoming.language)) {
        return queue;
    }
    return [...queue, incoming];
}

export function isAudioPlayable(
    audio: AudioMetadata | null,
    nowIso = new Date().toISOString(),
): boolean {
    if (!audio) return false;
    if (!audio.url.startsWith("https://")) return false;
    // Example/test placeholder URLs are not real playable media assets.
    if (audio.url.includes("example.invalid")) return false;
    return Date.parse(audio.expires_at) > Date.parse(nowIso);
}

export function deriveVoiceOutcome({
    result,
    muted,
    optedIn,
    browserSpeechSupported,
    nowIso,
}: VoiceInputBundle): DerivedVoiceState {
    if (!result) {
        return {
            outcome: "idle",
            playbackMode: muted ? "muted" : "text_only",
            isHeld: false,
            text: "Voice coach ready. Opt in for spoken cues or send a prompt below.",
            audio: null,
            safety: null,
            conversationId: null,
            failureMessage: null,
            policyVersion: null,
            provenanceLabel: "Ready",
        };
    }

    if (result.status === "cancelled") {
        return {
            outcome: "idle",
            playbackMode: "text_only",
            isHeld: false,
            text: "Voice request cancelled.",
            audio: null,
            safety: null,
            conversationId: null,
            failureMessage: null,
            policyVersion: null,
            provenanceLabel: "Cancelled",
        };
    }

    if (result.status !== "success") {
        const failureMessage = describeApiFailure(result, "Voice coaching");
        return {
            outcome: "error",
            playbackMode: "text_only",
            isHeld: false,
            text: failureMessage ?? "Voice service unavailable. Continue using visual text cues.",
            audio: null,
            safety: null,
            conversationId: null,
            failureMessage,
            policyVersion: null,
            provenanceLabel: "Unavailable",
        };
    }

    const payload = result.data;

    if (payload.outcome === "blocked") {
        return {
            outcome: "blocked",
            playbackMode: "blocked",
            isHeld: true,
            text: payload.message,
            audio: null,
            safety: payload.safety,
            conversationId: null,
            failureMessage: null,
            policyVersion: null,
            provenanceLabel: `Safety hold (${payload.safety.status})`,
        };
    }

    if (payload.outcome === "fallback") {
        const playbackMode: VoicePlaybackMode = muted
            ? "muted"
            : optedIn && browserSpeechSupported
              ? "browser_speech"
              : "text_only";
        return {
            outcome: "fallback",
            playbackMode,
            isHeld: false,
            text: payload.message,
            audio: null,
            safety: payload.safety,
            conversationId: null,
            failureMessage: payload.failure.message,
            policyVersion: payload.provenance.policy_version,
            provenanceLabel: `Text-only fallback · ${payload.provenance.policy_version}`,
        };
    }

    const playableAudio = isAudioPlayable(payload.audio, nowIso);
    let playbackMode: VoicePlaybackMode = "text_only";
    if (muted) {
        playbackMode = "muted";
    } else if (optedIn && playableAudio) {
        playbackMode = "provider_audio";
    } else if (optedIn && browserSpeechSupported) {
        playbackMode = "browser_speech";
    }

    return {
        outcome: "available",
        playbackMode,
        isHeld: false,
        text: payload.text,
        audio: payload.audio,
        safety: payload.safety,
        conversationId: payload.conversation_id,
        failureMessage: null,
        policyVersion: payload.provenance.policy_version,
        provenanceLabel: `${payload.provenance.source} · ${payload.provenance.model_version ?? "v1"}`,
    };
}
