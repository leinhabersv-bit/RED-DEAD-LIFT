import { changeLanguage } from './language.ts';
import { useCoachLanguage } from './useCoachLanguage.ts';

export function CoachLanguage() {
  const language = useCoachLanguage();
  return <label style={{display:'flex',alignItems:'center',gap:12,flexWrap:'wrap',marginBlock:12,color:'#f6d5ae'}}>
    {language === 'es' ? 'Idioma de Mandy' : 'Coaching language'}
    <select aria-label="Coaching language" value={language} onChange={e => changeLanguage(e.target.value === 'es' ? 'es' : 'en')}
      style={{background:'#211914',color:'#fff0d6',border:'1px solid #986f4d',borderRadius:8,padding:'10px 14px',fontSize:16,minHeight:44}}>
      <option lang="en" value="en">English</option>
      <option lang="es" value="es">Español</option>
    </select>
  </label>;
}
