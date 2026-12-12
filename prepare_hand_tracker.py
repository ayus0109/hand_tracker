"""Package Google's MediaPipe Lite palm and landmark networks for Tasks Vision."""
import hashlib
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile, ZipInfo, is_zipfile

import flatbuffers
from mediapipe.tasks.metadata import schema_py_generated as schema

FILES = {
    "hand_detector.tflite": ("palm_detection_lite", "e9a4aaddf90dda56a87235303cf00e4c2d3fb28725f68fd88772997dac905c18"),
    "hand_landmarks_detector.tflite": ("hand_landmark_lite", "d7fde8ac11f8ce03f8663775bfc323f4fc9f2a38062b4f4efa142874ef5b2a48"),
}


def package(lite, reference):
    # Legacy Lite assets omit the Tasks input normalization metadata. Reuse
    # the metadata only after checking the model's input and output signatures.
    def unpack(data):
        return schema.ModelT.InitFromObj(schema.Model.GetRootAsModel(data, 0))

    def signature(model):
        graph = model.subgraphs[0]
        return [(tuple(graph.tensors[i].shape), graph.tensors[i].type)
                for i in [*graph.inputs, *graph.outputs]]

    model, template = unpack(lite), unpack(reference)
    if signature(model) != signature(template):
        raise ValueError("Incompatible Lite model")
    metadata = next(m for m in template.metadata if m.name == b"TFLITE_METADATA")
    model.buffers.append(template.buffers[metadata.buffer])
    metadata.buffer = len(model.buffers) - 1
    model.metadata.append(metadata)
    builder = flatbuffers.Builder(len(lite))
    builder.Finish(model.Pack(builder), file_identifier=b"TFL3")
    output = BytesIO(builder.Output())
    if is_zipfile(BytesIO(reference)):
        with ZipFile(BytesIO(reference)) as files, ZipFile(output, "a") as target:
            for name in files.namelist():
                target.writestr(ZipInfo(name), files.read(name))
    return output.getvalue()


if __name__ == "__main__":
    bundle = BytesIO()
    with ZipFile("models/hand_landmarker.task") as source, ZipFile(bundle, "w") as target:
        for name, (asset, digest) in FILES.items():
            with urlopen(f"https://storage.googleapis.com/mediapipe-assets/{asset}.tflite", timeout=60) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() != digest:
                raise ValueError(f"Unexpected checksum for {asset}")
            target.writestr(ZipInfo(name), package(data, source.read(name)))
    for folder in [Path("models"), Path("web/models")]:
        folder.mkdir(exist_ok=True)
        (folder / "hand_lite.task").write_bytes(bundle.getvalue())
