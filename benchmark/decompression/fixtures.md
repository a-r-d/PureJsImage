# Independent fixture recipe

Use this external Python recipe in the scratch directory from the [study instructions](README.md). It reads the pinned baseline checkout. The compressed inputs and reference samples stay outside the project. Neither the package nor its build needs Python.

The original run used Linux x86-64, CPython 3.12.14, Pillow 13.0.0 with libtiff 4.7.2 and Zstandard support, scikit-learn 1.8.0 for its two sample photographs, NumPy 2.3.5, liblz4 1.10.0, libblosc 1.21.5 and system libzstd 1.5.7. The latter three shared libraries came from Debian. Install the Python packages into an isolated environment. Different codec builds, JPEG conversions or numeric libraries can change the input hashes. Compare them before interpreting the results.

```python
import ctypes as c
import ctypes.util
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import random

import numpy as np
from PIL import Image, features

root = Path("base")
assets = root / "docs-astro/public/assets"
vis = root / "benchmark/jpegxl/production-program/visual-contrast-20260929"
out = Path("inputs")
out.mkdir()
images = []


def save(name, image):
    image = image.convert("RGB")
    raw = image.tobytes()
    (out / (name + ".rgb")).write_bytes(raw)
    images.append(dict(name=name, w=image.width, h=image.height,
                       sha256=hashlib.sha256(raw).hexdigest()))


save("workbench", Image.open(root / "benchmark/fixtures/jpegxl/pr35-holdout/workbench-screen.png"))
save("viewer", Image.open(assets / "scientific-hyperspectral-envi-viewer.png"))
save("art", Image.open(assets / "jpeg-xl-og.png"))
save("tissue", Image.open(root / "tests/fixtures/aperio-33003-first-tile-openslide.png"))
plot = Image.open(root / "benchmark/results/competitors-speed-2026-08-10.png")
save("plot", plot.crop((0, 0, 1024, 768)))
samples = Path(importlib.util.find_spec("sklearn").origin).parent / "datasets/images"
for path in sorted(samples.glob("*.jpg")):
    save(path.stem, Image.open(path))
assert [image["name"] for image in images[-2:]] == ["china", "flower"]
size = (512, 512)
save("noise", Image.frombytes("RGB", size, random.Random(8823).randbytes(3 * 512 * 512)))
save("solid", Image.new("RGB", size, (0, 0, 0)))
(out / "manifest.json").write_text(json.dumps(images, indent=2))

# Independent TIFF encoder and round trip, with predictor tag 317 set explicitly.
files = [assets / (name + ".png") for name in
         ["purejsimage-og", "4d-stem-explorer", "ome-zarr-open-graph", "hdr-surgery-og"]]
files.extend(vis / f"original-im26-{n}-center.png" for n in [1009, 1030, 1221])
files.extend([vis / "hdr-foliage-headroom-1.png", vis / "map.png"])
rows = []
for path in files:
    image = Image.open(path).convert("RGB")
    if path.stem.startswith("original"):
        image = image.crop((0, 0, 256, 256))
    (out / (path.stem + ".native.rgb")).write_bytes(image.tobytes())
    for predictor in [1, 2]:
        stream = io.BytesIO()
        image.save(stream, "TIFF", compression="zstd", tiffinfo={317: predictor})
        data = stream.getvalue()
        tiff = Image.open(stream)
        assert tiff.tag_v2[259] == 50000 and tiff.tag_v2.get(317, 1) == predictor
        assert tiff.tobytes() == image.tobytes()
        offsets = tiff.tag_v2[273]
        assert all(data[i:i+4] == b"\x28\xb5\x2f\xfd" for i in offsets)
        assert all(not data[i+4] & 4 for i in offsets)
        (out / f"{path.stem}{predictor}.tif").write_bytes(data)
        rows.append(dict(name=path.stem, predictor=predictor, strips=len(offsets),
                         size=len(data), libtiff=features.version("libtiff")))
(out / "native.json").write_text(json.dumps(rows, indent=2))

lz = c.CDLL(ctypes.util.find_library("lz4"))
bl = c.CDLL(ctypes.util.find_library("blosc"))
bl.blosc_compress_ctx.argtypes = [
    c.c_int, c.c_int, c.c_size_t, c.c_size_t, c.c_void_p, c.c_void_p,
    c.c_size_t, c.c_char_p, c.c_size_t, c.c_int,
]
meta = []


def add(name, raw, b):
    size = len(raw)
    tmp = c.create_string_buffer(lz.LZ4_compressBound(size) + 4096)
    path = out / name
    path.with_suffix(".bin").write_bytes(raw)
    n = lz.LZ4_compress_default(raw, tmp, size, len(tmp))
    assert n > 0
    path.with_suffix(".lz4").write_bytes(tmp.raw[:n])
    k = bl.blosc_compress_ctx(5, 2, b, size, raw, tmp, len(tmp), b"lz4", 65536, 1)
    assert k > 0
    path.with_suffix(".blosc").write_bytes(tmp.raw[:k])
    meta.append(dict(name=name, size=size, b=b, lz4=n, blosc=k, flags=tmp.raw[2]))
    if b > 1:
        k = bl.blosc_compress_ctx(5, 2, b, size, raw, tmp, len(tmp), b"zstd", 65536, 1)
        assert k > 0
        path.with_suffix(".blosc-zstd").write_bytes(tmp.raw[:k])


for image in images:
    name = image["name"]
    add(name, (out / (name + ".rgb")).read_bytes(), 1)
y, x = np.mgrid[:512, :512]
rng = np.random.default_rng(4949)
sensor = 4000 + 1800 * np.cos(x / 80) + 1500 * np.sin(y / 30) + rng.normal(0, 7, x.shape)
add("camera16", np.clip(sensor, 0, 65535).astype("<u2").tobytes(), 2)
add("float32", (0.01*x + np.cos(x/13) + np.sin(y/23)).astype("<f4").tobytes(), 4)
add("segments16", ((x//19 + 13*(y//41)) % 401).astype("<u2").tobytes(), 2)
add("spots16", (rng.poisson(.09, x.shape) * 100).astype("<u2").tobytes(), 2)
add("height64", ((x//4 + y//4) * .125).astype("<f8").tobytes(), 8)
add("period7", b"ABCDEFG" * 150000, 1)
add("tiny", bytes(range(64)) * 4, 1)
(out / "packed.json").write_text(json.dumps(meta, indent=2))
```
