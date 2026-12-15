const modelName = 'Xenova/trocr-small-handwritten';
const bundle = new URL('./handwriting-assets/', self.location.href).href;
let reader;
let RawImage;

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

function cleanHandwritingText(raw) {
  let text = (raw || '').trim().replace(/\s+/g, ' ');
  // TrOCR IAM frequently appends a spurious '.' or ',' at the end of isolated words.
  if (text.length > 1 && !text.includes('. ') && /[a-z0-9][.,;:]$/i.test(text)) {
    text = text.slice(0, -1).trim();
  }
  return text;
}

self.addEventListener('message', async ({ data: { id, image, backup, preload } }) => {
  const report = status => self.postMessage({ id, status });
  try {
    if (!reader) reader = await loadReader(report, backup);
    if (preload) {
      self.postMessage({ id, ready: true });
      return;
    }
    report('Reading handwriting…');
    const input = new RawImage(image.data, image.width, image.height, 1).rgb();
    const [result] = await reader(input, { max_new_tokens: 48, num_beams: 3, early_stopping: true });
    self.postMessage({ id, text: cleanHandwritingText(result?.generated_text) });
  } catch (error) {
    console.error('AirScribe handwriting recognition:', error);
    self.postMessage({ id, failed: true, stage: reader ? 'reading' : 'loading' });
  }
});
