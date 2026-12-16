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

test('One Euro filter keeps stationary tremor smooth and draws straight lines without up/down jumps', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  const filter = (prev, x, y, t) => sandbox.stabilizeTip(prev, { x, y }, 1600, 1000, t);

  // Stationary jitter +-3 px -> smoothed RMS < 0.7 px
  let p = filter(null, 400, 300, 0);
  let statSq = 0;
  for (let i = 1; i <= 40; i++) {
    p = filter(p, 400 + 3 * Math.sin(i * 1.4), 300 + 3 * Math.cos(i * 1.4), i * 33.3);
    statSq += (p.x - 400) ** 2 + (p.y - 300) ** 2;
  }
  assert.ok(Math.sqrt(statSq / 40) < 0.75, 'stationary jitter must stay sub-pixel');

  // Straight horizontal stroke with vertical sensor wobble + outlier spikes -> no up/down flickers
  p = filter(null, 100, 300, 0);
  let ySq = 0, maxJumpY = 0, prevY = 300;
  for (let i = 1; i <= 60; i++) {
    const spike = (i % 15 === 0) ? 7.0 : 0;
    const ny = 300 + 3.2 * Math.sin(i * 1.3) + 1.2 * Math.cos(i * 2.9) + (i % 2 ? spike : -spike);
    p = filter(p, 100 + 8 * i, ny, i * 33.3);
    ySq += (p.y - 300) ** 2;
    maxJumpY = Math.max(maxJumpY, Math.abs(p.y - prevY));
    prevY = p.y;
  }
  assert.ok(Math.sqrt(ySq / 60) < 1.0, 'straight line vertical RMS deviation must be < 1.0px');
  assert.ok(maxJumpY < 3.5, 'straight line must absorb >65% of sudden 10px outlier spikes');

  // Deliberate downward stroke still registers accurately
  for (let i = 1; i <= 30; i++) p = filter(p, 580, 300 + i * 2, (60 + i) * 33.3);
  assert.ok(p.y > 348, 'deliberate movement must track accurately');
});

test('One Euro filter follows medium and fast strokes cleanly with zero corner overshoot', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  for (const [speed, maxLag] of [[8, 6], [16, 8], [30, 11]]) {
    let point = sandbox.stabilizeTip(null, { x: 100, y: 200 }, 1600, 1000, 0);
    let lag = 0, jitter = 0;
    for (let i = 1; i <= 40; i++) {
      const x = 100 + speed * i;
      const y = 200 + 3 * Math.sin(i * 1.2) + 1.5 * Math.sin(i * 2.1);
      point = sandbox.stabilizeTip(point, { x, y }, 1600, 1000, i * 33.3);
      assert.ok(point.x <= x + 0.01, 'no overshoot');
      lag += x - point.x;
      jitter += (point.y - 200) ** 2;
    }
    assert.ok(lag / 40 < maxLag, `fast stroke lag (${(lag / 40).toFixed(2)}) below ${maxLag}px`);
    assert.ok(Math.sqrt(jitter / 40) < 1.0, 'sideways jitter below 1px');
  }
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
  let pixelReads = 0;
  const sent = [], results = [];
  const stream = { getTracks: () => [{ stop: () => { stopped = true; } }] };
  const video = {
    play: async () => {}, videoWidth: 640, videoHeight: 360, readyState: 4,
    requestVideoFrameCallback(cb) { tick = cb; },
  };
  const sandbox = {
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    document: { createElement: () => ({ getContext: () => ({
      drawImage() {}, getImageData() { pixelReads++; },
    }) }) },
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
    assert.equal(pixelReads, 0, 'zero main-thread getImageData patch stalls');
    worker.onmessage({ data: { landmarks: [pose(1, 0)] } });
    video.number = 13;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.at(-1), 13);
    assert.equal(pixelReads, 0, 'use clean subpixel landmarks without quantized patch reads');
    worker.onmessage({ data: { landmarks: [] } });
    video.number = 14;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pixelReads, 0);
    assert.deepEqual(sent, [1, 12, 13, 14]);
  } finally {
    stop();
  }
  assert.equal(stopped, true);
  assert.equal(video.srcObject, null);
});

test('slow curved writing glides cleanly under One Euro hysteresis without staircase stalling', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  let pt = sandbox.stabilizeTip(null, { x: 400, y: 400 }, 1600, 1000, 0);
  let errSq = 0;
  for (let i = 1; i <= 90; i++) {
    const theta = i * 0.04;
    const tx = 340 + 60 * Math.cos(theta);
    const ty = 400 + 60 * Math.sin(theta);
    pt = sandbox.stabilizeTip(pt, {
      x: tx + 1.2 * Math.sin(i * 2.1),
      y: ty + 1.2 * Math.cos(i * 2.7),
    }, 1600, 1000, i * 16.6);
    errSq += (pt.x - tx) ** 2 + (pt.y - ty) ** 2;
  }
  const slowCircleRmse = Math.sqrt(errSq / 90);
  assert.ok(slowCircleRmse < 5.0, `expected smooth slow curve RMSE < 5.0px, got ${slowCircleRmse.toFixed(2)}`);
});

