"""Pack what Turing's engine reads in the browser into one file.

  python3 tools/turing/pack.py <folder with bp*.bin, pre.val and pre.edge> js/turing/blueprints.bin

The files are 72 MB; the page gets them in about a tenth of that. What the engine looks up is kept closely, and what
only tells it which hands an action points to is kept roughly:

- Probabilities are rounded to 16 levels, finer near 0 and 1, with the likeliest action taking up the difference, so an
  action that is never taken stays that way.
- On the turn and the river, which the engine solves for itself, the 256 buckets are taken 4 and 8 together.
- What pots are worth at the flop, for solving the play before it, is kept in 8 bits, and without its squares, which only
  a match for all the chips needs.

The output is gzip (js/turing/worker.js inflates it) around "TBP2": the number of blueprints, then each one (smallest
stack first), pre.val and pre.edge, all as their length and bytes (0 for one that is missing: without pre.val the
blueprint plays before the flop): what `load` in web/src/lib.rs reads.
"""
import glob
import gzip
import os
import struct
import sys

import numpy as np

LEVELS = np.array([0, 3, 8, 15, 25, 41, 59, 79, 102, 128, 153, 178, 204, 227, 245, 255])
JOINED = (0, 2, 3)  # flop, turn, river: 2^this buckets together
CLASSES = 169


def rounded(p):
    """Rows of probabilities as levels that sum to 255."""
    x = LEVELS[np.searchsorted((LEVELS[1:] + LEVELS[:-1]) / 2, p * 255)]
    top = x.argmax(-1)[..., None]
    rest = 255 - x.sum(-1, keepdims=True) + np.take_along_axis(x, top, -1)
    np.put_along_axis(x, top, rest, -1)
    assert x.min() >= 0 and (x.sum(-1) == 255).all()
    return x


def blueprint(b):
    """A version 3 blueprint as version 4: `Blueprint::load` in engine/src/blueprint.rs reads both."""
    magic, version, _stack, buckets, bins, inner, _ = struct.unpack_from('<4sIfIIII', b, 0)
    assert magic == b'HUBP', 'not a blueprint'
    if version < 3:
        return b  # with 32 buckets or 10: small enough as it is
    assert version == 3 and bins * inner == buckets, 'not a version 3 blueprint'
    edges = 28 + 8 * (2 * (bins - 1 + bins * (inner - 1)) + buckets - 1)
    nodes, leaves, lines, acts = struct.unpack_from('<IIII', b, edges)
    at = edges + 16 + nodes * (29 + CLASSES * 16) + leaves * 14 + lines * 13
    act = np.frombuffer(b, np.uint8, acts * 35, at).reshape(acts, 35)
    head = b'HUBP' + struct.pack('<I', 4) + b[8:edges] + struct.pack('<III', *JOINED) + b[edges : at + acts * 35]
    probs, o, out = np.frombuffer(b, np.uint8, offset=at + acts * 35), 0, []
    for street, mask in act[:, 1:3]:
        k, together = bin(mask).count('1'), 1 << JOINED[street]
        x = probs[o : o + 4 * buckets * (k - 1)].reshape(4, buckets, k - 1) / 255
        o += x.size
        p = np.concatenate([x, 1 - x.sum(-1, keepdims=True)], -1).reshape(4, buckets // together, together, k).mean(2)
        out.append(np.moveaxis(rounded(p)[..., :-1], -1, 0).astype(np.uint8).tobytes())  # action by action
    assert o == probs.size
    return head + b''.join(out)


def pots(b):
    """pre.val with its means alone, in 8 bits: `Values::load` in engine/src/preflop.rs reads both."""
    magic, depths = struct.unpack_from('<4sI', b, 0)
    assert magic == b'HUPV', 'not a table of what pots are worth'
    o, n, out = 8, CLASSES * CLASSES, b'HUPW' + struct.pack('<I', depths)
    for _ in range(depths):
        out += b[o : o + 8]
        lines = struct.unpack_from('<fI', b, o)[1]
        o += 8
        for _ in range(lines):
            scale = struct.unpack_from('<f', b, o)[0]
            mean = np.frombuffer(b, np.int16, n, o + 4) * scale
            step = max(float(np.abs(mean).max()) / 127, 1e-9)
            out += struct.pack('<f', step) + np.rint(mean / step).astype(np.int8).tobytes()
            o += 2 * (4 + 2 * n)
    assert o == len(b)
    return out


def parts(folder):
    files = sorted(glob.glob(os.path.join(folder, 'bp*.bin')), key=lambda p: float(os.path.basename(p)[2:-4]))
    if not files:
        sys.exit(f'no bp*.bin in {folder}')
    read = lambda f: open(f, 'rb').read() if os.path.exists(f) else b''
    worth, edge = (read(os.path.join(folder, f)) for f in ('pre.val', 'pre.edge'))
    return [(os.path.basename(f), blueprint(read(f))) for f in files], worth and pots(worth), edge


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    blueprints, worth, edge = parts(sys.argv[1])
    whole = b'TBP2' + struct.pack('<I', len(blueprints))
    for b in [b for _, b in blueprints] + [worth, edge]:
        whole += struct.pack('<I', len(b)) + b
    out = sys.argv[2]
    with open(out + '.tmp', 'wb') as f:
        f.write(gzip.compress(whole, 9, mtime=0))
    os.replace(out + '.tmp', out)
    print(f'{out}: {", ".join(n for n, _ in blueprints)}, {len(whole) / 1e6:.2f} MB -> {os.path.getsize(out) / 1e6:.2f} MB')


if __name__ == '__main__':
    main()
