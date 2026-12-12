(function () {
  'use strict';

  function extractInk({ data, width, height }) {
    const alphaThreshold = 32;
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    let count = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] < alphaThreshold) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        count++;
      }
    }
    if (count < 12) return null;

    const inkWidth = right - left + 1;
    const inkHeight = bottom - top + 1;
    const mask = new Uint8Array(inkWidth * inkHeight);
    for (let y = 0; y < inkHeight; y++) {
      for (let x = 0; x < inkWidth; x++) {
        const source = ((y + top) * width + x + left) * 4 + 3;
        mask[y * inkWidth + x] = Number(data[source] >= alphaThreshold);
      }
    }
    return { mask, width: inkWidth, height: inkHeight, left, top };
  }

  function handwritingImage(ink) {
    const padding = Math.max(6, Math.round(ink.height * 0.16));
    const width = ink.width + 2 * padding;
    const height = ink.height + 2 * padding;
    const data = new Uint8Array(width * height).fill(255);
    for (let y = 0; y < ink.height; y++) {
      for (let x = 0; x < ink.width; x++) {
        if (ink.mask[y * ink.width + x]) data[(y + padding) * width + x + padding] = 0;
      }
    }
    return { data, width, height };
  }

  function sampleInk(ink) {
    const step = Math.max(1, Math.max(ink.width, ink.height) / 72);
    const width = Math.ceil(ink.width / step);
    const height = Math.ceil(ink.height / step);
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < ink.height; y++) {
      for (let x = 0; x < ink.width; x++) {
        if (ink.mask[y * ink.width + x]) pixels[Math.floor(y / step) * width + Math.floor(x / step)] = 1;
      }
    }
    const points = [];
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (pixels[y * width + x]) points.push({ x, y });
      }
    }
    return { points, width, height };
  }

  function isLine(points) {
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumYY = 0;
    let sumXY = 0;
    for (const { x, y } of points) {
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumYY += y * y;
      sumXY += x * y;
    }
    const n = points.length;
    const xx = sumXX - sumX * sumX / n;
    const yy = sumYY - sumY * sumY / n;
    const xy = sumXY - sumX * sumY / n;
    const spread = Math.hypot(xx - yy, 2 * xy);
    // Ratio of perpendicular to parallel variance along the best-fitting axis.
    return (xx + yy - spread) < 0.024 * (xx + yy + spread);
  }

  function cross(a, b, c) {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  }

  function convexHull(points) {
    // sampleInk produces points sorted by x and then y.
    function chain(ordered) {
      const edge = [];
      for (const point of ordered) {
        while (edge.length > 1 && cross(edge.at(-2), edge.at(-1), point) <= 0) edge.pop();
        edge.push(point);
      }
      edge.pop();
      return edge;
    }
    return chain(points).concat(chain([...points].reverse()));
  }

  function squaredDistance(a, b) {
    return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
  }

  function segmentDistance(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const fraction = ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy);
    const t = Math.max(0, Math.min(1, fraction));
    return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy);
  }

  function simplifyHull(corners, tolerance) {
    while (corners.length > 3) {
      let remove = -1;
      let smallest = tolerance;
      for (let i = 0; i < corners.length; i++) {
        const previous = corners[(i + corners.length - 1) % corners.length];
        const next = corners[(i + 1) % corners.length];
        const distance = segmentDistance(corners[i], previous, next);
        if (distance < smallest) {
          smallest = distance;
          remove = i;
        }
      }
      if (remove < 0) break;
      corners.splice(remove, 1);
    }
    return corners;
  }

  function hasRightAngles(corners) {
    return corners.every((corner, i) => {
      const previous = corners[(i + 3) % 4];
      const next = corners[(i + 1) % 4];
      const product = (previous.x - corner.x) * (next.x - corner.x)
        + (previous.y - corner.y) * (next.y - corner.y);
      const lengths = Math.sqrt(squaredDistance(previous, corner) * squaredDistance(next, corner));
      return Math.abs(product / lengths) <= 0.38;
    });
  }

  function fitsPolygon(points, corners, tolerance) {
    const edges = corners.map((corner, i) => [corner, corners[(i + 1) % corners.length]]);
    const nearEdge = points.filter((point) => edges.some(([a, b]) => segmentDistance(point, a, b) <= tolerance));
    if (nearEdge.length < 0.89 * points.length) return false;
    // Require ink along every edge so an open loop or an angle is not a polygon.
    return edges.every(([a, b]) => [0.18, 0.39, 0.61, 0.82].every((fraction) => {
      const probe = { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
      return points.some((point) => squaredDistance(point, probe) <= tolerance ** 2);
    }));
  }

  function fitsOval(points, width, height) {
    const halfWidth = (width - 1) / 2;
    const halfHeight = (height - 1) / 2;
    const sectors = new Set();
    let nearOutline = 0;
    for (const point of points) {
      const x = (point.x - halfWidth) / halfWidth;
      const y = (point.y - halfHeight) / halfHeight;
      const radius = Math.hypot(x, y);
      if (radius < 0.68 || radius > 1.19) continue;
      nearOutline++;
      sectors.add(Math.floor((Math.atan2(y, x) + Math.PI) * 12 / Math.PI) % 24);
    }
    return nearOutline >= 0.85 * points.length && sectors.size >= 22;
  }

  // Both a pentagram and an outlined star have five inward bends near the
  // intersections of the hull's diagonals. A pentagon has no ink there.
  function fitsStar(points, tips, diagonal) {
    const center = {
      x: tips.reduce((s, p) => s + p.x, 0) / 5,
      y: tips.reduce((s, p) => s + p.y, 0) / 5,
    };
    const tolerance = diagonal * .075;
    const edges = [];
    let bends = 0;
    for (let i = 0; i < 5; i++) {
      const a = tips[i], b = tips[(i + 1) % 5];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const inset = { x: (mid.x + center.x) / 2, y: (mid.y + center.y) / 2 };
      if (points.some(p => squaredDistance(p, inset) < tolerance ** 2)) bends++;
      edges.push([a, inset], [inset, b], [a, tips[(i + 2) % 5]]);
    }
    if (bends < 4) return false;
    const matches = points.filter(p => edges.some(([a,b]) => segmentDistance(p,a,b) < tolerance));
    return matches.length > points.length * .86;
  }

  function fitShape(ink) {
    if (Math.max(ink.width, ink.height) < 26) return null;
    const { points, width, height } = sampleInk(ink);
    if (points.length < 12) return null;
    if (isLine(points)) {
      const horizontal = width >= height;
      const along = p => horizontal ? p.x : p.y;
      const across = p => horizontal ? p.y : p.x;
      const mean = pts => pts.reduce((sum, p) => sum + across(p), 0) / pts.length;
      const length = (horizontal ? width : height) - 1;
      const descending = mean(points.filter(p => along(p) < length * .2)) >
        mean(points.filter(p => along(p) > length * .8));
      return { name: 'Line', descending };
    }
    if (Math.min(width, height) < 12) return null;
    const diagonal = Math.hypot(width, height);
    const corners = simplifyHull(convexHull(points), diagonal * 0.055);
    if (corners.length === 5 && fitsStar(points, corners, diagonal)) return { name: 'Star' };
    const vertices = corners.map(p => [p.x / (width - 1), p.y / (height - 1)]);
    const diamond = corners.length === 4 && vertices.every(([x,y]) =>
      Math.min(Math.abs(x - .5), Math.abs(y - .5)) < .17);
    const polygon = corners.length === 3 ? 'Triangle' : diamond ? 'Diamond'
      : corners.length === 4 && hasRightAngles(corners) ? 'Rectangle'
      : corners.length === 5 ? 'Pentagon' : corners.length === 6 ? 'Hexagon' : null;
    if (polygon && fitsPolygon(points, corners, diagonal * (corners.length >= 5 ? .052 : .07))) {
      return { name: polygon, corners: vertices };
    }
    if (fitsOval(points, width, height)) return { name: 'Circle or oval' };
    return null;
  }

  function detectShape(ink) {
    return fitShape(ink)?.name || null;
  }

  let layers;
  function readLetter({ mask, width, height }) {
    if (!globalThis.letterWeights) return null;
    if (!layers) layers = globalThis.letterWeights.map(([scale, encoded]) =>
      Float32Array.from(atob(encoded), ch => (ch.charCodeAt(0) << 24 >> 24) * scale));

    // Expand very thin pen strokes to approach the thickness of scanned ink.
    const density = mask.reduce((total, value) => total + value, 0) / mask.length;
    const radius = Math.round(Math.min(width, height) * Math.max(0, .36 - density) * .22);
    if (radius > 0) {
      for (let axis = 0; axis < 2; axis++) {
        const rows = axis ? width : height;
        const cols = axis ? height : width;
        const expanded = new Uint8Array(rows * (cols + radius * 2));
        for (let row = 0; row < rows; row++) {
          let last = -Infinity;
          for (let col = 0; col < cols + radius * 2; col++) {
            if (col < cols && mask[axis ? col * width + row : row * width + col]) last = col;
            if (col - last <= radius * 2) expanded[axis ? col * width + row : row * (cols + radius * 2) + col] = 1;
          }
        }
        mask = expanded;
        if (axis) height += radius * 2;
        else width += radius * 2;
      }
    }

    // Area-average the tight crop, matching the 16 x 16 training inputs.
    const features = new Float32Array(256);
    for (let y = 0; y < height; y++) {
      const top = y * 16 / height, bottom = (y + 1) * 16 / height;
      for (let x = 0; x < width; x++) {
        if (!mask[y * width + x]) continue;
        const left = x * 16 / width, right = (x + 1) * 16 / width;
        for (let row = Math.floor(top); row < bottom; row++) {
          const dy = Math.min(bottom, row + 1) - Math.max(top, row);
          for (let col = Math.floor(left); col < right; col++) {
            features[row * 16 + col] += dy * (Math.min(right, col + 1) - Math.max(left, col));
          }
        }
      }
    }
    function dense(input, weights, bias) {
      const out = bias.slice();
      for (let i = 0; i < input.length; i++) {
        if (input[i] <= 0) continue; // ReLU
        for (let j = 0; j < out.length; j++) out[j] += input[i] * weights[i * out.length + j];
      }
      return out;
    }
    const hidden = dense(features, layers[0], layers[1]);
    const scores = dense(hidden, layers[2], layers[3]);
    const best = Math.max(...scores);
    const probability = 1 / scores.reduce((sum, score) => sum + Math.exp(score - best), 0);
    return { text: String.fromCharCode(65 + scores.indexOf(best)), probability };
  }

  const recognition = { extractInk, detectShape, fitShape, handwritingImage, readLetter };
  if (typeof module === 'object' && module.exports) module.exports = recognition;
  else window.InkRecognition = recognition;
}());
