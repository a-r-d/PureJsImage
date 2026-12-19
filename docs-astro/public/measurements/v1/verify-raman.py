#!/usr/bin/env python3
"""Repeat a PureJsImage v1 WDF subset with Python 3 and NumPy.

Usage: python3 verify-raman.py raman-embedded.zip
       python3 verify-raman.py result-directory

This checks the embedded arithmetic, masks and file digests. It cannot check
the omitted channels or authenticate the producer. Keep the original WDF.
"""
import hashlib
import io
import json
import math
from pathlib import Path
import re
import sys
import zipfile

import numpy as np

MIB = 1024 * 1024
LIMITS = {"complete.json": 512, "measurement.json": MIB, "project.json": MIB,
          "summary.json": 16384, "preview.bmp": MIB + 54, "samples.npy": 16 * MIB + 256,
          "values.npy": 14 * MIB + 256, "mask.npy": 7 * 262144 + 256}
NAMES = ["sumA", "meanA", "sumB", "meanB", "netA", "netB", "ratio"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def payloads(path):
    missing = "Use the complete WDF result with embedded samples."
    if path.is_dir():
        require({item.name for item in path.iterdir()} == LIMITS.keys(), missing)
        data = {}
        for name, limit in LIMITS.items():
            member = path / name
            require(member.is_file() and not member.is_symlink(), missing)
            with member.open("rb") as stream:
                data[name] = stream.read(limit + 1)
            require(len(data[name]) <= limit, f"Oversized {name}")
        return data
    require(path.stat().st_size <= 64 * MIB, "Expected a lab ZIP of at most 64 MiB.")
    with zipfile.ZipFile(path) as archive:
        members = archive.infolist()
        require(len(members) == len(LIMITS) and set(archive.namelist()) == LIMITS.keys(), missing)
        for item in members:
            require(item.compress_type == zipfile.ZIP_STORED and not item.flag_bits & 1 and
                    item.compress_size == item.file_size <= LIMITS[item.filename],
                    "Expected a store-only lab ZIP.")
        return {name: archive.read(name) for name in LIMITS}


def array(data, shape, dtype):
    # Check dimensions and dtype before viewing bytes. Never load pickles.
    with io.BytesIO(data) as stream:
        require(np.lib.format.read_magic(stream) == (1, 0), "Expected NPY v1.")
        dims, column_major, actual = np.lib.format.read_array_header_1_0(stream)
        require(dims == shape and not column_major and actual == np.dtype(dtype),
                "Unexpected NPY shape, order or dtype.")
        offset = stream.tell()
    require(len(data) - offset == math.prod(shape) * actual.itemsize, "Wrong NPY byte count.")
    return np.frombuffer(data, dtype=actual, offset=offset).reshape(shape)


def check_versions(receipt, manifest, project):
    job = manifest["job"]
    graph = project["graph"]
    for doc in (receipt, manifest, job, job["request"], project, graph):
        require(type(doc["schemaVersion"]) is int and doc["schemaVersion"] == 1,
                "Only v1 results, requests and projects are supported.")
    node, = graph["nodes"]
    operation = node["operation"]
    require(type(operation["version"]) is int and
            operation == dict(id="purejsimage.measurements.peak-ratio", version=1),
            "Expected a v1 peak ratio.")
    build = project["createdWith"]
    require(set(build) == {"packageVersion", "buildFingerprint"} and
            all(isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.+:_-]{0,127}", v)
                for v in build.values()), "Invalid producer record.")
    provider = dict(providerId="purejsimage.measurements.reference", providerVersion=1)
    pin = project.get("providerPolicy")
    require(isinstance(pin, dict) and "buildFingerprint" not in pin and
            type(pin.get("providerVersion")) is int and pin == dict(mode="pinned", **provider),
            "Missing or incompatible provider pin. NumPy cannot run a specific provider build.")
    implementation = manifest["implementation"]
    require(type(implementation["providerVersion"]) is int and
            implementation == dict(**build, **provider, implementationVersion="1.0.0"),
            "Unsupported implementation or inconsistent producer.")


