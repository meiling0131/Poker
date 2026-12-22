//! The preflop betting of one blueprint depth as a small game over starting-hand classes: pots that see a flop are worth
//! what the blueprint makes of them from there (`Values`), all ins their equity. Solving it takes
//! milliseconds, so it can be solved anew with the opponent held to what we have learned of it (`style::Mix`): our play
//! is then the best answer as far as the model is trusted, and sound against the rest.
use crate::blueprint::{Blueprint, Kid};
use crate::cards::{hand_cards, preflop_class};
use crate::equity::{matchups, preflop_equity};
use crate::learner::TRAITS;
use crate::risk::Risk;
use crate::style::{jam_kind, Ask, Mix};
use std::sync::OnceLock;

pub const NC: usize = 169;
type Row = [f32; NC];

/// what the pots of a blueprint's preflop tree are worth when a flop comes, by flop line: the big blind's mean net result
/// in big blinds (its chips so far included) and its square's mean, by [its class * 169 + the small blind's class].
/// Kept in 16 bits with a scale for each table; the browser's file has the means alone, in 8 bits: enough where hands
/// are scored in chips (a cell is off by 0.14 big blinds at most)
pub struct Values { pub stack: f32, lines: Vec<[(f32, Vec<i16>); 2]> }

impl Values {
    const MAGIC: &'static [u8; 4] = b"HUPV";
    const SMALL: &'static [u8; 4] = b"HUPW";

    /// one depth's tables (all lines' means, then all lines' mean squares) in the file's form
    pub fn pack(stack: f32, t: &[f32]) -> Vec<u8> {
        let n = NC * NC;
        let lines = t.len() / (2 * n);
        assert_eq!(t.len(), 2 * n * lines);
        let mut o = stack.to_le_bytes().to_vec();
        o.extend((lines as u32).to_le_bytes());
        for l in 0..lines {
            for part in [l, lines + l] {
                let x = &t[part * n..(part + 1) * n];
                let scale = x.iter().fold(1e-6f32, |m, v| m.max(v.abs())) / 32000.0;
                o.extend(scale.to_le_bytes());
                o.extend(x.iter().flat_map(|v| ((v / scale).round() as i16).to_le_bytes()));
            }
        }
        o
    }

    pub fn file(depths: &[Vec<u8>]) -> Vec<u8> { Self::MAGIC.iter().cloned().chain((depths.len() as u32).to_le_bytes()).chain(depths.iter().flatten().cloned()).collect() }

    /// all depths; None if the data are not whole
    pub fn load(b: &[u8]) -> Option<Vec<Values>> {
        let mut o = 0;
        let mut take = |n: usize| { let s = b.get(o..o + n)?; o += n; Some(s) };
        let small = match take(4)? { m if m == Self::MAGIC => false, m if m == Self::SMALL => true, _ => return None };
        let count = u32::from_le_bytes(take(4)?.try_into().ok()?);
        let mut all = vec![];
        for _ in 0..count {
            let stack = f32::from_le_bytes(take(4)?.try_into().ok()?);
            let lines = u32::from_le_bytes(take(4)?.try_into().ok()?);
            let mut v = Values { stack, lines: vec![] };
            for _ in 0..lines {
                if small {
                    let scale = f32::from_le_bytes(take(4)?.try_into().ok()?);
                    v.lines.push([(scale, take(NC * NC)?.iter().map(|&x| x as i8 as i16).collect()), (0.0, vec![])]);
                    continue;
                }
                let mut one = || Some((f32::from_le_bytes(take(4)?.try_into().ok()?), take(2 * NC * NC)?.chunks_exact(2).map(|x| i16::from_le_bytes([x[0], x[1]])).collect::<Vec<_>>()));
                v.lines.push([one()?, one()?]);
            }
            all.push(v);
        }
        (o == b.len()).then_some(all)
    }

    /// the big blind's mean net result in the line `chips` each paid into a pot of the line's shape
    pub fn worth(&self, bp: &Blueprint, leaf: usize, big: usize, small: usize, paid: f32) -> f32 { let l = &bp.leaves[leaf]; self.at(l.line as usize, big * NC + small).0 * paid / l.c[0] }

    /// mean and mean square (0 without them)
    fn at(&self, line: usize, k: usize) -> (f32, f32) { let [m, s] = &self.lines[line]; (m.0 * m.1[k] as f32, s.1.get(k).map_or(0.0, |&x| s.0 * x as f32)) }
}

/// how many pairs of hands two classes can hold at once
pub fn pairs() -> &'static [f32] {
    static T: OnceLock<Vec<f32>> = OnceLock::new();
    T.get_or_init(|| {
        let all: Vec<(u8, u8, usize)> = (0..1326).map(|h| { let (a, b) = hand_cards(h); (a, b, preflop_class(a, b)) }).collect();
        let mut t = vec![0f32; NC * NC];
        for x in &all { for y in &all { if x.0 != y.0 && x.0 != y.1 && x.1 != y.0 && x.1 != y.1 { t[x.2 * NC + y.2] += 1.0; } } }
        t
    })
}

