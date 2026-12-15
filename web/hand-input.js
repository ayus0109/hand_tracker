// Per-axis Adaptive One Euro Filter (Casiez, Roussel, & Vogel, ACM CHI 2012)
// paired with a velocity-gated micro-tremor hysteresis guard.
// - Strong low-pass smoothing at slow speeds / rest (eliminates tremor)
// - Dynamic cutoff expansion with filtered speed (minimizes lag during fast writing)
// - Per-axis independence so rapid horizontal motion does not amplify vertical tremor
// - Delta-time normalized so behavior stays consistent across 15-60 FPS
function createTipFilter() {
  let state = null;

  function smoothingFactor(cutoffHz, dtSec) {
    const tau = 1.0 / (2.0 * Math.PI * Math.max(0.05, cutoffHz));
    return 1.0 / (1.0 + tau / dtSec);
  }

  return function filterTip(previous, point, width, height, timestampMs) {
    const now = typeof timestampMs === 'number' && Number.isFinite(timestampMs) ? timestampMs : null;
    if (!previous || !state) {
      state = {
        dx: 0,
        dy: 0,
        lastTimeMs: now,
        settledX: true,
        settledY: true,
      };
      return point;
    }

    let dtSec;
    if (now !== null && state.lastTimeMs !== null) {
      dtSec = Math.max(0.004, Math.min(0.1, (now - state.lastTimeMs) / 1000.0));
    } else {
      // Nominal 60 Hz step when callers omit timestamps (e.g., deterministic unit loops)
      dtSec = 1.0 / 60.0;
    }
    state.lastTimeMs = now;

    const scale = Math.max(0.65, Math.hypot(width || 1280, height || 720) / 1900.0);
    const minCutoff = 1.5;          // Hz: steady stabilization at low speeds
    const beta = 0.045 / scale;     // Speed coefficient: scales cutoff linearly with velocity
    const dCutoff = 2.0;            // Hz: derivative low-pass cutoff
    const settleEnter = 1.15 * scale;
    const settleExit = 3.6 * scale;
    const dAlpha = smoothingFactor(dCutoff, dtSec);

    function filterAxis(raw, prevOut, vHat, settled) {
      const delta = raw - prevOut;
      const dist = Math.abs(delta);

      if (settled && dist <= settleExit) {
        return { val: prevOut, vHat: vHat * (1.0 - dAlpha), settled: true };
      }

      const instVel = delta / dtSec;
      const nextVHat = dAlpha * instVel + (1.0 - dAlpha) * vHat;
      // Fast-onset bypass ensures immediate cutoff response on rapid strokes (> 8*scale px)
      const effVel = dist > 8.0 * scale ? Math.max(Math.abs(nextVHat), Math.abs(instVel)) : Math.abs(nextVHat);
      const cutoff = minCutoff + beta * effVel;
      const a = smoothingFactor(cutoff, dtSec);
      const nextVal = a * raw + (1.0 - a) * prevOut;
      const nextSettled = Math.abs(nextVal - prevOut) < settleEnter && Math.abs(nextVHat) < 16.0 * scale;

      return { val: nextVal, vHat: nextVHat, settled: nextSettled };
    }

    const rx = filterAxis(point.x, previous.x, state.dx, state.settledX);
    const ry = filterAxis(point.y, previous.y, state.dy, state.settledY);
    state.dx = rx.vHat;
    state.dy = ry.vHat;
    state.settledX = rx.settled;
    state.settledY = ry.settled;

    if (rx.val === previous.x && ry.val === previous.y) return previous;
    return { x: rx.val, y: ry.val };
  };
}

var stabilizeTip = createTipFilter();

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

// At most one frame is in inference. Always process the latest available frame
// and discard queued outdated frames when the detector is busy.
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
  let previousTime = -1, warmedUp = false;
  let submitted, latest, motion;
  let handWasVisible = false;
  let submittedAt = 0, lastSentTs = 0;
  let delegateName = 'GPU';
  const patchCanvas = document.createElement('canvas');
  patchCanvas.width = 192;
  patchCanvas.height = 108;
  const patch = patchCanvas.getContext('2d', { willReadFrequently: true });

  function capturePatch() {
    patch.drawImage(video, 0, 0, 192, 108);
    latest = patch.getImageData(0, 0, 192, 108);
  }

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
    delegateName = 'LEGACY_CPU';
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
    hands.onResults(res => onResult({ ...res, delegate: delegateName }));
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
        const t0 = performance.now();
        await hands.send({ image: video });
        busy = false;
        sendLatest();
        return;
      }
      const rawNow = performance.now();
      const timestamp = Math.max(lastSentTs + 1, Math.round(rawNow));
      lastSentTs = timestamp;
      submittedAt = rawNow;
      // Ensure `latest` patch is captured right before submission when a hand is active
      if (handWasVisible && !latest) capturePatch();
      submitted = latest;
      const active = worker;
      const frame = window.VideoFrame ? new VideoFrame(video) : await createImageBitmap(video);
      if (active !== worker || stopped) {
        if (frame && typeof frame.close === 'function') frame.close();
        return;
      }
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
    if (worker) {
      const now = performance.now();
      const motionActive = Boolean(motion && now - motion.time < 120);
      // Avoid expensive main-thread getImageData GPU readbacks when idle (no active hand/patch)
      if (motionActive || handWasVisible || !busy) {
        capturePatch();
      } else {
        latest = null;
      }
      if (motionActive && latest) {
        const tip = trackPatch(motion.source, latest, motion.tip, motion.previous);
        if (tip) {
          motion.previous = tip;
          onResult({ motionTip: tip, timestamp: now });
        } else motion = null;
      } else if (!motionActive) {
        motion = null;
      }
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
    worker = new Worker('hand-worker.js?v=2');
    timer = setTimeout(() => fallback('Hand tracker startup timed out'), 35000);
    worker.onerror = fallback;
    worker.onmessageerror = fallback;
    worker.onmessage = ({ data }) => {
      if (!worker || stopped) return;
      clearTimeout(timer);
      if (data.error) return fallback(data.error);
      try {
        if (data.ready) {
          if (data.delegate) delegateName = data.delegate;
          return;
        }
        warmedUp = true;
        if (data.delegate) delegateName = data.delegate;
        const now = performance.now();
        const latencyMs = submittedAt > 0 ? Math.max(0, now - submittedAt) : 0;
        const tip = data.landmarks[0]?.[8];
        handWasVisible = Boolean(tip);
        const source = submitted;
        const caughtUp = tip && source && latest && latest !== source
          ? trackPatch(source, latest, tip, motion?.previous || tip) : tip;
        // If a delayed frame can't be matched, retain a recent, nearby
        // optical position for this update instead of snapping backwards.
        const recent = motion?.previous;
        const keepPosition = !caughtUp && tip && recent && now - motion.time < 120 &&
          Math.hypot((tip.x - recent.x) * 192, (tip.y - recent.y) * 108) < 9;
        motion = caughtUp && source ? { source, tip, previous: caughtUp, time: now } : null;
        onResult({
          image: video,
          multiHandLandmarks: data.landmarks,
          trackedTip: keepPosition ? recent : caughtUp,
          timestamp: now,
          latencyMs,
          inferenceMs: data.inferenceMs || 0,
          delegate: delegateName,
        });
      } finally {
        busy = false;
        sendLatest();
      }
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
