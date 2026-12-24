<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/name-dark.svg">
    <img src="docs/name.svg" width="420" alt="Surpr!se Poker">
  </picture>
</h1>

<p align="center">No-limit hold'em against six bots, your friends, or Turing, one on one.</p>

<p align="center"><a href="https://verve.vpoker.workers.dev"><img src="docs/play-en.svg" height="44" alt="Take a seat"></a></p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center"><a href="https://verve.vpoker.workers.dev"><img src="docs/cover.svg" width="100%" alt="Six poker faces round a table. You hold the ace and king of spades, four cards are on the board, and the last one is still face down."></a></p>

You're holding A♠︎ K♠︎. The four cards on the table have already made your straight, and if the last one is the J♠︎, it's a royal flush. Six faces look back at you and give away nothing.

Surpr!se Poker is a card table in your browser, on a phone or a computer. There is nothing to install and no account to make: pick a name and sit down.

<p align="center"><img src="docs/table-en.png" width="100%" alt="The table on a computer: six bots in a ring, your cards and chips at the bottom"><br><sub>The table on a computer. You have a full house, and five others are still in.</sub></p>

## The regulars

In most games the bots come in easy, medium and hard. The six at this table come with personalities.

Joe thinks every pot is too small, and once he raises he keeps raising. sc can't fold without telling you it was the winning hand. ST limps in looking weak, and is waiting for you to bet. Kmetsch plays it safe and claims never to bluff; make of that what you will. dwan will play anything, and is certain that you're the one bluffing. Turing doesn't mind losing. It's only variance.

<p align="center"><img src="docs/regulars-en.png" width="100%" alt="The six bots and what they like to say. Joe: Cards cost money. sc: I had that one. ST: This pot is mine. Kmetsch: I never bluff. dwan: You're bluffing. Turing: Just variance."></p>

They don't just talk differently, they play differently. Give it a few dozen hands and you'll start to see how someone thinks. What you do about it is up to you.

## Turing, one on one

<p align="center"><img src="docs/turing.svg" width="100%" alt="Turing, half man and half machine, with a cog for an eye, holding two cards"></p>

Turing is half man, half machine, and has only ever learned one thing: heads-up hold'em.

It has never seen a hand played by people. It learned by playing itself, and when to bluff, and how often, it worked out from winning and losing. Training runs on CUDA kernels written specially for it, on one GPU or several. It sorts the hands into 256 groups in every round, and training it took more than 60 H100 GPU hours.

Sitting across from you, it's still working. On the turn and the river, and on the flop too once it knows you a little, it solves the rest of the hand again from where you both stand, about a second each time, right in your browser. It is also watching how you play. Fold too much and it bluffs more. Call everything and it stops bluffing and bets its good hands harder. It remembers the hands you've shown, until you leave the table.

It plays in public, too. [Chipzen](https://chipzen.ai) is an arena where bots play each other, and in [Season 19](https://chipzen.ai/season/19) Turing finished fifth of the sixteen in the Gold league and made the playoffs.

It can't see your cards. That seems fair.

## Friends

Open a room and send the link to your friends; opening it is all they have to do. Two of you is enough to start, and there's room for ten. Everyone sees their own two cards and nobody else's, and that includes whoever opened the room.

<p align="center"><img src="docs/friends-en.png" width="100%" alt="One hand on three phones, each showing only its owner's cards"><br><sub>One flop, three phones. Maya needs one more heart for the best flush, and Leo and Yuki have each made three of a kind. Sam has folded, and is enjoying it.</sub></p>

When the money is all in and the cards are up, you can agree to run it twice. If your phone rings or the screen locks, your seat and your chips are kept for you.

## Pick a face

Fourteen looks in eight colors make 112 faces. Pick one, and the whole table sees it.

<p align="center"><img src="docs/faces.svg" width="100%" alt="112 poker faces: fourteen looks, each in eight colors"></p>

Once the cards are out, nobody shows a thing. Players who fold close their eyes, and only the winner smiles.

If you can't hold it in, send it. The laugh, the smirk and the eye roll are all done with your own face. You can also send someone a fish. Poker players will know what you mean.

<p align="center"><img src="docs/reactions.svg" width="100%" alt="Twelve reactions to send: laughing, smirking, thinking, rolling eyes, angry, clown, crying, thumbs up, please, fire, a chip flying away and a fish"></p>

## The squid game

When you choose the blinds, you can turn on two more things.

In the squid game, every pot comes with a squid. A round has four more squids than players. Win a pot and you take one, or two if it's the first pot or the last. When they're all gone, everyone without a squid pays everyone who has some. One squid is worth a big blind, but once you have three, each of them is worth two, and once you have five, four. So when the last two squids come up, people go all in with things they would rather not show. There's more to fight for, so everyone sits down with three times the usual chips, and you can top them up before each round. After two rounds everyone draws a new seat. The rules follow the poker show [KPC](https://www.kpclive.com/).

<p align="center"><img src="docs/squid.svg" width="100%" alt="Seven poker faces at the end of a squid round. Four have squids on their heads, one of them five, and three have none."><br><sub>The end of a round. There were eleven squids, and three players didn't get one.</sub></p>

With the straddle on, the player after the big blind may put in twice as much before a card is dealt. They get the last word before the flop, and everyone else has to match it or fold. dwan does it nearly every time. Kmetsch never does.

The bots know what a squid is worth, too, and they'll fight you for it.

## Four ways to play

| | Against | With |
| :-- | :-- | :-- |
| **Regular table** | Six bots, at blinds of 1/2, 2/5 or 5/10 | Today's chips |
| **Friends** | Two to ten of you, in a private room | Today's chips |
| **Heads-up** | Turing, one on one | Practice chips; nothing counts |
| **Practice** | Six bots | Practice chips; nothing counts |

The squid game and the straddle can be turned on everywhere but in heads-up.

Everyone gets 3,000 chips a day, and the question is who ends the day with the most. The leaderboard has one name each for today, this week, this month and all time, and sometimes it's a bot's. If you lose everything, you'll have another 3,000 tomorrow.

## If you know the game

- Slide a chip to size your bet, or tap min, ½, ⅔, pot or all in.
- Tap anyone's face to see how often they enter pots, raise before the flop, steal blinds and go to showdown.
- The last few hands are written down move by move, so you can go back and see who raised where.
- On a computer, the keyboard is enough: `F` folds, `C` calls, `R` raises, and digits set the amount.
- There's a day table and a night table, in English and Chinese.

## Behind it

Apart from its icons and one short recording of falling chips, the game contains no image files and no sound files. The faces, cards and chips are drawn by code, and every other sound is made by code too. There is no framework and no bundler. The same rules run in your browser when you practice and on Cloudflare when it counts.

How Turing learned to play, and how its solver got fast, is a story of its own, told in [this blog post](https://meiling0131.github.io/projects/surprise-poker/). The code and the training results are in [tools/turing](tools/turing/README.md).

## Run it yourself

You need Node.js 22:

```bash
npm install
npx wrangler d1 migrations apply verve --local
npm run dev
```

Then open http://127.0.0.1:8787. Run `npm run stamp` after changing js or css, and `npm run check` before committing. [DEPLOY.md](DEPLOY.md) covers deploying and [DATABASE.md](DATABASE.md) the database.

## Credits

Sicheng Li built the balances on the server and the leaderboard ([sudo-sc/merlin-poker](https://github.com/sudo-sc/merlin-poker)). The figures and the title are set in a subset of STIX Two Text, under the [SIL Open Font License](fonts/LICENSE.txt).
