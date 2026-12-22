//! Turn re-solving for a slow machine. The game is `turn`'s: the rest of the turn with every hand separate and real
//! sizes, then every river card. Inside the solve the rivers are played on strength buckets, shared by the river
//! cards of one class (the river is solved again, exactly, when it comes): one walked card teaches every card like
//! it, and what a card costs is a showdown for each of the other player's river actions, eight river trees at a time
//! (`lanes`).
//!
//! A hand's bucket on a river card is the share of the other player's range it beats there, so buckets are runs of
//! hands in value order. A river card's class is set by what it does to the hands' strengths (`lanes::classes`).
use crate::clock::Instant;
use crate::lanes::*;
use crate::ranked::Ranker;
use crate::turn::{TurnGame, K, N};
use std::time::Duration;

/// how to solve
#[derive(Clone, Debug)]
pub struct Opts {
    pub buckets: usize,   // river strength buckets (at most 256)
    pub classes: usize,   // river card classes (48: every card its own)
    pub cards: usize,     // river cards walked per iteration
    pub gamma: f32,       // strategy sums are discounted by (t / (t + 1))^gamma
}
impl Opts {
    /// from "b=32,c=16,k=8,g=4" (any of them; the rest as by default)
    pub fn parse(t: &str) -> Opts {
        let mut o = Opts::default();
        for (k, v) in t.split(',').filter_map(|kv| kv.split_once('=')) {
            match k {
                "b" => o.buckets = v.parse().unwrap(),
                "c" => o.classes = v.parse().unwrap(),
                "k" => o.cards = v.parse().unwrap(),
                "g" => o.gamma = v.parse().unwrap(),
                _ => panic!("no such option: {k}"),
            }
        }
        o
    }
}
impl Default for Opts { fn default() -> Self { Opts { buckets: 32, classes: 16, cards: 8, gamma: 4.0 } } }

/// river trees walked side by side
struct Side { g: Group, at: Vec<usize>, tree: Vec<usize>, reach: [Vec<V>; 2], out: Vec<V> }

pub struct Solver {
    pub it: usize,
    pub o: Opts,
    nc: usize,                   // classes in use
    pub class: Vec<u8>,          // river card -> class
    cards: Vec<Card>,
    bucket: Vec<[Vec<u8>; 2]>,   // river card -> [player][turn position]
    sides: Vec<Side>,
    // the turn's all ins, eight at a time: (nodes, win and lose by updated player)
    allin: Vec<(Vec<usize>, [(V, V); 2])>,
    ain: Vec<V>,
    aout: Vec<V>,
    visits: Vec<[u32; 2]>,       // [class][player]
    seen: Vec<bool>,             // classes walked this iteration
    #[cfg(target_arch = "x86_64")]
    avx2: bool,
    order: Vec<usize>,
    top: Top,
    // scratch by river position
    rr: Vec<V>,
    rm: Vec<V>,
    rb: Vec<V>,
    x: Vec<V>,
    ro: Vec<V>,
}

/// means by class and bucket from (sum, count); an empty bucket takes the nearest filled ones' average
pub fn fill_means(m: &[(f32, f32)], nb: usize) -> Vec<f32> {
    m.chunks_exact(nb).flat_map(|r| {
        let at = |b: usize| (r[b].1 > 0.0).then(|| r[b].0 / r[b].1);
        (0..nb).map(|b| at(b).unwrap_or_else(|| {
            match ((0..b).rev().find_map(at), (b + 1..nb).find_map(at)) { (Some(x), Some(y)) => 0.5 * (x + y), (Some(x), None) | (None, Some(x)) => x, _ => (b as f32 + 0.5) / nb as f32 }
        })).collect::<Vec<f32>>()
    }).collect()
}

/// 0..n shuffled
pub fn shuffled(n: usize, seed: u64) -> Vec<usize> {
    let mut v: Vec<usize> = (0..n).collect();
    let mut x = seed | 1;
    for i in (1..n).rev() {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        v.swap(i, (x % (i as u64 + 1)) as usize);
    }
    v
}

