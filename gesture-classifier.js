// Use the same 25 palm-normalized distances as train_gestures.py. Distances
// are measured in video pixels, before mirroring or stretching to the board.
function predictGesture(points, width, height) {
  const model = globalThis.gestureWeights;
  if (!model || points.length !== 21) return null;
  function distance(i, j) {
    return Math.hypot((points[i].x - points[j].x) * width, (points[i].y - points[j].y) * height);
  }
  const scale = distance(0, 9) + distance(5, 17);
  if (scale < 1) return null;
  const hidden = model.b.slice();
  for (let i = 0; i < model.pairs.length; i++) {
    const [a, b] = model.pairs[i];
    const feature = (distance(a, b) / scale - model.mean[i]) / model.std[i];
    for (let j = 0; j < hidden.length; j++) hidden[j] += feature * model.w[i][j];
  }
  const scores = model.c.slice();
  for (let j = 0; j < hidden.length; j++) {
    if (hidden[j] <= 0) continue;
    for (let k = 0; k < scores.length; k++) scores[k] += hidden[j] * model.v[j][k];
  }
  const best = Math.max(...scores);
  const confidence = 1 / scores.reduce((sum, score) => sum + Math.exp(score - best), 0);
  const gesture = model.classes[scores.indexOf(best)];
  return { gesture, confidence, pinch: distance(4, 8) / scale };
}

if (typeof module === 'object' && module.exports) module.exports = predictGesture;