/// what a flop is worth to us beyond the tables against a player whose habits after the flop we know, in pots: a small
/// network fitted to simulated hands against made-up players
pub struct Edge { sizes: Vec<usize>, mean: Vec<f32>, scale: Vec<f32>, layers: Vec<(Vec<f32>, Vec<f32>)> }

impl Edge {
    /// from the script's text: the layers' sizes, the inputs' means and scales, each layer's weights and offsets
    pub fn parse(t: &str) -> Option<Edge> {
        let mut l = t.lines().map(|l| l.split_whitespace().map(|x| x.parse::<f32>().ok()).collect::<Option<Vec<f32>>>());
        let sizes: Vec<usize> = l.next()??.iter().map(|&x| x as usize).collect();
        let (mean, scale) = (l.next()??, l.next()??);
        let mut layers = vec![];
        for w in sizes.windows(2) {
            let (m, b) = (l.next()??, l.next()??);
            if m.len() != w[0] * w[1] || b.len() != w[1] { return None; }
            layers.push((m, b));
        }
        (mean.len() == sizes[0] && scale.len() == sizes[0] && sizes[0] == 12 + TRAITS && sizes.last() == Some(&1)).then_some(Edge { sizes, mean, scale, layers })
    }

    fn at(&self, x: &[f32]) -> f32 {
        let mut v: Vec<f32> = x.iter().zip(&self.mean).zip(&self.scale).map(|((x, m), s)| (x - m) / s).collect();
        for (i, (m, b)) in self.layers.iter().enumerate() {
            v = m.chunks_exact(self.sizes[i]).zip(b).map(|(r, b)| { let y = b + r.iter().zip(&v).map(|(a, x)| a * x).sum::<f32>(); if i + 1 < self.layers.len() { y.tanh() } else { y } }).collect();
        }
        v[0]
    }

    /// for each class of ours in a pot; `last`: we act last after the flop
    pub fn pots(&self, stack: f32, pot: &Pot, traits: &[f32; TRAITS]) -> Vec<f32> {
        let eq = preflop_equity();
        let yes = |b: bool| b as u8 as f32;
        (0..NC).map(|c| {
            // a class's cards: pairs by rank, then suited and offsuit by higher and lower
            let (mut hi, mut lo) = (c, c);
            if c >= 13 { let k = (c - 13) % 78; hi = 1; while (hi + 1) * hi / 2 <= k { hi += 1; } lo = k - hi * (hi - 1) / 2; }
            let mut x = vec![stack.ln(), (stack / pot.paid).ln(), yes(pot.raises == 0), yes(pot.raises == 1), yes(pot.raises >= 2), yes(pot.last), yes(pot.ours), eq[c] as f32,
                             yes((13..91).contains(&c)), yes(c < 13), hi as f32 / 12.0, lo as f32 / 12.0];
            x.extend(traits);
            self.at(&x)
        }).collect()
    }
}

/// one matrix of results for the big blind weighted by pairs, by rows (small blind's class first) and by columns
struct Pay { rows: Vec<f32>, cols: Vec<f32> }
impl Pay {
    fn new(f: impl Fn(usize, usize) -> f32) -> Pay {
        let n = pairs();
        let (mut rows, mut cols) = (vec![0f32; NC * NC], vec![0f32; NC * NC]);
        for a in 0..NC { for b in 0..NC { let x = n[a * NC + b] * f(a, b); cols[a * NC + b] = x; rows[b * NC + a] = x; } }
        Pay { rows, cols }
    }
    /// player `p`'s value for each of its classes against the other's reach
    fn value(&self, p: usize, other: &Row, out: &mut Row) {
        let (m, sign) = if p == 0 { (&self.rows, 1.0) } else { (&self.cols, -1.0) };
        *out = [0.0; NC];
        for (row, &w) in m.chunks_exact(NC).zip(other) { if w != 0.0 { let w = w * sign; for (o, x) in out.iter_mut().zip(row) { *o += w * x; } } }
    }
}

enum End { Fold(f32), Pay(usize) }
enum To { None, Node(usize), End(End) }
struct Node { player: usize, ask: Ask, raises: u32, to: [To; 4], /** a raise's chips in, by action */ size: [f32; 4], /** the classes that may move in */ jams: [bool; NC] }

impl Node { fn may(&self, c: usize, a: usize) -> bool { !matches!(self.to[a], To::None) && (a < 3 || self.jams[c]) } }

/// a player's chances at every node: [node][class][action]
pub type Plan = Vec<[[f32; 4]; NC]>;

/// the hand as it is played: the stacks (the smaller one, big blinds), and the actions so far by the tree's node, the
/// action there and the player's chips in after it. `most`: if finite, we never move in for more than this many pots, and
/// otherwise only with hands that balanced play moves in with
pub struct Real<'a> { pub stack: f32, pub path: &'a [(usize, usize, f32)], pub most: f32 }