def verify(path):
    files = payloads(path)
    receipt = json.loads(files["complete.json"])
    manifest = json.loads(files["measurement.json"])
    job = manifest["job"]
    request, selection = job["request"], job["selection"]
    check_versions(receipt, manifest, json.loads(files["project.json"]))
    require(manifest["profile"] == "purejsimage.measurement" and
            job["reader"] == {"id": "purejsimage/wdf", "version": "1.0.0"} and
            request["operation"] == "peak-ratio" and request["unit"] == "cm⁻¹" and
            selection["kind"] == "spectral" and selection["sampleUnit"] == "counts" and
            selection["axis"]["unit"] == request["unit"] and
            selection["inclusion"] == "inclusive-centers" and
            selection["invalid"] == "propagate-nodata-nonfinite-zero-divisor" and
            not selection["missingSamples"] and selection["sampleType"] == "float32",
            "Expected a v1 Raman peak ratio in inverse centimeters.")
    index = manifest["files"]
    require(set(index) == LIMITS.keys() - {"complete.json", "measurement.json"}, "Wrong file list.")
    for name, entry in {**index, "measurement.json": receipt["manifest"]}.items():
        data = files[name]
        require(entry == {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()},
                f"Byte count or digest mismatch in {name}.")

    roi = request["roi"]
    h, w = roi["height"], roi["width"]
    indices, centers = selection["selectedIndices"], selection["centers"]
    n = len(indices)
    require(all(type(i) is int and i >= 0 for i in (h, w, roi["x"], roi["y"], *indices)) and
            0 < n <= 4096 and len(centers) == n and indices == sorted(set(indices)) and
            0 <= indices[0] and indices[-1] < selection["axis"]["length"] and
            all(math.isfinite(x) for x in centers) and 0 < w and 0 < h and w * h <= 262144,
            "Invalid region or selected channels.")
    samples = array(files["samples.npy"], (h, w, n), ">f4")
    saved = array(files["values.npy"], (7, h, w), ">f8")
    mask = array(files["mask.npy"], (7, h, w), "u1")
    outputs = selection["outputs"]
    require([o["name"] for o in outputs] == NAMES, "Unexpected product order.")

    # Visit each selected center in storage order. Shared channels contribute
    # once per window. A mean uses its own count, including both endpoints.
    result = np.zeros((7, h, w), dtype=np.float64)
    used = set()
    for i, key in enumerate(["peakA", "backgroundA", "peakB", "backgroundB"]):
        bounds = request[key]
        members = [k for k, c in enumerate(centers) if bounds["from"] <= c <= bounds["to"]]
        expected = {"name": NAMES[i], "unit": "counts", "kind": "window",
                    "from": bounds["from"], "to": bounds["to"],
                    "indices": [indices[k] for k in members],
                    "reduction": "mean" if i % 2 else "sum"}
        require(members and outputs[i] == expected, f"Channel selection differs for {key}.")
        used.update(members)
        for k in members:
            channel = samples[:, :, k]
            result[i] += np.where(np.isfinite(channel), channel, np.nan)
        if i % 2:
            result[i] /= len(members)
            count = len(outputs[i - 1]["indices"])
            net = 4 + i // 2
            require(outputs[net] == dict(kind="correction", name=NAMES[net], unit="counts",
                                         peak=NAMES[i - 1], background=NAMES[i],
                                         peakChannels=count), "Peak correction differs.")
            result[net] = result[i - 1] - count * result[i]
    require(len(used) == n, "Unrequested channels in the subset.")
    require(outputs[6] == dict(kind="ratio", name="ratio", unit="1",
                               numerator="netA", denominator="netB"), "Ratio differs.")
    result[6].fill(np.nan)
    np.divide(result[4], result[5], where=result[5] != 0, out=result[6])

    valid = np.isfinite(result)
    mismatch = (valid != mask) | np.where(valid, result != saved, ~np.isnan(saved))
    if mismatch.any():
        p, y, x = np.unravel_index(mismatch.argmax(), mismatch.shape)
        raise ValueError(f"{NAMES[p]} at ({x + roi['x']}, {y + roi['y']}) differs. "
                         f"Saved {saved[p,y,x]} with mask {mask[p,y,x]}, "
                         f"recomputed {result[p,y,x]} with mask {int(valid[p,y,x])}.")
    print(f"Matched {result.size} values and masks over {w} × {h} pixels and {n} channels.")
    print(f"First ratio {result[6,0,0]}. Only the saved subset was checked.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 verify-raman.py BUNDLE.zip|DIRECTORY")
    try:
        verify(Path(sys.argv[1]))
    except ValueError as error:
        sys.exit(str(error))
    except (OSError, KeyError, TypeError, IndexError, OverflowError, zipfile.BadZipFile):
        sys.exit("Cannot read this measurement. Choose the complete embedded Raman result.")
