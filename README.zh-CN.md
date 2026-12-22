<p align="center">
  <a href="https://verve.vpoker.workers.dev"><img src="docs/faces.svg" width="640" alt="牌桌边上的六张扑克脸，中间空着一个座位"></a>
</p>

<h1 align="center">Surpr!se Poker</h1>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

在浏览器里玩的无限注德州扑克，手机和电脑都可以。不用下载，也不用注册，起个昵称就能入座。

**[开始玩](https://verve.vpoker.workers.dev)**

## 玩法

每人每天有 1,000 筹码，美东时间零点重置。排行榜按筹码排名，分今日、本周、本月和历史。

- **入座**：和六个机器人同桌，盲注 1/2、2/5 或 5/10。
- **好友**：开一个私人房间，把链接发给朋友，最多十人。
- **单挑**：和 Turing 一对一。它是专门为两人对局训练的机器人，不计输赢。
- **练习**：和机器人练手，不计输赢。

## 本地运行

需要 Node.js 22：

```bash
npm install
npx wrangler d1 migrations apply verve --local
npm run dev
```

然后打开 http://127.0.0.1:8787 。改过 js 或 css 之后运行 `npm run stamp`，提交之前运行 `npm run check`。

部署见 [DEPLOY.md](DEPLOY.md)，数据库见 [DATABASE.md](DATABASE.md)，Turing 是怎么训练的见 [tools/turing](tools/turing/README.md)。

## 致谢

服务器上的余额和排行榜由 Sicheng Li 完成（[sudo-sc/merlin-poker](https://github.com/sudo-sc/merlin-poker)）。数字用的字体改自 STIX Two Text，遵循 [SIL 开放字体许可](fonts/LICENSE.txt)。
