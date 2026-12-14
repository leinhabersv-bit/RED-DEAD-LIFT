interface VoiceCueDetail {
  cueId: string;
  text: string;
  priority: 'routine' | 'urgent';
}

export interface BrowserSpeechOptions {
  lang?: 'en' | 'es';
  rate?: number;
  pitch?: number;
  preferLocalOnly?: boolean;
  interrupt?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
}

const NEURAL_NATURAL_PATTERNS = [
  /microsoft\s+(aria|jenny|ava|emma|andrew|brian|guy|sonia|libby|ryan|natasha|clara).*natural/i,
  /\bnatural\b/i,
  /google us english/i,
  /google uk english female/i,
  /google uk english male/i,
  /\b(samantha|karen|moira|tessa|allison|serena|ava|daniel)\b/i,
];

const ROBOTIC_LEGACY_PATTERN = /\b(microsoft\s+(david|zira|mark|george|hazel|susan|heera|ravi)|espeak|festival)\b/i;

let activeUtterance: SpeechSynthesisUtterance | null = null;
let activeSpeaking = false;
let activeSessionId = 0;
let pendingChunks: string[] = [];
let activeOptions: BrowserSpeechOptions = {};
let queuedRoutineCue: { text: string; options: BrowserSpeechOptions } | null = null;
let pendingSpeakTimer: number | null = null;
let watchdogTimer: number | null = null;
let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesSubscribed = false;
let preferredVoiceName: string | null = null;

function clearTimers(): void {
  if (pendingSpeakTimer !== null) {
    window.clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  if (watchdogTimer !== null) {
    window.clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

function refreshVoiceCache(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const voices = window.speechSynthesis.getVoices();
  if (voices.length) cachedVoices = voices;
  return cachedVoices;
}

export function rankCoachVoice(voice: Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'localService'>, lang: 'en' | 'es' = 'en'): number {
  let score = 0;
  const vLang = voice.lang.toLowerCase();
  if (vLang === (lang === 'es' ? 'es-es' : 'en-us')) score += 25;
  else if (vLang.startsWith(lang)) score += 15;
  else return -100;

  if (lang === 'en') {
    for (let i = 0; i < NEURAL_NATURAL_PATTERNS.length; i += 1) {
      if (NEURAL_NATURAL_PATTERNS[i].test(voice.name)) {
        score += 120 - i * 10;
        break;
      }
    }
  } else if (/natural|google|monica|paulina|elena|helena/i.test(voice.name)) {
    score += 90;
  }

  if (ROBOTIC_LEGACY_PATTERN.test(voice.name)) {
    score -= 60;
  }

  // Online neural voices sound significantly more human than legacy OS SAPI voices.
  if (!voice.localService && !ROBOTIC_LEGACY_PATTERN.test(voice.name)) {
    score += 18;
  }
  return score;
}

export function listCoachVoices(lang: 'en' | 'es' = 'en'): SpeechSynthesisVoice[] {
  const voices = refreshVoiceCache();
  return voices
    .filter((voice) => voice.lang.toLowerCase().startsWith(lang))
    .sort((a, b) => rankCoachVoice(b, lang) - rankCoachVoice(a, lang));
}

export function setPreferredVoiceName(name: string | null): void {
  preferredVoiceName = name && name.trim() ? name.trim() : null;
}

export function getPreferredVoiceName(): string | null {
  return preferredVoiceName;
}

export function selectCoachVoice(
  lang: 'en' | 'es' = 'en',
  preferLocalOnly = false,
): SpeechSynthesisVoice | null {
  const voices = refreshVoiceCache();
  if (!voices.length) return null;

  if (preferredVoiceName) {
    const exact = voices.find((voice) => voice.name === preferredVoiceName);
    if (exact && (!preferLocalOnly || exact.localService)) return exact;
  }

  const matchingLang = voices.filter((voice) => voice.lang.toLowerCase().startsWith(lang));
  const localLang = matchingLang.filter((voice) => voice.localService);
  const pool = preferLocalOnly
    ? (localLang.length ? localLang : matchingLang)
    : (matchingLang.length ? matchingLang : voices);

  if (!pool.length) return null;
  const sorted = [...pool].sort((a, b) => rankCoachVoice(b, lang) - rankCoachVoice(a, lang));
  return sorted[0] ?? null;
}

export function splitIntoNaturalSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= 150) return [cleaned];

  const rawSentences = cleaned.match(/[^.!?]+[.!?]*/g) ?? [cleaned];
  const chunks: string[] = [];
  let buffer = '';

  for (const part of rawSentences) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!buffer) {
      buffer = trimmed;
    } else if (buffer.length + 1 + trimmed.length <= 165) {
      buffer = `${buffer} ${trimmed}`;
    } else {
      chunks.push(buffer);
      buffer = trimmed;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks.length ? chunks : [cleaned];
}

export function isVoiceSpeaking(): boolean {
  if (activeSpeaking || pendingSpeakTimer !== null) return true;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      return window.speechSynthesis.speaking || window.speechSynthesis.pending;
    } catch {
      return false;
    }
  }
  return false;
}

