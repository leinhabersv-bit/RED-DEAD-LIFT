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

let cachedFilesetPromise: ReturnType<typeof FilesetResolver.forVisionTasks> | null = null;
const drawingUtilsCache = new WeakMap<CanvasRenderingContext2D, DrawingUtils>();

function getFileset() {
  if (!cachedFilesetPromise) {
    cachedFilesetPromise = FilesetResolver.forVisionTasks(WASM_URL).catch((err) => {
      cachedFilesetPromise = null;
      throw err;
    });
  }
  return cachedFilesetPromise;
}

export async function loadPoseLandmarker(): Promise<PoseLandmarker> {
  const files = await getFileset();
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
  const width = video.videoWidth || 640;
  const height = video.videoHeight || 480;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  let drawer = drawingUtilsCache.get(ctx);
  if (!drawer) {
    drawer = new DrawingUtils(ctx);
    drawingUtilsCache.set(ctx, drawer);
  }

  const connections = PoseLandmarker.POSE_CONNECTIONS.filter(
    ({ start, end }) => (points[start]?.visibility ?? 0) >= 0.65 && (points[end]?.visibility ?? 0) >= 0.65,
  );
  const visiblePoints = points.filter((p) => (p.visibility ?? 0) >= 0.65);

  drawer.drawConnectors(points, connections, {
    color: '#FFB900',
    lineWidth: 3,
  });
  drawer.drawLandmarks(visiblePoints, {
    color: '#F3E7D3',
    fillColor: '#D40810',
    radius: 3.5,
  });
}
