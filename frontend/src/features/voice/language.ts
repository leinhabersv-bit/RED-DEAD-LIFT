export type CoachLanguage = 'en' | 'es';
const key = 'frontier.coach.language';
let current: CoachLanguage = 'en';
try {
  if (localStorage.getItem(key) === 'es') current = 'es';
} catch { /* Storage is optional. */ }

const listeners = new Set<() => void>();
export const getCoachLanguage = () => current;
export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function changeLanguage(next: CoachLanguage) {
  current = next;
  try { localStorage.setItem(key, next); } catch { /* Keep the in-memory choice. */ }
  listeners.forEach(listener => listener());
}

const framing: Record<string, string> = {
  'Try facing a light so I can see you more clearly.': 'Ponte de cara a la luz para que pueda verte mejor.',
  'Keep your head and feet in the frame.': 'Mantén la cabeza y los pies a la vista.',
  'Come a little closer. Keep your head and feet in view.': 'Acércate un poco sin salir del encuadre.',
  'Turn sideways to the camera.': 'Ponte de lado.',
  'Turn to face the camera.': 'Mira hacia la cámara.',
  'Step back just a little so your whole body from head to feet fits in view.': 'Da un paso atrás para que se vea todo el cuerpo.',
  'You’re in view. Tap Start Capture when you’re ready.': 'Ya te veo. Pulsa Start Capture para empezar.',
};

export function spanishCue(id: string, text: string) {
  if (id.startsWith('assessment.countdown.')) return text;
  if (id.startsWith('assessment.squat.rep.')) return 'Sentadillas registradas: ' + id.split('.').at(-1);
  if (id.endsWith('.start')) return 'Grabando. Puedes empezar. Mantén todo el cuerpo a la vista.';
  switch (id) {
    case 'assessment.framing.guide': return framing[text];
    case 'assessment.discomfort.stop': return 'Evaluación detenida. Descansa y comprueba cómo te sientes.';
    case 'assessment.voice.sample':
    case 'assessment.voice.on': return 'Hola, soy Mandy. Te guiaré durante la grabación.';
    case 'assessment.opening': return 'Soy Mandy. Cuando se abra la cámara, aléjate hasta que se vean la cabeza y los pies.';
    case 'assessment.camera.ready': return 'Cámara lista. Muestra la cabeza y los pies. ' +
      (text.includes('tap Start Capture') ? 'Pulsa Start Capture. ' : '') +
      (text.includes('sideways') ? 'Ponte de lado.' : 'Mira hacia la cámara.');
    case 'assessment.armed': return 'Da un paso atrás y mantente de pie para la cuenta atrás.';
    case 'assessment.approach.pause':
    case 'assessment.manual.pause': return 'Grabación en pausa.';
    case 'assessment.resume': return text.startsWith('Recording') ? 'Grabando de nuevo. Vuelve al encuadre.' : 'Seguimiento activo. No te muevas.';
  }
}
