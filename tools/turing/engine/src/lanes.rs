//! What the fast solvers (`vturn`, `vflop`) share: betting trees of one shape walked side by side, a SIMD lane each,
//! with the players' strategies kept for buckets of hands and shared by boards of one class; showdowns for all lanes at
//! once; and the street being decided, kept for every hand (`Top`).
//!
//! The updates are Discounted CFR's, one player at a time. With a player's strategy the same for a whole bucket, its
//! regrets need only the bucket's summed values, and the reach of each hand is its reach at the street's start times a
//! factor of its bucket: nothing per hand is kept below the street being decided.
use crate::resolve::SAct;
use crate::risk::Risk;
use crate::showdown::Sorted;
use crate::turn::{K, N};
use std::ops::{Add, AddAssign, Mul, Sub};

/// river trees walked side by side
pub const W: usize = 8;

#[derive(Clone, Copy, Debug)]
#[repr(C, align(32))]
pub struct V(pub [f32; W]);
pub const Z: V = V([0.0; W]);

impl Add for V { type Output = V; #[inline(always)] fn add(mut self, o: V) -> V { for i in 0..W { self.0[i] += o.0[i]; } self } }
impl Sub for V { type Output = V; #[inline(always)] fn sub(mut self, o: V) -> V { for i in 0..W { self.0[i] -= o.0[i]; } self } }
impl Mul for V { type Output = V; #[inline(always)] fn mul(mut self, o: V) -> V { for i in 0..W { self.0[i] *= o.0[i]; } self } }
impl AddAssign for V { #[inline(always)] fn add_assign(&mut self, o: V) { for i in 0..W { self.0[i] += o.0[i]; } } }
impl V {
    #[inline(always)] pub fn all(x: f32) -> V { V([x; W]) }
    /// self * b + c, fused where the machine can (M)
    #[inline(always)] pub fn ma<const M: bool>(mut self, b: V, c: V) -> V {
        for i in 0..W { self.0[i] = if M { self.0[i].mul_add(b.0[i], c.0[i]) } else { self.0[i] * b.0[i] + c.0[i] }; }
        self
    }
    /// c - self * b
    #[inline(always)] pub fn nma<const M: bool>(mut self, b: V, c: V) -> V {
        for i in 0..W { self.0[i] = if M { (-self.0[i]).mul_add(b.0[i], c.0[i]) } else { c.0[i] - self.0[i] * b.0[i] }; }
        self
    }
    #[inline(always)] pub fn pos(mut self) -> V { for i in 0..W { self.0[i] = if self.0[i] > 0.0 { self.0[i] } else { 0.0 }; } self }
}

/// a leaf of a river tree: `node`, the updated player's last own edge before it (or the "none" slot), and its value
/// per unit of opponent mass: a showdown wins `win` or loses `lose`; a fold is worth `win`
#[derive(Clone)]
pub struct Leaf { pub node: usize, pub own: usize, pub win: V, pub lose: V }

/// the leaves behind one edge of the other player: they share its reach, so one pass over the hands serves them all
#[derive(Clone)]
pub struct Pass { pub opp: usize, pub show: Option<Leaf>, pub fold: Option<Leaf> }

/// a player's hand on a river card: where its cards' sums are (byte offsets), its turn position, its bucket, and where
/// the other player's list has the same hand (its end if nowhere)
#[derive(Clone, Copy, Default)]
pub struct Hand { pub a: u16, pub b: u16, pub h: u16, pub same: u16, pub bk: u16 }

/// a river card: each player's hands with any reach, weakest first, the first of each bucket, and the ends of every
/// group of equal hands in both lists
pub struct Card { pub hands: [Vec<Hand>; 2], pub start: [Vec<u16>; 2], pub ends: Vec<[u16; 2]> }

/// river trees, a lane each: the largest tree's shape, the others fitted into it (`mask`: the actions a lane has)
pub struct Group {
    pub nodes: Vec<N>,            // the shape (contributions: lane 0's)
    pub fit: Vec<Option<Fit>>,    // per lane: its own tree's nodes and actions in the shape
    pub mask: Vec<V>,             // per edge: 1 where the lane has the action
    pub even: Vec<V>,             // per edge: the uniform strategy
    pub first: Vec<usize>,        // node -> its first edge
    pub prev: Vec<[usize; 2]>,    // node -> each player's last edge on the way there (ne: none)
    pub ne: usize,
    pub passes: [Vec<Pass>; 2],   // by updated player
    // per class: [class][edge][bucket]
    pub reg: Vec<V>,
    pub ssum: Vec<V>,
    pub sig: Vec<V>,
    pub path: Vec<V>,             // [class][edge or none][bucket]: the product of that player's strategy down to the edge
    pub val: Vec<V>,              // [class][node][bucket]: this iteration's values of the updated player, summed over a bucket
    pub mass: Vec<V>,             // [class][bucket]: its reach at the river's start, summed over the bucket
    held: Option<usize>,          // as in `Top`: the player held to a model
    free: Vec<V>,                 // [edge]: its free share there
    play: Vec<V>,                 // [class][edge][bucket]: the model's chances times 1 - free
}

/// a tree fitted into another: for each of its nodes that node's number there, and its actions'
#[derive(Clone, Debug)]
pub struct Fit { pub node: Vec<usize>, pub act: Vec<Vec<usize>> }

/// tree `t` inside shape `s`: the same players in turn, folds and calls the same, its all in at the shape's, its other
/// sizes at the shape's in order; None if it has more
pub fn fit(t: &[N], s: &[N]) -> Option<Fit> {
    let mut f = Fit { node: vec![usize::MAX; t.len()], act: vec![vec![]; t.len()] };
    f.node[0] = 0;
    for (i, nd) in t.iter().enumerate() {
        let m = &s[f.node[i]];
        let alike = m.kind == nd.kind || matches!((m.kind, nd.kind), (K::Next(_), K::Next(_)));
        if !alike || (nd.kind == K::Act && m.player != nd.player) { return None; }
        let raise = |a: &SAct| matches!(a, SAct::Raise(_));
        let (nr, mr) = (nd.acts.iter().filter(|a| raise(a)).count(), m.acts.iter().filter(|a| raise(a)).count());
        if nr > mr || nd.kids.len() - nr != m.kids.len() - mr { return None; }
        for (a, &kid) in nd.kids.iter().enumerate() {
            let last = nr > 0 && a + 1 == nd.kids.len();
            let to = if last { m.kids.len() - 1 } else { a };
            f.act[i].push(to);
            f.node[kid] = m.kids[to];
        }
    }
    Some(f)
}

/// k-means of boards by the strength (share of the other's range beaten) they give every hand, weighted by how much
/// each hand is in the ranges; f: [board][hand], NaN where the board has a card of the hand
pub fn classes(f: &[Vec<f32>], w: &[f32], k: usize, hands: usize) -> Vec<u8> {
    let nc = f.len();
    if k >= nc { return (0..nc).map(|c| c as u8).collect(); }
    if k <= 1 { return vec![0; nc]; }
    // the hands that matter most are enough to tell boards apart; a hand a board does not have counts as its mean
    let mut idx: Vec<usize> = (0..w.len()).collect();
    idx.sort_unstable_by(|&a, &b| w[b].total_cmp(&w[a]));
    idx.truncate(hands);
    let mean: Vec<f32> = idx.iter().map(|&h| {
        let (mut s, mut q) = (0f32, 0f32);
        for x in f { if !x[h].is_nan() { s += x[h]; q += 1.0; } }
        if q > 0.0 { s / q } else { 0.0 }
    }).collect();
    let rows: Vec<Vec<f32>> = f.iter().map(|x| idx.iter().zip(&mean).map(|(&h, &m)| (if x[h].is_nan() { 0.0 } else { x[h] - m }) * w[h].sqrt()).collect()).collect();
    let d = |a: &[f32], b: &[f32]| -> f32 {
        let mut s = [0f32; 8];
        for (x, y) in a.chunks(8).zip(b.chunks(8)) { for ((s, x), y) in s.iter_mut().zip(x).zip(y) { *s += (x - y) * (x - y); } }
        s.iter().sum()
    };
    // the first centre: the board closest to the mean; then each time the one farthest from the centres so far
    let zero = vec![0f32; idx.len()];
    let first = (0..nc).min_by(|&a, &b| d(&rows[a], &zero).total_cmp(&d(&rows[b], &zero))).unwrap();
    let mut cen = vec![rows[first].clone()];
    let mut near: Vec<f32> = rows.iter().map(|r| d(r, &cen[0])).collect();
    while cen.len() < k {
        let far = (0..nc).max_by(|&a, &b| near[a].total_cmp(&near[b])).unwrap();
        cen.push(rows[far].clone());
        for (n, r) in near.iter_mut().zip(&rows) { *n = n.min(d(r, &rows[far])); }
    }
    let mut of = vec![0u8; nc];
    for _ in 0..3 {
        for (o, r) in of.iter_mut().zip(&rows) { *o = (0..k).map(|j| (d(r, &cen[j]), j)).min_by(|a, b| a.0.total_cmp(&b.0)).unwrap().1 as u8; }
        let mut n = vec![0f32; k];
        let mut sum = vec![vec![0f32; idx.len()]; k];
        for (&o, r) in of.iter().zip(&rows) { n[o as usize] += 1.0; for (s, x) in sum[o as usize].iter_mut().zip(r) { *s += x; } }
        for j in 0..k { if n[j] > 0.0 { for (c, s) in cen[j].iter_mut().zip(&sum[j]) { *c = s / n[j]; } } }
    }
    of
}

/// the shares of a range beaten by each group of equal hands: `order` and `groups` as `Ranker` gives them, m: the
/// range's mass by the positions in `order`; out by place in `order`
pub fn beaten(order: &[u16], groups: &[u16], m: &[f32], out: &mut Vec<f32>) {
    let tot: f32 = order.iter().map(|&q| m[q as usize]).sum::<f32>().max(1e-12);
    let mut below = 0f32;
    out.clear();
    for w in groups.windows(2) {
        let g = &order[w[0] as usize..w[1] as usize];
        let x: f32 = g.iter().map(|&q| m[q as usize]).sum();
        out.resize(w[1] as usize, (below + 0.5 * x) / tot);
        below += x;
    }
}

impl Card {
    /// both players' hands on a board: `order` and `groups` as `Ranker` gives them for `cards`, the players' ranges and
    /// buckets by position (eq: the share of the other's range beaten, by place in `order`)
    pub fn new(order: &[u16], groups: &[u16], cards: &[(u8, u8)], ranges: [&[f32]; 2], eq: [&[f32]; 2], nb: usize) -> Card {
        let mut c = Card { hands: [Vec::with_capacity(order.len()), Vec::with_capacity(order.len())], start: [vec![0u16; nb + 1], vec![0u16; nb + 1]],
                           ends: Vec::with_capacity(groups.len()) };
        for w in groups.windows(2) {
            let from = [c.hands[0].len(), c.hands[1].len()];
            let bk = [0, 1].map(|x| ((eq[x][w[0] as usize] * nb as f32) as usize).min(nb - 1) as u16);
            for &h in &order[w[0] as usize..w[1] as usize] {
                let (a, b) = cards[h as usize];
                let at = [c.hands[0].len() as u16, c.hands[1].len() as u16];
                let has = [ranges[0][h as usize] > 0.0, ranges[1][h as usize] > 0.0];
                for x in 0..2 {
                    if has[x] { c.hands[x].push(Hand { a: a as u16 * 32, b: b as u16 * 32, h, same: if has[1 - x] { at[1 - x] } else { u16::MAX }, bk: bk[x] }); }
                }
            }
            if [c.hands[0].len(), c.hands[1].len()] != from { c.ends.push([c.hands[0].len() as u16, c.hands[1].len() as u16]); }
        }
        for x in 0..2 {
            let n = c.hands[1 - x].len() as u16;
            let mut q = 0;
            for k in 0..nb { while q < c.hands[x].len() && (c.hands[x][q].bk as usize) < k { q += 1; } c.start[x][k] = q as u16; }
            c.start[x][nb] = c.hands[x].len() as u16;
            for d in c.hands[x].iter_mut() { d.same = d.same.min(n); }
        }
        c
    }
}

/// the street being decided: every hand's regrets, strategy sums and next strategy at each node of its tree
pub struct Top {
    pub n: usize,
    reg: Vec<Vec<f32>>,          // [node][action * n + hand]
    ssum: Vec<Vec<f32>>,
    sig: Vec<Vec<f32>>,
    slot: Vec<[usize; 2]>,       // node -> each player's reach vector
    kid_slot: Vec<Vec<usize>>,   // node -> the acting player's reach vector behind each action
    reach: Vec<Vec<f32>>,
    pub val: Vec<Vec<f32>>,      // node -> the updated player's values
    held: Option<Held>,
    tmp: Vec<f32>,
}

/// a player whose play is held to a model: at each of its nodes it follows the solve with the share `free` and the model
/// with the rest. play: [node][action * n + hand], the model's chances times 1 - free (empty at the other's nodes)
pub struct Held { pub player: usize, pub free: Vec<f32>, pub play: Vec<Vec<f32>> }
impl Held {
    /// f gives the model's chances of a node's actions by hand position
    pub fn new(nodes: &[N], n: usize, street: usize, player: usize, m: &crate::style::Mix, f: &dyn Fn(&N, usize, &mut [f32])) -> Held {
        let mut row = [0f32; 16];
        let at = |nd: &N| nd.kind == K::Act && nd.player == player;
        let free: Vec<f32> = nodes.iter().map(|nd| if at(nd) { m.free_at(street, nd) } else { 1.0 }).collect();
        let play = nodes.iter().zip(&free).map(|(nd, free)| {
            if !at(nd) { return vec![]; }
            let k = nd.kids.len();
            let mut v = vec![0f32; n * k];
            for h in 0..n { f(nd, h, &mut row[..k]); for a in 0..k { v[a * n + h] = row[a] * (1.0 - free); } }
            for v in v.chunks_mut(n) { crate::style::slipped(m.slip, v); }
            v
        }).collect();
        Held { player, free, play }
    }
}

impl Top {
    pub fn new(nodes: &[N], n: usize) -> Top {
        // one reach vector per player at the root and one behind every action
        let mut slot = vec![[0usize, 1]; nodes.len()];
        let mut kid_slot = vec![vec![]; nodes.len()];
        let mut ns = 2;
        for (i, nd) in nodes.iter().enumerate() {
            for &kid in &nd.kids {
                slot[kid] = slot[i];
                slot[kid][nd.player] = ns;
                kid_slot[i].push(ns);
                ns += 1;
            }
        }
        let flat = |u: f32| -> Vec<Vec<f32>> { nodes.iter().map(|x| vec![if u > 0.0 { u / x.kids.len().max(1) as f32 } else { 0.0 }; n * x.kids.len()]).collect() };
        Top { n, reg: flat(0.0), ssum: flat(0.0), sig: flat(1.0), slot, kid_slot, reach: vec![vec![0f32; n]; ns], val: vec![vec![0f32; n]; nodes.len()],
              held: None, tmp: vec![0f32; n] }
    }

