// Use the same 25 palm-normalized distances as train_gestures.py. Distances
// are measured in video pixels, before mirroring or stretching to the board.
let _hiddenScratch = null;
let _scoresScratch = null;

function predictGesture(points, width, height) {
  const model = globalThis.gestureWeights;
  if (!model || points.length !== 21) return null;
  const x0 = points[0].x, y0 = points[0].y;
  const x9 = points[9].x, y9 = points[9].y;
  const x5 = points[5].x, y5 = points[5].y;
  const x17 = points[17].x, y17 = points[17].y;
  const scale = Math.hypot((x0 - x9) * width, (y0 - y9) * height)
    + Math.hypot((x5 - x17) * width, (y5 - y17) * height);
  if (scale < 1) return null;

  const hLen = model.b.length;
  const sLen = model.c.length;
  if (!_hiddenScratch || _hiddenScratch.length !== hLen) _hiddenScratch = new Float64Array(hLen);
  if (!_scoresScratch || _scoresScratch.length !== sLen) _scoresScratch = new Float64Array(sLen);

  for (let j = 0; j < hLen; j++) _hiddenScratch[j] = model.b[j];
  const pairs = model.pairs;
  const mean = model.mean;
  const std = model.std;
  const w = model.w;
  for (let i = 0; i < pairs.length; i++) {
    const a = points[pairs[i][0]];
    const b = points[pairs[i][1]];
    const dist = Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
    const feature = (dist / scale - mean[i]) / std[i];
    const wi = w[i];
    for (let j = 0; j < hLen; j++) _hiddenScratch[j] += feature * wi[j];
  }

  for (let k = 0; k < sLen; k++) _scoresScratch[k] = model.c[k];
  const v = model.v;
  for (let j = 0; j < hLen; j++) {
    const hj = _hiddenScratch[j];
    if (hj <= 0) continue;
    const vj = v[j];
    for (let k = 0; k < sLen; k++) _scoresScratch[k] += hj * vj[k];
  }

  let best = _scoresScratch[0], bestIdx = 0;
  for (let k = 1; k < sLen; k++) {
    if (_scoresScratch[k] > best) {
      best = _scoresScratch[k];
      bestIdx = k;
    }
  }
  let expSum = 0;
  for (let k = 0; k < sLen; k++) expSum += Math.exp(_scoresScratch[k] - best);
  const p4 = points[4], p8 = points[8];
  const pinchDist = Math.hypot((p4.x - p8.x) * width, (p4.y - p8.y) * height);
  return {
    gesture: model.classes[bestIdx],
    confidence: 1 / expSum,
    pinch: pinchDist / scale,
  };
}

if (typeof module === 'object' && module.exports) module.exports = predictGesture;