/// a pot that sees a flop: each player's chips in, the raises so far, and whether we act last and raised last
pub struct Pot { pub paid: f32, pub raises: u32, pub last: bool, pub ours: bool }

pub struct Game { nodes: Vec<Node>, pays: Vec<Pay>, even: Pay, base: Plan, stack: f32 }

/// this share of a stack in the pot counts as all of it
const ALL: f32 = 0.9;
/// a raise of ours to this share of the stack is played as all in (`game::Spot::legal`)
const MOVE_IN: f32 = 0.85;
/// a hand that balanced play moves in with: this share of the time, when it gets there this often
const OFTEN: f32 = 0.3;
const GETS: f32 = 0.05;
/// what balanced play does with a tree's stacks says nothing for a large all in this much larger in pots
const DEEPER: f32 = 1.3;

impl Game {
    /// the blueprint's tree with the real stacks and bets; bets yet to come keep the tree's size against the pot. `risk`
    /// (in big blinds) scores the ends of the hand, `more` says what a flop is worth to us with each class beyond the
    /// tables, in pots (we play better after it than they do); nothing if it is empty
    pub fn new(bp: &Blueprint, v: &Values, real: &Real, risk: &Risk, more: impl Fn(&Pot) -> Vec<f32>) -> Game {
        // the same for a pot of known mean and mean square: the scoring's curve to the second order
        let bend = if risk.on() { (risk.k / risk.total / 2.0) as f32 * if risk.me == 0 { -1.0 } else { 1.0 } } else { 0.0 };
        Game::scored(bp, v, real, risk.me, |x| risk.val(0, if risk.me == 0 { x as f64 } else { -x as f64 }), |m, s| m + bend * s, more)
    }

    /// the same with the squares of the results (big blinds): `worth` is their mean, for the small blind below zero
    pub fn squares(bp: &Blueprint, v: &Values, real: &Real) -> Game { Game::scored(bp, v, real, 0, |x| x * x, |_, s| s, |_| vec![]) }

    /// `end` scores what the big blind wins at the end of a hand, `pot` a flop's mean and mean square for it
    fn scored(bp: &Blueprint, v: &Values, real: &Real, me: usize, end: impl Fn(f32) -> f32, flop: impl Fn(f32, f32) -> f32, more: impl Fn(&Pot) -> Vec<f32>) -> Game {
        let mut g = Game { nodes: vec![], pays: vec![], even: Pay::new(|_, _| 1.0), base: vec![], stack: real.stack };
        let eq = matchups();
        let mut c = vec![[1.0f32, 0.5]; bp.pre.len()];
        let mut raises = vec![0u32; bp.pre.len()];
        let mut raiser = vec![0usize; bp.pre.len()];
        let mut nodes: Vec<Option<Node>> = bp.pre.iter().map(|_| None).collect();
        let mut todo = vec![0usize];
        // our hands that get to each node by balanced play (with a short stack anything may move in)
        let short = (real.stack as f64) < crate::style::SHORT;
        let mut gets = vec![[1f32; NC]; if real.most.is_finite() && !short { bp.pre.len() } else { 0 }];
        while let Some(n) = todo.pop() {
            let nd = &bp.pre[n];
            let (p, o, now) = (nd.player, 1 - nd.player, c[n]);
            let closed = now[o] >= ALL * real.stack;
            let ours = p == me && !gets.is_empty() && !real.path.iter().any(|x| x.0 == n && x.1 == 3);
            let jams: [bool; NC] = std::array::from_fn(|h| !ours || gets[n][h] >= GETS && bp.pre_probs(n, h)[3] >= OFTEN);
            let out = ours && {
                let pots = |c: f32, stack: f32| (stack - c) / (2.0 * c);
                let (real, tree, most) = (pots(now[o], real.stack), pots(nd.c[o], bp.stack), real.most);
                real > most || real > 2.0 && real > DEEPER * tree || !jams.contains(&true)
            };
            let mut size = [0f32; 4];
            let to = std::array::from_fn(|a| {
                if a >= 2 && closed || a == 3 && out { return To::None; }
                let (tree, k) = match nd.kids[a] { Kid::None => return To::None, Kid::Node(k) => (bp.pre[k].c, Some(k)), Kid::Leaf(l) => (bp.leaves[l].c, None) };
                let mut after = now;
                match a {
                    0 => {}
                    1 => after = [now[0].max(now[1]).min(real.stack); 2],
                    _ => after[p] = match real.path.iter().find(|x| x.0 == n && x.1 == a) {
                        Some(x) => x.2.min(real.stack),
                        None if a == 3 => real.stack,
                        None => {
                            let pot = |c: [f32; 2]| 2.0 * c[0].max(c[1]);
                            let to = now[o] + (tree[p] - nd.c[o]) / pot(nd.c) * pot(now);
                            if to >= MOVE_IN * real.stack { real.stack } else { to }
                        }
                    },
                }
                size[a] = after[p];
                if let (Some(k), false) = (k, gets.is_empty()) {
                    gets[k] = if p == me { std::array::from_fn(|h| gets[n][h] * bp.pre_probs(n, h)[a]) } else { gets[n] };
                }
                if let Some(k) = k { c[k] = after; raises[k] = raises[n] + (a >= 2) as u32; raiser[k] = if a >= 2 { p } else { raiser[n] }; todo.push(k); return To::Node(k); }
                let Kid::Leaf(l) = nd.kids[a] else { unreachable!() };
                let l = &bp.leaves[l];
                if l.kind == 0 { return To::End(End::Fold(if p == 0 { end(-now[0]) } else { end(now[1]) })); }
                let paid = after[0];
                if l.kind == 1 || paid >= ALL * real.stack {
                    let (w, x) = (end(paid), end(-paid));
                    g.pays.push(Pay::new(|a, b| { let e = eq[a * NC + b]; e * w + (1.0 - e) * x }));
                } else {
                    let f = paid / l.c[0];
                    let pot = Pot { paid, raises: raises[n], last: me == 1, ours: raises[n] > 0 && raiser[n] == me };
                    let mut x = more(&pot);
                    x.resize(NC, 0.0);
                    for x in x.iter_mut() { *x *= 2.0 * paid * if me == 0 { 1.0 } else { -1.0 }; }
                    g.pays.push(Pay::new(|a, b| { let (m, s) = v.at(l.line as usize, a * NC + b); flop(m * f, s * f * f) + x[if me == 0 { a } else { b }] }));
                }
                To::End(End::Pay(g.pays.len() - 1))
            });
            let owed = (now[o] - now[p]).max(0.0);
            nodes[n] = Some(Node { player: p, ask: Ask { street: 0, odds: owed / (now[0] + now[1] + owed), open: raises[n] == 0 && p == 1, last: p == 1, again: raises[n] > 1, short }, raises: raises[n], to, size, jams });
        }
        g.nodes = nodes.into_iter().map(|n| n.unwrap_or(Node { player: 0, ask: Ask { street: 0, odds: 0.0, open: false, last: false, again: false, short: false }, raises: 0, to: [To::None, To::None, To::None, To::None], size: [0.0; 4], jams: [true; NC] })).collect();
        g.base = (0..bp.pre.len()).map(|n| std::array::from_fn(|c| {
            let mut p = bp.pre_probs(n, c);
            for (a, t) in g.nodes[n].to.iter().enumerate() { if matches!(t, To::None) { if a > 0 { p[1] += p[a]; } p[a] = 0.0; } }
            p
        })).collect();
        g
    }

