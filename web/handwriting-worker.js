import './handwriting-lexicon.js';

const modelName = 'Xenova/trocr-small-handwritten';
const bundle = new URL('./handwriting-assets/', self.location.href).href;
let reader;
let RawImage;

const WORD_LIST = (globalThis.handwritingLexicon || '').split('|').filter(Boolean);
const WORD_RANK = new Map(WORD_LIST.map((w, i) => [w, i]));

const CONFUSION_PAIRS = new Set([
  'au', 'ua', 'ao', 'oa', 'ou', 'uo', 'ec', 'ce', 'ei', 'ie',
  'nh', 'hn', 'nr', 'rn', 'nm', 'mn', 'rv', 'vr', 'lt', 'tl',
  'li', 'il', 'gq', 'qg', 'uv', 'vu', 'ro', 'or', 'iy', 'yi',
  'cl', 'lc', 'oa', 'oe', 'eo', 'sz', 'zs', 'mw', 'wm',
]);

function substitutionCost(a, b) {
  if (a === b) return 0;
  return CONFUSION_PAIRS.has(a + b) ? 0.42 : 0.92;
}

function weightedEdit1(word, cand) {
  const m = word.length;
  const n = cand.length;
  if (Math.abs(m - n) > 1) return Infinity;
  if (m === n) {
    let diffs = [];
    for (let i = 0; i < m; i++) {
      if (word[i] !== cand[i]) diffs.push(i);
      if (diffs.length > 2) return Infinity;
    }
    if (diffs.length === 0) return 0;
    if (diffs.length === 1) return substitutionCost(word[diffs[0]], cand[diffs[0]]);
    // Single adjacent transposition (e.g. wrold -> world)
    const [a, b] = diffs;
    if (b === a + 1 && word[a] === cand[b] && word[b] === cand[a]) return 0.78;
    return Infinity;
  }
  // Single insert / delete (higher cost than visual substitution)
  const [shorter, longer] = m < n ? [word, cand] : [cand, word];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) { i++; j++; }
    else if (!skipped) { skipped = true; j++; }
    else return Infinity;
  }
  return 0.85;
}

function correctSingleToken(rawWord) {
  const match = /^([^a-zA-Z]*)([a-zA-Z]+)([^a-zA-Z]*)$/.exec(rawWord);
  if (!match) return { word: rawWord, known: true };
  const [, pre, core, post] = match;
  const low = core.toLowerCase();
  if (low.length <= 1 || WORD_RANK.has(low)) return { word: rawWord, known: true };

  // Search top-12k common English words for single visual-edit correction
  let bestWord = null;
  let bestScore = Infinity;
  const limit = Math.min(WORD_LIST.length, 12000);
  for (let idx = 0; idx < limit; idx++) {
    const cand = WORD_LIST[idx];
    const dist = weightedEdit1(low, cand);
    if (dist > 0.95) continue;
    // Rank bias favors everyday words without distorting proper nouns
    const score = dist + Math.log10(idx + 10) * 0.09;
    if (score < bestScore) {
      bestScore = score;
      bestWord = cand;
    }
  }
  if (!bestWord || bestScore > 1.25) return { word: rawWord, known: false };

  let formatted = bestWord;
  if (core[0] === core[0].toUpperCase() && core[0] !== core[0].toLowerCase()) {
    formatted = core === core.toUpperCase() ? bestWord.toUpperCase() : bestWord[0].toUpperCase() + bestWord.slice(1);
  }
  return { word: pre + formatted + post, known: true, corrected: true };
}

function postProcessText(raw) {
  let text = (raw || '').trim().replace(/\s+/g, ' ');
  if (text.length > 1 && !text.includes('. ') && /[a-z0-9][.,;:]$/i.test(text)) {
    text = text.slice(0, -1).trim();
  }
  if (!text) return { text: '', allKnown: false, anyCorrected: false };
  const tokens = text.split(' ');
  let allKnown = true;
  let anyCorrected = false;
  const fixed = tokens.map((tok) => {
    const res = correctSingleToken(tok);
    if (!res.known) allKnown = false;
    if (res.corrected) anyCorrected = true;
    return res.word;
  });
  return { text: fixed.join(' '), allKnown, anyCorrected };
}

async function hasBundle() {
  try {
    // Static hosts sometimes return index.html (HTTP 200) for missing files.
    const response = await fetch(bundle + 'ready.txt', { cache: 'no-cache' });
    return response.ok && (await response.text()).trim() === 'trocr-v1';
  } catch {
    return false;
  }
}

async function loadReader(report, backup) {
  const local = !backup && await hasBundle();
  const cdn = backup ? 'https://unpkg.com/' : 'https://cdn.jsdelivr.net/npm/';
  const runtime = local ? bundle : cdn + '@huggingface/transformers@3.8.1/dist/';
  report(backup ? 'Retrying with the backup reader…' : 'Loading the handwriting engine…');
  const library = await import(runtime + 'transformers.min.js');
  const { env, pipeline } = library;
  RawImage = library.RawImage;
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.wasmPaths = runtime;
  if (local) {
    env.remoteHost = bundle;
    env.remotePathTemplate = '{model}/';
  }

  // The encoder, decoder and tokenizer can arrive in parallel.
  const received = new Map();
  let lastMB = -1;
  report('Loading the handwriting model. First use may take a minute…');
  return pipeline('image-to-text', local ? 'trocr' : modelName, {
    device: 'wasm',
    dtype: 'q8',
    // A separate URL also bypasses a damaged cached copy from the default host.
    revision: backup ? '02bea33ca09a70e2e2d91140a7e6e1a729606a5b' : 'main',
    progress_callback({ status, file, loaded }) {
      if (status !== 'progress' || !Number.isFinite(loaded)) return;
      received.set(file, loaded);
      const mb = Math.floor([...received.values()].reduce((a, b) => a + b, 0) / 1e6);
      if (mb === lastMB) return;
      lastMB = mb;
      report(mb >= 68 ? 'Preparing the handwriting engine…' : 'Loading handwriting model… ' + mb + ' of 68 MB');
    },
  });
}

async function decodeImage(img) {
  const input = new RawImage(img.data, img.width, img.height, 1).rgb();
  const [result] = await reader(input, {
    max_new_tokens: 48,
    num_beams: 4,
    no_repeat_ngram_size: 3,
    early_stopping: true,
  });
  return postProcessText(result?.generated_text);
}

self.addEventListener('message', async ({ data: { id, image, deskewImage, backup, preload } }) => {
  const report = status => self.postMessage({ id, status });
  try {
    if (!reader) reader = await loadReader(report, backup);
    if (preload) {
      self.postMessage({ id, ready: true });
      return;
    }
    report('Reading handwriting…');
    const primary = (deskewImage && deskewImage.slanted) ? deskewImage : image;
    const secondary = (deskewImage && deskewImage.slanted) ? image : deskewImage;
    let best = await decodeImage(primary);

    // If primary view yielded empty or non-dictionary tokens, test secondary view
    if (secondary && (!best.text || !best.allKnown)) {
      const alt = await decodeImage(secondary);
      if (alt.text && ((alt.allKnown && !best.allKnown) || (!best.text) || (alt.allKnown && !alt.anyCorrected && best.anyCorrected))) {
        best = alt;
      }
    }
    self.postMessage({ id, text: best.text });
  } catch (error) {
    console.error('AirScribe handwriting recognition:', error);
    self.postMessage({ id, failed: true, stage: reader ? 'reading' : 'loading' });
  }
});