export function stopBrowserSpeech(): void {
  activeSessionId += 1;
  clearTimers();
  activeUtterance = null;
  activeSpeaking = false;
  pendingChunks = [];
  queuedRoutineCue = null;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore speech synthesis cancel errors on unsupported browsers.
    }
  }
}

function finishSessionAndDrain(sessionId: number, notifyEnd: boolean): void {
  if (sessionId !== activeSessionId) return;
  clearTimers();
  activeUtterance = null;
  activeSpeaking = false;
  pendingChunks = [];
  const doneCb = activeOptions.onEnd;
  activeOptions = {};
  if (notifyEnd) doneCb?.();

  if (queuedRoutineCue) {
    const next = queuedRoutineCue;
    queuedRoutineCue = null;
    pendingSpeakTimer = window.setTimeout(() => {
      pendingSpeakTimer = null;
      speakBrowserText(next.text, { ...next.options, interrupt: true });
    }, 120);
  }
}

function speakNextChunk(sessionId: number, isFirstChunk: boolean): void {
  if (sessionId !== activeSessionId) return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    finishSessionAndDrain(sessionId, false);
    return;
  }

  const chunk = pendingChunks.shift();
  if (!chunk) {
    finishSessionAndDrain(sessionId, true);
    return;
  }

  const synth = window.speechSynthesis;
  const lang = activeOptions.lang ?? 'en';

  try {
    if (synth.paused) synth.resume();
    const utterance = new SpeechSynthesisUtterance(chunk);
    const voice = selectCoachVoice(lang, activeOptions.preferLocalOnly ?? false);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || (lang === 'es' ? 'es-ES' : 'en-US');
    utterance.rate = activeOptions.rate ?? 0.94;
    utterance.pitch = activeOptions.pitch ?? 1.02;
    utterance.volume = 1.0;

    activeUtterance = utterance;
    activeSpeaking = true;

    const advance = () => {
      if (sessionId !== activeSessionId || activeUtterance !== utterance) return;
      clearTimers();
      activeUtterance = null;
      if (pendingChunks.length > 0) {
        pendingSpeakTimer = window.setTimeout(() => {
          pendingSpeakTimer = null;
          speakNextChunk(sessionId, false);
        }, 70);
      } else {
        finishSessionAndDrain(sessionId, true);
      }
    };

    utterance.onstart = () => {
      if (sessionId !== activeSessionId) return;
      if (isFirstChunk) activeOptions.onStart?.();
    };
    utterance.onend = advance;
    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      if (sessionId !== activeSessionId) return;
      // Interrupted/canceled errors happen on intentional preemption — do not treat as fatal.
      if (event.error === 'interrupted' || event.error === 'canceled') return;
      clearTimers();
      activeUtterance = null;
      activeSpeaking = false;
      pendingChunks = [];
      const errCb = activeOptions.onError;
      activeOptions = {};
      errCb?.();
      if (queuedRoutineCue) {
        const next = queuedRoutineCue;
        queuedRoutineCue = null;
        pendingSpeakTimer = window.setTimeout(() => {
          pendingSpeakTimer = null;
          speakBrowserText(next.text, { ...next.options, interrupt: true });
        }, 120);
      }
    };

    // Watchdog guards against Chromium silently dropping onend on longer utterances.
    const estimatedMs = Math.max(4500, Math.round((chunk.length * 105) / Math.max(0.75, utterance.rate)));
    watchdogTimer = window.setTimeout(() => {
      if (sessionId !== activeSessionId || activeUtterance !== utterance) return;
      try {
        if (!synth.speaking && !synth.pending) {
          advance();
        } else if (synth.paused) {
          synth.resume();
        }
      } catch {
        advance();
      }
    }, estimatedMs);

    synth.speak(utterance);
  } catch {
    activeUtterance = null;
    activeSpeaking = false;
    pendingChunks = [];
    activeOptions.onError?.();
  }
}