    pub fn hold(&mut self, h: Held) { self.held = Some(h); }

    pub fn reach(&self, i: usize, x: usize) -> &[f32] { &self.reach[self.slot[i][x]] }

    /// reach by the strategies as they stand
    #[inline(always)]
    pub fn down(&mut self, nodes: &[N], ranges: [&[f32]; 2]) {
        let n = self.n;
        for x in 0..2 { self.reach[x].copy_from_slice(&ranges[x][..n]); }
        for (i, nd) in nodes.iter().enumerate() {
            let held = self.held.as_ref().filter(|h| h.player == nd.player);
            for (a, &to) in self.kid_slot[i].iter().enumerate() {
                let (lo, hi) = self.reach.split_at_mut(to);
                let src = &lo[self.slot[i][nd.player]][..n];
                if let Some(q) = held {
                    let play = &q.play[i][a * n..a * n + n];
                    for (((d, &r), &s), &m) in hi[0][..n].iter_mut().zip(src).zip(&self.sig[i][a * n..a * n + n]).zip(play) { *d = r * (m + q.free[i] * s); }
                    continue;
                }
                for ((d, &r), &s) in hi[0][..n].iter_mut().zip(src).zip(&self.sig[i][a * n..a * n + n]) { *d = r * s; }
            }
        }
    }

