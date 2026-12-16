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
    const alpha = new Uint8Array(inkWidth * inkHeight);
    for (let y = 0; y < inkHeight; y++) {
      for (let x = 0; x < inkWidth; x++) {
        const source = ((y + top) * width + x + left) * 4 + 3;
        const a = data[source];
        alpha[y * inkWidth + x] = a;
        mask[y * inkWidth + x] = Number(a >= alphaThreshold);
      }
    }
    return { mask, alpha, width: inkWidth, height: inkHeight, left, top };
  }

  function padGrayImage(gray, w, h) {
    const padY = Math.max(16, Math.round(h * 0.25));
    const padX = Math.max(22, Math.round(h * 0.34));
    let outW = w + 2 * padX;
    let outH = h + 2 * padY;
    if (outW > outH * 2.6) outH = Math.round(outW / 2.6);
    if (outH > outW * 1.4) outW = Math.round(outH * 1.4);

    const offX = Math.floor((outW - w) / 2);
    const offY = Math.floor((outH - h) / 2);
    const data = new Uint8Array(outW * outH).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) data[(y + offY) * outW + (x + offX)] = gray[y * w + x];
    }
    return { data, width: outW, height: outH };
  }

  function handwritingImage(ink) {
    const { mask, width, height, alpha } = ink;
    let runs = 0;
    let runLen = 0;
    for (let y = 0; y < height; y += 2) {
      let x = 0;
      while (x < width) {
        if (mask[y * width + x]) {
          const st = x;
          while (x < width && mask[y * width + x]) x++;
          runLen += (x - st);
          runs++;
        } else x++;
      }
    }
    const estStroke = runs ? runLen / runs : 4;
    const downscale = Math.max(width / 384, height / 384, 1);
    const dilateR = (downscale > 1.2 && estStroke < 2.5 * downscale)
      ? Math.min(2, Math.ceil((2.5 * downscale - estStroke) * 0.45))
      : 0;

    let w = width;
    let h = height;
    let gray = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const a = alpha ? alpha[i] : (mask[i] ? 255 : 0);
      gray[i] = a >= 24 ? Math.max(0, 255 - a) : 255;
    }

    if (dilateR > 0) {
      const dw = w + 2 * dilateR;
      const dh = h + 2 * dilateR;
      const dilated = new Uint8Array(dw * dh).fill(255);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const v = gray[y * w + x];
          if (v >= 235) continue;
          for (let dy = -dilateR; dy <= dilateR; dy++) {
            for (let dx = -dilateR; dx <= dilateR; dx++) {
              if (dx * dx + dy * dy <= dilateR * dilateR + 0.5) {
                const idx = (y + dilateR + dy) * dw + (x + dilateR + dx);
                const val = (dx === 0 && dy === 0) ? v : Math.min(255, v + 24);
                if (val < dilated[idx]) dilated[idx] = val;
              }
            }
          }
        }
      }
      gray = dilated;
      w = dw;
      h = dh;
    }
    return padGrayImage(gray, w, h);
  }

  // Secondary de-slanted + cross-dilated view for tilted/thin cursive words.
  function handwritingDeskewImage(ink) {
    const { mask, width, height, alpha } = ink;
    let w = width;
    let h = height;
    let gray = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const a = alpha ? alpha[i] : (mask[i] ? 255 : 0);
      gray[i] = a >= 24 ? Math.max(0, 255 - a) : 255;
    }

    // Estimate local vertical-stroke cursive shear k
    let num = 0;
    let den = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        if (gray[y * w + x] > 180) continue;
        for (let dy = 2; dy <= 5 && y + dy < h; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            const xx = x + dx;
            if (xx >= 0 && xx < w && gray[(y + dy) * w + xx] <= 180) {
              num += dx * dy;
              den += dy * dy;
            }
          }
        }
      }
    }
    const k = den > 0 ? Math.max(-0.32, Math.min(0.32, num / den)) : 0;
    if (Math.abs(k) > 0.08) {
      const cy = h / 2;
      const shiftPad = Math.ceil(Math.abs(k) * cy) + 2;
      const nw = w + 2 * shiftPad;
      const deskewed = new Uint8Array(nw * h).fill(255);
      for (let y = 0; y < h; y++) {
        const shift = -k * (y - cy);
        for (let x = 0; x < nw; x++) {
          const sx = x - shiftPad - shift;
          const x0 = Math.floor(sx);
          const f = sx - x0;
          if (x0 >= 0 && x0 + 1 < w) {
            deskewed[y * nw + x] = Math.round(gray[y * w + x0] * (1 - f) + gray[y * w + x0 + 1] * f);
          }
        }
      }
      gray = deskewed;
      w = nw;
    }

    // Gentle 1px 4-neighbor stroke reinforcement to close tiny cursive gaps
    const dw = w + 2;
    const dh = h + 2;
    const d = new Uint8Array(dw * dh).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = gray[y * w + x];
        if (v >= 230) continue;
        for (const [dx, dy] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const idx = (y + 1 + dy) * dw + (x + 1 + dx);
          const nv = (dx === 0 && dy === 0) ? v : Math.min(255, v + 30);
          if (nv < d[idx]) d[idx] = nv;
        }
      }
    }
    const res = padGrayImage(d, dw, dh);
    res.slanted = Math.abs(k) >= 0.05;
    return res;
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

  // An overlong crossbar gives an A the same five outer tips as a star.
  // Follow the two legs from the apex to the feet, independently of the bar.
  function matchCapitalA({ mask, width, height }) {
    if (height < 26 || width < .3 * height || width > 1.65 * height) return null;
    function runs(y) {
      const spans = [];
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (!mask[row + x]) continue;
        const start = x;
        while (x + 1 < width && mask[row + x + 1]) x++;
        spans.push([start, x]);
      }
      return spans;
    }
    const top = Math.round(.12 * height);
    const peak = runs(top);
    // One foot often ends higher than the other when the pen is lifted in air.
    let base = Math.round(.85 * height);
    while (base > .73 * height && runs(base).length === 1) base--;
    const feet = runs(base);
    if (!peak.length || feet.length !== 2) return null;
    const left = (feet[0][0] + feet[0][1]) / 2;
    const right = (feet[1][0] + feet[1][1]) / 2;
    const span = right - left;
    const apex = (peak[0][0] + peak.at(-1)[1]) / 2;
    if (span < .38 * width || apex < left + .18 * span || apex > right - .18 * span ||
        peak.at(-1)[1] - peak[0][0] > .72 * span ||
        feet[1][0] - feet[0][1] < .42 * span) return null;

    let supported = 0, extra = 0, barStart = -1, barEnd = -1;
    // A closed bottom edge belongs to a triangle, even before a bar is added.
    const lowerCenter = Math.round((left + right) / 2);
    for (let y = base; y < height; y++) {
      if (mask[y * width + lowerCenter]) return null;
    }
    const tolerance = .16 * span;
    for (let y = base; y >= top; y--) {
      const t = (y - top) / (base - top);
      const a = apex + (left - apex) * t, b = apex + (right - apex) * t;
      const row = runs(y);
      const near = x => row.some(([lo, hi]) => lo <= x + tolerance && hi >= x - tolerance);
      if (near(a) && near(b)) supported++;
      if (y < height * .32) continue;
      const middle = Math.round((a + b) / 2);
      if (mask[y * width + middle] && (barStart < 0 || barStart === y + 1)) {
        if (barEnd < 0) barEnd = y;
        barStart = y;
      }
      if (row.length > 2) extra++;
    }
    if (supported < .88 * (base - top + 1) || extra > height * .09) return null;
    // Thick strokes near the apex can merge above the actual crossbar.
    const strokeWidth = Math.max(...feet.map(([lo, hi]) => hi - lo + 1));
    if (barEnd < .35 * height + .2 * strokeWidth) return 'open';
    if (barEnd - barStart > .24 * height || barEnd > .8 * height) return null;
    // A sloping crossbar can occupy several rows. Check its horizontal reach.
    const barY = (barStart + barEnd) / 2;
    const center = apex + ((left + right) / 2 - apex) * (barY - top) / (base - top);
    const reach = .35 * span * barY / base;
    for (let x = Math.round(center - reach); x <= center + reach; x++) {
      let found = false;
      for (let y = barStart - Math.ceil(.04 * height); y <= barEnd + .04 * height; y++) {
        if (mask[y * width + x]) { found = true; break; }
      }
      if (!found) return null;
    }
    return 'complete';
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
      // Each tip needs two arms. A crossbar end or a lone leg has just one.
      for (const j of [2, 3]) {
        const other = tips[(i + j) % 5];
        const probe = { x: .74 * a.x + .26 * other.x, y: .74 * a.y + .26 * other.y };
        if (!points.some(p => squaredDistance(p, probe) < (diagonal * .05) ** 2)) return false;
      }
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const inset = { x: (mid.x + center.x) / 2, y: (mid.y + center.y) / 2 };
      if (points.some(p => squaredDistance(p, inset) < tolerance ** 2)) bends++;
      edges.push([a, inset], [inset, b], [a, tips[(i + 2) % 5]]);
    }
    if (bends < 4) return false;
    const matches = points.filter(p => edges.some(([a,b]) => segmentDistance(p,a,b) < tolerance));
    return matches.length > points.length * .86;
  }

  // Topological scan profile separates open handwriting words & cursive loops
  // from simple lines, polygons, and stars without blocking test shapes.
  function inkProfile({ mask, width, height }) {
    let colNonZero = 0, colMulti = 0, maxColRuns = 0;
    const colHasInk = new Uint8Array(width);
    for (let x = 0; x < width; x++) {
      let runs = 0, prev = 0;
      for (let y = 0; y < height; y++) {
        const v = mask[y * width + x];
        if (v) colHasInk[x] = 1;
        if (v && !prev) runs++;
        prev = v;
      }
      if (runs > 0) {
        colNonZero++;
        if (runs >= 2) colMulti++;
        if (runs > maxColRuns) maxColRuns = runs;
      }
    }
    let rowNonZero = 0, rowMulti = 0;
    for (let y = 0; y < height; y++) {
      let runs = 0, prev = 0;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const v = mask[row + x];
        if (v && !prev) runs++;
        prev = v;
      }
      if (runs > 0) {
        rowNonZero++;
        if (runs >= 2) rowMulti++;
      }
    }
    let xClusters = 0, inCluster = false, emptyGap = 0;
    const gapLimit = Math.max(2, Math.round(height * 0.04));
    for (let x = 0; x < width; x++) {
      if (colHasInk[x]) {
        if (!inCluster) { xClusters++; inCluster = true; }
        emptyGap = 0;
      } else if (inCluster) {
        emptyGap++;
        if (emptyGap >= gapLimit) inCluster = false;
      }
    }
    return {
      colMultiFrac: colMulti / (colNonZero || 1),
      rowMultiFrac: rowMulti / (rowNonZero || 1),
      maxColRuns,
      xClusters,
      aspect: width / (height || 1),
    };
  }

  function findShape(ink) {
    if (Math.max(ink.width, ink.height) < 26) return null;
    const profile = inkProfile(ink);
    const { points, width, height } = sampleInk(ink);
    if (points.length < 12) return null;
    if (isLine(points)) {
      // Cursive words with aspect > 4:1 look flat to PCA variance; block if looping crossings exist
      if (profile.maxColRuns >= 2 && profile.colMultiFrac >= 0.14 && profile.rowMultiFrac >= 0.14) return null;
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
    const compactShape = profile.aspect >= 0.54 && profile.aspect <= 1.85;
    if (corners.length === 5 && compactShape && fitsStar(points, corners, diagonal)) {
      return { name: 'Star' };
    }
    const vertices = corners.map(p => [p.x / (width - 1), p.y / (height - 1)]);
    const diamond = corners.length === 4 && vertices.every(([x,y]) =>
      Math.min(Math.abs(x - .5), Math.abs(y - .5)) < .17);
    const polygon = corners.length === 3 ? 'Triangle' : diamond ? 'Diamond'
      : corners.length === 4 && hasRightAngles(corners) ? 'Rectangle'
      : corners.length === 5 ? 'Pentagon' : corners.length === 6 ? 'Hexagon' : null;
    if (polygon) {
      if (['Diamond', 'Pentagon', 'Hexagon'].includes(polygon) && !compactShape) return null;
      if (polygon === 'Rectangle' && (profile.maxColRuns >= 3 || profile.colMultiFrac < 0.55 || profile.rowMultiFrac < 0.55)) return null;
      if (fitsPolygon(points, corners, diagonal * (corners.length >= 5 ? .052 : .07))) {
        return { name: polygon, corners: vertices };
      }
    }
    if ((profile.aspect <= 2.2 || profile.colMultiFrac >= 0.60) && fitsOval(points, width, height)) {
      return { name: 'Circle or oval' };
    }
    return null;
  }

  function fitShape(ink) {
    return matchCapitalA(ink) ? null : findShape(ink);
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

  // Resolve overlapping letter/shape candidates before the slower word reader.
  function classifyInk(ink, lettersOnly = false) {
    const capitalA = matchCapitalA(ink);
    if (capitalA === 'complete') return { word: 'A' };
    if (capitalA === 'open') return { incomplete: true };
    const shape = findShape(ink);
    if (!lettersOnly && shape) return { shape };
    if (lettersOnly && shape?.name === 'Circle or oval') return { word: 'O' };
    if (lettersOnly && shape?.name === 'Line' && ink.height > 3 * ink.width) return { word: 'I' };
    const profile = inkProfile(ink);
    // In general Smart Pen mode, only snap single isolated glyphs (xClusters === 1, square-ish aspect)
    // so short cursive words ("hi", "in", "no", "cat") route straight to TrOCR.
    if (lettersOnly || (profile.xClusters === 1 && ink.width <= ink.height * 1.15)) {
      const letter = readLetter(ink);
      if (letter && (lettersOnly || (letter.probability >= .5 && profile.maxColRuns <= 2 && (profile.maxColRuns <= 1 || letter.probability >= .96)))) {
        return { word: letter.text };
      }
    }
    return null;
  }

  const recognition = { extractInk, detectShape, fitShape, handwritingImage, handwritingDeskewImage, readLetter, classifyInk };
  if (typeof module === 'object' && module.exports) module.exports = recognition;
  else window.InkRecognition = recognition;
}());
