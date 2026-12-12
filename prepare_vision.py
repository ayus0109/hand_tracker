"""Stage the pinned MediaPipe browser runtime next to the whiteboard."""
import base64
import hashlib
from io import BytesIO
from pathlib import Path
import tarfile
from urllib.request import urlopen

PACKAGE = "https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.14.tgz"
DIGEST = "vOifgZhkndgybdvoRITzRkIueWWSiCKuEUXXK6Q4FaJsFvRJuwgg++vqFUMlL0Uox62U5aEXFhHxlhV7Ja5e3Q=="
DIRECTORY = Path(__file__).resolve().parent / "web" / "vision-0.10.14"


def stage(data):
    if hashlib.sha512(data).digest() != base64.b64decode(DIGEST):
        raise ValueError("Invalid MediaPipe package checksum")
    with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as archive:
        for name in ["wasm/vision_wasm_internal.js", "wasm/vision_wasm_internal.wasm",
                     "wasm/vision_wasm_nosimd_internal.js", "wasm/vision_wasm_nosimd_internal.wasm",
                     "vision_bundle.mjs"]:
            path = DIRECTORY / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(archive.extractfile("package/" + name).read())


def prepare():
    with urlopen(PACKAGE, timeout=60) as response:
        stage(response.read())


if __name__ == "__main__":
    prepare()
