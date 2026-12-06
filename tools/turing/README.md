# Turing

Turing is the game's heads-up bot. Its strategy was trained offline by counterfactual regret minimisation on one GPU,
and in the browser it plays that strategy from a WebAssembly module at the **单挑** (heads-up) practice table
(`js/turing.js`, files in `js/turing/`). At the 7-handed tables it sits in 奶龙's old seat and plays the bots' common
core (`js/bots.js`), because its trained strategy is for two players only.

```
engine/     the bot (Rust): cards, hand values, exact equity, the card abstraction, blueprint lookup, action
            mapping, the opponent model, the turn and river re-solvers, the all-in gadget
web/        the engine as a WebAssembly module with a plain C interface (what js/turing/worker.js calls)
trainer/    the trainer: the abstract game (Python), the GPU solver (CUDA), checkpoint -> blueprint
build.sh    rebuilds js/turing/turing.wasm, and js/turing/blueprints.bin from a folder of blueprints
pack.py     packs bp*.bin into js/turing/blueprints.bin
```

## The game it was trained on

Heads-up no-limit hold'em, blinds ½ and 1 big blind, the same effective stack for both players. One blueprint per
stack depth: 7, 10, 12, 15, 20, 25, 35, 45, 60, 80 and 100 big blinds. At the table Turing uses the depth nearest
the hand's effective stack (in log terms).

- **Before the flop** the small blind can fold, limp, raise to 2.5 BB or go all in; the big blind raises a limp to
  4 BB. Up to three sized raises, then only all in. This part is solved on the host with every hand on its own
  (169 classes, no card abstraction).
- **After the flop** bets are 33%, 75% and 125% of the pot on every street; a raise is a call plus a share of the
  pot, and a bet that would put in 60% or more of what is left is all in.
- **Card abstraction.** Hands are grouped into buckets by their exact expected river strength (2 × wins + ties against
  every opponent hand, averaged over every runout: no sampling) and the board's texture (paired, three of a suit,
  three to a straight, dry). The blueprints in `js/turing/` use 32 buckets per street: on the flop and turn 8 bins
  of expected strength, narrower among the strong hands, × 4 bins of potential (expected minus current strength)
  inside each; on the river 32 bins of strength, again narrower at the top. The first blueprints had 10 (5 bins of
  expected strength × a draw flag on the flop and turn, 10 on the river); the engine reads both kinds.

## How it was trained

Discounted CFR (α = 1.5, β = 0, γ = 2) in vector form: both players' 1,081 hands at once, 8,192 boards dealt at random
per iteration (public chance sampling), exact card removal. Each board is one CUDA thread block walking the
postflop trees as a compiled program; strategy work is done per bucket, per-hand work only at folds, showdowns and
street changes. `trainer/test_hu.py` checks a walk against the reference solver in `tools/solver/solve.py`
(agreement to about 1e-7).

The blueprints in `js/turing/` came from one H100 in two runs. The first, 17 hours, made six depths: 30 minutes for
7 BB (18,182 iterations), 45 for 12 BB (12,899), 90 for 20 BB (12,145), 150 for 35 BB (10,460), 240 for 60 BB (9,703)
and 480 for 100 BB (12,965). Played against the first blueprints (10 buckets, two river sizes, 20 minutes to 2 hours
per depth), blueprint against blueprint over duplicate deals, they win at every depth: +0.7 ± 0.4 bb/100 at 7 BB,
+1.7 ± 1.1 at 12, +5.3 ± 1.7 at 20, +4.4 ± 2.6 at 35 (20,000 deals each), +6.4 ± 1.6 at 60 and +12.3 ± 2.0 at 100
(100,000 each; ± one standard error).

The second, 12.5 hours, added five depths in between: 360 minutes for 80 BB (11,243 iterations), 180 for 45 BB
(9,454), 110 for 25 BB (10,886), 60 for 15 BB (10,576) and 40 for 10 BB (12,914). At those stacks the eleven
blueprints against the six (40,000 duplicate deals each): +2.2 ± 0.8 bb/100 at 10 BB, +0.2 ± 1.1 at 15, +1.4 ± 1.4 at
25, −0.0 ± 2.2 at 45 and −2.2 ± 2.6 at 80. So the nearest of the six was already close; the new depths help most
when the stacks are short.

## Playing

For each decision the engine replays the hand on the abstract tree. Real bets are compared with the abstract ones as
fractions of the pot; a size between two abstract sizes is mapped to one of them with the pseudo-harmonic
probability (Ganzfried & Sandholm 2013), so betting in between gains nothing. It looks up the strategy of its bucket,
drops actions under 5% and samples one.

It also keeps count of how you play: how often you fold to a bet, raise a bet, bet when checked to, fold to a raise
before the flop and raise before the flop, and how strong the hands are that call its river bets. Every count starts
from what balanced play shows, worth ten hands, and a rate near the balanced one changes nothing. A clear leak moves
probability between folding, calling and raising, at most 80% of any action: no bluffs and bigger value bets against
a player who calls too much, more bluffs against one who folds too much, wider calls against one who bets too much.
In simulation against itself it loses nothing to this (−0.2 ± 1.0 bb/100 at 35 BB, −1.4 ± 1.4 at 60, +3.0 ± 1.8 at
100, over 100,000 deals each), and against simple opponents it wins far more: against a player who always calls
+579 instead of +184 bb/100, against one who always raises the pot +347 instead of +132 (60 BB).