/// trees sorted into groups of at most W that fit into one shape, largest first
pub fn side_by_side(trees: &[&[N]]) -> Vec<Vec<usize>> {
    let mut by: Vec<usize> = (0..trees.len()).collect();
    by.sort_by_key(|&j| std::cmp::Reverse(trees[j].len()));
    let mut sets: Vec<Vec<usize>> = vec![];
    for j in by {
        match sets.iter_mut().find(|s| s.len() < W && fit(trees[j], trees[s[0]]).is_some()) { Some(s) => s.push(j), None => sets.push(vec![j]) }
    }
    sets
}

/// the all ins of a tree, eight at a time, with what each player wins and loses there
pub fn all_ins_of(nodes: &[N], risk: &crate::risk::Risk) -> Vec<(Vec<usize>, [(V, V); 2])> {
    let all: Vec<usize> = (0..nodes.len()).filter(|&i| nodes[i].kind == K::AllIn).collect();
    all.chunks(W).map(|c| {
        let mut pay = [(Z, Z); 2];
        for (l, &i) in c.iter().enumerate() {
            let m = nodes[i].c[0].min(nodes[i].c[1]);
            for (x, p) in pay.iter_mut().enumerate() { let (win, lose) = risk.show(x, m); p.0 .0[l] = win; p.1 .0[l] = lose; }
        }
        (c.to_vec(), pay)
    }).collect()
}

impl Solver {
    pub fn new(g: &TurnGame, ranges: [&[f32]; 2], o: Opts, seed: u64) -> Solver {
        let nt = g.ts.n;
        let total = g.rem.len();
        let nb = o.buckets.clamp(1, 256);
        // the hands on every river card; buckets: the share of the other player's range beaten, from the root's ranges
        let mut rk = Ranker::default();
        let mut eq = [vec![], vec![]];
        let mut feat = vec![vec![f32::NAN; nt]; total];
        let (mut cards, mut bucket) = (vec![], vec![]);
        for (ri, &r) in g.rem.iter().enumerate() {
            let (order, groups) = rk.rank(&[g.board[0], g.board[1], g.board[2], g.board[3], r], &g.ts.cards);
            for x in 0..2 { beaten(&order, &groups, ranges[1 - x], &mut eq[x]); }
            let mut bk = [vec![0u8; nt], vec![0u8; nt]];
            for (p, &h) in order.iter().enumerate() {
                feat[ri][h as usize] = 0.5 * (eq[0][p] + eq[1][p]);
                for x in 0..2 { bk[x][h as usize] = ((eq[x][p] * nb as f32) as usize).min(nb - 1) as u8; }
            }
            cards.push(Card::new(&order, &groups, &g.ts.cards, ranges, [&eq[0], &eq[1]], nb));
            bucket.push(bk);
        }
        let (t0, t1) = (ranges[0].iter().sum::<f32>().max(1e-12), ranges[1].iter().sum::<f32>().max(1e-12));
        let w: Vec<f32> = (0..nt).map(|h| ranges[0][h] / t0 + ranges[1][h] / t1).collect();
        let class = classes(&feat, &w, o.classes, 256);
        let nc = class.iter().map(|&c| c as usize + 1).max().unwrap_or(1);
        let mut at = vec![0usize; g.rivers.len()];
        for (i, nd) in g.nodes.iter().enumerate() { if let K::Next(j) = nd.kind { at[j] = i; } }
        let trees: Vec<&[N]> = g.rivers.iter().map(|t| &t[..]).collect();
        let sides = side_by_side(&trees).into_iter().map(|s| Side {
            g: Group::new(&s.iter().map(|&j| Some(trees[j])).collect::<Vec<_>>(), &g.risk, nc, nb),
            at: s.iter().map(|&j| at[j]).collect(),
            tree: s,
            reach: [vec![Z; nt], vec![Z; nt]],
            out: vec![Z; nt],
        }).collect();
        Solver {
            it: 0, nc, class, cards, bucket, sides, allin: all_ins_of(&g.nodes, &g.risk),
            ain: vec![Z; nt], aout: vec![Z; nt],
            visits: vec![[0; 2]; nc], seen: vec![false; nc],
            #[cfg(target_arch = "x86_64")]
            avx2: std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("fma"),
            order: shuffled(total, seed),
            top: Top::new(&g.nodes, nt),
            rr: vec![Z; nt], rm: vec![Z; nt], rb: vec![Z; 2 * (nt + 1)], x: vec![Z; 2 * nt], ro: vec![Z; nt],
            o: Opts { buckets: nb, ..o },
        }
    }

