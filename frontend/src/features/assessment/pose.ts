import {
  DrawingUtils,
  FilesetResolver,
  PoseLandmarker,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';

const WASM_URL =
  import.meta.env.VITE_POSE_WASM_URL ||
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';
const MODEL_URL =
  import.meta.env.VITE_POSE_MODEL_URL ||
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export async function loadPoseLandmarker(): Promise<PoseLandmarker> {
  const files = await FilesetResolver.forVisionTasks(WASM_URL);
  const base = {
    runningMode: 'VIDEO' as const,
    numPoses: 1,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  const delegate = import.meta.env.VITE_POSE_DELEGATE === 'GPU' ? 'GPU' : 'CPU';
  try {
    return await PoseLandmarker.createFromOptions(files, {
      ...base,
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
    });
  } catch (error) {
    if (delegate === 'CPU') throw error;
    return PoseLandmarker.createFromOptions(files, {
      ...base,
      baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
    });
  }
}

export function drawPoseOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  points: NormalizedLandmark[],
): void {
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const drawer = new DrawingUtils(ctx);
  const visible = (id: number) => points[id]?.visibility >= 0.65;
  drawer.drawConnectors(points, PoseLandmarker.POSE_CONNECTIONS.filter(({ start, end }) => visible(start) && visible(end)), {
    color: '#FFB900',
    lineWidth: 3,
  });
  drawer.drawLandmarks(points.filter(p => p.visibility >= 0.65), {
    color: '#F3E7D3',
    fillColor: '#D40810',
    radius: 3.5,
  });
}
