import { env, pipeline, RawImage } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;

let reader;

self.addEventListener('message', async ({ data: { id, image } }) => {
  try {
    if (!reader) {
      self.postMessage({ id, status: 'Loading the handwriting model. This can take a minute on first use.' });
      reader = await pipeline('image-to-text', 'Xenova/trocr-small-handwritten', {
        device: 'wasm',
        dtype: 'q8',
      });
    }
    self.postMessage({ id, status: 'Reading the selected handwriting…' });
    const input = new RawImage(image.data, image.width, image.height, 1).rgb();
    const [result] = await reader(input, { max_new_tokens: 48 });
    self.postMessage({ id, text: result?.generated_text?.trim() || '' });
  } catch (error) {
    console.error('AirScribe handwriting recognition:', error);
    self.postMessage({ id, failed: true });
  }
});
