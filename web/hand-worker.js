// This is a classic worker because the MediaPipe WASM loader uses importScripts.
const local = new URL('vision-0.10.14', self.location.href).href;
const cdn = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
let tracker;
let activeDelegate = 'GPU';
let lastTimestamp = -1;

async function createLandmarker(FilesetResolver, HandLandmarker, runtime, delegate) {
  const files = await FilesetResolver.forVisionTasks(runtime + '/wasm');
  return HandLandmarker.createFromOptions(files, {
    baseOptions: {
      modelAssetPath: new URL('models/hand_lite.task', self.location.href).href,
      delegate,
    },
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

async function initialize() {
  let runtime = local;
  const { FilesetResolver, HandLandmarker } = await import(runtime + '/vision_bundle.mjs').catch(() => {
    runtime = cdn;
    return import(runtime + '/vision_bundle.mjs');
  });

  // Prefer hardware-accelerated GPU delegate; fall back automatically to CPU WASM SIMD
  // inside the worker so integrated/driver-restricted laptops never drop back to main thread.
  try {
    tracker = await createLandmarker(FilesetResolver, HandLandmarker, runtime, 'GPU');
    activeDelegate = 'GPU';
  } catch (gpuError) {
    console.warn('GPU hand delegate unavailable in worker, falling back to CPU SIMD:', gpuError);
    tracker = await createLandmarker(FilesetResolver, HandLandmarker, runtime, 'CPU');
    activeDelegate = 'CPU';
  }
  self.postMessage({ ready: true, delegate: activeDelegate });
}

function failed(error) {
  self.postMessage({ error: String(error) });
}

self.onmessage = ({ data: { frame, timestamp } }) => {
  try {
    if (!tracker) return;
    // MediaPipe VIDEO mode requires strictly monotonically increasing integer ms timestamps.
    const safeTs = Math.max(lastTimestamp + 1, Math.round(timestamp));
    lastTimestamp = safeTs;
    const t0 = performance.now();
    const result = tracker.detectForVideo(frame, safeTs);
    const inferenceMs = performance.now() - t0;
    self.postMessage({
      landmarks: result.landmarks,
      timestamp: safeTs,
      inferenceMs,
      delegate: activeDelegate,
    });
  } catch (error) {
    failed(error);
  } finally {
    frame.close();
  }
};
initialize().catch(failed);
