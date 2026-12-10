interface VoiceCueDetail {
  cueId: string;
  text: string;
  priority: 'routine' | 'urgent';
}

export function registerVoiceListener(): () => void {
  if (typeof window === 'undefined') return () => {};

  const onCue = (event: Event) => {
    const detail = (event as CustomEvent<VoiceCueDetail>).detail;
    if (!detail?.text || !('speechSynthesis' in window)) return;
    if (detail.priority === 'urgent') {
      window.speechSynthesis.cancel();
    }
    const utterance = new SpeechSynthesisUtterance(detail.text);
    utterance.rate = 1.0;
    window.speechSynthesis.speak(utterance);
  };

  const onStop = () => {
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
