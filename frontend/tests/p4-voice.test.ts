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

test('Mandy completes each sentence, skips stale cues and lets urgent safety interrupt', async () => {
    const { registerVoiceListener, speakBrowserText, stopBrowserSpeech } = await import('../src/features/voice/voicePlayer.ts');
    type Utterance = { text: string; onend?: () => void };
    const utterances: Utterance[] = [];
    let cancellations = 0;
    const speechSynthesis = {
        getVoices: () => [],
        speak: (utterance: Utterance) => { utterances.push(utterance); },
        cancel: () => { cancellations += 1; },
    };
    const target = Object.assign(new EventTarget(), {
        speechSynthesis, setTimeout, clearTimeout,
        SpeechSynthesisUtterance: class { text: string; constructor(text: string) { this.text = text; } },
    });
    const globals = globalThis as unknown as Record<string, unknown>;
    globals.window = target;
    globals.SpeechSynthesisUtterance = target.SpeechSynthesisUtterance;
    const unregister = registerVoiceListener();
    function cue(cueId: string, text: string, priority = 'routine') {
        target.dispatchEvent(new CustomEvent('safemove:voice-cue', { detail: { cueId, text, priority } }));
    }
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    try {
        let ended = false;
        speakBrowserText('Your knee bend peaked at 1.25 seconds. Watch your return to standing.', { onEnd: () => { ended = true; } });
        cue('assessment.countdown.2', 'Two.');
        cue('assessment.squat.start', 'Start when ready.');
        assert.equal(utterances.length, 1);
        assert.equal(cancellations, 0);
        assert.equal(utterances[0].text, 'Your knee bend peaked at 1.25 seconds.');
        utterances[0].onend?.();
        await wait(150);
        assert.equal(utterances[1].text, 'Watch your return to standing.');
        assert.equal(ended, false);
        utterances[1].onend?.();
        assert.equal(ended, true);
        await wait(210);
        assert.equal(utterances[2].text, 'Start when ready.');
        assert.equal(cancellations, 0);

        let discarded = false;
        speakBrowserText('Old note.', { maxWaitMs: 0, onCancel: () => { discarded = true; } });
        utterances[2].onend?.();
        await wait(210);
        assert.equal(discarded, true);

        speakBrowserText('Another explanation.');
        const stale = utterances.at(-1);
        cue('assessment.discomfort.stop', 'Stop exercising.', 'urgent');
        stale?.onend?.();
        await wait(90);
        assert.equal(cancellations, 1);
        assert.equal(utterances.at(-1)?.text, 'Stop exercising.');
    } finally {
        unregister();
        stopBrowserSpeech();
        delete globals.window;
        delete globals.SpeechSynthesisUtterance;
    }
});