    /// hold a player to a model
    pub fn hold(&mut self, g: &TurnGame, player: usize, m: &crate::style::Mix) {
        let st = crate::style::Strength::new(&g.board);
        self.top.hold(Held::new(&g.nodes, g.ts.n, 2, player, m, &|nd, h, out| {
            let num = g.ts.hidx[h] as usize;
            m.node(2, nd, st.now[num], st.later[num], out)
        }));
        // a river bucket's strength: the mean over its hands on the class's cards
        let nb = self.o.buckets;
        let mut mean = vec![(0f32, 0f32); self.nc * nb];
        let (all, num) = crate::style::hands(&g.board);
        let at: Vec<i16> = num.iter().map(|&h| g.pos[h as usize]).collect();
        let mut rk = Ranker::default();
        let mut s = vec![0f32; all.len()];
        for (ri, &r) in g.rem.iter().enumerate() {
            crate::style::shares(&mut rk, &[g.board[0], g.board[1], g.board[2], g.board[3], r], &all, &mut s);
            let bk = &self.bucket[ri][player];
            for (&p, &x) in at.iter().zip(&s) {
                if p < 0 || x.is_nan() { continue; }
                let e = &mut mean[self.class[ri] as usize * nb + bk[p as usize] as usize];
                e.0 += x;
                e.1 += 1.0;
            }
        }
        let v = fill_means(&mean, nb);
        let (nc, trees) = (self.nc, &g.rivers);
        for s in self.sides.iter_mut() {
            let t: Vec<Option<&[N]>> = s.tree.iter().map(|&j| Some(&trees[j][..])).collect();
            s.g.hold(&t, 3, player, nc, nb, m, &|c, b| (v[c * nb + b], v[c * nb + b]));
        }
    }

    /// one iteration: `cards` river cards walked, one player's regrets and strategies updated (1 first, then 0, ...)
    pub fn iterate(&mut self, g: &TurnGame, ranges: [&[f32]; 2]) {
        self.it += 1;
        let up = self.it % 2;
        let total = self.order.len();
        let cards = self.o.cards.clamp(1, total);
        // both players' updates of a round walk the same river cards
        let from = (self.it - 1) / 2 * cards;
        let pick: Vec<usize> = (0..cards).map(|q| self.order[(from + q) % total]).collect();
        let w = total as f32 * g.chance_weight / cards as f32;
        #[cfg(target_arch = "x86_64")]
        if self.avx2 {
            // SAFETY: the machine has the features these are compiled for
            unsafe {
                wide::down(self, g, ranges, &pick);
                wide::walk(self, up, &pick);
                wide::learn(self, up, w);
                wide::all_ins(self, up, w, &pick);
                wide::up(self, g, up);
            }
            return;
        }
        self.down(g, ranges, &pick);
        self.walk::<false>(up, &pick);
        self.learn(up, w);
        self.all_ins::<false>(up, w, &pick);
        self.up(g, up);
    }

    /// reach on the turn by the strategies as they stand, laid out by lane; the walked classes made ready
    #[inline(always)]
    fn down(&mut self, g: &TurnGame, ranges: [&[f32]; 2], pick: &[usize]) {
        self.top.down(&g.nodes, ranges);
        for s in self.sides.iter_mut() {
            for x in 0..2 { self.top.lanes(&s.at, x, &mut s.reach[x]); }
            s.out.fill(Z);
        }
        self.seen.fill(false);
        for &ri in pick { self.seen[self.class[ri] as usize] = true; }
        for c in 0..self.nc { if self.seen[c] { for s in self.sides.iter_mut() { s.g.begin(c, self.o.buckets); } } }
    }

