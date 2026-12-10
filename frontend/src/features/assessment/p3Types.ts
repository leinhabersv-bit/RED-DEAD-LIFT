import type {
  AnalysisResponse,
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

export interface OnboardingDraft {
  classification: 'athlete' | 'non_athlete';
  sport: string;
  experienceMonths: number;
  sessionsPerWeek: number;
  injuryHistory: string;
  restrictions: string;
  worsening: boolean;
  urgentSymptoms: boolean;
  painRegions: string[];
  painLevel: number;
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
  sourceMode: 'api' | 'local' | 'synthetic_fallback';
}

export interface CompletedAssessment {
  movement: Movement;
  view: LocalView;
  mode: 'live' | 'synthetic';
  reps: number;
  frames: LocalFrame[];
  findings: LocalFinding[];
  backendAnalysis: AnalysisResponse | null;
  captureQuality: { observed: number; accepted: number };
}
