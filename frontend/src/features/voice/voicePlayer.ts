import { getCoachLanguage, spanishCue } from './language.ts';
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
  maxWaitMs?: number;
  onCancel?: () => void;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
}

const NEURAL_NATURAL_PATTERNS = [
  /microsoft\s+(aria|jenny|ava|emma|sonia|libby|natasha|clara).*natural/i,
  /google uk english female/i,
  /google us english/i,
  /\b(aria|jenny|ava|emma|samantha|karen|tessa|moira|allison|serena)\b/i,
  /\bnatural\b/i,
];

const ROBOTIC_LEGACY_PATTERN = /\b(microsoft\s+(david|zira|mark|george|hazel|susan|heera|ravi)|espeak|festival)\b/i;

let activeUtterance: SpeechSynthesisUtterance | null = null;
let activeSpeaking = false;
let activeSessionId = 0;
let pendingChunks: string[] = [];
let activeOptions: BrowserSpeechOptions = {};
let queuedRoutineCue: { text: string; options: BrowserSpeechOptions; queuedAt: number } | null = null;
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
    if (exact && exact.lang.toLowerCase().startsWith(lang) && (!preferLocalOnly || exact.localService)) return exact;
  }

  const matchingLang = voices.filter((voice) => voice.lang.toLowerCase().startsWith(lang));
  const localLang = matchingLang.filter((voice) => voice.localService);
  const pool = preferLocalOnly ? localLang : matchingLang;

  if (!pool.length) return null;
  const sorted = [...pool].sort((a, b) => rankCoachVoice(b, lang) - rankCoachVoice(a, lang));
  return sorted[0] ?? null;
}

export function splitIntoNaturalSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  // Older WebViews may not implement Intl.Segmenter. Keep punctuation and
  // decimal numbers intact when using the compatibility path.
  const sentences = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(cleaned), part => part.segment)
    : (cleaned.match(/.*?[.!?]+(?=\s|$)|.+$/g) ?? [cleaned]);
  const chunks: string[] = [];
  for (const segment of sentences) {
    let remaining = segment.trim();
    // Keep speech engine requests short. Split at a word boundary when a sentence is long.
    while (remaining.length > 155) {
      const boundary = remaining.lastIndexOf(' ', 155);
      if (boundary < 0) break;
      chunks.push(remaining.slice(0, boundary));
      remaining = remaining.slice(boundary + 1);
    }
    if (remaining) chunks.push(remaining);
  }
  return chunks;
}

export function isVoiceSpeaking(): boolean {
  return activeSpeaking || pendingSpeakTimer !== null;
}

export function clearQueuedSpeech(): void {
  const queued = queuedRoutineCue;
  queuedRoutineCue = null;
  queued?.options.onCancel?.();
}

export function stopBrowserSpeech(): void {
  const wasSpeaking = isVoiceSpeaking();
  const cancel = activeOptions.onCancel;
  activeSessionId += 1;
  clearTimers();
  activeUtterance = null;
  activeSpeaking = false;
  activeOptions = {};
  pendingChunks = [];
  clearQueuedSpeech();
  if (wasSpeaking && typeof window !== 'undefined') window.speechSynthesis.cancel();
  cancel?.();
}

function finishSession(sessionId: number, failed: boolean): void {
  if (sessionId !== activeSessionId) return;
  clearTimers();
  activeUtterance = null;
  activeSpeaking = false;
  pendingChunks = [];
  const completed = failed ? activeOptions.onError : activeOptions.onEnd;
  activeOptions = {};
  completed?.();

  if (queuedRoutineCue) {
    pendingSpeakTimer = window.setTimeout(() => {
      pendingSpeakTimer = null;
      const next = queuedRoutineCue;
      queuedRoutineCue = null;
      if (!next) return;
      if (Date.now() - next.queuedAt <= (next.options.maxWaitMs ?? Infinity)) {
        speakBrowserText(next.text, next.options);
      } else {
        next.options.onCancel?.();
      }
    }, 180);
  }
}

function speakNextChunk(sessionId: number, first: boolean): void {
  if (sessionId !== activeSessionId) return;
  const chunk = pendingChunks.shift();
  if (!chunk) {
    finishSession(sessionId, false);
    return;
  }
  const synth = window.speechSynthesis;
  const lang = activeOptions.lang ?? 'en';

  try {
    if (synth.paused) synth.resume();
    const utterance = new SpeechSynthesisUtterance(chunk);
    const voice = selectCoachVoice(lang, activeOptions.preferLocalOnly ?? false);
    if (!voice && activeOptions.preferLocalOnly) {
      finishSession(sessionId, true);
      return;
    }
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || (lang === 'es' ? 'es-ES' : 'en-US');
    utterance.rate = activeOptions.rate ?? 0.94;
    utterance.pitch = activeOptions.pitch ?? 1.02;
    activeUtterance = utterance;

    const current = () => sessionId === activeSessionId && activeUtterance === utterance;
    const advance = () => {
      if (!current()) return;
      clearTimers();
      activeUtterance = null;
      if (!pendingChunks.length) finishSession(sessionId, false);
      else {
        pendingSpeakTimer = window.setTimeout(() => {
          pendingSpeakTimer = null;
          speakNextChunk(sessionId, false);
        }, /[.!?]$/.test(chunk) ? 120 : 0);
      }
    };

    const checkPlayback = (started: boolean) => {
      if (!current()) return;
      clearTimers();
      // Recover if the browser loses an event, while giving slow voices time to finish.
      watchdogTimer = window.setTimeout(() => {
        if (!current()) return;
        if (started && !synth.speaking && !synth.pending) {
          advance();
        } else {
          activeUtterance = null;
          synth.cancel();
          finishSession(sessionId, true);
        }
      }, started ? Math.max(8000, chunk.length * 180 / utterance.rate) : 8000);
    };
    utterance.onstart = () => {
      if (!current()) return;
      checkPlayback(true);
      if (first) activeOptions.onStart?.();
    };
    utterance.onend = advance;
    utterance.onerror = () => {
      if (current()) finishSession(sessionId, true);
    };

    checkPlayback(false);
    synth.speak(utterance);
  } catch {
    finishSession(sessionId, true);
  }
}

export function speakBrowserText(text: string, options: BrowserSpeechOptions = {}): boolean {
  const cleaned = text.trim();
  if (!cleaned || typeof window === 'undefined' ||
      !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
    return false;
  }
  const busy = isVoiceSpeaking();
  if (busy && !options.interrupt) {
    clearQueuedSpeech();
    queuedRoutineCue = { text: cleaned, options, queuedAt: Date.now() };
    return true;
  }

  if (busy) stopBrowserSpeech();
  const sessionId = ++activeSessionId;
  pendingChunks = splitIntoNaturalSentences(cleaned);
  activeOptions = options;
  activeSpeaking = true;
  if (busy) {
    // Chromium may drop a new utterance sent in the same tick as cancel().
    pendingSpeakTimer = window.setTimeout(() => {
      pendingSpeakTimer = null;
      speakNextChunk(sessionId, true);
    }, 60);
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

    // Countdown numbers expire immediately. Keep the visual countdown when Mandy is speaking.
    if (isCountdown && isVoiceSpeaking()) return;
    if (isStart) clearQueuedSpeech();
    const translated = getCoachLanguage() === 'es' ? spanishCue(detail.cueId, detail.text) : undefined;
    speakBrowserText(translated ?? detail.text, {
      lang: translated ? 'es' : 'en',
      rate: isCountdown ? 1.0 : 0.94,
      interrupt: isUrgent,
      maxWaitMs: isStart ? 4000 : 2200,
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
