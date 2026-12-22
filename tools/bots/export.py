"""The four networks of distil.py as a module of the game: one byte a weight, one scale a row.

    python3 export.py netdir ../../js/strategy-net.js
"""

import base64
import os
import sys

import numpy as np

STEPS = 127  # as in distil.py


def text(a):
    return base64.b64encode(a.tobytes()).decode()


netdir, out = sys.argv[1:3]
parts, count = [], 0
for street in range(4):
    net = np.load(f"{netdir}/net{street}.npz")
    scales, weights = [], []
    for name in ("classes", "first", "second", "out"):
        scale = np.maximum(np.abs(net[name]).max(1), 1e-6) / STEPS
        scales.append(scale.astype("<f4"))
        weights.append(np.rint(net[name] / scale[:, None]).astype(np.int8).ravel())
    scales, weights = np.concatenate(scales), np.concatenate(weights)
    count += len(weights)
    rows, width = net["classes"].shape
    parts.append(
        f"  {{\n    width: {width},\n    rows: {rows},\n    plain: {net['first'].shape[1] - 1},\n"
        f"    scales: '{text(scales)}',\n    weights: '{text(weights)}',\n  }},\n"
    )
with open(out, "w") as f:
    f.write(
        "// Written by tools/bots/export.py: what the bots learned by playing themselves (strategy.js). Before the flop,\n"
        "// flop, turn, river.\nexport const NETS = [\n" + "".join(parts) + "];\n"
    )
print(f"{out}: {count} weights, {os.path.getsize(out) // 1024} KB")
