import type {
  ReplayMeasureResult, SquatReplay,
  CameraView,
  Movement,
  SafetyDecision,
  ScreeningResponse,
} from '../../types/contracts.ts';

export type LocalView = Extract<CameraView, 'front' | 'side'>;

export interface NormalizedPoint {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export interface RedFlagChecks {
  chest_pain: boolean;
  difficulty_breathing: boolean;
  fainting_or_loss_of_consciousness: boolean;
  new_numbness_or_weakness: boolean;
  unable_to_bear_weight: boolean;
}

export interface OnboardingDraft {
  classification: 'athlete' | 'non_athlete';
  age?: number;
  sport: string;
  experienceMonths: number;
  trainingExperience?: 'none' | 'beginner' | 'intermediate' | 'advanced';
  activityLevel?: 'sedentary' | 'light' | 'moderate' | 'high' | 'very_high';
  sessionsPerWeek: number;
  fitnessGoals?: string[];
  injuryHistory: string;
  injuryDate?: string;
  injuryRegion?: string;
  injurySide?: 'left' | 'right' | 'bilateral' | 'unknown';
  injuryRecovery?: 'recovering' | 'recovered' | 'ongoing' | 'unknown';
  restrictions: string;
  clearanceStatus?: 'not_required' | 'cleared' | 'cleared_with_restrictions' | 'not_cleared' | 'unknown';
  worsening: boolean;
  urgentSymptoms: boolean;
  redFlags?: RedFlagChecks;
  redFlagsReviewed?: boolean;
  painRegions: string[];
  painLevel: number;
  painDurationMinutes?: number;
  painDetails?: Record<string, {
    side?: 'left' | 'right' | 'unknown';
    type?: 'unknown' | 'aching' | 'sharp' | 'burning' | 'throbbing' | 'tingling' | 'cramping' | 'other';
    onset?: 'unknown' | 'sudden' | 'gradual';
    timing?: 'unknown' | 'during_activity' | 'after_activity' | 'during_and_after_activity' | 'unrelated';
    trend?: 'unknown' | 'improving' | 'unchanged' | 'fluctuating';
  }>;
  saveDetailedHistory?: boolean;
  consent: boolean;
}

export interface JointCheck {
  id: number;
  label: string;
  quality: number;
  visible: boolean;
}

export interface CaptureInspection {
  quality: number;
  joints: JointCheck[];
  side: 'left' | 'right' | null;
  usable: boolean;
}

export interface CalibrationState {
  since: number | null;
  last: number | null;
  ready: boolean;
  progress: number;
}

export interface LocalFrame {
  timestamp_ms: number;
  capturedAt?: string;
  landmarks: NormalizedPoint[];
  aspect: number;
  angle: number | null;
  phase: string;
}

export interface LocalFinding {
  code: string;
  message: string;
  timestamp_ms: number;
}

export interface AssessmentBundle {
  safety: SafetyDecision;
  screening: ScreeningResponse | null;
  sourceMode: 'api' | 'local';
  reportingNote?: string;
  movementNotes?: Partial<Record<Movement, string>>;
}

export interface CompletedAssessment {
  /** Only populated by a future verified, owner-bound capture producer. Public replay must leave this absent. */
  trustedReference?: import('./trustedAssessment.ts').TrustedGuidanceReference;
  /** Strictly in-memory on-device Blob URL for local slow-motion replay. Never uploaded or stored. */
  localVideoUrl?: string | null;
  coachVoiceEnabled?: boolean;
  movement: Movement;
  view: LocalView;
  reps: number;
  frames: LocalFrame[];
  findings: LocalFinding[];
  measurements: ReplayMeasureResult | SquatReplay;
  captureQuality: { observed: number; accepted: number };
}
