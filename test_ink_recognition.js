const assert = require('node:assert/strict');
const test = require('node:test');
const { extractInk, detectShape, handwritingImage } = require('./web/ink-recognition.js');

function drawFixture(paths, strokeRadius = 3) {
  const width = 220;
  const height = 180;
  const data = new Uint8Array(width * height * 4);
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const [x1, y1] = path[i - 1];
      const [x2, y2] = path[i];
      const length = Math.ceil(Math.hypot(x2 - x1, y2 - y1));
      for (let j = 0; j <= length; j++) {
        const x = Math.round(x1 + (x2 - x1) * j / length);
        const y = Math.round(y1 + (y2 - y1) * j / length);
        for (let dy = -strokeRadius; dy <= strokeRadius; dy++) {
          for (let dx = -strokeRadius; dx <= strokeRadius; dx++) {
            if (dx * dx + dy * dy <= strokeRadius ** 2) data[((y + dy) * width + x + dx) * 4 + 3] = 255;
          }
        }
      }
    }
  }
  return { data, width, height };
}

test('detects open lines, closed triangles, rectangles, and ovals', () => {
  const oval = Array.from({ length: 65 }, (_, i) => {
    const angle = i / 64 * 2 * Math.PI;
    return [110 + Math.cos(angle) * 63, 87 + Math.sin(angle) * 42];
  });
  const examples = [
    ['Line', [[[36, 140], [92, 95], [174, 40]]]],
    ['Triangle', [[[42, 143], [105, 37], [183, 143], [42, 143]]]],
    ['Rectangle', [[[48, 54], [164, 31], [183, 125], [67, 148], [48, 54]]]],
    ['Rectangle', [[[46, 50], [176, 50]], [[176, 51], [176, 132]], [[176, 132], [46, 132]], [[46, 132], [46, 50]]]],
    ['Circle or oval', [oval]],
  ];
  for (const [expected, paths] of examples) assert.equal(detectShape(extractInk(drawFixture(paths))), expected);
});

test('leaves ambiguous ink and open outlines unclassified', () => {
  const cross = [[[40, 45], [159, 140]], [[40, 140], [159, 45]]];
  const open = [[[45, 42], [160, 42], [160, 133], [45, 133]]];
  assert.equal(detectShape(extractInk(drawFixture(cross))), null);
  assert.equal(detectShape(extractInk(drawFixture(open))), null);
  assert.equal(extractInk(drawFixture([])), null);
});

test('crops transparent space and produces black ink on padded white for handwriting', () => {
  const image = drawFixture([[[40, 50], [110, 50]]]);
  const ink = extractInk(image);
  const converted = handwritingImage(ink);
  assert.ok(ink.width < image.width);
  assert.ok(converted.width > ink.width);
  assert.equal(converted.data.length, converted.width * converted.height);
  assert.equal(converted.data[0], 255);
  assert.ok(converted.data.includes(0));
});
