// Both camera paths share one per-axis adaptive One Euro Filter paired with
// velocity-gated tremor hysteresis so stationary tremor locks cleanly, slow
// writing glides without staircase stiction, and fast strokes have <4px lag.
const tipFilterStates = new WeakMap();

function filterAlpha(cutoff, dt) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

function stepFilterAxis(axis, raw, scale, dt) {
  const delta = raw - axis.x;
  const absScaled = Math.abs(delta) / scale;

  if (axis.settled) {
    axis.drift = axis.drift * 0.8 + delta;
    if (absScaled <= 3.8 && Math.abs(axis.drift) / scale <= 6.2) {
      return false;
    }
    axis.settled = false;
    axis.drift = 0;
    axis.quiet = 0;
  }

  // Subtract micro-tremor floor only while keeping continuous slope for slow arcs
  const dead = 1.45 * scale;
  const adjDelta = Math.abs(delta) <= dead ? 0 : delta - Math.sign(delta) * dead;

  // Filtered velocity derivative for One Euro cutoff adaptation
  const rawVel = adjDelta / dt;
  const aD = filterAlpha(1.5, dt);
  axis.dx = aD * rawVel + (1 - aD) * axis.dx;

  const effCutoff = 1.2 + (0.025 / scale) * Math.abs(axis.dx);
  let aX = filterAlpha(effCutoff, dt);
  if (absScaled > 7) {
    const surge = Math.min(0.95, 0.70 + (absScaled - 7) * 0.025);
    if (surge > aX) aX = surge;
  }
  axis.x = axis.x + aX * adjDelta;

  if (absScaled < 1.3 && Math.abs(axis.dx) / scale < 15) {
    axis.quiet++;
    if (axis.quiet >= 3) {
      axis.settled = true;
      axis.dx = 0;
    }
  } else {
    axis.quiet = 0;
  }
  return adjDelta !== 0;
}

function stabilizeTip(previous, point, width, height, timestamp) {
  if (!previous) {
    tipFilterStates.set(point, {
      ax: { x: point.x, dx: 0, settled: true, quiet: 0, drift: 0 },
      ay: { x: point.y, dx: 0, settled: true, quiet: 0, drift: 0 },
      time: typeof timestamp === 'number' ? timestamp : null,
    });
    return point;
  }
  const scale = Math.max(0.65, Math.hypot(width, height) / 1900);
  let state = tipFilterStates.get(previous);
  if (!state) {
    state = {
      ax: { x: previous.x, dx: 0, settled: true, quiet: 0, drift: 0 },
      ay: { x: previous.y, dx: 0, settled: true, quiet: 0, drift: 0 },
      time: typeof timestamp === 'number' ? timestamp : null,
    };
  }
  let dt = 1 / 60;
  if (typeof timestamp === 'number' && state.time !== null) {
    dt = Math.min(0.1, Math.max(0.004, (timestamp - state.time) / 1000));
  }
  if (typeof timestamp === 'number') state.time = timestamp;

  const movedX = stepFilterAxis(state.ax, point.x, scale, dt);
  const movedY = stepFilterAxis(state.ay, point.y, scale, dt);
  if (!movedX && !movedY) return previous;

  const next = {
    x: movedX ? state.ax.x : previous.x,
    y: movedY ? state.ay.x : previous.y,
  };
  tipFilterStates.set(next, state);
  return next;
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
  let previousTime = -1, warmedUp = false, tracking = false, lastTs = 0;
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
      const timestamp = Math.max(lastTs + 1, Math.round(performance.now()));
      lastTs = timestamp;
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
          onResult({ motionTip: tip, timestamp: performance.now() });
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
        result = { image: video, multiHandLandmarks: data.landmarks, trackedTip: keepPosition ? recent : caughtUp, timestamp: typeof data.timestamp === 'number' ? data.timestamp : performance.now() };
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
