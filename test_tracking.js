const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
require('./web/gesture-weights.js');
const predict = require('./web/gesture-classifier.js');

function pose(open, rotation) {
  const joints = [[0, 0], [-3,-3], [-5,-5], [-5,-7], [-2,-8]];
  for (let i = 0; i < 4; i++) {
    const x = i * 2 - 3;
    const y = [-9,-10,-9,-8][i];
    for (const offset of (i < open ? [0,-4,-6,-8] : [0,-3,0,2])) joints.push([x, y + offset]);
  }
  const c = Math.cos(rotation), s = Math.sin(rotation);
  return joints.map(([x, y]) => ({
    x: .5 + (c * x - s * y) / 64,
    y: .5 + (s * x + c * y) / 36,
  }));
}

test('pose predictions use video aspect ratio and survive hand rotation', () => {
  for (const [fingers, gesture] of [[0,'FIST'], [1,'DRAW'], [2,'SELECT'], [4,'ERASER']]) {
    for (const rotation of [0, .6, -1]) {
      const points = pose(fingers, rotation);
      assert.equal(predict(points, 640, 360).gesture, gesture);
      assert.equal(predict(points.map(p => ({ ...p, x: 1 - p.x })), 640, 360).gesture, gesture);
    }
  }
});

test('stationary fingers stay put and cross-axis jitter stays out of fast strokes', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  const filter = (prev, x, y) => sandbox.stabilizeTip(prev, { x, y }, 1600, 1000);
  const start = filter(null, 400, 300);
  let p = start;
  for (let i = 0; i < 30; i++) {
    p = filter(p, 400 + 3 * Math.sin(i), 300 + 3 * Math.cos(i));
    assert.equal(p, start);
  }
  for (let i = 1; i <= 10; i++) {
    p = filter(p, 400 + 45 * i, 300 + 3 * Math.cos(i));
    assert.equal(p.y, 300);
    assert.ok(400 + 45 * i - p.x < 6);
  }
  for (let i = 1; i <= 30; i++) p = filter(p, 850, 300 + i);
  assert.ok(p.y > 323, 'deliberate slow movements still register');
});

test('image tracking follows real patch movement and drops a missing tip', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  function frame(x, y) {
    const data = new Uint8Array(64 * 64 * 4);
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) data[4 * ((y + j) * 64 + x + i) + 1] = 200;
    }
    return { data, width: 64, height: 64 };
  }
  const p = { x: 0.5, y: 0.5 };
  const from = frame(32, 32);
  const moved = sandbox.trackPatch(from, frame(38, 29), p, p);
  assert.equal(moved.x, 38/64);
  assert.equal(moved.y, 29/64);
  assert.equal(sandbox.trackPatch(from, frame(60, 60), p, p), null);
});

test('slow detection uses only the latest frame and releases the camera on stop', async () => {
  let worker, tick, stopped = false;
  const sent = [], results = [];
  const stream = { getTracks: () => [{ stop: () => { stopped = true; } }] };
  const video = {
    play: async () => {}, videoWidth: 640, videoHeight: 360, readyState: 4,
    requestVideoFrameCallback(cb) { tick = cb; },
  };
  const sandbox = {
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    document: { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData() {} }) }) },
    window: { OffscreenCanvas: true, createImageBitmap: true },
    createImageBitmap: async v => ({ number: v.number }),
    Worker: class {
      constructor() { worker = this; }
      postMessage({ frame }) { sent.push(frame.number); }
      terminate() {}
    },
    performance, setTimeout, clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  const stop = await sandbox.startHandInput(video, r => results.push(r), assert.fail);
  try {
    worker.onmessage({ data: { ready: true } });
    for (let i = 1; i <= 12; i++) {
      video.number = i;
      tick();
      await Promise.resolve();
    }
    assert.deepEqual(sent, [1]);
    worker.onmessage({ data: { landmarks: [] } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, [1, 12]);
    assert.equal(results.length, 1);
  } finally {
    stop();
  }
  assert.equal(stopped, true);
  assert.equal(video.srcObject, null);
});

test('One Euro Filter adapts across 15-60 FPS without sharp-corner overshoot', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);

  let seed = 12345;
  function randn() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, seed / 4294967296);
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u2 = seed / 4294967296;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  for (const fps of [15, 30, 60]) {
    const filter = sandbox.createTipFilter();
    const dtMs = 1000 / fps;
    seed = 12345;
    let p = filter(null, { x: 300, y: 300 }, 1600, 1000, 0);
    let err2 = 0;
    for (let i = 1; i <= 60; i++) {
      const t = i / fps;
      const gx = 300 + 80 * t, gy = 300 + 35 * Math.sin(2.5 * t);
      p = filter(p, { x: gx + randn() * 2.6, y: gy + randn() * 2.6 }, 1600, 1000, i * dtMs);
      if (i > 5) err2 += (p.x - gx) ** 2 + (p.y - gy) ** 2;
    }
    const rmse = Math.sqrt(err2 / 55);
    assert.ok(rmse < 4.0, `Slow curve RMSE at ${fps} FPS should be < 4.0px, got ${rmse.toFixed(2)}`);

    const cornerFilter = sandbox.createTipFilter();
    let cp = cornerFilter(null, { x: 200, y: 200 }, 1600, 1000, 0);
    let maxOvershoot = 0;
    for (let i = 1; i < 40; i++) {
      const gx = i < 20 ? 200 + 18 * i : 200 + 18 * 19;
      const gy = i < 20 ? 200 : 200 + 18 * (i - 20);
      cp = cornerFilter(cp, { x: gx, y: gy }, 1600, 1000, i * dtMs);
      if (i >= 20) maxOvershoot = Math.max(maxOvershoot, cp.x - (200 + 18 * 19));
    }
    assert.ok(maxOvershoot <= 0.5, `Sharp corner overshoot should stay <= 0.5px, got ${maxOvershoot}`);
  }
});

