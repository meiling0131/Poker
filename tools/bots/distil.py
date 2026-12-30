"""The trained table as four small networks: one for before the flop, one for each street after it.

    python3 distil.py lessons.bin outdir [minutes a network]

A network adds up one learned row of numbers for each class of the decision (policy.h), puts in a few plain numbers and
goes through a second layer of the same width. It learns two things from the lessons (lessons.cpp): how often the table
takes each of the five actions, and what each action gives up against the best one, in pots. The game keeps one byte a
weight (export.py); in the second half of its time the network learns to live with that. Needs numpy and torch; it uses
a GPU (also a Mac's own) if there is one.
"""

import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

DEVICE = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
WIDTH = [128, 192, 192, 192]
STEPS = 127  # a weight is a whole number from -127 to 127 times the scale of its row
BATCH, RATE = (4096, 2e-3) if DEVICE == "cpu" else (16384, 3e-3)
LESSON = np.dtype(
    [("row", "<u4"), ("street", "u1"), ("mask", "u1"), ("style", "u1"), ("n", "u1")]
    + [("pol", "<f4", 5), ("q", "<f4", 5)]
    + [(k, "<f4") for k in ("w", "qn", "hs", "ehs", "f", "spr", "odds", "pot")]
)
# the classes of policy.h (preRow, postRow) and how many there are of each
PRE = [7, 5, 8, 207, 5, 169]
POST = [8, 4, 3, 3, 4, 12, 6, 2, 10, 48]
NOW = np.array([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.88, 0.94, 0.98, 1], np.float32)
START = np.array([0, 0.02, 0.05, 0.09, 0.14, 0.2, 0.28, 0.38, 0.5, 0.7, 1], np.float32)


def classes(row, sizes):
    out = []
    row = row.astype(np.int64)
    for n in reversed(sizes):
        out.append(row % n)
        row //= n
    return np.stack(out[::-1], 1)


def near(x, marks):
    """How near x is to each mark, straight lines between them."""
    x = np.clip(x, marks[0], marks[-1])[:, None]
    lo = np.r_[marks[0] - 1, marks[:-1]]
    hi = np.r_[marks[1:], marks[-1] + 1]
    return np.maximum(0, np.minimum((x - lo) / (marks - lo), (hi - x) / (hi - marks))).astype(np.float32)


def plain(d, street):
    """The numbers that go in as they are: js/strategy.js, plainOf."""
    odds = d["odds"][:, None]
    if street == 0:
        price = np.log2(np.maximum(1, d["f"]))[:, None] / 6
        depth = np.log2(np.maximum(1, d["spr"]))[:, None] / 8
        return np.concatenate([price, depth, odds, near(d["hs"], START)], 1).astype(np.float32)
    size = np.minimum(d["f"], 3)[:, None]
    deep = np.log2(np.clip(d["spr"], 0.1, 60))[:, None] / 6
    return np.concatenate([size, deep, odds, near(d["hs"], NOW), near(d["ehs"], NOW)], 1).astype(np.float32)


def layer(rows, columns, spread):
    return ((torch.rand(rows, columns, device=DEVICE) * 2 - 1) * spread).requires_grad_()


def rounded(w):
    """The weights as the game will have them; what they learn is added to the exact ones."""
    scale = w.detach().abs().amax(1, keepdim=True).clamp(min=1e-6) / STEPS
    return w + ((w / scale).round() * scale - w).detach()


class Net:
    """In every layer after the classes the last column is what is added whatever comes in."""

    def __init__(self, rows, numbers, width):
        self.weights = {
            "classes": layer(rows, width, 0.1),
            "first": layer(width, numbers + 1, numbers**-0.5),
            "second": layer(width, width + 1, width**-0.5),
            "out": layer(10, width + 1, width**-0.5),
        }
        self.round = False

    def __call__(self, rows, numbers):
        w = {k: rounded(v) if self.round else v for k, v in self.weights.items()}
        put = lambda x, m: x @ m[:, :-1].T + m[:, -1]  # not F.linear: on a Mac's GPU it goes wrong with part of a matrix
        h = F.relu(F.embedding(rows, w["classes"]).sum(1) + put(numbers, w["first"]))
        o = put(F.relu(put(h, w["second"])), w["out"])
        return o[:, :5], o[:, 5:]


