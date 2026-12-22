<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/name-dark.svg">
    <img src="docs/name.svg" width="420" alt="Surpr!se Poker">
  </picture>
</h1>

<p align="center">无限注德州扑克。和六个机器人打，和朋友打，或者单挑 Turing。</p>

<p align="center"><a href="https://verve.vpoker.workers.dev"><img src="docs/play-zh.svg" height="44" alt="坐下来玩"></a></p>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center"><a href="https://verve.vpoker.workers.dev"><img src="docs/cover.svg" width="100%" alt="六张扑克脸围着牌桌。你手里是黑桃 A 和黑桃 K，桌上翻开了四张牌，最后一张还扣着。"></a></p>

你手里是 A♠︎ K♠︎。桌上的四张牌已经帮你凑成了顺子，最后一张如果是 J♠︎，就是皇家同花顺。对面六个人看着你，脸上什么也看不出来。

Surpr!se Poker 是开在浏览器里的一张牌桌，手机和电脑都能玩。不用下载，不用注册，起个昵称就能坐下。

<p align="center"><img src="docs/table-zh.png" width="100%" alt="电脑上的牌桌：六个机器人围坐一圈，你的牌和筹码在下方"><br><sub>电脑上的牌桌。你是葫芦，桌上还有五个人没弃牌。</sub></p>

## 六个常客

很多游戏里的机器人只分简单、普通和困难。这张桌子上的六个，分的是性格。

Joe 总嫌底池太小，一加注就停不下来。sc 弃牌的时候一定要告诉你，他本来能赢。ST 平跟进来，看着像没什么牌，其实在等你下注。Kmetsch 打得很稳，还说自己从不诈唬，信不信由你。dwan 什么牌都敢打，却总觉得在诈唬的人是你。Turing 输了也不生气，只说是方差。

<p align="center"><img src="docs/regulars-zh.png" width="100%" alt="六个机器人和他们常说的话。Joe：看牌要付钱。sc：本来能赢。ST：这个底池我要了。Kmetsch：我从不诈唬。dwan：你在诈唬。Turing：方差而已。"></p>

他们不只是说的话不一样，打法也真的不一样。多打几手，就能摸清一个人的习惯。摸清以后怎么对付他，就看你的了。

## 单挑 Turing

<p align="center"><img src="docs/turing.svg" width="100%" alt="Turing，一半是人，一半是机器，一只眼睛是齿轮，手里拿着两张牌"></p>

Turing 一半是人，一半是机器，只学过一件事：一对一的德州扑克。

它没看过一手真人打的牌，全靠自己和自己打。什么时候该诈唬、该诈唬多少，都是它从输赢里算出来的。训练跑在专门为它写的 CUDA 算子上，单卡、多卡都能用。它把每一轮的牌分成 256 组来学，训练用了 60 多个 H100 GPU 小时。

坐到你对面以后，它还在接着算。到了转牌和河牌，它会把这一手剩下的部分当场重新解一遍；等摸到一点你的打法，翻牌也会这样解。每次一秒左右，就在你的浏览器里。它也在看你怎么打：你弃牌太多，它就多诈唬；你什么都跟，它就不诈唬了，只拿好牌下重注。你亮过什么牌，它也记着，直到你离开这张桌子。

它也出去比赛。[Chipzen](https://chipzen.ai) 是机器人互相对战的平台，在[第 19 赛季](https://chipzen.ai/season/19)里，Turing 在金组的 16 个机器人中排第五，进了季后赛。

它看不到你的底牌。这一点很公平。

## 和朋友打

开一个房间，把链接发到群里，点开就能坐下。两个人就能开始，最多坐十个人。每个人只看得到自己的两张牌，开房间的人也一样。

<p align="center"><img src="docs/friends-zh.png" width="100%" alt="三部手机上的同一手牌，每部手机上只有自己的底牌"><br><sub>同一个翻牌，三部手机。小林再来一张红心就是最大的同花，阿哲和大宇都已经是三条。小满弃牌了，正在看热闹。</sub></p>

全下亮牌以后，可以商量发一次还是发两次，大家都同意才发两次。中途接个电话、锁个屏也没关系，座位和筹码会给你留着。

## 挑一张脸

十四种造型，八种颜色，一共 112 张脸。挑一张坐下，全桌都看得到。

<p align="center"><img src="docs/faces.svg" width="100%" alt="112 张扑克脸，十四种造型，每种八个颜色"></p>

牌打起来以后，谁都没有表情。弃牌的人闭上眼睛，赢的人才笑。

真忍不住，就发一个出去。大笑、得意、翻白眼，用的都是你自己这张脸。也可以送别人一条鱼，打牌的人都懂。

<p align="center"><img src="docs/reactions.svg" width="100%" alt="十二个可以发送的表情：大笑、得意、想一想、翻白眼、生气、小丑、大哭、赞、拜托、火、长了翅膀飞走的筹码和一条鱼"></p>

## 四种玩法

| 玩法 | 和谁打 | 用什么筹码 |
| :-- | :-- | :-- |
| **入座** | 六个机器人，盲注 1/2、2/5 或 5/10 | 今天的余额 |
| **好友** | 你的朋友，2 到 10 人 | 今天的余额 |
| **单挑** | Turing，一对一 | 练习筹码，输赢都不算 |
| **练习** | 六个机器人 | 练习筹码，输赢都不算 |

每人每天 1,000 筹码，看谁一天下来最多。排行榜上，今天、本周、本月和历史最高各有一个名字，机器人也会上榜。输光了不要紧，明天又是 1,000。

## 会打牌的人会用到的

- 下注可以拖着筹码走，也可以直接点最小、½、⅔、底池或全下。
- 点一下任何人的头像，就能看到他的入池率、翻前加注率、偷盲率和摊牌率。
- 最近几手牌的过程都有记录，可以翻回去看是谁在哪一步加的注。
- 电脑上可以只用键盘：`F` 弃牌，`C` 跟注，`R` 加注，数字键直接输入金额。
- 桌面有日间和夜间两种，语言有中文和英文。

## 幕后

除了图标和一小段筹码落下的录音，游戏里没有别的图片和音频文件。脸、牌和筹码都是代码画的，其他声音也是代码算出来的。前端没有用框架，也没有用打包工具。同一套规则代码，练习时跑在你的浏览器里，正式牌局跑在 Cloudflare 上。

Turing 是怎么学会打牌的，求解器又是怎么变快的，[这篇 blog](https://meiling0131.github.io/projects/surprise-poker/)（英文）里有完整的故事。代码和训练结果在 [tools/turing](tools/turing/README.md)。

## 在自己的电脑上运行

需要 Node.js 22：

```bash
npm install
npx wrangler d1 migrations apply verve --local
npm run dev
```

然后打开 http://127.0.0.1:8787 。改过 js 或 css 之后运行 `npm run stamp`，提交之前运行 `npm run check`。部署见 [DEPLOY.md](DEPLOY.md)，数据库见 [DATABASE.md](DATABASE.md)。

## 致谢

服务器上的余额和排行榜由 Sicheng Li 完成（[sudo-sc/merlin-poker](https://github.com/sudo-sc/merlin-poker)）。数字和标题用的字体改自 STIX Two Text，遵循 [SIL 开放字体许可](fonts/LICENSE.txt)。