    /// player x's reach at the nodes `at`, a lane each
    #[inline(always)]
    pub fn lanes(&self, at: &[usize], x: usize, out: &mut [V]) {
        for l in 0..W {
            match at.get(l) {
                Some(&i) => for (d, &r) in out.iter_mut().zip(self.reach(i, x)) { d.0[l] = r; },
                None => for d in out.iter_mut() { d.0[l] = 0.0; },
            }
        }
    }

    /// values from lanes, scaled by w
    #[inline(always)]
    pub fn take(&mut self, at: &[usize], from: &[V], w: f32) {
        for (l, &i) in at.iter().enumerate() {
            for (d, v) in self.val[i].iter_mut().zip(from) { *d = w * v.0[l]; }
        }
    }

    /// folds and river showdowns, then values up the tree, and at the updated player's nodes regrets, strategy sums and the next strategy;
    /// the values of all other leaves are in `val` already. t: that player's updates so far
    #[inline(always)]
    pub fn up(&mut self, nodes: &[N], hands: &Sorted, risk: &Risk, up: usize, t: f32, gamma: f32) {
        let n = self.n;
        for i in (0..nodes.len()).rev() {
            let nd = &nodes[i];
            match nd.kind {
                K::Fold(f) => hands.fold(&self.reach[self.slot[i][1 - up]], risk.fold(up, f, nd.c), &mut self.val[i]),
                K::Show => {
                    let (win, lose) = risk.show(up, nd.c[0].min(nd.c[1]));
                    hands.showdown2(&self.reach[self.slot[i][1 - up]], win, lose, &mut self.val[i]);
                }
                K::Act if self.held.as_ref().is_some_and(|q| q.player == up) && nd.player == up => {
                    // what the node is worth goes by the play it is held to, its regrets by the solve's own
                    let q = self.held.as_ref().unwrap();
                    self.tmp.fill(0.0);
                    for (a, &kid) in nd.kids.iter().enumerate() {
                        for (((d, &c), &s), &m) in self.tmp.iter_mut().zip(&self.val[kid][..n]).zip(&self.sig[i][a * n..a * n + n]).zip(&q.play[i][a * n..a * n + n]) {
                            *d += c * (m + q.free[i] * s);
                        }
                    }
                    top_update(t, gamma, n, &nd.kids, &mut self.sig[i], &mut self.reg[i], &mut self.ssum[i], &self.reach[self.slot[i][up]], &mut self.val, i);
                    self.val[i].copy_from_slice(&self.tmp);
                }
                K::Act if nd.player == up => {
                    top_update(t, gamma, n, &nd.kids, &mut self.sig[i], &mut self.reg[i], &mut self.ssum[i], &self.reach[self.slot[i][up]], &mut self.val, i);
                }
                K::Act => {
                    let (lo, hi) = self.val.split_at_mut(i + 1);
                    let v = &mut lo[i][..n];
                    v.copy_from_slice(&hi[nd.kids[0] - i - 1][..n]);
                    for &kid in &nd.kids[1..] { for (d, &c) in v.iter_mut().zip(&hi[kid - i - 1][..n]) { *d += c; } }
                }
                _ => {}
            }
        }
    }

