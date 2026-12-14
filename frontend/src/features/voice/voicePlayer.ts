interface VoiceCueDetail {
  cueId: string;
  text: string;
  priority: 'routine' | 'urgent';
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

function selectCoachVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const english = voices.filter((voice) => voice.lang.toLowerCase().startsWith('en'));
  const pool = english.length ? english : voices;
  for (const pattern of PREFERRED_VOICE_PATTERNS) {
    const match = pool.find((voice) => pattern.test(voice.name));
    if (match) return match;
  }
  return pool.find((voice) => voice.localService) ?? pool[0] ?? null;
}

export function primeVoiceSynthesis(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    // Trigger voice list population and unlock audio context inside a user gesture.
    window.speechSynthesis.getVoices();
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
  } catch {
    // Browser speech synthesis unavailable or blocked.
  }
}

export function registerVoiceListener(): () => void {
  if (typeof window === 'undefined') return () => {};

  let lastCueId = '';
  let lastCueAt = 0;

  const onCue = (event: Event) => {
    const detail = (event as CustomEvent<VoiceCueDetail>).detail;
    if (!detail?.text || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) return;

    const now = Date.now();
    const isCountdown = detail.cueId.startsWith('assessment.countdown.');
    if (detail.priority !== 'urgent' && !isCountdown && detail.cueId === lastCueId && now - lastCueAt < 2500) {
      return;
    }
    lastCueId = detail.cueId;
    lastCueAt = now;

    // Always interrupt stale speech so live coaching stays synced with current motion.
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(detail.text);
    const voice = selectCoachVoice();
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang || 'en-US';
    utterance.rate = isCountdown ? 1.05 : 0.98;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;
    window.speechSynthesis.speak(utterance);
  };

  const onStop = () => {
    lastCueId = '';
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  window.addEventListener('safemove:voice-cue', onCue);
  window.addEventListener('safemove:voice-stop', onStop);

  return () => {
    window.removeEventListener('safemove:voice-cue', onCue);
    window.removeEventListener('safemove:voice-stop', onStop);
    onStop();
  };
}