    #[inline(always)]
    fn walk<const M: bool>(&mut self, up: usize, pick: &[usize]) {
        for &ri in pick {
            let card = &self.cards[ri];
            let (own, opp) = (&card.hands[up][..], &card.hands[1 - up][..]);
            for s in self.sides.iter_mut() {
                for (d, h) in self.rr.iter_mut().zip(opp) { *d = s.reach[1 - up][h.h as usize]; }
                for (d, h) in self.rm.iter_mut().zip(own) { *d = s.reach[up][h.h as usize]; }
                s.g.walk::<M>(self.class[ri] as usize, self.o.buckets, up, card, &self.rr, &self.rm, &mut self.rb, &mut self.x, &mut self.ro);
                for (&v, h) in self.ro.iter().zip(own) { s.out[h.h as usize] += v; }
            }
        }
    }

    /// the walked classes' regrets, sums and strategies; the rivers' values handed to the turn
    #[inline(always)]
    fn learn(&mut self, up: usize, w: f32) {
        for c in 0..self.nc {
            if !self.seen[c] { continue; }
            self.visits[c][up] += 1;
            let tc = self.visits[c][up] as f32;
            for s in self.sides.iter_mut() { s.g.update(c, self.o.buckets, up, tc, self.o.gamma); }
        }
        for s in &self.sides { self.top.take(&s.at, &s.out, w); }
    }

    /// all ins on the turn: showdowns on the same cards
    #[inline(always)]
    fn all_ins<const M: bool>(&mut self, up: usize, w: f32, pick: &[usize]) {
        for (nodes, pay) in &self.allin {
            self.top.lanes(nodes, 1 - up, &mut self.ain);
            self.aout.fill(Z);
            for &ri in pick { all_in_card::<M>(&self.cards[ri], up, pay[up], &self.ain, &mut self.aout, &mut self.rb, &mut self.x); }
            self.top.take(nodes, &self.aout, w);
        }
    }

    #[inline(always)]
    fn up(&mut self, g: &TurnGame, up: usize) { self.top.up(&g.nodes, &g.ts, &g.risk, up, self.it.div_ceil(2) as f32, self.o.gamma); }

    /// the turn root's average strategy, [turn position][action]
    pub fn root(&self, g: &TurnGame) -> Vec<Vec<f32>> { self.top.root(&g.nodes) }
}

/// all ins on the street being decided, shown down on one board: `reach` and `out` by that street's positions
#[inline(always)]
pub fn all_in_card<const M: bool>(card: &Card, up: usize, (win, lose): (V, V), reach: &[V], out: &mut [V], rb: &mut [V], x: &mut [V]) {
    let (own, opp) = (&card.hands[up][..], &card.hands[1 - up][..]);
    for (d, h) in rb.iter_mut().zip(opp) { *d = reach[h.h as usize]; }
    let (sum, cs) = showdown::<1, M>(up, &card.ends, own, opp, rb, [win], [lose], x);
    for (h, x) in own.iter().zip(x.iter()) {
        // SAFETY: a hand's offsets are its cards' (below 52) times a vector's 32 bytes
        let t = unsafe { sum[0] - *off(cs[0].as_ptr(), h.a) - *off(cs[0].as_ptr(), h.b) };
        out[h.h as usize] += lose.nma::<M>(t, *x);
    }
}

