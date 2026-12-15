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

test('pen follows medium and fast strokes without amplifying sideways tremor', () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync('web/hand-input.js', 'utf8'), sandbox);
  for (const [speed, maxLag] of [[8, 6], [16, 5], [30, 4]]) {
    let point = { x: 100, y: 200 };
    let lag = 0, jitter = 0;
    for (let i = 1; i <= 40; i++) {
      const x = 100 + speed * i;
      const y = 200 + 5 * Math.sin(i * .81) + 1.5 * Math.sin(i * 1.91);
      point = sandbox.stabilizeTip(point, { x, y }, 1600, 1000);
      assert.ok(point.x <= x, 'no overshoot');
      lag += x - point.x;
      jitter += (point.y - 200) ** 2;
    }
    assert.ok(lag / 40 < maxLag, 'distance behind the fingertip');
    assert.ok(Math.sqrt(jitter / 40) < .6, 'sideways jitter in pixels');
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
    assert.equal(pixelReads, 0, 'skip optical tracking while no hand is visible');
    worker.onmessage({ data: { landmarks: [pose(1, 0)] } });
    video.number = 13;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent.at(-1), 13);
    assert.equal(pixelReads, 1, 'resume optical tracking when a hand appears');
    worker.onmessage({ data: { landmarks: [] } });
    video.number = 14;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pixelReads, 1, 'stop optical tracking when the hand disappears');
    assert.deepEqual(sent, [1, 12, 13, 14]);
  } finally {
    stop();
  }
  assert.equal(stopped, true);
  assert.equal(video.srcObject, null);
});
