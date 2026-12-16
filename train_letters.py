"""Train an A-Z classifier with stratified validation, cosine LR, and INT8 export.

Requires numpy, opencv-python, and duckdb.
"""
import base64
import json
import math
from pathlib import Path
import sys
from urllib.request import urlretrieve

import cv2
import numpy as np


SOURCE = ("https://huggingface.co/datasets/tanganke/emnist_letters/resolve/"
          "4236c26fe034bc5b23851adc00067fa87b8ac16b/emnist-letters/")


def dataset(folder, split):
    import duckdb
    path = folder / (split + ".parquet")
    if not path.exists():
        urlretrieve(SOURCE + split + "-00000-of-00001.parquet", path)
    rows = duckdb.execute("SELECT image.bytes, label FROM read_parquet(?)", [str(path)]).fetchall()
    images = np.empty((len(rows), 256), np.float32)
    labels = np.empty(len(rows), np.int32)
    for i, (data, label) in enumerate(rows):
        # This EMNIST mirror stores glyphs transposed relative to canvas coordinates.
        pixels = cv2.imdecode(np.frombuffer(data, np.uint8), 0).T
        mask = (pixels >= 100).astype(np.uint8)
        x, y, w, h = cv2.boundingRect(mask)
        if w == 0 or h == 0:
            images[i].fill(0.0)
            labels[i] = label
            continue
        crop = mask[y:y+h, x:x+w].astype(np.float32)
        images[i] = cv2.resize(crop, (16, 16), interpolation=cv2.INTER_AREA).ravel()
        labels[i] = label
    return images, labels


