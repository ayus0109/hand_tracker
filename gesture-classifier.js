// Use the same 25 palm-normalized distances as train_gestures.py. Distances
// are measured in video pixels, before mirroring or stretching to the board.
let _hiddenBuf = null;
let _scoresBuf = null;

function predictGesture(points, width, height) {
  const model = globalThis.gestureWeights;
  if (!model || points.length !== 21) return null;

  const w0x = points[0].x, w0y = points[0].y;
  const p9x = points[9].x, p9y = points[9].y;
  const p5x = points[5].x, p5y = points[5].y;
  const p17x = points[17].x, p17y = points[17].y;

  const scale =
    Math.hypot((w0x - p9x) * width, (w0y - p9y) * height) +
    Math.hypot((p5x - p17x) * width, (p5y - p17y) * height);
  if (scale < 1) return null;

  const invScale = 1 / scale;
  const hiddenLen = model.b.length;
  const scoresLen = model.c.length;
  if (!_hiddenBuf || _hiddenBuf.length !== hiddenLen) _hiddenBuf = new Float64Array(hiddenLen);
  if (!_scoresBuf || _scoresBuf.length !== scoresLen) _scoresBuf = new Float64Array(scoresLen);

  for (let j = 0; j < hiddenLen; j++) _hiddenBuf[j] = model.b[j];

  const pairs = model.pairs;
  const mean = model.mean;
  const std = model.std;
  const w = model.w;
  for (let i = 0; i < pairs.length; i++) {
    const a = points[pairs[i][0]];
    const b = points[pairs[i][1]];
    const dist = Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
    const feature = (dist * invScale - mean[i]) / std[i];
    const wi = w[i];
    for (let j = 0; j < hiddenLen; j++) _hiddenBuf[j] += feature * wi[j];
  }

  for (let k = 0; k < scoresLen; k++) _scoresBuf[k] = model.c[k];
  const v = model.v;
  for (let j = 0; j < hiddenLen; j++) {
    const h = _hiddenBuf[j];
    if (h <= 0) continue;
    const vj = v[j];
    for (let k = 0; k < scoresLen; k++) _scoresBuf[k] += h * vj[k];
  }

  let best = -Infinity;
  let bestIdx = 0;
  for (let k = 0; k < scoresLen; k++) {
    if (_scoresBuf[k] > best) {
      best = _scoresBuf[k];
      bestIdx = k;
    }
  }
  let expSum = 0;
  for (let k = 0; k < scoresLen; k++) expSum += Math.exp(_scoresBuf[k] - best);

  const pinchDist = Math.hypot((points[4].x - points[8].x) * width, (points[4].y - points[8].y) * height);
  return {
    gesture: model.classes[bestIdx],
    confidence: 1 / expSum,
    pinch: pinchDist * invScale,
  };
}

if (typeof module === 'object' && module.exports) module.exports = predictGesture;