def teach(path, out, street, minutes):
    torch.manual_seed(street + 1)
    d = np.fromfile(path, LESSON)
    d = d[d["street"] == street]
    sizes = POST if street else PRE
    put = lambda x: torch.from_numpy(np.ascontiguousarray(x)).to(DEVICE)
    rows = put(classes(d["row"], sizes) + np.r_[0, np.cumsum(sizes)[:-1]])
    numbers = put(plain(d, street))
    legal = put(((d["mask"][:, None] >> np.arange(5)) & 1).astype(np.float32))
    often, worth, pot, seen, judged = (put(d[k]) for k in ("pol", "q", "pot", "w", "qn"))
    # a row the training saw only a few times knows little, and big pots matter more
    sure, sure_worth = seen / (seen + 60), judged / (judged + 60)
    sure = sure * ((pot / 10).clamp(0.3, 8).sqrt() if street else 1)
    best = (worth - (1 - legal) * 1e6).max(1, keepdim=True).values
    loss_in_pots = ((worth - best) * legal / pot[:, None].clamp(min=1.5)).clamp(-2, 0)

    net = Net(sum(sizes), numbers.shape[1], WIDTH[street])
    adam = torch.optim.Adam(net.weights.values(), lr=RATE)

    def errors(i):
        score, value = net(rows[i], numbers[i])
        logp = torch.log_softmax(score - (1 - legal[i]) * 1e4, 1)
        kl = (often[i] * (often[i].clamp(min=1e-9).log() - logp) * legal[i]).sum(1)
        miss = F.smooth_l1_loss(value, loss_in_pots[i], reduction="none", beta=0.1)
        return kl, (miss * legal[i]).sum(1), logp

    count = len(d)
    held = max(2000, count // 25)  # kept aside to see how well it learned
    steps, start, spent = 0, time.time(), 0
    while spent < 1:
        for group in adam.param_groups:
            group["lr"] = RATE * max(0.02, 1 - spent)
        net.round = spent > 0.5
        for _ in range(20):
            i = torch.randint(held, count, (BATCH,), device=DEVICE)
            kl, miss, _ = errors(i)
            adam.zero_grad()
            ((kl * sure[i]).mean() + 3 * (miss * sure_worth[i]).mean()).backward()
            adam.step()
            steps += 1
        kl.sum().item()  # wait for the GPU: the clock should count what is done
        spent = (time.time() - start) / (minutes * 60)

    with torch.no_grad():
        i = torch.arange(held, device=DEVICE)
        i = i[(seen[:held] > 300) & (judged[:held] > 300)]
        kl, _, logp = errors(i)
        give_up = (worth[i] - best[i]) * legal[i]
        mine, table = (logp.exp() * give_up).sum(1).mean(), (often[i] * give_up).sum(1).mean()
    np.savez(f"{out}/net{street}.npz", **{k: v.detach().cpu().numpy() for k, v in net.weights.items()})
    return (
        f"street {street}: {count} lessons, each seen {steps * BATCH / count:.1f} times; {kl.mean():.4f} from the table "
        f"(KL), gives up {-mine:.3f} BB a decision where the table gives up {-table:.3f}; "
        f"{sum(w.numel() for w in net.weights.values())} weights"
    )


if __name__ == "__main__":
    path, out = sys.argv[1:3]
    minutes = float(sys.argv[3]) if len(sys.argv) > 3 else 1.5
    os.makedirs(out, exist_ok=True)
    for street in range(4):
        print(teach(path, out, street, minutes), flush=True)