/// the iteration's parts compiled for AVX2 (the portable code, inlined)
#[cfg(target_arch = "x86_64")]
mod wide {
    use super::{Solver, TurnGame};
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn down(s: &mut Solver, g: &TurnGame, ranges: [&[f32]; 2], pick: &[usize]) { s.down(g, ranges, pick) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn walk(s: &mut Solver, up: usize, pick: &[usize]) { s.walk::<true>(up, pick) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn learn(s: &mut Solver, up: usize, w: f32) { s.learn(up, w) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn all_ins(s: &mut Solver, up: usize, w: f32, pick: &[usize]) { s.all_ins::<true>(up, w, pick) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn up(s: &mut Solver, g: &TurnGame, up: usize) { s.up(g, up) }
}

/// solve within the budget (as `turn::solve_run`)
pub fn solve_run(g: &TurnGame, ranges: [&[f32]; 2], o: Opts, min_iters: usize, max_iters: usize, budget: Duration, seed: u64) -> Solver {
    let start = Instant::now();
    let mut s = Solver::new(g, ranges, o, seed);
    while s.it < max_iters {
        let e = start.elapsed();
        if e >= budget && (s.it >= min_iters || e >= budget * 3 / 2) { break; }
        s.iterate(g, ranges);
    }
    s
}

/// a strategy for the whole game, by position: what `exploitability` plays against
pub trait Avg {
    fn turn(&self, i: usize, h: usize, out: &mut [f32]);
    /// river tree j, river card ri, node i, river position q (turn position h)
    fn river(&self, j: usize, ri: usize, i: usize, q: usize, h: usize, out: &mut [f32]);
}

impl Avg for Solver {
    fn turn(&self, i: usize, h: usize, out: &mut [f32]) { self.top.avg(i, h, out) }
    fn river(&self, j: usize, ri: usize, i: usize, _q: usize, h: usize, out: &mut [f32]) {
        let (s, l) = self.sides.iter().find_map(|s| s.tree.iter().position(|&t| t == j).map(|l| (s, l))).unwrap();
        let f = s.g.fit[l].as_ref().unwrap();
        let m = f.node[i];
        s.g.avg(self.class[ri] as usize, self.o.buckets, m, &f.act[i], l, self.bucket[ri][s.g.nodes[m].player][h] as usize, out);
    }
}

/// what each player gains by best-responding, hand by hand on every river card, to the other's strategy `s`, in
/// chips per unit of joint range; their sum is how exploitable the strategies are together (`turn::best_response`)
pub fn exploitability(g: &TurnGame, ranges: [&[f32]; 2], s: &impl Avg) -> [f64; 2] { best_values(g, ranges, s).0 }

/// `exploitability`, and for the player to act at the root the value of each action for every hand (chips times the
/// other's reach) when it plays its best after it: [action][turn position]
pub fn best_values(g: &TurnGame, ranges: [&[f32]; 2], s: &impl Avg) -> ([f64; 2], Vec<Vec<f32>>) {
    let nt = g.ts.n;
    assert_eq!(g.rb.len(), g.rem.len(), "needs the hands on every river card (not `TurnGame::light`)");
    let mut q = vec![];
    let mut out = [0f64; 2];
    let mut row = [0f32; 16];
    let mut t = vec![0f32; nt];
    // the other player's reach down a tree, and x's best values up it
    for x in 0..2 {
        let o = 1 - x;
        let mut ro = vec![vec![0f32; nt]; g.nodes.len()];
        ro[0].copy_from_slice(ranges[o]);
        for (i, nd) in g.nodes.iter().enumerate() {
            let k = nd.kids.len();
            for h in 0..nt {
                if k == 0 { break; }
                if nd.player == o { s.turn(i, h, &mut row[..k]); } else { row[..k].fill(1.0); }
                for (a, &kid) in nd.kids.iter().enumerate() { ro[kid][h] = ro[i][h] * row[a]; }
            }
        }
        let mut v = vec![vec![0f32; nt]; g.nodes.len()];
        let mut sd = vec![0f32; g.river_max()];
        for i in (0..g.nodes.len()).rev() {
            let nd = &g.nodes[i];
            match nd.kind {
                K::Fold(f) => { let l = nd.c[f] as f32; g.ts.fold(&ro[i], if x == f { -l } else { l }, &mut v[i]); }
                K::AllIn => {
                    let cm = nd.c[0].min(nd.c[1]) as f32 * g.chance_weight;
                    for (b, inv) in g.rb.iter().zip(&g.inv) {
                        let r: Vec<f32> = inv.iter().map(|&q| ro[i][q as usize]).collect();
                        b.showdown(&r, cm, &mut sd);
                        for (&y, &q) in sd.iter().zip(inv) { v[i][q as usize] += y; }
                    }
                }
                K::Next(j) => {
                    let tree = &g.rivers[j];
                    for (ri, (b, inv)) in g.rb.iter().zip(&g.inv).enumerate() {
                        let n = b.n;
                        let mut rr = vec![vec![0f32; n]; tree.len()];
                        for (d, &q) in rr[0].iter_mut().zip(inv) { *d = ro[i][q as usize]; }
                        for (m, nd) in tree.iter().enumerate() {
                            let k = nd.kids.len();
                            for h in 0..n {
                                if k == 0 { break; }
                                if nd.player == o { s.river(j, ri, m, h, inv[h] as usize, &mut row[..k]); } else { row[..k].fill(1.0); }
                                for (a, &kid) in nd.kids.iter().enumerate() { rr[kid][h] = rr[m][h] * row[a]; }
                            }
                        }
                        let mut rv = vec![vec![0f32; n]; tree.len()];
                        for m in (0..tree.len()).rev() {
                            let nd = &tree[m];
                            match nd.kind {
                                K::Fold(f) => { let l = nd.c[f] as f32; b.fold(&rr[m], if x == f { -l } else { l }, &mut rv[m]); }
                                K::Show => b.showdown(&rr[m], nd.c[0].min(nd.c[1]) as f32, &mut rv[m]),
                                _ => best(&nd.kids, nd.player == x, m, &mut rv),
                            }
                        }
                        for (&y, &q) in rv[0].iter().zip(inv) { v[i][q as usize] += y * g.chance_weight; }
                    }
                }
                K::Act => best(&nd.kids, nd.player == x, i, &mut v),
                K::Show => unreachable!(),
            }
        }
        if x == g.nodes[0].player { q = g.nodes[0].kids.iter().map(|&k| v[k].clone()).collect(); }
        g.ts.fold(ranges[o], 1.0, &mut t);
        let joint: f64 = (0..nt).map(|h| ranges[x][h] as f64 * t[h] as f64).sum();
        out[x] = (0..nt).map(|h| ranges[x][h] as f64 * v[0][h] as f64).sum::<f64>() / joint.max(1e-12);
    }
    (out, q)
}

pub fn best(kids: &[usize], mine: bool, i: usize, v: &mut [Vec<f32>]) {
    for h in 0..v[i].len() {
        v[i][h] = if mine { kids.iter().map(|&k| v[k][h]).fold(f32::MIN, f32::max) } else { kids.iter().map(|&k| v[k][h]).sum() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resolve::Spec;
    use crate::style::{Mix, Strength, Style};
    use crate::turn::Sizes;

    fn game() -> (TurnGame, [Vec<f32>; 2]) {
        let spec = Spec { to_act: 0, c: [60.0, 60.0], bets: [0.0, 0.0], stack: [1000.0, 1000.0], opp_acted: false, min_raise: 10.0, last_inc: 10.0, raises: 0 };
        let g = TurnGame::build(&[0, 14, 28, 45], &spec, 10.0, &Sizes::turn(), &Sizes::river(), &|_| true);
        let n = g.ts.n;
        let a = (0..n).map(|h| if h * 10 < n * 9 { 1.0 } else { 0.2 }).collect();
        (g, [a, vec![1f32; n]])
    }

    /// what the root strategy gives up against the opponent `s` when all else is played best, % of the pot
    fn loss(g: &TurnGame, r: [&[f32]; 2], root: &[Vec<f32>], s: &impl Avg) -> f64 {
        let (_, q) = best_values(g, r, s);
        let n = g.ts.n;
        let mut t = vec![0f32; n];
        g.ts.fold(r[1], 1.0, &mut t);
        let (mut l, mut joint) = (0f64, 0f64);
        for h in 0..n {
            let best = q.iter().map(|v| v[h]).fold(f32::MIN, f32::max);
            l += r[0][h] as f64 * (best - root[h].iter().zip(&q).map(|(p, v)| p * v[h]).sum::<f32>()) as f64;
            joint += r[0][h] as f64 * t[h] as f64;
        }
        100.0 * l / joint / 120.0
    }

    #[test]
    fn root_play_as_the_exact_solver() {
        let (g, r) = game();
        let r = [&r[0][..], &r[1][..]];
        let mut v = Solver::new(&g, r, Opts::default(), 7);
        while v.it < 500 { v.iterate(&g, r); }
        // the reference: every river hand separate
        let mut long = crate::turn::Solver::new(&g, 3);
        while long.it < 768 { long.iterate(&g, r, 8); }
        let l = loss(&g, r, &v.root(&g), &(&g, &long));
        let own = loss(&g, r, &long.root(&g), &(&g, &long));
        let e = exploitability(&g, r, &v);
        eprintln!("root loses {l:.3}% of the pot (the reference itself {own:.3}%), the whole solution is exploitable by {:.1}%", 100.0 * (e[0] + e[1]) / 120.0);
        assert!(l < 0.6);
    }

    /// how the loss against a model depends on the settings: cargo test --release held_settings -- --ignored --nocapture
    #[test]
    #[ignore]
    fn held_settings() {
        let (g, r) = game();
        let r = [&r[0][..], &r[1][..]];
        for later in [0.0, 1.0] { for soft in [0.03, 0.1] {
            let s = Style { open: [0.5; 2], iso: 0.5, vs: [0.7, 0.5, 0.0], pre: 0.02, later, bet: [0.85, 1.0, 0.0], raise: [0.95, 1.0, 0.0], call: [0.66, 0.0], soft, top: crate::style::TOP };
            let m = Mix::one(s, 0.0);
            let at = |r: u8| Strength::new(&[0, 14, 28, 45, r]);
            let opp = Styled(&g, m.clone(), Strength::new(&[0, 14, 28, 45]), g.rem.iter().map(|&c| at(c)).collect(), Default::default());
            for (o, its) in [("b=64,c=24", 400), ("b=64,c=24", 1600), ("b=64,c=48", 1600), ("b=200,c=24", 1600), ("b=200,c=48", 3200)] {
                let mut v = Solver::new(&g, r, Opts::parse(o), 7);
                v.hold(&g, 1, &m);
                while v.it < its { v.iterate(&g, r); }
                let root = v.root(&g);
                let (_, q) = best_values(&g, r, &opp);
                let mean = |f: &dyn Fn(usize) -> f32| (0..g.ts.n).map(|h| r[0][h] * f(h)).sum::<f32>() / r[0].iter().sum::<f32>();
                eprintln!("later {later} soft {soft} {o} {its}: gives up {:.2}%; plays {:?}, best {:?}", loss(&g, r, &root, &opp),
                    (0..q.len()).map(|a| (100.0 * mean(&|h| root[h][a])).round()).collect::<Vec<_>>(),
                    (0..q.len()).map(|a| (100.0 * mean(&|h| if (0..q.len()).all(|b| q[a][h] >= q[b][h]) { 1.0 } else { 0.0 })).round()).collect::<Vec<_>>());
            }
        } }
    }

    /// a style at the table, as `Avg` sees a strategy
    struct Styled<'a>(&'a TurnGame, Mix, Strength, Vec<Strength>, std::cell::RefCell<std::collections::HashMap<(usize, usize), Vec<f32>>>);
    impl Styled<'_> {
        /// slips: the mean over all hands, on the river as many of each strength
        fn slip(&self, at: (usize, usize), of: &dyn Fn(f32, f32, &mut [f32]), by: &[(f32, f32)], o: &mut [f32]) {
            if self.1.slip <= 0.0 { return; }
            let mut c = self.4.borrow_mut();
            let mean = c.entry(at).or_insert_with(|| { let mut t = vec![0f32; o.len()]; let mut x = t.clone(); for &(a, b) in by { of(a, b, &mut x); for (t, x) in t.iter_mut().zip(&x) { *t += x / by.len() as f32; } } t });
            for (o, m) in o.iter_mut().zip(mean.iter()) { *o += self.1.slip * (m - *o); }
        }
    }
    impl Avg for Styled<'_> {
        fn turn(&self, i: usize, h: usize, o: &mut [f32]) {
            let (q, of) = (self.0.ts.hidx[h] as usize, |a: f32, b: f32, o: &mut [f32]| self.1.node(2, &self.0.nodes[i], a, b, o));
            of(self.2.now[q], self.2.later[q], o);
            let by: Vec<(f32, f32)> = if self.1.slip > 0.0 { self.0.ts.hidx.iter().map(|&q| (self.2.now[q as usize], self.2.later[q as usize])).collect() } else { vec![] };
            self.slip((usize::MAX, i), &of, &by, o);
        }
        fn river(&self, j: usize, ri: usize, i: usize, _q: usize, h: usize, o: &mut [f32]) {
            let (v, of) = (self.3[ri].now[self.0.ts.hidx[h] as usize], |a: f32, b: f32, o: &mut [f32]| self.1.node(3, &self.0.rivers[j][i], a, b, o));
            of(v, v, o);
            let by: Vec<(f32, f32)> = if self.1.slip > 0.0 { (0..100).map(|i| ((i as f32 + 0.5) / 100.0, (i as f32 + 0.5) / 100.0)).collect() } else { vec![] };
            self.slip((j, i), &of, &by, o);
        }
    }

    #[test]
    fn the_best_answer_to_a_model() {
        let (g, r) = game();
        let r = [&r[0][..], &r[1][..]];
        let s = Style { open: [0.5; 2], iso: 0.5, vs: [0.7, 0.5, 0.0], pre: 0.02, later: 1.0, bet: [0.85, 1.0, 0.0], raise: [0.95, 1.0, 0.0], call: [0.66, 0.0], soft: 0.03, top: crate::style::TOP };
        let m = Mix::one(s, 0.0);
        let at = |r: u8| Strength::new(&[0, 14, 28, 45, r]);
        let opp = Styled(&g, m.clone(), Strength::new(&[0, 14, 28, 45]), g.rem.iter().map(|&c| at(c)).collect(), Default::default());
        let mut v = Solver::new(&g, r, Opts::default(), 7);
        while v.it < 400 { v.iterate(&g, r); }
        let base = loss(&g, r, &v.root(&g), &opp);
        let mut v = Solver::new(&g, r, Opts::default(), 7);
        v.hold(&g, 1, &m);
        while v.it < 400 { v.iterate(&g, r); }
        let held = loss(&g, r, &v.root(&g), &opp);
        eprintln!("against the model the root gives up {held:.2}% of the pot held to it, {base:.2}% in balanced play");
        assert!(held < 1.0 && held < 0.25 * base);
        // the same style, but three hands in ten played as if they were any others
        let slips = Mix { slip: 0.3, ..m.clone() };
        let opp = Styled(&g, slips.clone(), Strength::new(&[0, 14, 28, 45]), g.rem.iter().map(|&c| at(c)).collect(), Default::default());
        let without = loss(&g, r, &v.root(&g), &opp);
        let mut v = Solver::new(&g, r, Opts::default(), 7);
        v.hold(&g, 1, &slips);
        while v.it < 400 { v.iterate(&g, r); }
        let held = loss(&g, r, &v.root(&g), &opp);
        eprintln!("against the same with slips it gives up {held:.2}% held to them, {without:.2}% held to the style without");
        assert!(held < 1.0 && held <= without);
    }
}
