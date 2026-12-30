# The six bots

Joe, sc, ST, Turing, Kmetsch and dwan learned the game by playing eight billion hands against each other and against
rough imitations of people. The game carries what they learned as four small networks (`js/strategy-net.js`, read by
`js/strategy.js`); `js/bots.js` puts each character on top.

```
cards.h     cards, hand values, and how strong every hand is on every board
game.h      the rules: any stacks, two to seven players, from the blinds to the river
policy.h    what a player sees, as a row of a table; the five actions; the six styles; the people
tables.h    the tables in memory and on disk, and how a table is seated
train.cpp   self-play
lessons.cpp what each action is worth, and played hands written out for the networks
distil.py   the table as four networks
export.py   the networks as js/strategy-net.js
hands.cpp   hands for tests/strategy.test.js, which checks that the game and the training see the same thing
people.cpp  what the table's statistics look like for each kind of person (js/bots.js, kindOf)
```

## The game they learn

Seven seats: a person and the six bots in their places, now and then fewer; 100 big blinds each six times in ten, the
rest anything from 12 to 300. The person is another learner in 40% of the hands and otherwise a script: a regular, one
who calls too much, one who folds too much, one who bets everything, a loose and aggressive one.

- **Before the flop** a row is the style, the position, what has happened (limpers; who raised from where, to how much
  and who called; the same for a 3-bet; a 4-bet), the stack depth and one of the 169 starting hands.
- **After it** the kind of pot, how many players, who is still to act, who led the street before, the bet faced as a
  share of the pot (or the price of an all-in), the stacks left in pots, whether the street before had a bet, one of
  ten kinds of board and one of 48 kinds of hand: expected strength on the river and draws; on the river strength and
  blockers. Three ways of playing have rows of their own here: Joe and dwan, who bet a lot, sc, who seldom does, and
  the rest.
- **How a rival plays** (calls too much, folds too much, bets everything, loose and aggressive) is part of the rows.
  The bots know each other; a person is recognised from the table's statistics.
- **Five actions**: fold or check, call or a small bet, a bet, a big bet, all in.

## The characters

Each style has a share of hands it is meant to play and to raise (`STYLE` in `policy.h`): two tight ones, Kmetsch
aggressive and sc timid, and four loose ones. After the flop Joe and dwan should bet or raise more than one time in
three, and larger than the others; sc one time in five (`TEMPER`). Small bonuses for playing, raising, limping and
betting are adjusted twice a minute until each plays as it should, so it learns to play as well as it can in its own
way, and the others learn what to do about it. The first raise has its own size (Joe 12.5 big blinds, ST 3.5, sc and
Turing 2.5), and only sc and ST limp.

## How they learn

Monte Carlo counterfactual regret minimisation with external sampling and linear weights, all players at once. Then a
second pass plays the average strategy and measures what every action is worth in every row; the networks learn both the
shares and the values, so that a character can lean toward its favourite play where that costs next to nothing.

    clang++ -O3 -march=native -std=c++17 -o train train.cpp
    clang++ -O3 -march=native -std=c++17 -o lessons lessons.cpp
    ./train table.bin 110
    ./lessons table.bin 4 lessons.bin 16
    python3 distil.py lessons.bin net 1.5
    python3 export.py net ../../js/strategy-net.js

It needs about 12 GB of memory. Only `distil.py` uses a GPU, a laptop's own is enough, and it works without one. The
networks in the game took about two hours on a laptop. `../bench` then shows how each bot does against its older self on
the same deals.

The training knows neither the squid game nor a straddle. For those `js/bots.js` counts a hand as so much better, the
more the squids of a pot are worth, and `js/strategy.js` treats whoever straddles as the big blind.
`../bench/squid.js` measures whole rounds with them.
