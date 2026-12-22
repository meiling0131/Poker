<p align="center">
  <img src="docs/faces.svg" width="640" alt="Six poker faces over the edge of a table, and one free place between them">
</p>

<h1 align="center">Surpr!se Poker</h1>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  No-limit Texas Hold'em in your browser, made for phones first. Every player gets 1,000 a day,<br>
  plays six bots with their own styles or friends in a private room, and competes for the day's best on a shared leaderboard.
</p>

<p align="center">
  <a href="https://verve.vpoker.workers.dev"><b>▶ Play now</b></a>
</p>

---

## How it got here

The original game had the engine, the six bots, the chip-true table, practice play and private rooms with friends. **Sicheng Li** forked it ([sudo-sc/merlin-poker](https://github.com/sudo-sc/merlin-poker)) at `810bd62` and made money real within the game: balances, every bet and every payout are kept in a database on the server, and the day resets at midnight with a leaderboard. He also redesigned the lobby and the table and added sounds. His fork was merged back at `50fe9b8`, and some of the original's features came back with it. The sections below list what changed, what was added, what was kept from before, what was removed, and what is still unfinished.

### Changed

- **Regular play runs on the server.** A game against bots used to be dealt in your browser. Now each player gets a private table on the Surpr!se server (a Cloudflare Durable Object), which deals, runs the bots and records everything. Practice still runs in the browser.
- **Money.** The daily allowance of 1,000 used to be kept in the browser. Now each player has a real balance in the database: 1,000 at the start of each day (US Eastern), checked by the server on every buy-in and cash-out.
- **Stakes.** The blind fields are replaced by three tables: 1/2 with a 200 minimum buy-in, 2/5 with 500, and 5/10 with 1,000. If your balance is too low for one, the lobby says so.
- **Buying in and cashing out.** Sitting down at a regular table buys in the minimum by itself. The **+** beside your chips opens 筹码 (chips), where a slider moves more to the table or back to your balance, in whole buy-ins. A request runs at once if you aren't in a hand, and otherwise as soon as you fold or the hand ends.
- **Betting.** Three buttons: 弃牌 (fold), 跟注 or 过牌 (call, check) and 加注 or 下注 (raise, bet). Raise opens a slider that stops at the least, ½ pot, ⅔ pot, the pot and all in. You can also push in chips from your own piles; when they come to more than the bet (a stack of 25s), the rest comes back as change. All in from the bigger stack puts in only what the biggest other stack can call. Before your turn you can choose 过牌/弃牌, 过牌 or 跟任何注 (check or fold, check, call any). On a keyboard: F, C and R for the three buttons, N for the next hand, arrows or digits for the amount, Enter to bet it and Esc to take it back.
- **Chips.** You sit down with the usual mix (ten 1s, six 5s, six 10s, the rest in 25s); a top-up arrives as 25s. Stacks are only rearranged when you ask, or when 自动整理 (auto-tidy) is on.
- **End of a hand.** A regular or practice table waits for 下一手 (next hand), and the result stays in the middle of the table until then. Leaving folds you if you're still in the hand (it asks first) and cashes your stack out to your balance.
- **Bots.** Each bot has a fixed id, and its displayed name comes from the database. Every table has its own copy of each bot, which buys its chips from the bank.
- **Stronger bots.** Before the flop they play standard 7-handed charts (`js/preflop.js`), with mixed frequencies so the borderline hands don't give the range away. They remember how each player plays (steals, folds to 3-bets, folds to bets, c-bets, bluffs shown down) and push back against the ones who take too much. After the flop they defend at least the minimum against bets, use the same river sizes with value and bluffs, know that a pair or trips on the board is everyone's and that four to a flush or a straight threatens a lone pair, and call an all-in whenever the price is right (twenty chips into a pot of two thousand). Heads up after the flop they play from a strategy table learned offline by a solver ([tools/solver](tools/solver/README.md)), leaned on what they know of you; the first table was trained on a CPU, and a GPU run makes a finer one. On the flop, exact solves of a few hundred flops by an open-source solver ([tools/flops](tools/flops/README.md)) come first once they have been run. Against a calling station, in multiway pots and before the flop they use their own rules.
- **The table.** The dealer has a D beside them. Each turn lasts 45 seconds, and your hand is named as you play. Cards are dealt one at a time, and the bots wait until every card has landed.
- **The look.** Cut paper: every surface is one flat colour, with no gradients, textures or drawn depth. Green felt fills the screen on every device. Your side of the table is a round of beige paper at the bottom, or on the right when the phone is on its side, and the line along its edge is your clock. Every player has a poker face (`js/ui/faces.js`): blank during the hand, eyes shut after a fold, and only the winner smiles. Faces, cards and chips are drawn in SVG and CSS, so the game loads no pictures; the figures use two small cuts of a typeface (`fonts/`). A wide screen has the same table as a phone, with more room.
- **A player's numbers.** Tapping a face at the table opens 今日数据 (today's numbers), the same page as behind your own name in the lobby.
- **The lobby.** The six bots look over the edge of the table, with a free place between them. Under them are your name and balance, the three stakes and one button that sits you down, then 单挑, 好友 and 练习 (heads-up, friends, practice) and the day's best.
- **Sound.** The generated beep is replaced by sound files for your turn, the run-it-twice choice, every action, each card dealt, each board card, the payout and completed bank transactions. It comes back by itself after a call, another app or the lock screen.

### Added

- **Players without a sign-in.** Your browser keeps a random id and a secret token; the server stores only a hash of the token. You choose a name to play, can change it once, and can clear the account in 设置 (settings).
- **Leaving and coming back.** Locking the phone, switching apps or losing the connection keeps your seat and your chips. On your turn the clock runs on and then checks or folds for you, and you aren't dealt in again until you are back. A friends room holds the seat for 5 minutes, a regular table until the day closes. The page always opens in the lobby: 返回牌桌 (back to the table) takes you to the table you left, and 取回筹码 (take the chips back) returns its chips to your balance. You sit at one table at a time: sitting down at another one first returns the chips you left to your balance.
- **A database (Cloudflare D1).** It has these tables:
  - `players`: the day's players and balances.
  - `transactions`: a ledger of every buy-in, cash-out, bet and payout, which is the source of truth for every balance.
  - `games`: one row per player per hand.
  - `stats`: each player's totals for the day, with VPIP, PFR, steal, 3-bet, WSD and WWSF ratios.
  - `leaderboard`: the saved bests.

  See [DATABASE.md](DATABASE.md).
- **The leaderboard.** 今日最佳 (today's best) is live: balance plus chips at the table, among players who have played a hand today. 昨日最佳, 本周最佳, 本月最佳 and 历史最佳 (yesterday, this week, this month, all time) are saved at midnight. Ties go to more money, then the bigger biggest win, then the higher share of hands won, then chance.
- **今日数据 (today's numbers).** Your stats for the day: hands, hands won, your biggest win with its five cards and hand type, and seven ratios, each with an explanation.
- **The day's close.**
  - **23:55 Eastern:** no new hands, and the tables send everyone back to the lobby.
  - **00:00:** a hand still running is overtime and gets a warning.
  - **00:05:** an overtime hand still running is called off and every bet is refunded.
  - **00:06:** the leaderboard is saved and the old day's data is deleted.

  Each new day, everyone starts again at 1,000.
- **English.** The whole game is in Chinese or English. The first time the page opens it asks which, and 设置 → 语言 (Settings → Language) changes it later. Each player sees the table in their own language, even in a friends room with players of both.
- **关于 (about).** What the game is and how a day goes.
- **Turing and 单挑 (heads-up).** 奶龙's seat now belongs to **Turing**, a bot trained offline for heads-up play: counterfactual regret minimisation (discounted CFR) on a GPU over a card abstraction of exact expected hand strength, with strategies for eleven stack depths from 7 to 100 big blinds ([tools/turing](tools/turing/README.md)). The lobby's **单挑** (heads-up) opens a practice table with only you and Turing. There it plays that strategy from a WebAssembly module in your browser, re-solves the rest of the hand from the turn on (about a second a decision, in a background thread, so the table never stalls), and leans it on what it sees of you (folding too much, calling too much, betting too much, which bet sizes you fold to, how often you move all in before the flop). At the 7-handed tables it plays the bots' common core without a personality, since its trained strategy is for two players only. It kept 奶龙's id, so the history stays (migration `0006_turing.sql`).
- **设置 (settings).** 声音 turns all sounds on or off. 外观 is 日间 (day: green felt) or 夜间 (night: a dark room). 速度 is how fast the bots play: 慢, 中 (the default) or 快. At a table the same sheet leads to the records and out of the table.
- **Developer tools.** `/d1` is a page for browsing the local database. `/audit` checks every balance against the ledger. Both only work on your own machine.
- **Tests.** Tests for the server, the money, the database writes, the day's close, the leaderboard, dropped connections, opening the page, the sounds and your betting buttons, and the bots' decisions in set spots: 167 in all.

### Kept from before

These were dropped in the fork and are back after the merge:

- **好友 (friends).** The lobby's 好友 opens the rooms people are in right now: tap one to join, with its password if it has one. Or type a room number, or open a new room (its number is picked for you and can be changed) with an optional password; it plays at the blinds picked in the lobby. You play under your own name. An invite link opened before choosing a name asks for one, then goes into the room. **记录** (records) at every table has the hands, the ledger and everyone's numbers; in a room also the invite link and the players (the owner can remove them). At a practice table it also has **重置机器人** (reset the bots): every bot goes back to one buy-in, what it had over or under goes in the ledger, and your own stack stays.
- **Confirmations for folding and going all in.** The question comes where the button was, so tapping the same spot twice says yes. Everything else goes straight through.
- **The bet presets.** ½ pot, ⅔ pot, the pot and all in, now stops on the raise slider.
- **The bots' personalities.** A bot's page shows its face and how it plays, above its numbers.
- **Deploying on every push to `main`**, through GitHub Actions (see [DEPLOY.md](DEPLOY.md)).

### Removed

- **Custom blinds.** Replaced by the three stakes.
- **The browser-side daily allowance.** Replaced by the server balance.
- **Seat swapping (和 TA 换座位).** It let players skip the blinds by changing seats.
- **The host's table reset.** It also cleared every player's chips.
- **Confirmations for Call, Check and ordinary bets.** Only folding and going all in still ask.
- **The 2.5D and 3D tables.** Their code, three.js and every texture, with the two floors that went with them. 设置 → 外观 picks day or night instead.
- **The table's top-bar extras.** The 主页 (home) button is gone, and hand hints are always on.
- **The win/loss banner and the confetti.** The winner's face and the line under the board say it.

### Still in progress

- **Transfers between players** in a friends room aren't built.
- **Known gaps:**
  - During a hand, 今日最佳 counts the stack a player had before that hand.
  - In a rare restart, a hand's chip rows could be written twice. The fix is planned.
  - The sound files aren't yet levelled to the same loudness.

## How to play

1. Open **[verve.vpoker.workers.dev](https://verve.vpoker.workers.dev)** (or http://127.0.0.1:8787 when running it locally), tap **进入** (enter) and then **设置昵称** (choose a name). Your balance for the day is 1,000.
2. Pick the blinds and tap **入座** (sit down). The minimum buy-in goes to the table with you. **练习** (practice) gives practice chips that are never recorded, and **单挑** (heads-up) plays Turing one on one with them.
3. To play friends, tap **好友**: pick a room from the list, type a room number and tap **进入** (enter), or tap **新建房间** (new room). At the table, **邀请** (invite) sends them the link.
4. On your turn: **弃牌** (fold), **跟注** or **过牌** (call, check), or **加注** or **下注** (raise, bet) with the slider or by pushing in your chips. Folding and going all in ask once more.
5. After a hand, tap **下一手** for the next one, or **大厅** (lobby) to leave. Leaving takes your chips back to your balance. A friends room deals the next hand by itself.
6. Tap your name in the lobby for your numbers, or any face at the table for that player's.

The day closes at midnight US Eastern. The next day you choose a name again and start at 1,000.

## For developers

A single page with plain ES modules and no build step. The page, the game server and the database are one Cloudflare Worker.

### Layout

```
landing.html        the site's first page (/)
index.html          the game (/game): page skeleton and the import map (written by tools/stamp.js)
css/                tokens (colours, type, sizes), base, pieces (cards, chips, buttons), table, dock (your side), lobby,
                    sheets, motion
fonts/              the typeface of the figures, two weights
js/
  main.js           entry
  start.js          opening the page: identity, the player row, the lobby or the room of an invite link
  config.js         constants: bots, timings (DEAL_STEP …), the server address
  settings.js       stakes, regular/practice, day or night
  state.js          shared runtime state, written through setX(); views register redraws on `view`
  player.js         the player row, stats, bot names and the leaderboard from the server
  cards.js          cards, shuffling, hand ranking, equity        ← pure logic, tested
  chips.js          chips: exact payment, change, tidying         ← pure logic, tested
  pots.js           main and side pots                            ← pure logic, tested
  table.js          queries and small operations on the table state
  engine.js         the dealer: dealing, betting rounds, all-in runouts, showdown, calling off a hand
  bots.js           bot strategy
  preflop.js        the bots' preflop charts
  gto.js            the solver's strategy table at the table (gto-table.js, written by tools/solver/pack.py)
  flops.js          exact flop strategies from an open-source solver (flop-table.js, written by tools/flops/batch.py)
  stats.js          per-player counts, and the games rows a hand writes
  talk.js           bot lines, emoji
  turing.js         Turing at the heads-up table: its WebAssembly engine and strategy (turing/, built by tools/turing), in a Web Worker (turing/worker.js)
  i18n.js           the player's language: tr() for the page's text, tx() for the table's (results, log, bot lines)
  lang-en.js        the English of every Chinese text
  fx.js             sounds, keeping the screen awake
  online.js         seat docs and following the table
  net.js            server client: a WebSocket behind a doc/onSnapshot interface; the friends room list
  actions.js        your actions: call, the raise slider and its stops, pushed chips with change, the questions
                    before a fold and an all in, choices ahead of your turn, the bank, auto-tidy
  modes.js          sitting down and getting up: practice, heads-up, regular and online; the table you left; server
                    messages
  ui/               a redraw patches the page in place (morph.js), so animations under way, focus and typed text
                    carry through it
                    table-view.js, hero-view.js, bar-view.js: the table, your side of it, the line over it
                    lobby-view.js; sheet.js: the sheets that open over a page, and one -view.js for each
                    faces.js, chips-view.js, parts.js: faces, chips, cards and icons
                    anim.js: animations and the sounds that go with them
server/             the game server (Cloudflare Worker + Durable Objects)
  worker.js         routes (below) and the every-minute schedule
  room.js           one table: runs js/engine.js, money requests, away seats, the day's close (alarms)
  seat.js           what a browser may write about its own seat
  bank.js           cash and chip rows in transactions
  games.js          a hand's games and stats rows
  day.js            the day's close, staging, the leaderboard
  audit.js          the books check (/audit)
  player.js         player rows: names, token check
  bots.js           the bots' permanent rows
  lobby.js          the friends room list
  d1view.js         the /d1 page
migrations/         the database schema, applied in order
sounds/             sound effects (copied into the build)
tests/              node:test tests; clock.js runs the server tests at noon Eastern
tools/              stamp.js (module versions), simulate.js, exploit.js and benchmark.js (bots), headless.js
  solver/           the GPU solver that trains the bots' postflop table (Python, PyTorch)
  flops/            exact flop solves with the open-source postflop-solver, condensed for the bots (Rust, Python)
  turing/           Turing, the heads-up bot: its trainer (CUDA, Python) and engine (Rust, compiled to WebAssembly)
DATABASE.md         every table and rule of the database
DEPLOY.md           deploying to Cloudflare
```

### Run it locally

```
npm install
npm run dev          # builds dist/ and runs the Worker locally: http://127.0.0.1:8787
npm run serve        # the page alone (practice only): http://localhost:8000
```

`npm run dev` uses a local database. Apply the migrations to it once with `npx wrangler d1 migrations apply verve --local`. Put `LOCAL_DEV=1` in a `.dev.vars` file to turn on `/d1` and `/audit`. To run the midnight job by hand, open `http://127.0.0.1:8787/__scheduled?cron=*+*+*+*+*`.

### After changing code

```
npm run stamp        # refresh the version numbers in index.html and landing.html (after any js or css change)
npm run check        # eslint + tests; also fails if the import map is stale
```

Text a player sees is written in Chinese and put through `tr()` (`tr('盲注 {sb}/{bb}',{sb,bb})`), with its English added to `js/lang-en.js`. What the dealer writes into the table's state stays Chinese and is translated where it is shown, by `tx()` and the patterns in `lang-en.js`. `tests/i18n.test.js` fails on a text with no English, a Chinese text left outside `tr()`, or a line on the table that comes out with Chinese in English.

A push to `main` deploys to https://verve.vpoker.workers.dev (the Worker, its D1 database and the address keep the game's first name, Verve): `.github/workflows/deploy.yml` runs the checks, makes sure the D1 database `verve` exists (creating it the first time), applies new migrations and deploys the Worker. It needs the repository secret `CLOUDFLARE_API_TOKEN`, a token from the Cloudflare account in `wrangler.jsonc` with Workers Scripts: Edit and D1: Edit. See [DEPLOY.md](DEPLOY.md) for that and the other ways to deploy. A copy served anywhere else, like GitHub Pages, plays against the same server (`SERVER_URL` in `js/config.js`).

### Server routes

| Route | What |
| --- | --- |
| `/solo?uid&token&sb&bb` (WebSocket) | your regular table for that stake |
| `/room/<code>` (WebSocket) | a friends room |
| `POST /player/get`, `/player/set`, `/player/stats` | your row, your name, your stats (with your token) |
| `GET /stats?id=` | anyone's stats for the day (the player card) |
| `GET /leaderboard` | today live, plus yesterday, week, month, all time |
| `GET /bots` | the bots' ids and names |
| `GET /rooms` | the friends room list |
| `GET /d1`, `GET /audit` | local only: browse the database, check the books |

On a table's socket, the server sends `{t:'table',S}` (with your own two cards in `S.mine`) and then `{t:'patch',…}` with what changed, `{t:'seat',doc}`, `{t:'money',…}` and `{t:'closed'}`. The browser sends `{t:'seat',…}`, `{t:'money',delta}`, `{t:'records',on}` (the log and the ledger, while they are open), `{t:'sync'}` (the whole table again), `{t:'leave'}` and the owner's `{t:'cmd',name,args}`: next, speed, clearstats, approve, kick and unkick.

A friends room is joined at `/room/<code>?uid&token`; creating one adds `&create=1&sb&bb`, and a password `&pw=` (a SHA-256 of `verve:<code>:<password>`, made in the browser). A refused join gets `{t:'error',code}` first: `password`, `taken`, `noroom`, `identity` or `closing`.