    pub fn blueprint(&self) -> &Plan { &self.base }

    /// what a learned player does at every node; its raises are all in as often as it was seen to (`Mix::jams`, a few
    /// raises as the blueprint shares them counted in), half of these with the best of the hands it raises, half with any
    pub fn model(&self, m: &Mix) -> Plan {
        const BLUEPRINT: f32 = 2.0;
        let eq = preflop_equity();
        let mut order: Vec<usize> = (0..NC).collect();
        order.sort_by(|&a, &b| eq[b].total_cmp(&eq[a]));
        self.nodes.iter().zip(&self.base).map(|(n, b)| {
            let sum = |a: usize| b.iter().enumerate().map(|(c, p)| p[a] * weight(c)).sum::<f32>();
            let has = |a: usize| !matches!(n.to[a], To::None);
            let (r, j) = (if has(2) { sum(2).max(1e-3) } else { 0.0 }, if has(3) { sum(3) } else { 0.0 });
            let seen = m.jams[jam_kind(n.raises, self.stack as f64)];
            let jam = if !has(3) { 0.0 } else if !has(2) { 1.0 } else { (BLUEPRINT * j / (r + j) + seen[1]) / (BLUEPRINT + seen[0] + seen[1]) };
            let mut play: Vec<[f32; 3]> = (0..NC).map(|c| m.act(&n.ask, eq[c] as f32, eq[c] as f32)).collect();
            if m.slip > 0.0 {
                let all: f32 = (0..NC).map(weight).sum();
                let mean: [f32; 3] = std::array::from_fn(|a| (0..NC).map(|c| weight(c) * play[c][a]).sum::<f32>() / all);
                for (x, mean) in play.iter_mut().flat_map(|p| p.iter_mut().zip(&mean)) { *x += m.slip * (mean - *x); }
            }
            // the share of each class's raises that are among the best `jam` of all its raises
            let mut left = jam * (0..NC).map(|c| weight(c) * play[c][2]).sum::<f32>();
            let mut best = [0f32; NC];
            for &c in &order {
                let x = weight(c) * play[c][2];
                if x > 0.0 { best[c] = (left / x).clamp(0.0, 1.0); left = (left - x).max(0.0); }
            }
            std::array::from_fn(|c| {
                let (k, jam) = (play[c], 0.5 * (jam + best[c]));
                let mut p = [k[0], k[1], k[2] * (1.0 - jam), k[2] * jam];
                if !has(2) && !has(3) { p[1] += p[2] + p[3]; p[2] = 0.0; p[3] = 0.0; }
                if !has(0) { p[1] += p[0]; p[0] = 0.0; }
                p
            })
        }).collect()
    }

