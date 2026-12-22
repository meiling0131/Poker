<p align="center">
  <a href="https://verve.vpoker.workers.dev"><img src="docs/faces.svg" width="640" alt="Six poker faces over the edge of a table, and one free place between them"></a>
</p>

<h1 align="center">Surpr!se Poker</h1>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

No-limit Texas Hold'em in the browser, on a phone or a computer. There is nothing to install and no account to make: choose a name and sit down.

**[Play](https://verve.vpoker.workers.dev)**

## The game

Everyone gets 1,000 chips a day, reset at midnight US Eastern. The leaderboard ranks players by their chips: today, this week, this month and of all time.

- **Regular tables:** you and six bots, at blinds of 1/2, 2/5 or 5/10.
- **Friends:** a private room for up to ten. Send them the link.
- **Heads-up:** you against Turing, a bot trained for two-player hands. No stakes.
- **Practice:** you and the bots. No stakes.

## Run it locally

You need Node.js 22:

```bash
npm install
npx wrangler d1 migrations apply verve --local
npm run dev
```

Then open http://127.0.0.1:8787. Run `npm run stamp` after changing js or css, and `npm run check` before committing.

[DEPLOY.md](DEPLOY.md) covers deploying, [DATABASE.md](DATABASE.md) the database, and [tools/turing](tools/turing/README.md) how Turing was trained.

## Credits

Sicheng Li built the balances on the server and the leaderboard ([sudo-sc/merlin-poker](https://github.com/sudo-sc/merlin-poker)). The figures are set in a subset of STIX Two Text, under the [SIL Open Font License](fonts/LICENSE.txt).