test('corner-preserving splines curve arcs, keep sharp turns crisp, and reject 1-frame draw glitches', () => {
  const ops = [];
  const noop = () => {};
  let clearCalls = 0;
  const ctxMock = {
    save: noop, restore: noop, drawImage: noop, strokeRect: noop,
    clearRect: () => { clearCalls++; },
    beginPath: noop, stroke: noop, fill: noop, arc: noop, scale: noop, translate: noop,
    moveTo: (x, y) => ops.push(['M', x, y]),
    lineTo: (x, y) => ops.push(['L', x, y]),
    quadraticCurveTo: (cx, cy, x, y) => ops.push(['Q', cx, cy, x, y]),
    fillRect: noop, setLineDash: noop,
  };
  const elMock = {
    width: 1280, height: 720, classList: { toggle: noop, add: noop, remove: noop },
    style: {}, addEventListener: noop, setAttribute: noop, hasAttribute: () => true,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ bottom: 60 }),
    getContext: () => ctxMock,
  };
  const appCode = fs.readFileSync('web/app.js', 'utf8')
    .replace('requestAnimationFrame(mainVfxLoop);', '')
    .replace('window.addEventListener(\'DOMContentLoaded\',', 'if (false) window.addEventListener(\'DOMContentLoaded\',');
  const sandbox = {
    localStorage: { getItem: () => null, setItem: noop },
    document: {
      documentElement: { style: { setProperty: noop } },
      fonts: { ready: Promise.resolve() },
      getElementById: () => elMock,
      querySelector: () => elMock,
      querySelectorAll: () => [],
      createElement: () => elMock,
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    Image: class {},
    window: { innerWidth: 1280, innerHeight: 720, addEventListener: noop },
    innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame: () => 0,
    performance, setTimeout, clearTimeout, Math, JSON, Number, Boolean, Array, Object, Uint32Array,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    appCode + '\nglobalThis.__testApi = { STATE, drawSmoothStrokeSegment, stabilizeGestureState, handleThumbsUpHold };',
    sandbox
  );
  const { STATE, drawSmoothStrokeSegment, stabilizeGestureState, handleThumbsUpHold } = sandbox.globalThis.__testApi;

  // Smooth curve -> quadraticCurveTo runs during stroke
  STATE.strokeInProgress = true;
  const arc = [{ x: 100, y: 100 }, { x: 130, y: 105 }, { x: 160, y: 120 }, { x: 185, y: 145 }];
  for (let i = 1; i < arc.length; i++) {
    drawSmoothStrokeSegment(arc.slice(0, i + 1), '#3B5BFD', 6, false, false);
  }
  assert.ok(ops.some(op => op[0] === 'Q'), 'curved strokes must render quadratic Bezier segments live');

  // Sharp 90-deg corner -> lineTo preserves exact corner vertex
  ops.length = 0;
  const corner = [{ x: 200, y: 100 }, { x: 200, y: 180 }, { x: 280, y: 180 }];
  drawSmoothStrokeSegment(corner.slice(0, 2), '#3B5BFD', 6, false, false);
  drawSmoothStrokeSegment(corner, '#3B5BFD', 6, false, false);
  assert.ok(ops.some(op => op[0] === 'L' && op[1] === 200 && op[2] === 180), '90-degree corners must stay sharp');

  // Gesture hysteresis -> preserves DRAW across up to 3 glitch frames without altering poses
  STATE.currentGesture = 'NONE';
  assert.equal(stabilizeGestureState('DRAW', 0.85), 'DRAW');
  STATE.currentGesture = 'DRAW';
  assert.equal(stabilizeGestureState('NONE', 0.9), 'DRAW');
  assert.equal(stabilizeGestureState('NONE', 0.9), 'DRAW');
  assert.equal(stabilizeGestureState('NONE', 0.9), 'DRAW');
  STATE.currentGesture = stabilizeGestureState('NONE', 0.9);
  assert.equal(STATE.currentGesture, 'NONE');
  assert.equal(stabilizeGestureState('ERASER', 0.95), 'NONE');
  assert.equal(stabilizeGestureState('ERASER', 0.95), 'NONE');
  assert.equal(stabilizeGestureState('ERASER', 0.95), 'ERASER');

  // Thumbs-up 1s hold clears screen once after 1000ms and resets cleanly
  assert.equal(stabilizeGestureState('THUMBS_UP', 0.95), 'NONE');
  assert.equal(stabilizeGestureState('THUMBS_UP', 0.95), 'THUMBS_UP');
  clearCalls = 0;
  assert.equal(handleThumbsUpHold('THUMBS_UP', 1000), true);
  assert.equal(clearCalls, 0);
  handleThumbsUpHold('THUMBS_UP', 1700);
  assert.equal(clearCalls, 0, 'must wait full 1.0s before clearing');
  handleThumbsUpHold('THUMBS_UP', 2050);
  assert.ok(clearCalls > 0, 'must clear once 1.0s hold completes');
  const clearedSnapshot = clearCalls;
  handleThumbsUpHold('THUMBS_UP', 2600);
  assert.equal(clearCalls, clearedSnapshot, 'must not repeatedly clear during same hold');
  handleThumbsUpHold('NONE', 2700);
  assert.equal(STATE.thumbsUpStartAt, 0);
});
