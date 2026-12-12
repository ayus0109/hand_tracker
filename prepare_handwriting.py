"""Prepare the static web app's optional same-origin TrOCR bundle."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
from urllib.request import urlopen


DESTINATION = Path(__file__).resolve().parent / "web" / "handwriting-assets"
RUNTIME = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/"
MODEL = ("https://huggingface.co/Xenova/trocr-small-handwritten/resolve/"
         "02bea33ca09a70e2e2d91140a7e6e1a729606a5b/")
SHA256 = {
    "transformers.min.js": "aa5002b70e789798da263f5f99c62bd3e8fcd0c119258a493c40c180648365fa",
    "ort-wasm-simd-threaded.jsep.mjs": "08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9",
    "ort-wasm-simd-threaded.jsep.wasm": "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39",
    "trocr/config.json": "ab388d889bdead2a554fc77ae4899caabdb279318e660b457afd29394e8ee43d",
    "trocr/generation_config.json": "cce308da91e0d656e07404c70d4b9c9f5839d426f679eff6fda6dcc0e727e3b6",
    "trocr/preprocessor_config.json": "70da3434c33eedb3b56caf4067851741dfeed02f67576dcc3c6407c2533bfaf0",
    "trocr/tokenizer_config.json": "ce50304582ca15b925982e96dfe56548ddbaba89b584e73176d6bb3a5a0b4713",
    "trocr/tokenizer.json": "68bcb5468c854362a615f3d2ff6a5e4091a85f4c8198993ed9a30afe0b143737",
    "trocr/onnx/encoder_model_quantized.onnx": "2f29edbd925f8a49c9c7d1349895f960cf09d2efdc76fe23f957048d476e0d03",
    "trocr/onnx/decoder_model_merged_quantized.onnx": "51076aa396ab5939c4668db9de901ad51765094b4c05c4c8c1f8ae2012ba1e08",
}


def prepare_file(name):
    path = DESTINATION / name
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == SHA256[name]:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    url = MODEL + name[6:] if name.startswith("trocr/") else RUNTIME + name
    print(f"Downloading {name}", flush=True)
    with urlopen(url, timeout=120) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != SHA256[name]:
        raise ValueError(f"Checksum mismatch for {name}. Run setup again.")
    path.write_bytes(data)


if __name__ == "__main__":
    # Render runs this script for the static site. Serve the tracking runtime
    # locally when possible, with a CDN fallback if npm is unavailable.
    from prepare_vision import prepare
    try:
        prepare()
    except OSError as error:
        print("Using CDN tracking runtime:", error)
    marker = DESTINATION / "ready.txt"
    marker.unlink(missing_ok=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(prepare_file, SHA256))
    marker.write_text("trocr-v1", encoding="ascii")
    print("Handwriting assets verified and ready.")