test('idle camera ticks skip GPU patch readbacks when no hand is active and worker is busy', async () => {
  let worker, tick, readbackCount = 0;
  const stream = { getTracks: () => [{ stop: () => {} }] };
  const video = {
    play: async () => {}, videoWidth: 640, videoHeight: 360, readyState: 4,
    requestVideoFrameCallback(cb) { tick = cb; },
  };
  const sandbox = {
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    document: { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData() { readbackCount++; return { data: new Uint8Array(192*108*4), width: 192, height: 108 }; } }) }) },
    window: { OffscreenCanvas: true, createImageBitmap: true },
    createImageBitmap: async () => ({ close() {} }),
    Worker: class {
      constructor() { worker = this; }
      postMessage() {}
      terminate() {}
    },
    performance, setTimeout, clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  const stop = await sandbox.startHandInput(video, () => {}, assert.fail);
  try {
    worker.onmessage({ data: { ready: true } });
    // Worker finishes empty frame -> sets busy=false, handWasVisible=false
    worker.onmessage({ data: { landmarks: [] } });
    await new Promise(resolve => setImmediate(resolve));
    readbackCount = 0;
    // Tick 1 submits frame (1 readback), ticks 2..10 while busy and no hand visible -> 0 additional readbacks
    for (let i = 0; i < 10; i++) {
      video.number = i;
      tick();
      await Promise.resolve();
    }
    assert.equal(readbackCount, 1);
  } finally {
    stop();
  }
});

test('gesture hysteresis rejects single-frame noise spikes without dropping strokes', () => {
  const src = fs.readFileSync('web/app.js', 'utf8').replace(/\r\n/g, '\n');
  const fnMatch = src.match(/function stabilizeGestureState[\s\S]*?\n\}\n/);
  assert.ok(fnMatch, 'stabilizeGestureState must exist in web/app.js');

  const sandbox = {
    STATE: { currentGesture: 'DRAW', gestureCandidate: 'DRAW', gestureCandidateFrames: 0 },
  };
  vm.runInNewContext(fnMatch[0], sandbox);
  const step = g => { sandbox.STATE.currentGesture = g; };

  // Single-frame accidental ERASER or SELECT noise while drawing must NOT change state
  step(sandbox.stabilizeGestureState('ERASER', 0.92, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'DRAW');
  step(sandbox.stabilizeGestureState('SELECT', 0.78, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'DRAW');

  // Return to DRAW resets candidate
  step(sandbox.stabilizeGestureState('DRAW', 0.90, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'DRAW');

  // Intentional ERASER requires 3 consistent frames
  step(sandbox.stabilizeGestureState('ERASER', 0.92, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'DRAW');
  step(sandbox.stabilizeGestureState('ERASER', 0.92, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'DRAW');
  step(sandbox.stabilizeGestureState('ERASER', 0.92, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'ERASER');

  // High-confidence DRAW from SELECT activates in 1 frame for instant pen-down
  sandbox.STATE.currentGesture = 'SELECT';
  step(sandbox.stabilizeGestureState('DRAW', 0.85, 1.0));
  assert.equal(sandbox.STATE.currentGesture, 'DRAW');
});

test('adaptive spline uses Bezier curves on arcs and sharp lines on corners', () => {
  const src = fs.readFileSync('web/app.js', 'utf8').replace(/\r\n/g, '\n');
  const styleMatch = src.match(/function applyInkStyle[\s\S]*?\n\}\n/);
  const drawMatch = src.match(/function drawSmoothStrokeSegment[\s\S]*?\n\}\n/);
  const flushMatch = src.match(/function flushPendingStrokeTail[\s\S]*?\n\}\n/);
  assert.ok(styleMatch && drawMatch && flushMatch);

  const ops = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, stroke() {},
    moveTo(x, y) { ops.push(['M', x, y]); },
    lineTo(x, y) { ops.push(['L', x, y]); },
    quadraticCurveTo(cx, cy, x, y) { ops.push(['Q', cx, cy, x, y]); },
  };
  const sandbox = {
    STATE: { strokeInProgress: true, lastCommittedPoint: null, pendingTail: null },
    drawCtx: ctx,
    beginInk() {},
  };
  vm.runInNewContext(styleMatch[0] + '\n' + drawMatch[0] + '\n' + flushMatch[0], sandbox);

  // Smooth curve -> emits quadraticCurveTo even when strokeInProgress === true
  const curve = [{ x: 0, y: 0 }, { x: 20, y: 2 }, { x: 40, y: 12 }, { x: 60, y: 30 }];
  for (let i = 2; i <= curve.length; i++) {
    sandbox.drawSmoothStrokeSegment(curve.slice(0, i), '#000', 4, false, false);
  }
  assert.ok(ops.some(op => op[0] === 'Q'), 'Smooth curve should emit quadratic Bezier segments');

  // Sharp 90-degree corner -> commits straight to vertex (100, 100) without rounding
  ops.length = 0;
  sandbox.STATE.lastCommittedPoint = null;
  const corner = [{ x: 100, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 100 }];
  sandbox.drawSmoothStrokeSegment(corner.slice(0, 2), '#000', 4, false, false);
  sandbox.drawSmoothStrokeSegment(corner, '#000', 4, false, false);
  assert.deepEqual(ops.filter(op => op[0] === 'L'), [['L', 100, 100]]);
  sandbox.flushPendingStrokeTail();
  assert.deepEqual(ops.at(-1), ['L', 200, 100]);
});