    /// the average strategy at node i for hand h
    pub fn avg(&self, i: usize, h: usize, out: &mut [f32]) {
        let k = out.len();
        for (a, o) in out.iter_mut().enumerate() { *o = self.ssum[i][a * self.n + h]; }
        normalize(out, k);
    }

    /// the root's average strategy, [hand][action]
    pub fn root(&self, nodes: &[N]) -> Vec<Vec<f32>> {
        (0..self.n).map(|h| { let mut r = vec![0f32; nodes[0].kids.len()]; self.avg(0, h, &mut r); r }).collect()
    }
}

pub fn normalize(row: &mut [f32], k: usize) {
    let tot: f32 = row.iter().sum();
    for x in row.iter_mut() { *x = if tot > 0.0 { *x / tot } else { 1.0 / k as f32 }; }
}

/// DCFR's update of a node of the street being decided where the updated player acts (as `turn::act_update`)
#[allow(clippy::too_many_arguments)]
#[inline(always)]
fn top_update(t: f32, gamma: f32, n: usize, kids: &[usize], sig: &mut [f32], reg: &mut [f32], ssum: &mut [f32], reach: &[f32],
               val: &mut [Vec<f32>], i: usize) {
    let (lo, hi) = val.split_at_mut(i + 1);
    let v = &mut lo[i][..n];
    v.fill(0.0);
    for (a, &kid) in kids.iter().enumerate() {
        for ((v, &s), &c) in v.iter_mut().zip(&sig[a * n..a * n + n]).zip(&hi[kid - i - 1][..n]) { *v += s * c; }
    }
    let pos = t.powf(1.5) / (t.powf(1.5) + 1.0);
    let sw = (t / (t + 1.0)).powf(gamma);
    for (a, &kid) in kids.iter().enumerate() {
        for ((s, &r), &g) in ssum[a * n..a * n + n].iter_mut().zip(&reach[..n]).zip(&sig[a * n..a * n + n]) { *s = *s * sw + r * g; }
        for ((r, &c), &v) in reg[a * n..a * n + n].iter_mut().zip(&hi[kid - i - 1][..n]).zip(v.iter()) {
            *r = (if *r > 0.0 { *r * pos } else { *r * 0.5 }) + (c - v);
        }
    }
    // regret matching, eight hands at a time
    let k = kids.len();
    let u = 1.0 / k as f32;
    let mut h = 0;
    while h < n {
        let m = W.min(n - h);
        let mut tot = [0f32; W];
        for a in 0..k { let r = &reg[a * n + h..a * n + h + m]; for l in 0..m { tot[l] += if r[l] > 0.0 { r[l] } else { 0.0 }; } }
        for a in 0..k {
            let r = &reg[a * n + h..a * n + h + m];
            let s = &mut sig[a * n + h..a * n + h + m];
            for l in 0..m { s[l] = if tot[l] > 0.0 { (if r[l] > 0.0 { r[l] } else { 0.0 }) / tot[l] } else { u }; }
        }
        h += m;
    }
}

pub type Sums<const E: usize> = ([V; E], [[V; 52]; E]);

/// the vector `o` bytes into `cs`: o is a card (below 52) times a vector's 32 bytes
#[inline(always)]
pub unsafe fn off(cs: *const V, o: u16) -> *const V { cs.cast::<u8>().add(o as usize).cast() }
#[inline(always)]
unsafe fn off_mut(cs: *mut V, o: u16) -> *mut V { cs.cast::<u8>().add(o as usize).cast() }

/// for E of the other player's reach vectors at once (`r`: E runs of its hands' reaches, each with one slot more):
/// x = win * (the mass each own hand beats) + lose * (the mass it does not lose to), and the sums that give the mass
/// it faces, T = sum - cs[a] - cs[b] (its own cards' double count left in, as in x). The showdown's value is x - lose * T
#[allow(clippy::too_many_arguments)]
#[inline(always)]
pub fn showdown<const E: usize, const M: bool>(up: usize, ends: &[[u16; 2]], own: &[Hand], opp: &[Hand], r: &[V], win: [V; E], lose: [V; E], x: &mut [V]) -> Sums<E> {
    let mut cs = [[Z; 52]; E];
    let at: [*mut V; E] = cs.each_mut().map(|c| c.as_mut_ptr());
    let mut sum = [Z; E];
    let (no, nr) = (own.len(), opp.len() + 1);
    assert!(x.len() >= E * no && r.len() >= E * nr - 1 && ends.last().is_none_or(|e| e[up] as usize == no && e[1 - up] as usize + 1 == nr));
    let (mut s, mut q) = (0usize, 0usize);
    // SAFETY: the ends run up to the lists' lengths, checked above; a hand's offsets are its cards' (below 52) times
    // a vector's 32 bytes
    unsafe {
        for w in ends {
            let (e, f) = (w[up] as usize, w[1 - up] as usize);
            for p in s..e {
                let h = own.get_unchecked(p);
                for k in 0..E { *x.get_unchecked_mut(k * no + p) = win[k] * (sum[k] - *off(at[k], h.a) - *off(at[k], h.b)); }
            }
            for p in q..f {
                let h = opp.get_unchecked(p);
                for k in 0..E {
                    let v = *r.get_unchecked(k * nr + p);
                    sum[k] += v;
                    *off_mut(at[k], h.a) += v;
                    *off_mut(at[k], h.b) += v;
                }
            }
            for p in s..e {
                let h = own.get_unchecked(p);
                for k in 0..E {
                    let x = x.get_unchecked_mut(k * no + p);
                    *x = lose[k].ma::<M>(sum[k] - *off(at[k], h.a) - *off(at[k], h.b), *x);
                }
            }
            s = e;
            q = f;
        }
    }
    (sum, cs)
}

/// the other player's sums alone, for folds
#[inline(always)]
pub fn masses<const E: usize>(opp: &[Hand], r: &[V]) -> Sums<E> {
    let mut cs = [[Z; 52]; E];
    let at: [*mut V; E] = cs.each_mut().map(|c| c.as_mut_ptr());
    let mut sum = [Z; E];
    let nr = opp.len() + 1;
    assert!(r.len() >= E * nr - 1);
    for (p, h) in opp.iter().enumerate() {
        for k in 0..E {
            // SAFETY: as in `showdown`
            unsafe {
                let v = *r.get_unchecked(k * nr + p);
                sum[k] += v;
                *off_mut(at[k], h.a) += v;
                *off_mut(at[k], h.b) += v;
            }
        }
    }
    (sum, cs)
}

impl Group {
    /// the lanes' trees (None: the lane has none here), all fitting into the largest; nc classes of nb buckets
    pub fn new(trees: &[Option<&[N]>], risk: &Risk, nc: usize, nb: usize) -> Group {
        let nodes = trees.iter().flatten().max_by_key(|t| t.len()).unwrap().to_vec();
        let fits: Vec<Option<Fit>> = trees.iter().map(|t| t.map(|t| fit(t, &nodes).unwrap())).collect();
        let mut first = vec![0usize; nodes.len()];
        let mut ne = 0;
        for (i, nd) in nodes.iter().enumerate() { first[i] = ne; ne += nd.kids.len(); }
        let mut prev = vec![[ne; 2]; nodes.len()];
        for (i, nd) in nodes.iter().enumerate() {
            for (a, &kid) in nd.kids.iter().enumerate() { prev[kid] = prev[i]; prev[kid][nd.player] = first[i] + a; }
        }
        let (mut mask, mut even) = (vec![Z; ne], vec![Z; ne]);
        for (l, f) in fits.iter().enumerate().filter_map(|(l, f)| f.as_ref().map(|f| (l, f))) {
            for (i, acts) in f.act.iter().enumerate() {
                for &a in acts { let e = first[f.node[i]] + a; mask[e].0[l] = 1.0; even[e].0[l] = 1.0 / acts.len() as f32; }
            }
        }
        let mut passes = [vec![], vec![]];
        for (up, ps) in passes.iter_mut().enumerate() {
            let ps: &mut Vec<Pass> = ps;
            for (i, nd) in nodes.iter().enumerate() {
                let show = match nd.kind { K::Show | K::AllIn => true, K::Fold(_) => false, _ => continue };
                let mut leaf = Leaf { node: i, own: prev[i][up], win: Z, lose: Z };
                for (l, f) in fits.iter().enumerate() {
                    let Some(q) = f.as_ref().and_then(|f| f.node.iter().position(|&m| m == i)) else { continue };
                    let nd = &trees[l].unwrap()[q];
                    if let K::Fold(f) = nd.kind { leaf.win.0[l] = risk.fold(up, f, nd.c); }
                    else { let (w, s) = risk.show(up, nd.c[0].min(nd.c[1])); leaf.win.0[l] = w; leaf.lose.0[l] = s; }
                }
                let opp = prev[i][1 - up];
                let free = |p: &Pass| p.opp == opp && if show { p.show.is_none() } else { p.fold.is_none() };
                let k = ps.iter().position(free).unwrap_or_else(|| { ps.push(Pass { opp, show: None, fold: None }); ps.len() - 1 });
                if show { ps[k].show = Some(leaf); } else { ps[k].fold = Some(leaf); }
            }
            // alike next to each other: `walk` takes them in pairs
            ps.sort_by_key(|p| (p.show.is_some(), p.fold.is_some()));
        }
        let sig = (0..nc).flat_map(|_| even.iter().flat_map(|&u| std::iter::repeat_n(u, nb))).collect();
        Group {
            fit: fits, mask, even, first, prev, ne, passes,
            reg: vec![Z; nc * ne * nb], ssum: vec![Z; nc * ne * nb], sig,
            path: vec![V::all(1.0); nc * (ne + 1) * nb],
            val: vec![Z; nc * nodes.len() * nb], mass: vec![Z; nc * nb],
            held: None, free: vec![], play: vec![],
            nodes,
        }
    }