    /// player p's value at a node for each class, against the other's reach, when both play these plans
    fn value(&self, n: usize, p: usize, own: &Plan, theirs: &Plan, r: &Row, best: bool) -> Row {
        let nd = &self.nodes[n];
        let mut out = [0f32; NC];
        let mut first = true;
        for (a, to) in nd.to.iter().enumerate() {
            if matches!(to, To::None) { continue; }
            let mut next = *r;
            if nd.player != p { for (x, q) in next.iter_mut().zip(&theirs[n]) { *x *= q[a]; } }
            let v = self.after(to, p, own, theirs, &next, best);
            if nd.player != p { for (o, x) in out.iter_mut().zip(&v) { *o += x; } }
            else if best { for ((o, x), &jams) in out.iter_mut().zip(&v).zip(&nd.jams) { if first { *o = *x } else if a < 3 || jams { *o = o.max(*x) } } first = false; }
            else { for ((o, x), q) in out.iter_mut().zip(&v).zip(&own[n]) { *o += x * q[a]; } }
        }
        out
    }

    fn end(&self, e: &End, p: usize, r: &Row) -> Row {
        let mut v = [0f32; NC];
        match e {
            End::Fold(x) => { self.even.value(0, r, &mut v); let x = if p == 0 { *x } else { -*x }; for v in v.iter_mut() { *v *= x; } }
            End::Pay(i) => self.pays[*i].value(p, r, &mut v),
        }
        v
    }

    fn after(&self, to: &To, p: usize, own: &Plan, theirs: &Plan, r: &Row, best: bool) -> Row {
        match to {
            To::None => [0.0; NC],
            To::Node(k) => self.value(*k, p, own, theirs, r, best),
            To::End(e) => self.end(e, p, r),
        }
    }

    /// player p's mean result per hand (big blinds) with `own` against `theirs`; `best`: with its best answer instead
    pub fn worth(&self, p: usize, own: &Plan, theirs: &Plan, best: bool) -> f64 {
        let v = self.value(0, p, own, theirs, &[1.0; NC], best);
        v.iter().map(|&x| x as f64).sum::<f64>() / (1326.0 * 1225.0)
    }

    /// CFR+ with both players free, or player `held.0` held to a plan except for a share of its play at each node
    pub fn solve(&self, held: Option<(usize, &Plan, &[f32])>, rounds: usize) -> Plan {
        let n = self.nodes.len();
        let mut regret: Plan = vec![[[0.0; 4]; NC]; n];
        let mut now: Plan = self.nodes.iter().map(|nd| std::array::from_fn(|c| {
            let k = (0..4).filter(|&a| nd.may(c, a)).count() as f32;
            std::array::from_fn(|a| if nd.may(c, a) { 1.0 / k } else { 0.0 })
        })).collect();
        let mut sum: Plan = vec![[[0.0; 4]; NC]; n];
        // what a held player does in all: its own play for the free share
        let blend = |now: &Plan| -> Plan {
            let Some((p, m, free)) = held else { return now.clone() };
            self.held(p, now, m, free)
        };
        for t in 0..rounds {
            for p in 0..2 {
                let plan = blend(&now);
                self.learn(0, p, &plan, &[1.0; NC], &[1.0; NC], &mut regret, &now, &mut sum, (t + 1) as f32);
                for (i, nd) in self.nodes.iter().enumerate() {
                    if nd.player != p { continue; }
                    for c in 0..NC {
                        let s: f32 = regret[i][c].iter().sum();
                        if s > 0.0 { now[i][c] = std::array::from_fn(|a| regret[i][c][a] / s); }
                    }
                }
            }
        }
        for (i, x) in sum.iter_mut().enumerate() {
            for (c, p) in x.iter_mut().enumerate() { let s: f32 = p.iter().sum(); if s > 0.0 { for q in p.iter_mut() { *q /= s; } } else { *p = now[i][c]; } }
        }
        sum
    }

    #[allow(clippy::too_many_arguments)]
    fn learn(&self, n: usize, p: usize, plan: &Plan, mine: &Row, theirs: &Row, regret: &mut Plan, now: &Plan, sum: &mut Plan, w: f32) -> Row {
        let nd = &self.nodes[n];
        let mut out = [0f32; NC];
        let mut each = [[0f32; NC]; 4];
        for (a, to) in nd.to.iter().enumerate() {
            if matches!(to, To::None) { continue; }
            let (mut m, mut r) = (*mine, *theirs);
            let who = if nd.player == p { &mut m } else { &mut r };
            for (x, q) in who.iter_mut().zip(&plan[n]) { *x *= q[a]; }
            let v = match to { To::Node(k) => self.learn(*k, p, plan, &m, &r, regret, now, sum, w), To::End(e) => self.end(e, p, &r), To::None => unreachable!() };
            if nd.player == p { for ((o, x), q) in out.iter_mut().zip(&v).zip(&plan[n]) { *o += x * q[a]; } }
            else { for (o, x) in out.iter_mut().zip(&v) { *o += x; } }
            each[a] = v;
        }
        if nd.player == p {
            for c in 0..NC {
                // regret of the free share's own choice
                let v: f32 = (0..4).map(|a| now[n][c][a] * each[a][c]).sum();
                for a in 0..4 {
                    if !nd.may(c, a) { continue; }
                    regret[n][c][a] = (regret[n][c][a] + each[a][c] - v).max(0.0);
                    sum[n][c][a] += w * mine[c] * now[n][c][a];
                }
            }
        }
        out
    }

