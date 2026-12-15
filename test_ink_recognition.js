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

// Hand-entered block letter strokes, separate from the clean output glyphs.
const capitals = {
  A: [[[10,100],[43,1],[81,99]],[[14,61],[78,59]]],
  B: [[[7,100],[6,4],[47,3],[65,12],[68,29],[60,42],[42,49],[9,49]],
      [[40,49],[65,54],[74,69],[71,86],[53,98],[7,99]]],
  C: [[[76,15],[61,4],[38,2],[17,10],[6,31],[4,67],[19,90],[38,99],[61,96],[76,83]]],
  D: [[[6,99],[5,3],[41,4],[61,13],[75,37],[75,64],[61,85],[42,97],[6,99]]],
  E: [[[76,4],[8,4],[7,99],[78,99]],[[7,49],[62,48]]],
  F: [[[75,4],[7,3],[6,100]],[[7,47],[64,48]]],
  G: [[[73,18],[58,4],[30,3],[13,13],[4,38],[6,72],[24,95],[48,99],[73,86],[74,55],[43,55]]],
  H: [[[6,3],[7,98]],[[73,1],[74,99]],[[5,51],[74,49]]],
  I: [[[12,2],[68,3]],[[40,3],[39,98]],[[11,98],[69,98]]],
  J: [[[16,4],[79,4]],[[62,5],[61,76],[55,92],[39,99],[23,97],[8,82]]],
  K: [[[7,3],[6,99]],[[72,3],[8,56]],[[31,38],[78,99]]],
  L: [[[8,2],[7,99],[75,98]]],
  M: [[[5,99],[6,2],[43,66],[78,3],[80,100]]],
  N: [[[7,99],[5,2],[76,98],[76,1]]],
  O: [[[42,2],[22,6],[8,24],[4,51],[10,77],[24,95],[46,99],[67,86],[76,58],[73,30],[60,9],[42,2]]],
  P: [[[5,99],[5,3],[47,3],[64,10],[71,26],[68,39],[54,52],[6,54]]],
  Q: [[[42,2],[18,9],[5,34],[7,65],[19,86],[42,92],[65,84],[74,62],[73,28],[60,8],[42,2]],[[49,67],[84,102]]],
  R: [[[6,100],[6,3],[43,3],[62,7],[72,25],[66,42],[48,51],[6,52]],[[39,52],[78,99]]],
  S: [[[72,14],[56,3],[29,3],[12,11],[8,29],[19,42],[61,55],[74,69],[69,86],[55,97],[28,98],[7,85]]],
  T: [[[3,4],[80,3]],[[41,4],[40,100]]],
  U: [[[6,3],[7,70],[14,89],[32,99],[55,97],[71,82],[74,64],[75,1]]],
  V: [[[5,3],[41,99],[78,2]]],
  W: [[[3,2],[24,100],[46,40],[69,99],[89,1]]],
  X: [[[6,3],[74,100]],[[73,2],[7,100]]],
  Y: [[[5,3],[42,51],[77,2]],[[42,51],[41,99]]],
  Z: [[[5,3],[76,3],[6,98],[79,98]]],
};

function letterFixture(paths, slant = 0) {
  return paths.map(path => path.map(([x,y]) => [42 + 1.3*x + slant*(50-y), 20 + 1.35*y]));
}

function regularShape(n, radius = 69) {
  return Array.from({length:n+1}, (_,i) =>
    [110+radius*Math.sin(i*2*Math.PI/n),90-radius*Math.cos(i*2*Math.PI/n)]);
}

const shapes = {
  Line: [[[42,142],[166,36]]],
  Arrow: [[[27,90],[190,90]],[[153,60],[190,90],[153,120]]],
  Triangle: [[[45,150],[109,28],[175,150],[45,150]]],
  Rectangle: [[[35,35],[181,35],[181,144],[35,144],[35,35]]],
  Diamond: [regularShape(4)],
  Pentagon: [regularShape(5)],
  Hexagon: [regularShape(6)],
  'Circle or oval': [regularShape(72)],
  Star: [[0,2,4,1,3,0].map(i => regularShape(5)[i])],
};

test('default mode recognizes block capitals A-Z with slant and all pen sizes', () => {
  assert.equal(Object.keys(capitals).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  for (const [letter, paths] of Object.entries(capitals)) {
    for (const slant of [0, -.12, .12]) {
      for (const radius of [2, 4, 8, 14]) {
        const ink = extractInk(drawFixture(letterFixture(paths, slant), radius));
        assert.equal(classifyInk(ink, false, radius * 2)?.word, letter,
          letter + ' at slant ' + slant + ', radius ' + radius);
      }
    }
  }
});

test('automatic shapes survive all four pen widths', () => {
  for (const [name, paths] of Object.entries(shapes)) {
    for (const radius of [2, 4, 8, 14]) {
      const ink = extractInk(drawFixture(paths, radius));
      assert.equal(classifyInk(ink, false, radius * 2)?.shape?.name, name, name + ' radius ' + radius);
    }
  }
});

test('a wide oval stays a shape alongside a taller letter O', () => {
  const oval = regularShape(72).map(([x,y]) => [x,90+(y-90)*.64]);
  for (const radius of [2,4,8,14]) {
    const ink = extractInk(drawFixture([oval],radius));
    assert.equal(classifyInk(ink,false,radius*2)?.shape?.name, 'Circle or oval');
    assert.equal(classifyInk(ink,true,radius*2)?.word, 'O');
  }
});

test('rounded corners on a diamond do not count as extra sides', () => {
  const diamond = [[110,20],[179,83],[179,100],[117,159],[41,102],[41,84],[110,20]];
  const ink = extractInk(drawFixture([diamond], 4));
  assert.equal(classifyInk(ink, false, 8)?.shape?.name, 'Diamond');
});

test('arrows point in the drawn direction and stay distinct from T and Y', () => {
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    const c = Math.cos(angle), s = Math.sin(angle);
    const paths = [[[-64,0],[64,0]],[[34,-25],[64,0],[34,25]]].map(path =>
      path.map(([x,y]) => [110+x*c-y*s,90+x*s+y*c]));
    const ink = extractInk(drawFixture(paths,4));
    const arrow = classifyInk(ink,false,8)?.shape;
    assert.equal(arrow?.name, 'Arrow');
    assert.ok((arrow.end.x-arrow.start.x)*c + (arrow.end.y-arrow.start.y)*s > .8);
  }
});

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
      assert.equal(classifyInk(ink, false, 2*radius)?.word, 'A');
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
  assert.ok(converted.data.includes(0));
});
