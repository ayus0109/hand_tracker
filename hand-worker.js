// This is a classic worker because the MediaPipe WASM loader uses importScripts.
const local = new URL('vision-0.10.14', self.location.href).href;
const cdn = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
let tracker;

async function initialize() {
  let runtime = local;
  const { FilesetResolver, HandLandmarker } = await import(runtime + '/vision_bundle.mjs').catch(() => {
    runtime = cdn;
    return import(runtime + '/vision_bundle.mjs');
  });
  const files = await FilesetResolver.forVisionTasks(runtime + '/wasm');
  const baseOptions = {
    modelAssetPath: new URL('models/hand_lite.task', self.location.href).href,
    delegate: 'GPU',
  };
  const sharedOptions = {
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  try {
    tracker = await HandLandmarker.createFromOptions(files, { baseOptions, ...sharedOptions });
  } catch (gpuError) {
    // Seamless CPU WASM SIMD fallback when Worker WebGL2 is unavailable.
    tracker = await HandLandmarker.createFromOptions(files, {
      baseOptions: { ...baseOptions, delegate: 'CPU' },
      ...sharedOptions,
    });
  }
  self.postMessage({ ready: true });
}

function failed(error) {
  self.postMessage({ error: String(error) });
}

self.onmessage = ({ data: { frame, timestamp } }) => {
  try {
    const result = tracker.detectForVideo(frame, timestamp);
    self.postMessage({ landmarks: result.landmarks, timestamp });
  } catch (error) {
    failed(error);
  } finally {
    frame.close();
  }
};
initialize().catch(failed);
