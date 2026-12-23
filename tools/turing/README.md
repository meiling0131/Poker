# Turing

Turing is the game's heads-up bot. Its strategy was trained offline by counterfactual regret minimisation on one GPU,
and in the browser it plays that strategy from a WebAssembly module at the **单挑** (heads-up) practice table
(`js/turing.js`, files in `js/turing/`). At the 7-handed tables it sits in 奶龙's old seat and plays the bots' common
core (`js/bots.js`), because its trained strategy is for two players only.

```
engine/     the bot (Rust): cards, hand values, exact equity, the card abstraction, blueprint lookup, action
            mapping, what it learns of a player, the solvers for every street
web/        the engine as a WebAssembly module with a plain C interface (what js/turing/worker.js calls)
trainer/    the trainer: the abstract game (Python), the GPU solver (CUDA), checkpoint -> blueprint
build.sh    rebuilds js/turing/turing.wasm, and js/turing/blueprints.bin from a folder of blueprints and tables
pack.py     packs those into js/turing/blueprints.bin, a tenth of their size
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
  three to a straight, dry). The blueprints in `js/turing/` have 256 buckets per street: on the flop and turn 32 bins of
  expected strength, narrower among the strong hands, × 8 bins of potential (expected minus current strength) inside
  each; on the river 256 bins of strength, again narrower at the top. Earlier ones had 32 (8 × 4 on the flop and turn)
  and the first 10 (5 bins of expected strength × a draw flag); the engine reads every kind.

## How it was trained

Discounted CFR (α = 1.5, β = 0, γ = 2) in vector form: both players' 1,081 hands at once, 8,192 boards dealt at random
per iteration (public chance sampling), exact card removal. Each board is one CUDA thread block walking the
postflop trees as a compiled program; strategy work is done per bucket, per-hand work only at folds, showdowns and
street changes. `trainer/test_hu.py` checks a walk against the reference solver in `tools/solver/solve.py`
(agreement to about 1e-7).

The blueprints with 32 buckets came from one H100 in two runs. The first, 17 hours, made six depths: 30 minutes for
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

The ones in `js/turing/` now, with 256 buckets, are from a third run in December 2026: all eleven depths anew, 62 hours on
one H100. Each against its forerunner with 32 buckets, blueprint against blueprint over 320,000 duplicate deals:

| Depth | Minutes | Iterations | Against 32 buckets, bb/100 |
| --: | --: | --: | --: |
| 7 BB | 45 | 39,209 | +0.0 ± 0.1 |
| 10 BB | 75 | 34,374 | +0.5 ± 0.2 |
| 12 BB | 105 | 42,371 | +0.6 ± 0.3 |
| 15 BB | 135 | 33,271 | +2.0 ± 0.3 |
| 20 BB | 180 | 33,723 | +2.3 ± 0.4 |
| 25 BB | 210 | 28,881 | +1.5 ± 0.5 |
| 35 BB | 270 | 25,766 | +2.7 ± 0.7 |
| 45 BB | 330 | 23,596 | +3.1 ± 0.8 |
| 60 BB | 510 | 27,444 | +3.5 ± 0.9 |
| 80 BB | 780 | 32,296 | +5.4 ± 1.0 |
| 100 BB | 1,080 | 38,027 | +5.7 ± 1.1 |

That run used a later version of the trainer than the one in this folder: the same method, with the strategy stored more
compactly so that 256 buckets fit.

## Playing

For each decision the engine replays the hand on the abstract tree. Real bets are compared with the abstract ones as
fractions of the pot; a size between two abstract sizes is mapped to one of them with the pseudo-harmonic
probability (Ganzfried & Sandholm 2013), so betting in between gains nothing. Which of the two is drawn once per hand, so
a hand's story does not change from street to street. The blueprint is where every decision starts: it says how a
balanced player gets here with each hand. What Turing plays is mostly solved on the spot.

### Learning how you play

Since version 11 of the stand-alone bot, Turing learns your habits hand by hand (`engine/src/learner.rs`). There are
thirteen kinds of decision, such as opening the pot, facing a raise before the flop, betting when checked to on the
flop, or facing a small bet later on. For each it weighs 192 made-up players who go by the strength of their hand
(`engine/src/style.rs`: from where they raise, bet, call and fold, how often they bluff), and one who plays the balanced
blueprint and at a new table counts for seven tenths: a stranger is met with nearly balanced play. Everything you do
shifts weight to those who would have done it more often, over all the hands you may hold there; when you show your
cards, for that very hand. What comes out is a mix of likely styles and the share of your play that is still unknown,
never less than a twentieth. Older hands fade as you go on, since players change, and a new table starts from nothing.

How you answer usual bets says little of what you would do facing one of ten or fifty pots, which hardly anyone has seen
you face. So for a bet of more than one and a half pots what is known counts for less, in proportion: for fifteen pots a
tenth of it.

Its solvers then hold you to that mix as far as it is known, and leave the rest free to play as well as it can against
Turing. So Turing's play is the best answer to your habits to the extent it is sure of them, and stays sound if it is
wrong.

### Solving

- **Ranges.** Through the hand it follows, for every hand of both players, how likely the actions seen were with it: yours
  by your habits and, for the unknown share, the blueprint; its own by the blueprint or its earlier solves.
- **Before the flop** it solves the betting over the 169 starting hands with the real stacks and sizes, in a few
  hundredths of a second (`engine/src/preflop.rs`). What a pot is worth when a flop comes is looked up in tables made by
  playing the blueprint out against itself. (The stand-alone bot adds what a player with your habits after the flop
  should lose beyond that, by a small network. Not here: fitted to made-up players with wild habits, it takes a sound
  one for such a player too, and then no hand is ever folded before the flop.)
- **On the flop** the blueprint plays until half of your play is known in some kind of decision after the flop. From then
  on the rest of the flop is solved with every hand on its own; the turn and river below it are played on buckets of
  hands, over runouts sampled anew every iteration (`engine/src/vflop.rs`).
- **On the turn** it solves the turn with every hand on its own and every river card behind it on buckets
  (`engine/src/vturn.rs`), and **on the river** everything exactly (`engine/src/vriver.rs`).
- **Facing an all-in** after the flop, the call is decided in a small game: you, with your range from before the all-in,
  either move in or take what checking it down (or folding) would have given you; Turing calls or folds with its range.
- **Its own all-ins.** Before the flop, with twelve big blinds or more, its solve moves in only with hands that the
  blueprint moves in with at that point, and never for more than eight pots. After the flop neither the solves nor the
  blueprint's own play hold all-ins of over two pots (by the shorter stack). (Version 11 first played here without these
  limits, took your answers as known whatever the size of the bet, and a stranger for the average of its made-up
  players. Against anyone who called a little too often it moved in for many pots, in up to a quarter of all hands.)

The solvers run Discounted CFR for about a second. They walk eight betting trees side by side with vector instructions
(`engine/src/lanes.rs`), so in a browser that means 200 to 400 iterations on a flop and 400 to 4,000 on a turn. Judged
by much longer solves of 200 decisions, the flop's play after half a second (without a browser, twice as fast) loses
0.3% of the pot, the blueprint's 0.6%.

Where the blueprint plays, as on the flop until it knows you, Turing goes by its older counts: how often you fold to a
bet of each size, raise, bet when checked to or move all in, and what you showed down (`engine/src/opponent.rs`). They
start from balanced play or, after two hands, nearer to a typical style that fits, and a clear leak moves probability
between folding, calling and raising.

The stand-alone bot also scores hands by its chance of winning an elimination match, Chipzen's format. This table
is a cash game, where Turing rebuys at once, so here it plays for chips.

Cash simulation at 100 BB, version 7, which played here before, and version 11: 2,400 hands on the same deals for each,
both forgetting the player every 100 hands, at about the pace of a desktop browser (without one, 0.5 s a solve for
version 7 and 0.3 s for version 11). Most of these simple players call a bet of many pots as readily as a small one,
which hardly anybody does. So each is also played in a careful version, on the right, which goes on against more than a
pot only with its best hands, the fewer the more it has to call. In bb/100, ± one standard error of the paired
difference:

| Opponent | Version 7 | Version 11 | Difference | Careful: version 7 | Version 11 | Difference |
| --- | --: | --: | --: | --: | --: | --: |
| always calls | +1,917 | +1,654 | −264 ± 63 | +96 | +503 | +407 ± 53 |
| always raises the pot | +654 | +302 | −351 ± 113 | +404 | +283 | −120 ± 100 |
| moves all in before the flop with 70% of hands, else folds | +350 | +401 | +51 ± 43 | +354 | +403 | +50 ± 43 |
| the same with 35% of hands | +52 | +58 | +6 ± 29 | +59 | +61 | +2 ± 30 |
| min-raises half its hands, min-bets often | +72 | +338 | +265 ± 50 | +38 | +445 | +407 ± 51 |
| raises most hands, bets whenever checked to | +10 | +158 | +148 ± 41 | −5 | +189 | +194 ± 42 |
| calls anything before the flop, calls up to half the pot after | +198 | +1,072 | +873 ± 34 | +75 | +605 | +530 ± 49 |
| sees every flop, folds to any bet without a strong hand | +78 | +167 | +89 ± 30 | +83 | +268 | +185 ± 53 |
| plays only strong hands | +31 | +43 | +11 ± 23 | +50 | +54 | +5 ± 29 |
| plays by pot odds | +21 | +59 | +38 ± 15 | +8 | +65 | +57 ± 23 |
| a simple rule-based player | −22 | +99 | +121 ± 27 | +26 | +268 | +242 ± 34 |
| version 8 of the stand-alone bot | −22 | +12 | +33 ± 35 | — | — | — |
| the same without its opponent model (balanced play) | +0 | +49 | +50 ± 44 | — | — | — |

Version 7 wins more from two of them: from the one who always calls, by betting many pots with its good hands, and from
the one who always raises the pot, whom it has a rule for (it moves in on whoever bets the pot four times in a row).

In the browser the engine runs in a Web Worker (`js/turing/worker.js`), so the table keeps drawing while Turing thinks. It
takes about 46 MB. The browser build has no 29 MB flop table: the flop buckets of all hands are computed exactly at once
(about 60 ms per flop, then kept for the hand).

## Rebuilding

```
rustup target add wasm32-unknown-unknown
tools/turing/build.sh                          # the engine only: js/turing/turing.wasm
tools/turing/build.sh <folder of blueprints>   # and what it reads: js/turing/blueprints.bin
```

The folder holds the trainer's `bp*.bin`, and the stand-alone bot's `pre.val` (what pots are worth when a flop comes)
and `pre.edge` (the network beside it, not used at this table); without `pre.val` the blueprint plays before the flop.
`pack.py` keeps what the engine looks up closely and what it solves for itself roughly: probabilities in 16 levels, the
turn's buckets four together and the river's eight, the tables in 8 bits. That makes 72 MB of files a download of 6.1.
The games above were played with it.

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