    /// what a player does in all when held to `m` but for the free share of its play, which is `plan`'s
    pub fn held(&self, p: usize, plan: &Plan, m: &Plan, free: &[f32]) -> Plan {
        plan.iter().enumerate().map(|(i, x)| if self.nodes[i].player != p { *x } else {
            std::array::from_fn(|c| std::array::from_fn(|a| free[i] * x[c][a] + (1.0 - free[i]) * m[i][c][a]))
        }).collect()
    }

    /// the share of each node's play that is free, by its kind of decision
    pub fn free(&self, m: &Mix) -> Vec<f32> { self.nodes.iter().map(|n| m.free_for(&n.ask)).collect() }
    /// the chips in (big blinds) that a node's raise is to
    pub fn raise_to(&self, n: usize, a: usize) -> Option<f32> { (a >= 2 && !matches!(self.nodes[n].to[a], To::None)).then_some(self.nodes[n].size[a]) }
    pub fn len(&self) -> usize { self.nodes.len() }
    pub fn is_empty(&self) -> bool { self.nodes.is_empty() }
    pub fn player(&self, n: usize) -> usize { self.nodes[n].player }
}

/// how many hands a class has
pub fn weight(c: usize) -> f32 { if c < 13 { 6.0 } else if c < 91 { 4.0 } else { 12.0 } }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::Style;

    /// a blueprint file and pots worth their equity: enough to check the game itself
    fn game(stack: f32, path: &[(usize, usize, f32)], risk: &Risk) -> Option<Game> {
        let (bp, v) = pots()?;
        Some(Game::new(&bp, &v, &Real { stack, path, most: f32::INFINITY }, risk, |_| vec![]))
    }

    fn pots() -> Option<(Blueprint, Values)> {
        let d = concat!(env!("CARGO_MANIFEST_DIR"), "/../bot/data5/bp25.bin");
        let bp = Blueprint::load(&std::fs::read(d).ok()?).unwrap();
        let eq = matchups();
        let t: Vec<f32> = bp.lines.iter().flat_map(|l| { let c = l.pot / 2.0; eq.iter().map(move |e| c * (2.0 * e - 1.0)) }).chain(bp.lines.iter().flat_map(|l| { let c = l.pot / 2.0; eq.iter().map(move |_| c * c) })).collect();
        let v = Values::load(&Values::file(&[Values::pack(bp.stack, &t)])).unwrap().remove(0);
        Some((bp, v))
    }

    #[test]
    fn the_small_tables_hold_the_means() {
        let x: Vec<f32> = (0..2 * NC * NC).map(|i| if i < NC * NC { (i % 255) as f32 / 10.0 - 12.7 } else { 200.0 }).collect();
        let full = Values::load(&Values::file(&[Values::pack(20.0, &x)])).unwrap().remove(0);
        let mut b = b"HUPW".to_vec();
        for w in [1u32.to_le_bytes(), 20f32.to_le_bytes(), 1u32.to_le_bytes(), 0.1f32.to_le_bytes()] { b.extend(w); }
        b.extend(x[..NC * NC].iter().map(|v| (v / 0.1).round() as i8 as u8));
        let small = Values::load(&b).unwrap().remove(0);
        assert_eq!(small.stack, 20.0);
        for k in 0..NC * NC {
            assert!((small.at(0, k).0 - full.at(0, k).0).abs() < 1e-2);
            assert_eq!(small.at(0, k).1, 0.0);
        }
        assert!(Values::load(&b[..b.len() - 1]).is_none());
    }

    /// 15 numbers as `Style::from` takes them; first in it raises from `open`, facing a raise stays in from `stay`
    fn player(open: f32, stay: f32) -> Style { Style::from(&[open, open, 0.6, 0.75, stay, 0.0, 0.01, 1.0, 0.7, 0.8, 0.1, 0.9, 0.9, 0.3, 0.8]) }

    #[test]
    fn the_solve_is_sound_and_the_best_answer_to_a_known_player() {
        let Some(g) = game(25.0, &[], &Risk::default()) else { return };
        let s = g.solve(None, 400);
        for p in 0..2 {
            let gives = g.worth(1 - p, &s, &s, true) - g.worth(1 - p, &s, &s, false);
            assert!(gives < 0.003, "player {p} gives up {gives}");
        }
        // it raises 60% of its hands and gives up 85% of them to a reraise: known, it is reraised with nearly anything
        let m = Mix::one(player(0.47, 0.66), 0.0);
        let model = g.model(&m);
        let ours = g.solve(Some((1, &model, &g.free(&m))), 400);
        let (got, best) = (g.worth(0, &ours, &model, false), g.worth(0, &ours, &model, true));
        assert!(best - got < 0.01, "{got} of {best}");
        assert!(got > g.worth(0, &s, &model, false) + 0.1);
    }

    /// real bets replace the tree's: a raise to 2 leaves a call the better price than one to 4 (of a player who never
    /// gives up, so that only the price counts)
    #[test]
    fn real_bets_change_the_price() {
        let share = |to: f32| {
            let g = game(25.0, &[(0, 2, to)], &Risk::default())?;
            let m = Mix::one(player(0.40, 0.10), 0.0);
            let s = g.solve(Some((1, &g.model(&m), &g.free(&m))), 300);
            let To::Node(n) = g.nodes[0].to[2] else { panic!() };
            assert_eq!(g.nodes[0].size[2], to);
            Some((0..NC).map(|c| weight(c) * s[n][c][0]).sum::<f32>() / 1326.0)
        };
        let (Some(small), Some(large)) = (share(2.0), share(4.0)) else { return };
        assert!(small + 0.05 < large, "folds {small} to a raise to 2, {large} to one to 4");
    }

    /// with the match at stake a favourite calls an all in with fewer hands
    #[test]
    fn a_favourite_passes_up_close_all_ins() {
        let calls = |k: f64| {
            let g = game(25.0, &[(0, 3, 25.0)], &Risk { me: 0, s0: 50.0, total: 100.0, k })?;
            let mut m = Mix::one(player(0.45, 0.6), 0.0);
            m.jams[jam_kind(0, 25.0)] = [0.0, 6.0];
            let s = g.solve(Some((1, &g.model(&m), &g.free(&m))), 300);
            let To::Node(n) = g.nodes[0].to[3] else { panic!() };
            Some((0..NC).map(|c| weight(c) * s[n][c][1]).sum::<f32>() / 1326.0)
        };
        let (Some(chips), Some(matches)) = (calls(0.0), calls(1.5)) else { return };
        assert!(matches + 0.03 < chips, "calls {chips} for chips, {matches} for the match");
    }

    /// with a limit we move in only with hands that balanced play moves in with, and never for more pots than that; the
    /// other player may do as it likes, and so may we once it is what we did, or with a short stack
    #[test]
    fn our_all_ins_are_balanced_plays() {
        let Some((bp, v)) = pots() else { return };
        // balanced play with 25 big blinds moves in never first in (12 pots), over a limp with 13% of hands (12 pots), and
        // facing a raise to 2.5 (4.5 pots) with 13%
        let has = |stack: f32, me: usize, most: f32, path: &[(usize, usize, f32)]| {
            let g = Game::new(&bp, &v, &Real { stack, path, most }, &Risk { me, ..Default::default() }, |_| vec![]);
            let (To::Node(limp), To::Node(open)) = (&g.nodes[0].to[1], &g.nodes[0].to[2]) else { panic!() };
            [0, *limp, *open].map(|n| !matches!(g.nodes[n].to[3], To::None))
        };
        assert_eq!(has(25.0, 1, f32::INFINITY, &[]), [true, true, true]);
        assert_eq!(has(25.0, 1, 8.0, &[]), [false, true, true], "ours is the first");
        assert_eq!(has(25.0, 0, 8.0, &[]), [true, false, true], "ours are the others");
        assert_eq!(has(25.0, 0, 13.0, &[]), [true, true, true]);
        assert_eq!(has(45.0, 0, 13.0, &[]), [true, false, false], "far more pots than with 25");
        assert_eq!(has(25.0, 1, 8.0, &[(0, 3, 25.0)]), [true, true, true], "it is what we did");
        assert_eq!(has(9.0, 1, 8.0, &[]), [true, true, true], "a short stack");
        // against a player who raises most hands, calls small re-raises with them and folds nearly all to an all in
        let share = |most: f32| {
            let g = Game::new(&bp, &v, &Real { stack: 25.0, path: &[], most }, &Risk { me: 0, ..Default::default() }, |_| vec![]);
            let To::Node(n) = g.nodes[0].to[2] else { panic!() };
            let m = Mix::one(Style::from(&[0.4, 0.4, 0.6, 0.9, 0.3, 1.0, 0.01, 1.0, 0.7, 0.8, 0.1, 0.9, 0.9, 0.3, 0.8]), 0.0);
            let s = g.solve(Some((1, &g.model(&m), &g.free(&m))), 200);
            let sum = |f: &dyn Fn(usize) -> f32| (0..NC).map(|c| weight(c) * f(c)).sum::<f32>() / 1326.0;
            let odd = (0..NC).filter(|&c| s[n][c][3] > 0.0 && bp.pre_probs(n, c)[3] < OFTEN).count();
            (sum(&|c| s[n][c][3]), sum(&|c| bp.pre_probs(n, c)[3]), odd)
        };
        let ((free, _, _), (held, balanced, odd)) = (share(f32::INFINITY), share(8.0));
        assert!(free > 0.3, "moves in with {free}");
        assert!(held < 1.3 * balanced && odd == 0, "moves in with {held}, balanced play with {balanced}; {odd} kinds of hands it does not");
    }

    /// raises all in as often as it was seen to
    #[test]
    fn all_ins_are_counted() {
        let Some(g) = game(25.0, &[], &Risk::default()) else { return };
        let mut m = Mix::one(player(0.45, 0.6), 0.0);
        let jams = |m: &Mix| { let p = g.model(m); (0..NC).map(|c| weight(c) * p[0][c][3]).sum::<f32>() / (0..NC).map(|c| weight(c) * (p[0][c][2] + p[0][c][3])).sum::<f32>() };
        assert!(jams(&m) < 0.05);
        m.jams[jam_kind(0, 25.0)] = [0.0, 6.0];
        assert!(jams(&m) > 0.7);
        m.jams[jam_kind(0, 25.0)] = [12.0, 0.0];
        assert!(jams(&m) < 0.02);
        // now and then: more often with the best hands
        m.jams[jam_kind(0, 25.0)] = [9.0, 3.0];
        let p = g.model(&m);
        assert!((0.15..0.3).contains(&jams(&m)));
        let (aces, j8) = (p[0][12][3], p[0][preflop_class(9, 19)][3]);
        assert!(aces > 0.5 && j8 > 0.05 && j8 < 0.2, "{aces} {j8}");
    }

    /// the mean square of what a plan wins: at least the square of its mean, the same seen from both seats, and for two
    /// players who only ever move in the whole stack's
    #[test]
    fn squares_measure_the_scatter() {
        let Some((bp, v)) = pots() else { return };
        let real = Real { stack: 25.0, path: &[], most: f32::INFINITY };
        let (g, q) = (Game::new(&bp, &v, &real, &Risk::default(), |_| vec![]), Game::squares(&bp, &v, &real));
        let mix = Mix::one(player(0.45, 0.6), 0.0);
        let m = g.model(&mix);
        let s = g.solve(Some((1, &m, &g.free(&mix))), 100);
        let (mean, sq) = (g.worth(0, &s, &m, false), q.worth(0, &s, &m, false));
        assert!(sq > mean * mean && sq < 625.0, "{mean} {sq}");
        assert!((sq + q.worth(1, &m, &s, false)).abs() < 1e-3 * sq);
        let shove: Plan = g.nodes.iter().map(|n| [std::array::from_fn(|a| if a == if matches!(n.to[3], To::None) { 1 } else { 3 } { 1.0 } else { 0.0 }); NC]).collect();
        assert!((q.worth(0, &shove, &shove, false) - 625.0).abs() < 0.1);
    }

    /// the engine's network says what the fit's did: EDGE=file (its check file next to it)
    #[test]
    #[ignore]
    fn an_edge_as_fitted() {
        let f = std::env::var("EDGE").unwrap();
        let e = Edge::parse(&std::fs::read_to_string(&f).unwrap()).unwrap();
        let mut worst = 0f32;
        for l in std::fs::read_to_string(f + ".check").unwrap().lines() {
            let x: Vec<f32> = l.split(' ').map(|x| x.parse().unwrap()).collect();
            let got = e.pots(x[0], &Pot { paid: x[1], raises: x[2] as u32, last: x[3] == 1.0, ours: x[4] == 1.0 }, &x[6..6 + TRAITS].try_into().unwrap());
            worst = worst.max((got[x[5] as usize] - x[6 + TRAITS]).abs());
        }
        println!("largest difference {worst} pots");          // the two sides' equities against a random hand are sampled apart
        assert!(worst < 0.06);
    }

    /// the network's inputs name a class's cards as the engine numbers them
    #[test]
    fn an_edge_reads_the_cards_of_a_class() {
        // one layer that gives the higher card's rank, then one that gives the lower's
        for (pick, rank) in [(10, 0), (11, 1)] {
            let n = 12 + TRAITS;
            let row = |f: &dyn Fn(usize) -> f32| (0..n).map(|i| f(i).to_string()).collect::<Vec<_>>().join(" ");
            let e = Edge::parse(&format!("{n} 1\n{}\n{}\n{}\n0\n", row(&|_| 0.0), row(&|_| 1.0), row(&|i| if i == pick { 12.0 } else { 0.0 }))).unwrap();
            let got = e.pots(50.0, &Pot { paid: 2.5, raises: 1, last: true, ours: true }, &[0.0; TRAITS]);
            for h in 0..1326 {
                let (a, b) = hand_cards(h);
                let mut r = [crate::cards::rank(a), crate::cards::rank(b)];
                r.sort_by(|x, y| y.cmp(x));
                assert!((got[preflop_class(a, b)] - r[rank] as f32).abs() < 1e-4);
            }
        }
    }
}
