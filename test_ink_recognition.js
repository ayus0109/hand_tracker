const assert = require('node:assert/strict');
const test = require('node:test');
require('./web/letter-weights.js');
const { readLetter, classifyInk } = require('./web/ink-recognition.js');
const { extractInk, detectShape, fitShape, handwritingImage } = require('./web/ink-recognition.js');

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

test('preserves placement and direction for in-place correction', () => {
  const rising = extractInk(drawFixture([[[40, 140], [160, 30]]]));
  assert.deepEqual([rising.left, rising.top], [37, 27]);
  assert.equal(fitShape(rising).descending, true);
  assert.equal(fitShape(extractInk(drawFixture([[[40, 30], [160, 140]]]))).descending, false);
  const loop = [[80,143],[112,129],[148,108],[157,84],[146,60],[116,45],
    [78,48],[42,78],[36,100],[49,131],[80,136],[114,130]];
  assert.equal(detectShape(extractInk(drawFixture([loop]))), 'Circle or oval');
});

test('recognizes isolated letters across fine, medium and bold pen widths', () => {
  const cases = {
    A: [[[40,140],[85,30],[130,140]],[[60,95],[110,95]]],
    H: [[[40,30],[40,140]],[[125,30],[125,140]],[[40,85],[125,85]]],
    L: [[[50,30],[50,142],[117,142]]],
    T: [[[42,30],[145,30]],[[91,30],[91,140]]],
    X: [[[40,30],[115,130]],[[115,30],[40,130]]],
    M: [[[40,140],[40,30],[88,105],[140,30],[140,140]]],
  };
  for (const [letter, paths] of Object.entries(cases)) {
    for (const radius of [2,4,7]) {
      const ink = extractInk(drawFixture(paths, radius));
      assert.equal(fitShape(ink), null);
      const prediction = readLetter(ink);
      assert.equal(prediction.text, letter);
      assert.ok(prediction.probability >= .5);
      assert.equal(classifyInk(ink)?.word, letter);
    }
  }
});

test('recognizes an A with overhanging, slanted or retraced crossbars instead of a star', () => {
  const examples = [
    [[[51,148],[89,31],[149,148]],[[29,86],[165,86]]],
    [[[51,148],[78,44],[93,31],[108,39],[149,148]],[[29,90],[165,81]]],
    [[[40,148],[90,28]],[[94,32],[145,151]],[[26,99],[169,102]]],
    [[[43,150],[89,30],[147,151],[119,94],[37,94]]],
    [[[50,152],[58,104],[83,43],[95,30],[105,40],[145,128]],[[30,80],[165,70]]],
  ];
  for (const paths of examples) {
    for (const radius of [2,4,8,14]) {
      const ink = extractInk(drawFixture(paths,radius));
      assert.equal(detectShape(ink), null);
      assert.equal(classifyInk(ink)?.word, 'A');
      assert.equal(classifyInk(ink, true)?.word, 'A');
    }
  }
});

test('waits for the crossbar on a paused A and still accepts a closed triangle', () => {
  const legs = [[51,148],[89,31],[149,148]];
  for (const radius of [2,4,8,14]) {
    const ink = extractInk(drawFixture([legs], radius));
    assert.deepEqual(classifyInk(ink), { incomplete: true });
  }
  const closed = extractInk(drawFixture([[...legs,legs[0]]]));
  assert.equal(classifyInk(closed)?.shape?.name, 'Triangle');
});

test('detects outlined and crossed five-point stars with uneven tips', () => {
  const outline = Array.from({length:10}, (_,i) => {
    const r = i % 2 ? 30 : 75;
    return [110+r*Math.sin(i*Math.PI/5), 90-r*Math.cos(i*Math.PI/5)];
  });
  outline[4][0] += 7;
  const crossed = [0,4,8,2,6,0].map(i => outline[i]);
  for (const path of [[...outline,outline[0]], crossed]) {
    for (const radius of [2,4,8,14]) {
      assert.equal(classifyInk(extractInk(drawFixture([path],radius)))?.shape?.name, 'Star');
    }
  }
});

test('distinguishes regular polygons from rounded loops', () => {
  for (const [n, label] of [[4,'Diamond'],[5,'Pentagon'],[6,'Hexagon'],[64,'Circle or oval']]) {
    const path = Array.from({length:n+1}, (_,i) =>
      [110+72*Math.sin(i*2*Math.PI/n),90-72*Math.cos(i*2*Math.PI/n)]);
    assert.equal(detectShape(extractInk(drawFixture([path], 4))), label);
  }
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
  assert.ok(converted.data.some(v => v < 64));
});

test('does not hijack wide cursive ribbons or narrow multi-stroke words as shapes or single letters', () => {
  // Simulate a wide cursive word ribbon with internal loops (5 peaks, wide aspect > 3.5)
  const cursiveRibbon = drawFixture([
    [[20, 110], [40, 50], [60, 110], [85, 65], [105, 110], [130, 55], [155, 110], [180, 60], [205, 110]],
    [[35, 95], [75, 80], [115, 95], [150, 80], [190, 95]],
  ], 3);
  const ink = extractInk(cursiveRibbon);
  assert.equal(detectShape(ink), null);
  assert.equal(classifyInk(ink, false), null);

  // Two distinct characters side-by-side in a narrow box ("hi") must route to TrOCR, not readLetter
  const shortWord = drawFixture([
    [[55, 45], [55, 125]],
    [[55, 90], [82, 90], [82, 125]],
    [[108, 82], [108, 125]],
    [[108, 56], [108, 58]],
  ], 3);
  assert.equal(classifyInk(extractInk(shortWord), false), null);

  // Deskew image view produces valid non-empty padded grayscale buffer for TrOCR
  const { handwritingDeskewImage } = require('./web/ink-recognition.js');
  const deskewed = handwritingDeskewImage(ink);
  assert.ok(deskewed.width >= ink.width);
  assert.ok(deskewed.height >= ink.height);
  assert.equal(deskewed.data[0], 255);
  assert.ok(deskewed.data.some(v => v < 64));
});

test('cursive lexicon post-corrector fixes common OCR typos while preserving proper nouns', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const workerSrc = fs.readFileSync('./web/handwriting-worker.js', 'utf8')
    .replace("import './handwriting-lexicon.js';", '')
    .replace('self.addEventListener(', 'if (false) self.addEventListener(');
  require('./web/handwriting-lexicon.js');
  const sandbox = {
    globalThis: { handwritingLexicon: globalThis.handwritingLexicon },
    self: { location: { href: 'http://localhost/' } },
    URL, Math, Map, Set, RegExp, console,
  };
  vm.runInNewContext(workerSrc + '\n__post = postProcessText;', sandbox);
  const fix = s => sandbox.__post(s).text;
  assert.equal(fix('nume'), 'name');
  assert.equal(fix('gord.'), 'good');
  assert.equal(fix('ni'), 'hi');
  assert.equal(fix('helo'), 'hello');
  assert.equal(fix('wrold'), 'world');
  assert.equal(fix('Ayush'), 'Ayush');
  assert.equal(fix('whiteboard.'), 'whiteboard');
});