    /// hold a player to a model: s gives a hand's strengths now and later for a class and a bucket
    #[allow(clippy::too_many_arguments)]
    pub fn hold(&mut self, trees: &[Option<&[N]>], street: usize, player: usize, nc: usize, nb: usize, m: &crate::style::Mix, s: &dyn Fn(usize, usize) -> (f32, f32)) {
        self.held = Some(player);
        self.free = vec![V::all(1.0); self.ne];
        self.play = vec![Z; nc * self.ne * nb];
        let mut row = [0f32; 16];
        for (l, t) in trees.iter().enumerate() {
            let (Some(t), Some(q)) = (t, &self.fit[l]) else { continue };
            for (i, nd) in t.iter().enumerate().filter(|(_, nd)| nd.kind == K::Act && nd.player == player) {
                let e0 = self.first[q.node[i]];
                let free = m.free_at(street, nd);
                for &a in &q.act[i] { self.free[e0 + a].0[l] = free; }
                for c in 0..nc {
                    for b in 0..nb {
                        let (now, later) = s(c, b);
                        m.node(street, nd, now, later, &mut row[..nd.kids.len()]);
                        for (&a, &p) in q.act[i].iter().zip(&row) { self.play[(c * self.ne + e0 + a) * nb + b].0[l] = p * (1.0 - free); }
                    }
                    if m.slip > 0.0 {
                        for &a in &q.act[i] {
                            let by = &mut self.play[(c * self.ne + e0 + a) * nb..][..nb];
                            let mean = by.iter().map(|v| v.0[l]).sum::<f32>() / nb as f32;
                            for v in by { v.0[l] += m.slip * (mean - v.0[l]); }
                        }
                    }
                }
            }
        }
    }

