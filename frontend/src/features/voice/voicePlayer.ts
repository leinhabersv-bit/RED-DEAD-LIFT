interface VoiceCueDetail {
  cueId: string;
  text: string;
  priority: 'routine' | 'urgent';
}

export interface BrowserSpeechOptions {
  lang?: 'en' | 'es';
  rate?: number;
  preferLocalOnly?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
}

const PREFERRED_VOICE_PATTERNS = [
  /natural/i,
  /google us english/i,
  /aria/i,
  /jenny/i,
  /samantha/i,
  /daniel/i,
  /zira/i,
  /david/i,
];

let activeUtterance: SpeechSynthesisUtterance | null = null;
let pendingSpeakTimer: number | null = null;
let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesSubscribed = false;

function refreshVoiceCache(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const voices = window.speechSynthesis.getVoices();
  if (voices.length) cachedVoices = voices;
  return cachedVoices;
}

export function selectCoachVoice(
  lang: 'en' | 'es' = 'en',
  preferLocalOnly = false,
): SpeechSynthesisVoice | null {
  const voices = refreshVoiceCache();
  if (!voices.length) return null;
  const matchingLang = voices.filter((voice) => voice.lang.toLowerCase().startsWith(lang));
  const localLang = matchingLang.filter((voice) => voice.localService);
  const pool = preferLocalOnly
    ? (localLang.length ? localLang : matchingLang)
    : (matchingLang.length ? matchingLang : voices);
  if (lang === 'en') {
    for (const pattern of PREFERRED_VOICE_PATTERNS) {
      const match = pool.find((voice) => pattern.test(voice.name));
      if (match) return match;
    }
  }
  return localLang[0] ?? pool.find((voice) => voice.localService) ?? pool[0] ?? null;
}

export function stopBrowserSpeech(): void {
  if (pendingSpeakTimer !== null) {
    window.clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  activeUtterance = null;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore speech synthesis cancel errors on unsupported browsers.
    }
  }
}

export function speakBrowserText(text: string, options: BrowserSpeechOptions = {}): boolean {
  if (
    !text.trim() ||
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    !('SpeechSynthesisUtterance' in window)
  ) {
    return false;
  }
  const lang = options.lang ?? 'en';
  const synth = window.speechSynthesis;
  const wasBusy = synth.speaking || synth.pending;

  if (pendingSpeakTimer !== null) {
    window.clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  activeUtterance = null;
  if (wasBusy) {
    try {
      synth.cancel();
    } catch {
      // Continue attempting speech playback.
    }
  }

  const dispatch = () => {
    pendingSpeakTimer = null;
    try {
      if (synth.paused) synth.resume();
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = selectCoachVoice(lang, options.preferLocalOnly ?? false);
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang || (lang === 'es' ? 'es-ES' : 'en-US');
      utterance.rate = options.rate ?? 0.98;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;
      activeUtterance = utterance;
      utterance.onstart = () => options.onStart?.();
      utterance.onend = () => {
        if (activeUtterance === utterance) activeUtterance = null;
        options.onEnd?.();
      };
      utterance.onerror = () => {
        if (activeUtterance === utterance) activeUtterance = null;
        options.onError?.();
      };
      synth.speak(utterance);
    } catch {
      activeUtterance = null;
      options.onError?.();
    }
  };

  // Chromium on Windows can drop utterances spoken synchronously right after cancel().
  if (wasBusy) {
    pendingSpeakTimer = window.setTimeout(dispatch, 45);
  } else {
    dispatch();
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
  let lastCueAt = 0;

  const onCue = (event: Event) => {
    const detail = (event as CustomEvent<VoiceCueDetail>).detail;
    if (!detail?.text) return;

    const now = Date.now();
    const isCountdown = detail.cueId.startsWith('assessment.countdown.');
    if (detail.priority !== 'urgent' && !isCountdown && detail.cueId === lastCueId && now - lastCueAt < 2500) {
      return;
    }
    lastCueId = detail.cueId;
    lastCueAt = now;

    speakBrowserText(detail.text, {
      lang: 'en',
      rate: isCountdown ? 1.05 : 0.98,
    });
  };

  const onStop = () => {
    lastCueId = '';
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
