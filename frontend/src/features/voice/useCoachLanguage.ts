import { useSyncExternalStore } from 'react';
import { getCoachLanguage, subscribeLanguage } from './language.ts';

export function useCoachLanguage() {
  return useSyncExternalStore(subscribeLanguage, getCoachLanguage, getCoachLanguage);
}