    /// the average strategy of class c at node m for bucket b, lane l: its actions `acts`
    #[allow(clippy::too_many_arguments)]
    pub fn avg(&self, c: usize, nb: usize, m: usize, acts: &[usize], l: usize, b: usize, out: &mut [f32]) {
        let k = out.len();
        for (o, &a) in out.iter_mut().zip(acts) { *o = self.ssum[(c * self.ne + self.first[m] + a) * nb + b].0[l]; }
        normalize(out, k);
    }

    /// class c before its cards are walked: each player's strategy multiplied out along the tree, the sums cleared
    #[inline(always)]
    pub fn begin(&mut self, c: usize, nb: usize) {
        let ne = self.ne;
        let sig = &self.sig[c * ne * nb..(c + 1) * ne * nb];
        let path = &mut self.path[c * (ne + 1) * nb..(c + 1) * (ne + 1) * nb];
        for (i, nd) in self.nodes.iter().enumerate() {
            let from = self.prev[i][nd.player] * nb;
            let held = self.held == Some(nd.player);
            for a in 0..nd.kids.len() {
                let e = (self.first[i] + a) * nb;
                if held {
                    let free = self.free[self.first[i] + a];
                    let play = &self.play[c * ne * nb..(c + 1) * ne * nb];
                    for b in 0..nb { path[e + b] = path[from + b] * (play[e + b] + free * sig[e + b]); }
                    continue;
                }
                for b in 0..nb { path[e + b] = path[from + b] * sig[e + b]; }
            }
        }
        let nn = self.nodes.len();
        self.val[c * nn * nb..(c + 1) * nn * nb].fill(Z);
        self.mass[c * nb..(c + 1) * nb].fill(Z);
    }