def _ttf_fonts():
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        return None
    candidates = [
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\calibri.ttf",
        r"C:\Windows\Fonts\georgia.ttf",
        r"C:\Windows\Fonts\verdana.ttf",
        r"C:\Windows\Fonts\comic.ttf",
        r"C:\Windows\Fonts\segoepr.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ]
    loaded = []
    for path in candidates:
        if Path(path).exists():
            try:
                loaded.append(ImageFont.truetype(path, 76))
            except OSError:
                pass
    return (Image, ImageDraw, loaded) if loaded else None


def pen_samples():
    """Supplement EMNIST scans with thin/bold digital strokes and TrueType glyphs."""
    rng = np.random.default_rng(7)
    labels = np.repeat(np.arange(26), 420)
    images = np.empty((len(labels), 256), np.float32)
    ttf = _ttf_fonts()

    for i, label in enumerate(labels):
        ch = chr(65 + label)
        image = np.zeros((110, 120), np.uint8)
        if ttf and (i % 3 == 0):
            Image, ImageDraw, fonts = ttf
            pil_img = Image.new("L", (120, 110), 0)
            draw = ImageDraw.Draw(pil_img)
            font = fonts[int(rng.integers(0, len(fonts)))]
            draw.text((22, 14), ch, fill=255, font=font)
            image = np.asarray(pil_img, dtype=np.uint8)
            k = int(rng.choice([0, 3, 5]))
            if k:
                image = cv2.erode(image, np.ones((k, k), np.uint8), iterations=1) if k == 3 else cv2.dilate(image, np.ones((3, 3), np.uint8), iterations=1)
        else:
            cv2.putText(image, ch, (22, 86), int(rng.choice([0, 1, 2, 3, 4])),
                        2.8, 255, int(rng.integers(2, 11)))
        matrix = cv2.getRotationMatrix2D((60, 55), rng.uniform(-11, 11), rng.uniform(0.88, 1.12))
        matrix[0, 1] += rng.uniform(-0.18, 0.18)
        image = cv2.warpAffine(image, matrix, (120, 110))
        mask = (image >= 64).astype(np.uint8)
        x, y, w, h = cv2.boundingRect(mask)
        if w == 0 or h == 0:
            images[i].fill(0.0)
            continue
        crop = mask[y:y+h, x:x+w].astype(np.float32)
        images[i] = cv2.resize(crop, (16, 16), interpolation=cv2.INTER_AREA).ravel()
    return images, labels


def train(x, y, hidden_size=128, epochs=32, batch_size=256, max_lr=0.0025,
          min_lr=0.0001, weight_decay=1e-4, label_smoothing=0.03,
          val_x=None, val_y=None, sample_weights=None):
    """Train a 2-layer ReLU MLP with AdamW, cosine LR decay, and val checkpointing."""
    rng = np.random.default_rng(42)

    def weights(n, m):
        return rng.normal(0, (2 / n) ** 0.5, (n, m)).astype(np.float32)

    outputs = int(max(int(y.max()), int(val_y.max()) if val_y is not None else 0)) + 1
    w, b, v, c = params = [
        weights(x.shape[1], hidden_size),
        np.zeros(hidden_size, "f"),
        weights(hidden_size, outputs),
        np.zeros(outputs, "f"),
    ]
    means = [np.zeros_like(p) for p in params]
    squares = [np.zeros_like(p) for p in params]
    best_acc = -1.0
    best_params = None
    step = 0
    total_steps = max(1, epochs * math.ceil(len(y) / batch_size))

    for epoch in range(epochs):
        order = rng.permutation(len(y))
        for start in range(0, len(y), batch_size):
            idx = order[start:start+batch_size]
            batch = x[idx]
            hidden = np.maximum(0, batch @ w + b)
            logits = hidden @ v + c
            probs = np.exp(logits - logits.max(1, keepdims=True))
            probs /= probs.sum(1, keepdims=True)

            # Label-smoothed cross-entropy gradient
            error = probs - (label_smoothing / outputs)
            error[np.arange(len(idx)), y[idx]] -= (1.0 - label_smoothing)
            if sample_weights is not None:
                sw = sample_weights[idx][:, None]
                error *= sw
                denom = float(sw.sum())
            else:
                denom = float(len(idx))
            error /= max(1e-6, denom)

            dh = (error @ v.T) * (hidden > 0)
            step += 1
            progress = min(1.0, step / total_steps)
            lr = min_lr + 0.5 * (max_lr - min_lr) * (1.0 + math.cos(math.pi * progress))
            bias_corr = ((1 - 0.999 ** step) ** 0.5) / (1 - 0.9 ** step)

            for p, m, s, g, decay in zip(
                params,
                means,
                squares,
                (batch.T @ dh, dh.sum(0), hidden.T @ error, error.sum(0)),
                (weight_decay, 0.0, weight_decay, 0.0),
            ):
                m *= 0.9
                m += 0.1 * g
                s *= 0.999
                s += 0.001 * (g * g)
                if decay > 0.0:
                    p *= (1.0 - lr * decay)
                p -= (lr * bias_corr) * m / (np.sqrt(s) + 1e-8)

        if val_x is not None and val_y is not None:
            val_pred = (np.maximum(0, val_x @ w + b) @ v + c).argmax(1)
            val_acc = float((val_pred == val_y).mean())
            if val_acc > best_acc:
                best_acc = val_acc
                best_params = [p.copy() for p in params]

    if best_params is not None:
        return best_params
    return params


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(exist_ok=True, parents=True)
    em_x, em_y = dataset(folder, "train")
    sx, sy = pen_samples()
    all_x = np.concatenate([em_x, sx])
    all_y = np.concatenate([em_y, sy])

    # Stratified 90/10 train/val split before held-out EMNIST test evaluation
    rng = np.random.default_rng(42)
    val_mask = np.zeros(len(all_y), dtype=bool)
    for cls in range(26):
        cls_idx = rng.permutation(np.flatnonzero(all_y == cls))
        val_mask[cls_idx[:round(len(cls_idx) * 0.1)]] = True

    params = train(
        all_x[~val_mask], all_y[~val_mask],
        hidden_size=256, epochs=36, max_lr=0.0022, min_lr=0.00008,
        weight_decay=1e-4, label_smoothing=0.03,
        val_x=all_x[val_mask], val_y=all_y[val_mask],
    )
    packed = []
    for p in params:
        scale = float(np.max(np.abs(p)) / 127)
        q = np.rint(p / scale).astype(np.int8)
        p[:] = q * scale
        packed.append([scale, base64.b64encode(q.tobytes()).decode()])
    w, b, v, c = params

    tx, ty = dataset(folder, "test")
    pred = (np.maximum(0, tx @ w + b) @ v + c).argmax(1)
    print(f"Quantized EMNIST test accuracy: {(pred == ty).mean():.4f} ({(pred == ty).sum()}/{len(ty)})")
    pen_pred = (np.maximum(0, sx @ w + b) @ v + c).argmax(1)
    print(f"Quantized multi-font pen accuracy: {(pen_pred == sy).mean():.4f} ({(pen_pred == sy).sum()}/{len(sy)})")

    script = "// Generated by train_letters.py from EMNIST Letters + multi-font strokes\n"
    script += "globalThis.letterWeights = " + json.dumps(packed) + ";\n"
    for root in [Path("."), Path("web")]:
        (root / "letter-weights.js").write_text(script, encoding="ascii")