Since December 2026 it reads more, as the stand-alone bot does:

- **Bet sizes.** How often you fold to small, medium, large and all-in bets after the flop: it bluffs with the size
  you fold to most and stops bluffing with the sizes you call.
- **What you show down.** The hands you showed after raising on the flop or turn, and after betting or calling on
  the river. Facing a river bet it calls when its hand beats what you bet that size with often enough for the
  price; it value bets the river only with hands that beat what called before.
- **Raises.** When you fold too often after your bet is raised, it raises your bets as a bluff.
- **Frequent bettors.** Against a player who bets most hands when checked to it calls every hand the price allows
  against such a wide range, and its count of how often you bet starts from five hands of balanced play, not ten,
  so it reads you sooner.
- **All-ins before the flop.** How often you move all in: against a player who does it often it calls with every hand
  whose equity against your shoving range pays the price (an all-in equity table of the 169 starting hands,
  `engine/data/eq169.bin`).

The stand-alone bot also scores hands by its chance of winning an elimination match, Chipzen's format. This table
is a cash game, where Turing rebuys at once, so here it plays for chips.

Cash simulation at 100 BB (half a second a re-solve, 3,200 hands on the same deals for each, ± one standard error of
the paired difference), the bot before these reads and after, in bb/100:

| Opponent | Before | After | Difference |
| --- | --: | --: | --: |
| always calls | +1,495 | +1,889 | +393 ± 28 |
| always raises the pot | +556 | +923 | +367 ± 68 |
| moves all in before the flop with 70% of hands, else folds | −150 | +335 | +485 ± 54 |
| the same with 35% of hands | +59 | +91 | +32 ± 24 |
| min-raises half its hands, min-bets often | +31 | +126 | +95 ± 24 |
| raises most hands, bets whenever checked to | +32 | +52 | +20 ± 28 |
| calls anything preflop, calls up to half the pot after | +100 | +212 | +112 ± 8 |
| sees every flop, folds to any bet without a strong hand | +33 | +64 | +31 ± 12 |
| plays only strong hands | +29 | +42 | +13 ± 10 |
| plays by pot odds | +32 | +27 | −4 ± 7 |
| a simple rule-based player | +3 | +16 | +13 ± 11 |
| itself without the opponent model (balanced play) | +1 | −5 | −7 ± 16 |

## Re-solving

From the turn on, and whenever it faces an all-in after the flop, Turing does not just look its bucket up: it solves
the rest of the hand as it plays, with every hand on its own (no buckets) and the real pot, stacks and bet sizes.

- **Ranges.** Through the hand it follows, for every hand of both players, the probability that the blueprint (or
  its own earlier re-solve) would have taken each action seen, so at each decision it knows both ranges.
- **On the turn** it solves the rest of the turn with three bet sizes, one raise size and all in, and every river
  card with a coarse river (one size and all in), by Discounted CFR over the river cards in turn, for its time
  budget.
- **On the river** it solves the river with three bet sizes, one raise size and all in.
- **Facing an all-in**, the call is decided in a small game: the opponent, with their range from before the all-in,
  either moves in or takes what checking it down (or folding) would have given them; Turing calls or folds with its
  range. The blueprint's own play there is barely trained, since those nodes are rarely reached.

The opponent model then shifts the re-solved strategy as before; a raise is judged by how often the opponent raises
a bet, and how often they bet at all only when that says nothing.

In the stand-alone bot's simulations, two seconds a decision, re-solving and the all-in gadget cut what a local best
response (an opponent that picks, at every decision, the action that wins most against Turing's current range) wins
from about 404 to 185 bb/100, and turned a loss of about 36 bb/100 against a loose-aggressive bot into a small win.

In the browser a re-solve gets one second (the turn tree 80 MB at most), in a Web Worker (`js/turing/worker.js`), so
the table keeps drawing while Turing thinks. The browser build has no 29 MB flop table: the flop buckets of all
hands are computed exactly at once (about 60 ms per flop, then kept for the hand).

## Rebuilding

```
rustup target add wasm32-unknown-unknown
tools/turing/build.sh                         # the engine only: js/turing/turing.wasm
tools/turing/build.sh <folder with bp*.bin>   # and the blueprints: js/turing/blueprints.bin
```

Then bump `VER` in `js/turing.js` and run `npm run stamp`. `cargo test` in this folder runs the engine's tests; set
`BUCKETS` to a bucket file (and `FLOP_TABLE` to a flop table) to check the runtime buckets against the training's.

## Training

```
tools/turing/trainer/train.sh "7:30 100:480 60:240 35:150 20:90 12:45"
tools/turing/trainer/train.sh "80:360 45:180 25:110 15:60 10:40"     # the five depths in between
tools/turing/build.sh tools/turing/trainer/out/blueprints
```

`train.sh` builds the CUDA solver (`trainer/cuda`, for an H100), makes the bucket tables once (every flop and turn
with every runout, a few seconds), checks the kernel against `tools/solver/solve.py`, then trains each stack depth for
its minutes. Run again, it resumes each depth from its checkpoint.
