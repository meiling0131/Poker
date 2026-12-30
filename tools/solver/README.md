# The reference solver

A plain PyTorch solver for heads-up play after the flop: discounted CFR over the betting tree of `tree.py`, with cards
and exact showdowns in `poker.py`. Turing's trainer checks its CUDA kernel against it hand by hand
(`../turing/trainer/test_hu.py`).

The six bots of the practice and regular tables used to look up a table made here. They now play what they taught
themselves: see [`../bots`](../bots).

```bash
pip install -r requirements.txt
python3 solve.py --scenario 4bp --pool 2000 --iters 50 --report 10   # a minute or two
```

`ranges.json` holds the starting ranges and stacks of five lines before the flop. `solve.py` solves one of them, or
all with `--all`, and writes `out/<line>.json`: the strategy for every information set, one row per group of hands.
