import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
    deriveVoiceOutcome,
    enqueueVoiceCue,
    isAudioPlayable,
} from "../src/features/voice/voiceModel.ts";
import type { VoiceCueItem } from "../src/features/voice/types.ts";
import type { VoiceResult } from "../src/types/contracts.ts";

const coachingFixtures = JSON.parse(
    readFileSync(new URL("../../contracts/fixtures/coaching.json", import.meta.url), "utf-8"),
).cases as Record<string, { value: unknown }>;

const voiceAvailable = coachingFixtures.voice_coaching.value as VoiceResult;
const voiceHold = coachingFixtures.coaching_hold.value as VoiceResult;
const voiceFallback = coachingFixtures.provider_unavailable.value as VoiceResult;

test("urgent cue cancels queued routine cues immediately and jumps to the front", () => {
    const routine1: VoiceCueItem = {
        id: "1",
        text: "Control your descent.",
        priority: "routine",
        language: "en-US",
        createdAt: "2026-01-15T12:00:00Z",
    };
    const routine2: VoiceCueItem = {
        id: "2",
        text: "Drive through both heels.",
        priority: "routine",
        language: "en-US",
        createdAt: "2026-01-15T12:00:01Z",
    };
    const urgent: VoiceCueItem = {
        id: "3",
        text: "Discomfort reported. Stop activity.",
        priority: "urgent",
        language: "en-US",
        createdAt: "2026-01-15T12:00:02Z",
    };

    const withRoutines = enqueueVoiceCue(enqueueVoiceCue([], routine1), routine2);
    assert.equal(withRoutines.length, 2);
    // Duplicate routine cue is not re-queued
    assert.equal(enqueueVoiceCue(withRoutines, routine1).length, 2);

    const interrupted = enqueueVoiceCue(withRoutines, urgent);
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0].priority, "urgent");
    assert.equal(interrupted[0].text, urgent.text);

    // Routine cues are ignored while an urgent cue is active
    assert.equal(enqueueVoiceCue(interrupted, routine1).length, 1);
});

test("safety hold blocks voice playback even when text is shown", () => {
    const state = deriveVoiceOutcome({
        result: { status: "success", data: voiceHold },
        muted: false,
        optedIn: true,
        browserSpeechSupported: true,
    });
    assert.equal(state.outcome, "blocked");
    assert.equal(state.playbackMode, "blocked");
    assert.equal(state.isHeld, true);
    assert.equal(state.audio, null);
    assert.equal(state.text, "Synthetic safety hold.");
});

test("muted state keeps text visible and suppresses audio playback", () => {
    const state = deriveVoiceOutcome({
        result: { status: "success", data: voiceAvailable },
        muted: true,
        optedIn: true,
        browserSpeechSupported: true,
    });
    assert.equal(state.outcome, "available");
    assert.equal(state.playbackMode, "muted");
    assert.equal(state.text, "Synthetic response.");
});

test("provider fallback and null/example.invalid audio fall back to text-only or browser speech", () => {
    const textOnlyFallback = deriveVoiceOutcome({
        result: { status: "success", data: voiceFallback },
        muted: false,
        optedIn: false,
        browserSpeechSupported: true,
    });
    assert.equal(textOnlyFallback.outcome, "fallback");
    assert.equal(textOnlyFallback.playbackMode, "text_only");
    assert.equal(textOnlyFallback.policyVersion, "fixture-1");
    assert.equal(textOnlyFallback.failureMessage, "Synthetic provider outage.");

    const browserFallback = deriveVoiceOutcome({
        result: { status: "success", data: voiceFallback },
        muted: false,
        optedIn: true,
        browserSpeechSupported: true,
    });
    assert.equal(browserFallback.playbackMode, "browser_speech");

    // example.invalid fixture URLs are never treated as live playable audio
    assert.equal(
        isAudioPlayable(
            {
                url: "https://example.invalid/fixture.mp3",
                media_type: "audio/mpeg",
                duration_seconds: 3,
                expires_at: "2026-01-15T12:05:00Z",
            },
            "2026-01-15T12:00:00Z",
        ),
        false,
    );
    assert.equal(
        isAudioPlayable(
            {
                url: "https://cdn.safemove.local/audio.mp3",
                media_type: "audio/mpeg",
                duration_seconds: 3,
                expires_at: "2026-01-15T12:05:00Z",
            },
            "2026-01-15T12:00:00Z",
        ),
        true,
    );
    assert.equal(
        isAudioPlayable(
            {
                url: "https://cdn.safemove.local/audio.mp3",
                media_type: "audio/mpeg",
                duration_seconds: 3,
                expires_at: "2026-01-15T12:05:00Z",
            },
            "2026-01-15T12:10:00Z",
        ),
        false,
    );
});

test("network timeout preserves safe text fallback message", () => {
    const timeoutState = deriveVoiceOutcome({
        result: { status: "unavailable", reason: "timeout" },
        muted: false,
        optedIn: true,
        browserSpeechSupported: true,
    });
    assert.equal(timeoutState.outcome, "error");
    assert.equal(timeoutState.playbackMode, "text_only");
    assert.match(timeoutState.text, /timed out/i);
});