    /// one river card of class c for player `up`: its values at the river's start by hand (`ro`), and at the leaves by
    /// bucket. rr: the other player's reach by its hands on the card, rm: `up`'s own
    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    pub fn walk<const M: bool>(&mut self, c: usize, nb: usize, up: usize, card: &Card, rr: &[V], rm: &[V], rb: &mut [V], x: &mut [V], ro: &mut [V]) {
        let (own, opp, su) = (&card.hands[up][..], &card.hands[1 - up][..], &card.start[up][..nb + 1]);
        let (rr, rm, ro) = (&rr[..opp.len()], &rm[..own.len()], &mut ro[..own.len()]);
        let mass = &mut self.mass[c * nb..(c + 1) * nb];
        for (b, m) in mass.iter_mut().enumerate() {
            let mut acc = Z;
            for &r in &rm[su[b] as usize..su[b + 1] as usize] { acc += r; }
            *m += acc;
        }
        ro.fill(Z);
        let (ne, nn) = (self.ne, self.nodes.len());
        let path = &self.path[c * (ne + 1) * nb..(c + 1) * (ne + 1) * nb];
        let val = &mut self.val[c * nn * nb..(c + 1) * nn * nb];
        let ps = &self.passes[up];
        let kind = |p: &Pass| (p.show.is_some(), p.fold.is_some());
        let mut i = 0;
        while i < ps.len() {
            let two = i + 1 < ps.len() && kind(&ps[i]) == kind(&ps[i + 1]);
            macro_rules! run { ($s:literal, $f:literal) => {
                if two { pass::<2, $s, $f, M>([&ps[i], &ps[i + 1]], nb, up, card, su, path, val, rr, rb, x, ro) }
                else { pass::<1, $s, $f, M>([&ps[i]], nb, up, card, su, path, val, rr, rb, x, ro) }
            } }
            match kind(&ps[i]) { (true, true) => run!(true, true), (true, false) => run!(true, false), _ => run!(false, true) }
            i += 1 + two as usize;
        }
    }

