// Both camera paths share one filter. Suppress small shifts independently on
// each axis so a fast horizontal stroke doesn't amplify vertical tremor.
function stabilizeTip(previous, point, width, height) {
  if (!previous) return point;
  const scale = Math.max(0.65, Math.hypot(width, height) / 1900);
  function step(delta) {
    const distance = Math.abs(delta) / scale;
    if (distance <= 4) return 0;
    // Ease out of the tremor zone and catch up on long strokes without
    // predicting past the fingertip. At 8px beyond the zone, gain is 52%.
    const travel = (distance - 4) ** 2;
    const gain = .06 + .92 * travel / (travel + 8 ** 2);
    return delta * gain;
  }
  const dx = step(point.x - previous.x);
  const dy = step(point.y - previous.y);
  if (!dx && !dy) return previous;
  return { x: previous.x + dx, y: previous.y + dy };
}

// Match the last confirmed fingertip patch against fresh video. The template
// stays fixed until the next detector result, so errors cannot accumulate.
function trackPatch(source, next, tip, previous) {
  const { width, height } = source;
  const margin = 5;
  const x = Math.round(tip.x * width), y = Math.round(tip.y * height);
  if (x < margin || x >= width - margin || y < margin || y >= height - margin) return null;
  const cx = Math.round(previous.x * width), cy = Math.round(previous.y * height);
  const a = source.data, b = next.data;
  let low = 255, high = 0;
  for (let j = -5; j <= 5; j += 2) {
    for (let i = -5; i <= 5; i += 2) {
      const value = a[((y + j) * width + x + i) * 4 + 1];
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  if (high - low < 24) return null;
  // A weak match on plain background can move the pen by several centimetres.
  let best = 36 * Math.min(18, (high - low) * 0.25), match = null;
  for (let dy = -9; dy <= 9; dy++) {
    for (let dx = -9; dx <= 9; dx++) {
      const u = cx + dx, v = cy + dy;
      if (u < margin || u >= width - margin || v < margin || v >= height - margin) continue;
      let score = 3 * (dx * dx + dy * dy);
      for (let j = -5; j <= 5 && score < best; j += 2) {
        const from = ((y + j) * width + x) * 4 + 1;
        const to = ((v + j) * width + u) * 4 + 1;
        for (let i = -20; i <= 20; i += 8) score += Math.abs(a[from + i] - b[to + i]);
      }
      if (score < best) {
        best = score;
        match = { x: tip.x + (u - x) / width, y: tip.y + (v - y) / height };
      }
    }
  }
  return match;
}

// At most one frame is in inference. Remember a newer camera tick, never
// enqueue a stream of old frames when the computer is temporarily busy.
async function startHandInput(video, onResult, onError) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: 'user',
      width: { ideal: 640 }, height: { ideal: 360 },
      frameRate: { ideal: 60, max: 60 },
    },
  });
  video.srcObject = stream;
  let worker, hands, timer;
  let busy = false, fresh = false, stopped = false, switching = false;
  let previousTime = -1, warmedUp = false, tracking = false;
  let submitted, latest, motion;
  const patchCanvas = document.createElement('canvas');
  patchCanvas.width = 192;
  patchCanvas.height = 108;
  const patch = patchCanvas.getContext('2d', { willReadFrequently: true });

  function stop() {
    stopped = true;
    clearTimeout(timer);
    worker?.terminate();
    hands?.close();
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
  }

  function fail(err) {
    if (stopped) return;
    stop();
    onError(err);
  }

  // Keep the old lite tracker for browsers without worker WebGL/WASM support.
  async function useLegacy(error) {
    if (stopped || switching) return;
    switching = true;
    console.warn('Using compatibility hand tracking:', error);
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    motion = null;
    const base = 'https://cdn.jsdelivr.net/npm/@mediapipe/hands/';
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.onload = resolve;
      script.onerror = () => reject(new Error('Hand tracker download failed'));
      script.src = base + 'hands.js';
      document.head.appendChild(script);
    });
    if (stopped) return;
    hands = new Hands({ locateFile: file => base + file });
    hands.setOptions({ maxNumHands: 1, modelComplexity: 0, minDetectionConfidence: .55, minTrackingConfidence: .5 });
    hands.onResults(onResult);
    switching = busy = false;
    sendLatest();
  }

  function fallback(error) {
    useLegacy(error).catch(fail);
  }

  async function sendLatest() {
    if (!fresh || busy || stopped || switching || document.hidden || video.readyState < 2) return;
    busy = true;
    fresh = false;
    try {
      if (hands) {
        await hands.send({ image: video });
        busy = false;
        sendLatest();
        return;
      }
      const timestamp = performance.now();
      const active = worker;
      submitted = latest;
      const frame = window.VideoFrame ? new VideoFrame(video) : await createImageBitmap(video);
      if (active !== worker || stopped) return frame.close();
      active.postMessage({ frame, timestamp }, [frame]);
      timer = setTimeout(() => fallback('No result from tracker'), warmedUp ? 5000 : 20000);
    } catch (error) {
      if (hands) fail(error);
      else fallback(error);
    }
  }

  function cameraTick() {
    if (stopped) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(cameraTick);
    else {
      requestAnimationFrame(cameraTick);
      if (video.currentTime === previousTime) return;
      previousTime = video.currentTime;
    }
    if (document.hidden || switching || video.readyState < 2) return;
    // Reading camera pixels back to the CPU only helps between hand detections.
    if (worker && tracking) {
      patch.drawImage(video, 0, 0, 192, 108);
      latest = patch.getImageData(0, 0, 192, 108);
      if (motion && performance.now() - motion.time < 140) {
        const tip = trackPatch(motion.source, latest, motion.tip, motion.previous);
        if (tip) {
          motion.previous = tip;
          onResult({ motionTip: tip });
        } else motion = null;
      } else motion = null;
    }
    fresh = true;
    sendLatest();
  }

  try {
    await video.play();
    busy = true;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(cameraTick);
    else requestAnimationFrame(cameraTick);
    if (!window.OffscreenCanvas || !window.createImageBitmap) throw new Error('Worker video input unavailable');
    worker = new Worker('hand-worker.js?v=1');
    timer = setTimeout(() => fallback('Hand tracker startup timed out'), 35000);
    worker.onerror = fallback;
    worker.onmessageerror = fallback;
    worker.onmessage = ({ data }) => {
      if (!worker || stopped) return;
      clearTimeout(timer);
      if (data.error) return fallback(data.error);
      let result;
      try {
        if (data.ready) return;
        warmedUp = true;
        const tip = data.landmarks[0]?.[8];
        tracking = Boolean(tip);
        if (!tracking) latest = null;
        const source = submitted;
        const caughtUp = tip && source && latest !== source
          ? trackPatch(source, latest, tip, motion?.previous || tip) : tip;
        // If a delayed frame can't be matched, retain a recent, nearby
        // optical position for this update instead of snapping backwards.
        const recent = motion?.previous;
        const keepPosition = !caughtUp && tip && recent && performance.now() - motion.time < 140 &&
          Math.hypot((tip.x - recent.x) * 192, (tip.y - recent.y) * 108) < 9;
        motion = caughtUp && source ? { source, tip, previous: caughtUp, time: performance.now() } : null;
        result = { image: video, multiHandLandmarks: data.landmarks, trackedTip: keepPosition ? recent : caughtUp };
      } finally {
        // Start the newest waiting frame before drawing or taking an undo snapshot.
        busy = false;
        sendLatest();
      }
      onResult(result);
    };
  } catch (err) {
    if (video.paused) {
      stop();
      throw err;
    }
    fallback(err);
  }
  return stop;
}
