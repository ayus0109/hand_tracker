"""Train a scale/tilt-robust landmark gesture classifier for the browser."""
import hashlib
import json
from pathlib import Path
import sys
from urllib.request import urlretrieve
from zipfile import ZipFile

import numpy as np
from train_letters import train


URL = ("https://raw.githubusercontent.com/Raoina/Hand-Gesture-Classification/"
       "90c210b71310864f25da6bfa9ca20ad800208205/dataset/hand_landmarks_data.zip")
SHA = "37ad290436c9ce7016b9b9f07366e6053708d92edd57befa1a46722d028c6685"
GROUPS = {
    "DRAW": ["one", "mute"],
    "SELECT": ["peace", "peace_inverted", "two_up", "two_up_inverted", "three2"],
    "ERASER": ["four", "palm", "stop", "stop_inverted", "three"],
    "FIST": ["fist"],
    "THUMBS_UP": ["like"],
    "NONE": ["call", "dislike", "rock", "ok"],
}
# Distances in the image plane are invariant to mirroring and in-plane rotation.
PAIRS = [(tip, other) for tip in range(4, 21, 4) for other in (0, tip-3, tip-2)]
PAIRS += [(a, b) for a in range(4, 21, 4) for b in range(4, a, 4)]


def featurize(xy):
    distance = lambda i, j: np.linalg.norm(xy[:, i] - xy[:, j], axis=-1)
    scale = np.maximum(1e-6, distance(0, 9) + distance(5, 17))
    return np.column_stack([distance(i, j) / scale for i, j in PAIRS]).astype(np.float32)


def load_raw(path):
    if not path.exists():
        path.parent.mkdir(exist_ok=True, parents=True)
        urlretrieve(URL, path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA:
        raise ValueError("Unexpected landmark archive")
    with ZipFile(path) as archive:
        rows = archive.read("hand_landmarks_data.csv").decode().splitlines()[1:]
    labels = np.array([r.split(",")[-1] for r in rows])
    xy = np.array([r.split(",")[:-1] for r in rows], dtype="f").reshape(-1, 21, 3)[:, :, :2]
    lookup = {label: i for i, group in enumerate(GROUPS.values()) for label in group}
    return xy, np.array([lookup[label] for label in labels], dtype=np.int32), labels


def load(path):
    xy, y, labels = load_raw(path)
    return featurize(xy), y, labels


def augment_webcam_views(xy, y, rng, copies=2):
    """Simulate real webcam tilt/foreshortening and landmark jitter on train samples."""
    xs = [featurize(xy)]
    ys = [y]
    palm = np.maximum(1e-4, np.linalg.norm(xy[:, 0] - xy[:, 9], axis=-1))[:, None, None]
    for _ in range(copies):
        aug = xy.copy()
        sx = rng.uniform(0.76, 1.24, (len(xy), 1)).astype(np.float32)
        sy = rng.uniform(0.72, 1.18, (len(xy), 1)).astype(np.float32)
        shear = rng.uniform(-0.10, 0.10, (len(xy), 1)).astype(np.float32)
        cx = aug[:, :, 0] - aug[:, 0:1, 0]
        cy = aug[:, :, 1] - aug[:, 0:1, 1]
        aug[:, :, 0] = aug[:, 0:1, 0] + cx * sx + cy * shear
        aug[:, :, 1] = aug[:, 0:1, 1] + cy * sy
        sigma = rng.uniform(0.005, 0.016, (len(xy), 1, 1)).astype(np.float32) * palm
        aug += rng.normal(0, 1, aug.shape).astype(np.float32) * sigma
        xs.append(featurize(aug))
        ys.append(y)
    return np.concatenate(xs), np.concatenate(ys)


if __name__ == "__main__":
    xy, y, labels = load_raw(Path(sys.argv[1]) / "gestures.zip")

    # Stratified split per original HaGRID class: 60% train, 20% val, 20% held-out test
    train_mask = np.zeros(len(y), dtype=bool)
    val_mask = np.zeros(len(y), dtype=bool)
    test_mask = np.zeros(len(y), dtype=bool)
    rng = np.random.default_rng(42)
    for label in np.unique(labels):
        indices = rng.permutation(np.flatnonzero(labels == label))
        n_test = round(len(indices) / 5)
        n_val = round(len(indices) / 5)
        test_mask[indices[:n_test]] = True
        val_mask[indices[n_test:n_test+n_val]] = True
        train_mask[indices[n_test+n_val:]] = True

    train_x, train_y = augment_webcam_views(xy[train_mask], y[train_mask], rng, copies=3)
    val_x, val_y = featurize(xy[val_mask]), y[val_mask]
    test_x, test_y = featurize(xy[test_mask]), y[test_mask]

    # Fit normalization strictly on training distribution
    mean, std = train_x.mean(0), np.maximum(1e-5, train_x.std(0))
    train_x = (train_x - mean) / std
    val_x = (val_x - mean) / std
    test_x = (test_x - mean) / std

    # Smoothed inverse-frequency weights balance minority FIST / DRAW classes
    counts_per_cls = np.bincount(train_y, minlength=len(GROUPS)).astype(np.float32)
    cls_weights = (len(train_y) / (len(GROUPS) * counts_per_cls)) ** 0.5
    sample_weights = cls_weights[train_y]

    w, b, v, c = train(
        train_x, train_y,
        hidden_size=64, epochs=50, batch_size=256,
        max_lr=0.0025, min_lr=0.0001, weight_decay=1e-4, label_smoothing=0.02,
        val_x=val_x, val_y=val_y, sample_weights=sample_weights,
    )

    logits = np.maximum(0, test_x @ w + b) @ v + c
    predictions = logits.argmax(1)
    print(f"Train(aug) {len(train_y)} | Val {len(val_y)} | Test {len(test_y)} | Clean Acc {np.mean(predictions == test_y):.4f}")
    print(list(GROUPS), "rows = actual, columns = predicted")
    counts = np.zeros((len(GROUPS), len(GROUPS)), dtype=int)
    np.add.at(counts, (test_y, predictions), 1)
    print(counts)
    f1s = []
    for i, g in enumerate(GROUPS):
        tp = counts[i, i]
        p = tp / max(1, counts[:, i].sum())
        r = tp / max(1, counts[i, :].sum())
        f1 = 2 * p * r / max(1e-9, p + r)
        f1s.append(f1)
        print(f"  {g:7s}: P={p:.3f} R={r:.3f} F1={f1:.3f}")
    print(f"Macro F1: {np.mean(f1s):.4f}")

    # Stress check under perspective tilt (0.72x Y) + 0.015 landmark jitter
    xy_stress = xy[test_mask].copy()
    xy_stress[:, :, 1] *= 0.72
    xy_stress += rng.normal(0, 0.015, xy_stress.shape).astype(np.float32)
    stress_x = (featurize(xy_stress) - mean) / std
    stress_pred = (np.maximum(0, stress_x @ w + b) @ v + c).argmax(1)
    print(f"Tilted+Noisy Test Acc: {np.mean(stress_pred == test_y):.4f}")

    model = {"classes": list(GROUPS), "pairs": PAIRS}
    for key, values in zip(["mean", "std", "w", "b", "v", "c"], (mean, std, w, b, v, c)):
        model[key] = values.astype(float).round(6).tolist()
    script = "// Generated by train_gestures.py from HaGRID landmarks\n"
    script += "globalThis.gestureWeights = " + json.dumps(model, separators=(",", ":")) + ";\n"
    for root in [Path("."), Path("web")]:
        (root / "gesture-weights.js").write_text(script, encoding="ascii")