export function speakBrowserText(text: string, options: BrowserSpeechOptions = {}): boolean {
  const cleaned = text.trim();
  if (
    !cleaned ||
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    !('SpeechSynthesisUtterance' in window)
  ) {
    return false;
  }

  const interrupt = options.interrupt ?? true;
  if (!interrupt && isVoiceSpeaking()) {
    // Queue as the single latest next cue so the current sentence finishes cleanly without breaking off.
    queuedRoutineCue = { text: cleaned, options };
    return true;
  }

  const synth = window.speechSynthesis;
  const wasBusy = activeSpeaking || synth.speaking || synth.pending;

  activeSessionId += 1;
  const sessionId = activeSessionId;
  clearTimers();
  activeUtterance = null;
  queuedRoutineCue = null;
  pendingChunks = splitIntoNaturalSentences(cleaned);
  activeOptions = options;
  activeSpeaking = true;

  if (wasBusy) {
    try {
      synth.cancel();
    } catch {
      // Continue attempting speech playback.
    }
    // Chromium on Windows can drop utterances spoken synchronously right after cancel().
    pendingSpeakTimer = window.setTimeout(() => {
      pendingSpeakTimer = null;
      speakNextChunk(sessionId, true);
    }, 55);
  } else {
    speakNextChunk(sessionId, true);
  }
  return true;
}

export function primeVoiceSynthesis(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    refreshVoiceCache();
    if (!voicesSubscribed && 'addEventListener' in window.speechSynthesis) {
      voicesSubscribed = true;
      window.speechSynthesis.addEventListener('voiceschanged', refreshVoiceCache);
    }
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
  } catch {
    // Browser speech synthesis unavailable or blocked.
  }
}

export function registerVoiceListener(): () => void {
  if (typeof window === 'undefined') return () => {};
  primeVoiceSynthesis();

  let lastCueId = '';
  let lastCueText = '';
  let lastCueAt = 0;

  const onCue = (event: Event) => {
    const detail = (event as CustomEvent<VoiceCueDetail>).detail;
    if (!detail?.text) return;

    const now = Date.now();
    const isCountdown = detail.cueId.startsWith('assessment.countdown.');
    const isUrgent = detail.priority === 'urgent';
    const isStart = detail.cueId.endsWith('.start');

    if (
      !isUrgent &&
      !isCountdown &&
      ((detail.cueId === lastCueId && now - lastCueAt < 3000) ||
        (detail.text === lastCueText && now - lastCueAt < 5000))
    ) {
      return;
    }
    lastCueId = detail.cueId;
    lastCueText = detail.text;
    lastCueAt = now;

    // Only urgent cues, countdown numbers, and the "You may start now" start cue interrupt mid-sentence.
    // All other routine coaching cues wait cleanly for the current sentence to finish.
    const shouldInterrupt = isUrgent || isCountdown || isStart;

    speakBrowserText(detail.text, {
      lang: 'en',
      rate: isCountdown ? 1.0 : 0.94,
      pitch: isCountdown ? 1.0 : 1.02,
      interrupt: shouldInterrupt,
    });
  };

  const onStop = () => {
    lastCueId = '';
    lastCueText = '';
    stopBrowserSpeech();
  };

  window.addEventListener('safemove:voice-cue', onCue);
  window.addEventListener('safemove:voice-stop', onStop);

  return () => {
    window.removeEventListener('safemove:voice-cue', onCue);
    window.removeEventListener('safemove:voice-stop', onStop);
    onStop();
  };
}