    /// class c after its cards: `up`'s values by bucket up the tree, its regrets, strategy sums and next strategy
    #[inline(always)]
    pub fn update(&mut self, c: usize, nb: usize, up: usize, t: f32, gamma: f32) {
        let (ne, nn) = (self.ne, self.nodes.len());
        let pos = V::all(t.powf(1.5) / (t.powf(1.5) + 1.0));
        let sw = V::all((t / (t + 1.0)).powf(gamma));
        let val = &mut self.val[c * nn * nb..(c + 1) * nn * nb];
        let (reg, ssum, sig) = (&mut self.reg[c * ne * nb..(c + 1) * ne * nb], &mut self.ssum[c * ne * nb..(c + 1) * ne * nb],
                                &mut self.sig[c * ne * nb..(c + 1) * ne * nb]);
        let path = &self.path[c * (ne + 1) * nb..(c + 1) * (ne + 1) * nb];
        let mass = &self.mass[c * nb..(c + 1) * nb];
        let held = (self.held == Some(up)).then(|| (&self.free, &self.play[c * ne * nb..(c + 1) * ne * nb]));
        for i in (0..nn).rev() {
            let nd = &self.nodes[i];
            if nd.kind != K::Act { continue; }
            let (lo, hi) = val.split_at_mut((i + 1) * nb);
            let v = &mut lo[i * nb..];
            let k = nd.kids.len();
            if nd.player != up {
                for &kid in &nd.kids { let kv = &hi[(kid - i - 1) * nb..(kid - i) * nb]; for b in 0..nb { v[b] += kv[b]; } }
                continue;
            }
            let e0 = self.first[i];
            let before = &path[self.prev[i][up] * nb..(self.prev[i][up] + 1) * nb];
            for b in 0..nb {
                let mut s = Z;
                for (a, &kid) in nd.kids.iter().enumerate() { s += sig[(e0 + a) * nb + b] * hi[(kid - i - 1) * nb + b]; }
                v[b] = s;
                if let Some((free, play)) = held {
                    let mut e = Z;
                    for (a, &kid) in nd.kids.iter().enumerate() {
                        let q = (e0 + a) * nb + b;
                        e += (play[q] + free[e0 + a] * sig[q]) * hi[(kid - i - 1) * nb + b];
                    }
                    v[b] = e;
                }
                let m = mass[b] * before[b];
                let mut tot = Z;
                for (a, &kid) in nd.kids.iter().enumerate() {
                    let q = (e0 + a) * nb + b;
                    ssum[q] = ssum[q] * sw + m * sig[q];
                    let (r, d) = (&mut reg[q], (hi[(kid - i - 1) * nb + b] - s) * self.mask[e0 + a]);
                    for l in 0..W { r.0[l] = (if r.0[l] > 0.0 { r.0[l] * pos.0[l] } else { r.0[l] * 0.5 }) + d.0[l]; }
                    tot += r.pos();
                }
                for a in 0..k {
                    let q = (e0 + a) * nb + b;
                    let (r, u) = (reg[q].pos(), self.even[e0 + a]);
                    for l in 0..W { sig[q].0[l] = if tot.0[l] > 0.0 { r.0[l] / tot.0[l] } else { u.0[l] }; }
                }
            }
        }
    }
}

/// E of the other player's edges with the same kinds of leaves behind them (S: a showdown, F: a fold), side by side
#[allow(clippy::too_many_arguments)]
#[inline(always)]
fn pass<const E: usize, const S: bool, const F: bool, const M: bool>(ps: [&Pass; E], nb: usize, up: usize, card: &Card, su: &[u16], path: &[V], val: &mut [V],
                                                                     rr: &[V], rb: &mut [V], x: &mut [V], ro: &mut [V]) {
    let (own, opp) = (&card.hands[up][..], &card.hands[1 - up][..]);
    let (no, nr) = (own.len(), opp.len() + 1);
    for (k, p) in ps.iter().enumerate() {
        let f = &path[p.opp * nb..(p.opp + 1) * nb];
        let out = &mut rb[k * nr..(k + 1) * nr];
        for ((d, &r), h) in out.iter_mut().zip(rr).zip(opp) { *d = r * f[h.bk as usize]; }
        out[nr - 1] = Z;
    }
    let none = Leaf { node: 0, own: 0, win: Z, lose: Z };
    let show: [&Leaf; E] = std::array::from_fn(|k| ps[k].show.as_ref().unwrap_or(&none));
    let fold: [&Leaf; E] = std::array::from_fn(|k| ps[k].fold.as_ref().unwrap_or(&none));
    let (win, lose, gain): ([V; E], [V; E], [V; E]) = (std::array::from_fn(|k| show[k].win), std::array::from_fn(|k| show[k].lose), std::array::from_fn(|k| fold[k].win));
    let (sum, cs) = if S { showdown::<E, M>(up, &card.ends, own, opp, rb, win, lose, x) } else { masses::<E>(opp, rb) };
    assert!(ro.len() == no && x.len() >= E * no && rb.len() >= E * nr && su[nb] as usize == no);
    for b in 0..nb {
        let (s, e) = (su[b] as usize, su[b + 1] as usize);
        if s >= e { continue; }
        let so: [V; E] = std::array::from_fn(|k| path[show[k].own * nb + b]);
        let fo: [V; E] = std::array::from_fn(|k| path[fold[k].own * nb + b]);
        let (mut sa, mut fa) = ([Z; E], [Z; E]);
        for p in s..e {
            // SAFETY: p is below su[nb], the number of own hands (checked above); `same` is at most the other list's
            // length, and rb has that slot; offsets as in `showdown`
            unsafe {
                let h = own.get_unchecked(p);
                let o = ro.get_unchecked_mut(p);
                let mut v = *o;
                for k in 0..E {
                    let t = sum[k] - *off(cs[k].as_ptr(), h.a) - *off(cs[k].as_ptr(), h.b);
                    if S {
                        let y = lose[k].nma::<M>(t, *x.get_unchecked(k * no + p));
                        sa[k] += y;
                        v = so[k].ma::<M>(y, v);
                    }
                    if F {
                        let y = gain[k] * (t + *rb.get_unchecked(k * nr + h.same as usize));
                        fa[k] += y;
                        v = fo[k].ma::<M>(y, v);
                    }
                }
                *o = v;
            }
        }
        for k in 0..E {
            if S { val[show[k].node * nb + b] += sa[k]; }
            if F { val[fold[k].node * nb + b] += fa[k]; }
        }
    }
}

