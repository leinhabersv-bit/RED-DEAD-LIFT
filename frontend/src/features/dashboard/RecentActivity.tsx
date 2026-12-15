import { useState } from 'react';
import type { NormalizedProgressSession } from '../coaching/p4Logic.ts';
import { useCoachLanguage } from '../voice/useCoachLanguage.ts';

export function RecentActivity({sessions}: {sessions: NormalizedProgressSession[]}) {
  const es = useCoachLanguage() === 'es';
  const [now] = useState(Date.now);
  const week = 7 * 86400000;
  const recent = new Set<string>();
  const previous = new Set<string>();
  for (const session of sessions) {
    const age = now - Date.parse(session.dateLabel);
    if (!session.sessionId || !Number.isFinite(age) || age < 0 || age >= 2 * week) continue;
    if (age < week) recent.add(session.sessionId);
    else previous.add(session.sessionId);
  }
  for (const id of recent) previous.delete(id);
  return <section className="p4-section" lang={es ? 'es' : 'en'}>
    <h3>{es ? 'Evaluaciones guardadas' : 'Assessment activity'}</h3>
    <div style={{display:'flex',gap:24,flexWrap:'wrap',marginBlock:12}}>
      <span>{es ? 'Últimos 7 días' : 'Last 7 days'} · <strong>{recent.size}</strong></span>
      <span>{es ? '7 días anteriores' : 'Previous 7 days'} · <strong>{previous.size}</strong></span>
    </div>
    <p className="p4-note">{es ? 'Solo se cuentan las sesiones con fecha del historial cargado. No indica esfuerzo ni recuperación.' : 'Counts dated sessions in the loaded history only. Session counts alone cannot measure exertion or recovery.'}</p>
    <details><summary>{es ? 'Fuentes de datos' : 'What about my wearable?'}</summary>
      <p>{es ? 'Solo usamos las evaluaciones guardadas. No se importan el pulso, la variabilidad cardíaca, el sueño ni los pasos.' : 'Source: saved assessments. Heart rate, heart rate variability, sleep and steps are not imported. You can use the camera without a wearable.'}</p>
    </details>
  </section>;
}
