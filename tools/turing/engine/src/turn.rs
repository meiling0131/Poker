//! Turn re-solving: from a turn decision, with both players' ranges (from the blueprint and the hand's actions), the
//! real pot, stacks and bet sizes, solve the rest of the hand with every hand separate (no buckets) by vector-form
//! Discounted CFR: the rest of the turn with real sizes, then every river card with a coarse river (one bet size and
//! all in; the river is re-solved properly when it comes). Each iteration walks a few river cards (public chance
//! sampling), going through all 48 in a shuffled order, so every card is visited equally often.
//!
//! Values are chips times opponent reach, as in `resolve`. For a pair of hands 44 river cards are possible, so a turn
//! leaf's value is the sum over river cards of the river's value / 44, scaled by 48 / (cards walked) when sampling.
use crate::resolve::{SAct, Spec};
use crate::risk::Risk;
use crate::showdown::{Board, Sorted};
use std::sync::atomic::{AtomicBool, Ordering};
use crate::clock::Instant;
use std::time::Duration;

/// the regret update: predictive CFR+ when set, else Discounted CFR (for comparing them)
static PCFR: AtomicBool = AtomicBool::new(false);
pub fn use_pcfr(on: bool) { PCFR.store(on, Ordering::Relaxed); }

/// what a node is: Next(j): the turn's betting is over and river tree j follows; AllIn: it is over with a player all
/// in (a showdown over every river card); Show: a river showdown
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum K { Act, Fold(usize), Show, AllIn, Next(usize) }

#[derive(Clone, Debug)]
pub struct N {
    pub kind: K,
    pub player: usize,
    pub c: [f64; 2],          // chips in the pot this hand (totals)
    pub kids: Vec<usize>,
    pub acts: Vec<SAct>,
}

/// bet sizes for a betting round, as fractions of the pot: the first player's first bet (at the root), every other
/// bet, the first raise (a call plus this share of the pot after it); after that only all in
#[derive(Clone, Debug, PartialEq)]
pub struct Sizes { pub root: Vec<f64>, pub bets: Vec<f64>, pub raise: Vec<f64>, pub max_raises: u32, pub cap: f64,
                   /// raise-to amounts in chips for the decision itself, instead of the fractions (all in besides)
                   pub first: Vec<f64>,
                   /// a player who bets and raises (that share of the pot after a call) in one size of its own
                   pub their: Option<(usize, f64, f64)> }

impl Sizes {
    /// the turn: our bet in three sizes, the opponent's in one, one raise size, then all in
    pub fn turn() -> Sizes { Sizes { root: vec![0.33, 0.75, 1.25], bets: vec![0.75], raise: vec![0.8], max_raises: 3, cap: f64::INFINITY, first: vec![], their: None } }
    /// the river inside a turn solve: one bet size, then all in
    pub fn river() -> Sizes { Sizes { root: vec![0.75], bets: vec![0.75], raise: vec![], max_raises: 2, cap: f64::INFINITY, first: vec![], their: None } }
    /// a river re-solve (as `resolve`): three bet sizes, one raise size, then all in
    pub fn river_full() -> Sizes {
        Sizes { root: vec![0.33, 0.75, 1.25], bets: vec![0.33, 0.75, 1.25], raise: vec![0.8], max_raises: 3, cap: f64::INFINITY, first: vec![], their: None }
    }
    /// from "root/bets/raise/max[/cap]", fractions comma-separated, e.g. "0.33,0.75,1.25/0.75/0.8/3" (an empty list:
    /// "-"); cap: all in only when it is at most this share of the pot (after a call)
    pub fn parse(t: &str) -> Option<Sizes> {
        let f = |x: &str| -> Option<Vec<f64>> {
            if x == "-" { return Some(vec![]); }
            x.split(',').map(|v| v.trim().parse().ok()).collect()
        };
        let p: Vec<&str> = t.split('/').collect();
        if p.len() != 4 && p.len() != 5 { return None; }
        let cap = if p.len() == 5 { p[4].trim().parse().ok()? } else { f64::INFINITY };
        Some(Sizes { root: f(p[0])?, bets: f(p[1])?, raise: f(p[2])?, max_raises: p[3].trim().parse().ok()?, cap, first: vec![], their: None })
    }
}

/// one betting round, children after their parents; `nexts` gets the contributions at every turn leaf with chips
/// behind (a river follows)
#[allow(clippy::too_many_arguments)]
pub(crate) fn round(nodes: &mut Vec<N>, nexts: &mut Vec<[f64; 2]>, sz: &Sizes, river: bool, root: bool, p: usize, c: [f64; 2],
         bets: [f64; 2], stack: [f64; 2], opp_acted: bool, min_raise: f64, last_inc: f64, raises: u32) -> usize {
    let id = nodes.len();
    nodes.push(N { kind: K::Act, player: p, c, kids: vec![], acts: vec![] });
    let o = 1 - p;
    let to_call = (bets[o] - bets[p]).max(0.0);
    let behind = stack[p] - c[p];
    let mut kids = vec![];
    let mut acts = vec![];
    // the round is over with contributions c
    let end = |nodes: &mut Vec<N>, nexts: &mut Vec<[f64; 2]>, c: [f64; 2]| -> usize {
        let kind = if river {
            K::Show
        } else if c[0] >= stack[0] - 1e-9 || c[1] >= stack[1] - 1e-9 {
            K::AllIn
        } else {
            nexts.push(c);
            K::Next(nexts.len() - 1)
        };
        nodes.push(N { kind, player: p, c, kids: vec![], acts: vec![] });
        nodes.len() - 1
    };
    if to_call > 0.0 {
        nodes.push(N { kind: K::Fold(p), player: p, c, kids: vec![], acts: vec![] });
        kids.push(nodes.len() - 1);
        acts.push(SAct::Fold);
        let mut c2 = c;
        c2[p] += to_call.min(behind);
        kids.push(end(nodes, nexts, c2));
        acts.push(SAct::Call);
    } else if opp_acted {
        kids.push(end(nodes, nexts, c));
        acts.push(SAct::Check);
    } else {
        kids.push(round(nodes, nexts, sz, river, false, o, c, bets, stack, true, bets[p].max(0.0) + last_inc, last_inc, raises));
        acts.push(SAct::Check);
    }
    let opp_all_in = c[o] >= stack[o] - 1e-9;
    if !opp_all_in && behind > to_call && raises < sz.max_raises {
        let pot = c[0] + c[1];
        let max_to = bets[p] + behind;
        let own = sz.their.filter(|t| t.0 == p).map(|t| ([t.1], [t.2]));
        let mut tos: Vec<f64> = if to_call == 0.0 {
            own.as_ref().map_or(if root { &sz.root[..] } else { &sz.bets[..] }, |t| &t.0).iter().map(|f| bets[p] + f * pot).collect()
        } else if raises <= 1 {
            own.as_ref().filter(|_| !sz.raise.is_empty()).map_or(&sz.raise[..], |t| &t.1).iter().map(|f| bets[o] + f * (pot + to_call)).collect()
        } else {
            vec![]
        };
        let most = tos.iter().any(|&x| x >= 0.8 * max_to);       // a size that is most of the stack: all in stands for it
        tos.retain(|&x| x >= min_raise - 1e-9 && x < 0.8 * max_to);
        if root && !sz.first.is_empty() { tos = sz.first.iter().cloned().filter(|&x| x < max_to - 0.5).collect(); }
        // all in, unless it is a far bigger bet than the pot (then it is left out of the tree): the other can lose no more
        // than its own stack
        if most || max_to.min(stack[o] - c[o] + bets[o]) - bets[o] <= sz.cap * (pot + to_call) { tos.push(max_to); }
        tos.dedup_by(|a, b| (*a - *b).abs() < 0.5);
        for to in tos {
            let (mut c2, mut b2) = (c, bets);
            c2[p] += to - bets[p];
            b2[p] = to;
            let inc = (to - bets[o]).max(last_inc);
            kids.push(round(nodes, nexts, sz, river, false, o, c2, b2, stack, true, to + inc, inc, raises + 1));
            acts.push(SAct::Raise(to));
        }
    }
    nodes[id].kids = kids;
    nodes[id].acts = acts;
    id
}

/// the game from a turn decision: the turn's tree, a river tree after each of its leaves with chips behind, the
/// turn's hands and each river card's (vectors are indexed by position in these, in value order)
pub struct TurnGame {
    pub board: Vec<u8>,
    pub rem: Vec<u8>,         // the cards left: river card number -> card
    pub nodes: Vec<N>,
    pub rivers: Vec<Vec<N>>,
    pub ts: Sorted,           // the hands in the game on the turn
    pub pos: Vec<i16>,        // hand number -> position in ts, -1 if not in the game
    pub(crate) chance_weight: f32,
    pub rb: Vec<Sorted>,      // per river card, the hands in the game that miss it
    pub(crate) inv: Vec<Vec<u16>>, // [river card][river position] -> turn position
    pub risk: Risk,           // how the hand's ends are scored (plain chips by default)
}

impl TurnGame {
    /// board: the four cards; bb: the big blind in chips (the river's smallest bet)
    pub fn new(board: &[u8], spec: &Spec, bb: f64) -> TurnGame { Self::with_sizes(board, spec, bb, &Sizes::turn(), &Sizes::river()) }

    pub fn with_sizes(board: &[u8], spec: &Spec, bb: f64, turn: &Sizes, river: &Sizes) -> TurnGame {
        Self::build(board, spec, bb, turn, river, &|_| true)
    }

    /// only the hands (by hand number) that `keep` accepts: the rest are taken to have no reach for either player
    pub fn build(board: &[u8], spec: &Spec, bb: f64, turn: &Sizes, river: &Sizes, keep: &dyn Fn(usize) -> bool) -> TurnGame {
        assert_eq!(board.len(), 4);
        Self::sampled(board, spec, bb, turn, river, keep, 0, true)
    }

    /// `build` without the hands on every river card (`rb`), for a solver that ranks them itself (`vturn`)
    pub fn light(board: &[u8], spec: &Spec, bb: f64, turn: &Sizes, river: &Sizes, keep: &dyn Fn(usize) -> bool) -> TurnGame {
        assert_eq!(board.len(), 4);
        Self::sampled(board, spec, bb, turn, river, keep, 0, false)
    }

    // A flop solve compresses the next two streets into a sampled runout
    // followed by one betting round. Each remaining card appears twice.
    pub(crate) fn sampled(board: &[u8], spec: &Spec, bb: f64, turn: &Sizes, river: &Sizes,
                          keep: &dyn Fn(usize) -> bool, seed: u64, hands: bool) -> TurnGame {
        assert!(matches!(board.len(), 3 | 4));
        let (mut nodes, mut nexts) = (vec![], vec![]);
        round(&mut nodes, &mut nexts, turn, false, true, spec.to_act, spec.c, spec.bets, spec.stack, spec.opp_acted,
              spec.min_raise, spec.last_inc, spec.raises);
        let rivers = nexts.iter().map(|&c| {
            let (mut rn, mut none) = (vec![], vec![]);
            // the big blind (player 0) acts first after the flop
            round(&mut rn, &mut none, river, true, true, 0, c, [0.0; 2], spec.stack, false, bb, bb, 0);
            rn
        }).collect();
        let ts = Sorted::subset(&Board::new(board), keep);
        let mut pos = vec![-1i16; crate::cards::NH];
        for (p, &h) in ts.hidx.iter().enumerate() { pos[h as usize] = p as i16; }
        let used = crate::cards::mask(board);
        let (mut rb, mut inv) = (vec![], vec![]);
        let mut rem: Vec<u8> = (0..52).filter(|c| used >> c & 1 == 0).collect();
        let mut full = [0u8; 5];
        full[..board.len()].copy_from_slice(board);
        let chance_weight = if board.len() == 3 {
            let mut x = seed | 1;
            for i in (1..rem.len()).rev() {
                x ^= x << 13; x ^= x >> 7; x ^= x << 17;
                rem.swap(i, x as usize % (i + 1));
            }
            // Each pair has inclusion probability 49/C(49,2). Condition on
            // the two private hands leaving C(45,2) compatible runouts.
            24.0 / 990.0
        } else { 1.0 / 44.0 };
        for (i, &r) in rem.iter().enumerate().filter(|_| hands) {
            if board.len() == 3 { full[3] = rem[(i + 1) % rem.len()]; }
            full[4] = r;
            let s = Sorted::subset(&Board::new(&full), |h| pos[h] >= 0);
            inv.push(s.hidx.iter().map(|&h| pos[h as usize] as u16).collect());
            rb.push(s);
        }
        TurnGame { board: board.to_vec(), rem, nodes, rivers, ts, pos, rb, inv, chance_weight, risk: Risk::default() }
    }

    /// the solver's state in bytes, as `Solver::new` allocates it (regrets and strategy sums on the turn; regrets,
    /// current strategies and sums for every river tree and card)
    pub fn solver_bytes(&self) -> usize {
        let nt = self.ts.n;
        let turn: usize = self.nodes.iter().map(|x| x.kids.len()).sum::<usize>() * nt * 2;
        let river: usize = self.rivers.iter().map(|tree| {
            let edges: usize = tree.iter().map(|x| x.kids.len()).sum();
            self.rb.iter().map(|b| edges * b.n * 3).sum::<usize>()
        }).sum();
        4 * (turn + river)
    }

    pub fn river_nodes(&self) -> usize { self.rivers.iter().map(|r| r.len()).sum::<usize>() * self.rb.len() }

    /// the most hands on any river card
    pub(crate) fn river_max(&self) -> usize { self.rb.iter().map(|b| b.n).max().unwrap_or(0) }
}

/// regret matching of one node into `s`; both laid out [action * n + hand]; `tot` scratch of n
#[inline]
fn matching(r: &[f32], s: &mut [f32], n: usize, k: usize, tot: &mut [f32]) {
    let tot = &mut tot[..n];
    tot.fill(0.0);
    for a in 0..k {
        for (t, &x) in tot.iter_mut().zip(&r[a * n..a * n + n]) { *t += x.max(0.0); }
    }
    for t in tot.iter_mut() { *t = if *t > 0.0 { 1.0 / *t } else { 0.0 }; }
    let u = 1.0 / k as f32;
    for a in 0..k {
        for ((o, &x), &it) in s[a * n..a * n + n].iter_mut().zip(&r[a * n..a * n + n]).zip(tot.iter()) {
            *o = if it > 0.0 { x.max(0.0) * it } else { u };
        }
    }
}

/// the DCFR update of a node where the updated player p acts: its regrets (positive ones times t^1.5/(t^1.5+1),
/// negative ones halved), its strategy sum weighted (t/(t+1))^2, its value from its children's
#[allow(clippy::too_many_arguments)]
#[inline]
fn act_update(t: f32, p: usize, n: usize, kids: &[usize], sig: &mut [f32], reg: &mut [f32], ssum: &mut [f32], reach_p: &[f32],
              val: &mut [[Vec<f32>; 2]], i: usize, vp: &mut [f32], tot: &mut [f32]) {
    let vp = &mut vp[..n];
    vp.fill(0.0);
    for (a, &kid) in kids.iter().enumerate() {
        for ((v, &sg), &c) in vp.iter_mut().zip(&sig[a * n..a * n + n]).zip(&val[kid][p][..n]) { *v += sg * c; }
    }
    if PCFR.load(Ordering::Relaxed) {
        // predictive CFR+ (Farina, Kroer & Sandholm 2021): regrets floored at zero, the next strategy from the
        // regrets plus the last instantaneous regret as a prediction, strategies averaged with weight t^2
        let sw = ((t - 1.0) / t).powi(2);
        let tot = &mut tot[..n];
        tot.fill(0.0);
        for (a, &kid) in kids.iter().enumerate() {
            let cvp = &val[kid][p][..n];
            let (rg, sg, ss) = (&mut reg[a * n..a * n + n], &mut sig[a * n..a * n + n], &mut ssum[a * n..a * n + n]);
            for h in 0..n {
                let inst = cvp[h] - vp[h];
                ss[h] = ss[h] * sw + reach_p[h] * sg[h];
                let r = (rg[h] + inst).max(0.0);
                rg[h] = r;
                let q = (r + inst).max(0.0);
                sg[h] = q;
                tot[h] += q;
            }
        }
        let u = 1.0 / kids.len() as f32;
        for a in 0..kids.len() {
            for (o, &tt) in sig[a * n..a * n + n].iter_mut().zip(tot.iter()) { *o = if tt > 0.0 { *o / tt } else { u }; }
        }
        val[i][p][..n].copy_from_slice(vp);
        return;
    }
    let pos = t.powf(1.5) / (t.powf(1.5) + 1.0);
    let sw = (t / (t + 1.0)).powi(2);
    for (a, &kid) in kids.iter().enumerate() {
        let cvp = &val[kid][p][..n];
        for ((r, &c), &v) in reg[a * n..a * n + n].iter_mut().zip(cvp).zip(vp.iter()) {
            *r = if *r > 0.0 { *r * pos } else { *r * 0.5 } + (c - v);
        }
        for ((s, &rp), &sg) in ssum[a * n..a * n + n].iter_mut().zip(&reach_p[..n]).zip(&sig[a * n..a * n + n]) {
            *s = *s * sw + rp * sg;
        }
    }
    val[i][p][..n].copy_from_slice(vp);
    // the strategy for the next walk (the other player's regrets do not change meanwhile)
    matching(reg, sig, n, kids.len(), tot);
}

/// player p's value at a node where the other player acts: the sum of its children's (their reach is in them)
#[inline]
fn opp_node(p: usize, n: usize, kids: &[usize], val: &mut [[Vec<f32>; 2]], i: usize, vp: &mut [f32]) {
    let vp = &mut vp[..n];
    vp.copy_from_slice(&val[kids[0]][p][..n]);
    for &kid in &kids[1..] {
        for (v, &c) in vp.iter_mut().zip(&val[kid][p][..n]) { *v += c; }
    }
    val[i][p][..n].copy_from_slice(vp);
}

/// per-hand scratch for one tree walk
struct Walk {
    reach: Vec<[Vec<f32>; 2]>,
    val: Vec<[Vec<f32>; 2]>,
    sig: Vec<Vec<f32>>,
}

impl Walk {
    fn new(nodes: &[N], n: usize) -> Walk {
        Walk {
            reach: vec![[vec![0f32; n], vec![0f32; n]]; nodes.len()],
            val: vec![[vec![0f32; n], vec![0f32; n]]; nodes.len()],
            sig: uniform(nodes, n),
        }
    }
}

/// every node's strategy uniform (what regret matching gives before any regret)
fn uniform(nodes: &[N], n: usize) -> Vec<Vec<f32>> {
    nodes.iter().map(|x| if x.kids.is_empty() { vec![] } else { vec![1.0 / x.kids.len() as f32; n * x.kids.len()] }).collect()
}

/// reach down a tree from the root's (already in reach[0]) by the strategies in sig
fn reach_down(nodes: &[N], reach: &mut [[Vec<f32>; 2]], sig: &[Vec<f32>], n: usize) {
    for i in 0..nodes.len() {
        if nodes[i].kind != K::Act { continue; }
        let p = nodes[i].player;
        for (a, &kid) in nodes[i].kids.iter().enumerate() {
            let (x, y) = reach.split_at_mut(kid);
            let (src, dst) = (&x[i], &mut y[0]);
            dst[1 - p][..n].copy_from_slice(&src[1 - p][..n]);
            for ((d, &r), &sg) in dst[p][..n].iter_mut().zip(&src[p][..n]).zip(&sig[i][a * n..a * n + n]) { *d = r * sg; }
        }
    }
}

/// a river tree's regrets, current strategies and strategy sums for one river card, and each player's updates there
struct RiverState { reg: Vec<Vec<f32>>, sig: Vec<Vec<f32>>, ssum: Vec<Vec<f32>>, visits: [u32; 2] }

impl RiverState {
    fn new(nodes: &[N], n: usize) -> RiverState {
        RiverState {
            reg: nodes.iter().map(|x| vec![0f32; n * x.kids.len()]).collect(),
            sig: uniform(nodes, n),
            ssum: nodes.iter().map(|x| vec![0f32; n * x.kids.len()]).collect(),
            visits: [0; 2],
        }
    }
}

pub struct Solver {
    pub it: usize,
    reg: Vec<Vec<f32>>,
    ssum: Vec<Vec<f32>>,
    tw: Walk,
    rs: Vec<Vec<RiverState>>,  // [river tree][river card]
    rw: Vec<Walk>,             // per river tree
    order: Vec<usize>,         // river cards, shuffled; walked cyclically
    sd: Vec<f32>,
    gr: [Vec<f32>; 2],
    vp: Vec<f32>,
}

impl Solver {
    pub fn new(g: &TurnGame, seed: u64) -> Solver {
        let nt = g.ts.n;
        let nr = g.river_max();
        let nc = g.rb.len();
        let mut order: Vec<usize> = (0..nc).collect();
        let mut x = seed | 1;
        for i in (1..nc).rev() {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            order.swap(i, (x % (i as u64 + 1)) as usize);
        }
        let big = nt.max(nr);
        Solver {
            it: 0,
            reg: g.nodes.iter().map(|x| vec![0f32; nt * x.kids.len()]).collect(),
            ssum: g.nodes.iter().map(|x| vec![0f32; nt * x.kids.len()]).collect(),
            tw: Walk::new(&g.nodes, nt),
            rs: g.rivers.iter().map(|tree| g.rb.iter().map(|b| RiverState::new(tree, b.n)).collect()).collect(),
            rw: g.rivers.iter().map(|tree| Walk::new(tree, nr)).collect(),
            order,
            sd: vec![0f32; big],
            gr: [vec![0f32; nr], vec![0f32; nr]],
            vp: vec![0f32; big],
        }
    }

    /// one iteration walking `cards` river cards; the players' regrets and strategies are updated in turn
    /// (alternating updates: player 1 on odd iterations, 0 on even ones)
    pub fn iterate(&mut self, g: &TurnGame, ranges: [&[f32]; 2], cards: usize) {
        self.it += 1;
        let up = self.it % 2;
        let t = self.it.div_ceil(2) as f32;   // that player's updates so far
        let nt = g.ts.n;
        let nc = g.rb.len();
        let cards = cards.clamp(1, nc);
        // both players' updates of a round walk the same river cards (else one player's would never see some)
        let start = (self.it - 1) / 2 * cards;
        let pick: Vec<usize> = (0..cards).map(|q| self.order[(start + q) % nc]).collect();
        let w = nc as f32 * g.chance_weight / cards as f32;
        self.tw.reach[0][0][..nt].copy_from_slice(ranges[0]);
        self.tw.reach[0][1][..nt].copy_from_slice(ranges[1]);
        reach_down(&g.nodes, &mut self.tw.reach, &self.tw.sig, nt);
        for i in (0..g.nodes.len()).rev() {
            let nd = &g.nodes[i];
            match nd.kind {
                K::Fold(f) => {
                    g.ts.fold(&self.tw.reach[i][1 - up], g.risk.fold(up, f, nd.c), &mut self.tw.val[i][up]);
                }
                K::Show => unreachable!("the turn has no showdown"),
                K::AllIn => {
                    let (win, lose) = g.risk.show(up, nd.c[0].min(nd.c[1]));
                    self.tw.val[i][up][..nt].fill(0.0);
                    for &ri in &pick {
                        let (b, inv) = (&g.rb[ri], &g.inv[ri]);
                        let opp = &self.tw.reach[i][1 - up];
                        for (d, &v) in self.gr[0][..b.n].iter_mut().zip(inv) { *d = opp[v as usize]; }
                        b.showdown2(&self.gr[0], win * w, lose * w, &mut self.sd);
                        let out = &mut self.tw.val[i][up];
                        for (&y, &v) in self.sd[..b.n].iter().zip(inv) { out[v as usize] += y; }
                    }
                }
                K::Next(j) => {
                    self.tw.val[i][up][..nt].fill(0.0);
                    for &ri in &pick {
                        let (b, inv) = (&g.rb[ri], &g.inv[ri]);
                        let nr = b.n;
                        for x in 0..2 {
                            let src = &self.tw.reach[i][x];
                            for (d, &v) in self.gr[x][..nr].iter_mut().zip(inv) { *d = src[v as usize]; }
                        }
                        let st = &mut self.rs[j][ri];
                        st.visits[up] += 1;
                        let rw = &mut self.rw[j];
                        river_pass(&g.rivers[j], b, st, rw, [&self.gr[0], &self.gr[1]], up, &mut self.vp, &mut self.sd, &g.risk);
                        let (out, rv) = (&mut self.tw.val[i][up], &rw.val[0][up]);
                        for (&y, &v) in rv[..nr].iter().zip(inv) { out[v as usize] += w * y; }
                    }
                }
                K::Act if nd.player == up => {
                    let reach_p = std::mem::take(&mut self.tw.reach[i][up]);
                    act_update(t, up, nt, &nd.kids, &mut self.tw.sig[i], &mut self.reg[i], &mut self.ssum[i], &reach_p,
                               &mut self.tw.val, i, &mut self.vp, &mut self.sd);
                    self.tw.reach[i][up] = reach_p;
                }
                K::Act => opp_node(up, nt, &nd.kids, &mut self.tw.val, i, &mut self.vp),
            }
        }
    }

    /// the turn root's average strategy, [turn position][action]
    pub fn root(&self, g: &TurnGame) -> Vec<Vec<f32>> {
        let (k, n) = (g.nodes[0].kids.len(), g.ts.n);
        (0..n).map(|h| avg_row(&(0..k).map(|a| self.ssum[0][a * n + h]).collect::<Vec<f32>>())).collect()
    }
}

fn avg_row(row: &[f32]) -> Vec<f32> {
    let tot: f32 = row.iter().sum();
    row.iter().map(|&x| if tot > 0.0 { x / tot } else { 1.0 / row.len() as f32 }).collect()
}

/// one walk of a river tree for one river card, updating player `up`: strategies from the regrets, reach down from
/// the root's, up's values up, its regrets and strategy sums updated (its updates on this card as DCFR's t); up's
/// root values in w.val[0][up]
#[allow(clippy::too_many_arguments)]
fn river_pass(nodes: &[N], b: &Sorted, st: &mut RiverState, w: &mut Walk, root: [&[f32]; 2], up: usize, vp: &mut [f32],
              tot: &mut [f32], risk: &Risk) {
    let n = b.n;
    let t = st.visits[up] as f32;
    w.reach[0][0][..n].copy_from_slice(&root[0][..n]);
    w.reach[0][1][..n].copy_from_slice(&root[1][..n]);
    reach_down(nodes, &mut w.reach, &st.sig, n);
    for i in (0..nodes.len()).rev() {
        let nd = &nodes[i];
        match nd.kind {
            K::Fold(f) => b.fold(&w.reach[i][1 - up], risk.fold(up, f, nd.c), &mut w.val[i][up]),
            K::Show => {
                let (win, lose) = risk.show(up, nd.c[0].min(nd.c[1]));
                b.showdown2(&w.reach[i][1 - up], win, lose, &mut w.val[i][up]);
            }
            K::Act if nd.player == up => {
                let reach_p = std::mem::take(&mut w.reach[i][up]);
                act_update(t, up, n, &nd.kids, &mut st.sig[i], &mut st.reg[i], &mut st.ssum[i], &reach_p, &mut w.val, i, vp, tot);
                w.reach[i][up] = reach_p;
            }
            K::Act => opp_node(up, n, &nd.kids, &mut w.val, i, vp),
            K::AllIn | K::Next(_) => unreachable!("a river tree ends in folds and showdowns"),
        }
    }
}

/// solve within the budget (at least `min_iters` iterations if they fit in 1.5 budgets, at most `max_iters`), walking `cards` river cards per
/// iteration; the root's average strategy for every turn position, and the iterations run
pub fn solve(g: &TurnGame, ranges: [&[f32]; 2], cards: usize, min_iters: usize, max_iters: usize, budget: Duration,
             seed: u64) -> (Vec<Vec<f32>>, usize) {
    let s = solve_run(g, ranges, cards, min_iters, max_iters, budget, seed);
    (s.root(g), s.it)
}

/// `solve`, the solver itself back (for its average strategies everywhere, or a best response to them)
pub fn solve_run(g: &TurnGame, ranges: [&[f32]; 2], cards: usize, min_iters: usize, max_iters: usize, budget: Duration,
                 seed: u64) -> Solver {
    let mut s = Solver::new(g, seed);
    let start = Instant::now();
    while s.it < max_iters && go_on(s.it, min_iters, start.elapsed(), budget) { s.iterate(g, ranges, cards); }
    s
}

/// whether a solve runs another iteration: within the budget, or short of `min_iters` and within half as much again
/// (a slow machine gets fewer iterations, never an unbounded wait)
fn go_on(it: usize, min_iters: usize, elapsed: Duration, budget: Duration) -> bool {
    elapsed < budget || (it < min_iters && elapsed < budget * 3 / 2)
}

/// what each player gains by best-responding to the other's average strategy (every river card walked), in chips
/// per unit of joint range, as `resolve::best_response`; their sum is the profile's exploitability
pub fn best_response(g: &TurnGame, ranges: [&[f32]; 2], s: &Solver) -> [f64; 2] {
    let nt = g.ts.n;
    let mut out = [0f64; 2];
    let (mut t, mut sd) = (vec![0f32; 1400], vec![0f32; 1400]);
    for x in 0..2 {
        let o = 1 - x;
        // the opponent's reach on the turn from its average strategy
        let mut ro = vec![vec![0f32; nt]; g.nodes.len()];
        ro[0].copy_from_slice(ranges[o]);
        for i in 0..g.nodes.len() {
            let nd = &g.nodes[i];
            if nd.kind != K::Act { continue; }
            let k = nd.kids.len();
            for (a, &kid) in nd.kids.iter().enumerate() {
                for h in 0..nt {
                    let p = if nd.player == o { s.ssum_avg(i, h, a, k, nt) } else { 1.0 };
                    ro[kid][h] = ro[i][h] * p;
                }
            }
        }
        let mut v = vec![vec![0f32; nt]; g.nodes.len()];
        for i in (0..g.nodes.len()).rev() {
            let nd = &g.nodes[i];
            match nd.kind {
                K::Fold(f) => {
                    let loss = nd.c[f] as f32;
                    g.ts.fold(&ro[i], if x == f { -loss } else { loss }, &mut v[i]);
                }
                K::AllIn => {
                    let cm = nd.c[0].min(nd.c[1]) as f32 * g.chance_weight;
                    for ri in 0..g.rb.len() {
                        let (b, inv) = (&g.rb[ri], &g.inv[ri]);
                        let gr: Vec<f32> = inv.iter().map(|&q| ro[i][q as usize]).collect();
                        b.showdown(&gr, cm, &mut sd);
                        for q in 0..b.n { v[i][inv[q] as usize] += sd[q]; }
                    }
                }
                K::Next(j) => {
                    for ri in 0..g.rb.len() {
                        let (b, inv) = (&g.rb[ri], &g.inv[ri]);
                        let gr: Vec<f32> = inv.iter().map(|&q| ro[i][q as usize]).collect();
                        let rv = river_br(&g.rivers[j], b, &s.rs[j][ri], x, &gr);
                        for q in 0..b.n { v[i][inv[q] as usize] += rv[q] * g.chance_weight; }
                    }
                }
                K::Act => {
                    let mine = nd.player == x;
                    for h in 0..nt {
                        let mut acc = if mine { f32::MIN } else { 0.0 };
                        for &kid in &nd.kids { if mine { acc = acc.max(v[kid][h]); } else { acc += v[kid][h]; } }
                        v[i][h] = acc;
                    }
                }
                K::Show => unreachable!(),
            }
        }
        g.ts.fold(ranges[o], 1.0, &mut t);
        let joint: f64 = (0..nt).map(|h| ranges[x][h] as f64 * t[h] as f64).sum();
        out[x] = (0..nt).map(|h| ranges[x][h] as f64 * v[0][h] as f64).sum::<f64>() / joint.max(1e-12);
    }
    out
}

impl Solver {
    #[inline]
    fn ssum_avg(&self, i: usize, h: usize, a: usize, k: usize, n: usize) -> f32 {
        let tot: f32 = (0..k).map(|b| self.ssum[i][b * n + h]).sum();
        if tot > 0.0 { self.ssum[i][a * n + h] / tot } else { 1.0 / k as f32 }
    }
}

/// player x's best-response values on one river tree and card, against the other's average strategy there
fn river_br(nodes: &[N], b: &Sorted, st: &RiverState, x: usize, opp_root: &[f32]) -> Vec<f32> {
    let n = b.n;
    let o = 1 - x;
    let mut ro = vec![vec![0f32; n]; nodes.len()];
    ro[0].copy_from_slice(opp_root);
    for i in 0..nodes.len() {
        let nd = &nodes[i];
        if nd.kind != K::Act { continue; }
        let k = nd.kids.len();
        for (a, &kid) in nd.kids.iter().enumerate() {
            for h in 0..n {
                let p = if nd.player == o {
                    let tot: f32 = (0..k).map(|b| st.ssum[i][b * n + h]).sum();
                    if tot > 0.0 { st.ssum[i][a * n + h] / tot } else { 1.0 / k as f32 }
                } else { 1.0 };
                ro[kid][h] = ro[i][h] * p;
            }
        }
    }
    let mut v = vec![vec![0f32; n]; nodes.len()];
    for i in (0..nodes.len()).rev() {
        let nd = &nodes[i];
        match nd.kind {
            K::Fold(f) => {
                let loss = nd.c[f] as f32;
                b.fold(&ro[i], if x == f { -loss } else { loss }, &mut v[i]);
            }
            K::Show => b.showdown(&ro[i], nd.c[0].min(nd.c[1]) as f32, &mut v[i]),
            K::Act => {
                let mine = nd.player == x;
                for h in 0..n {
                    let mut acc = if mine { f32::MIN } else { 0.0 };
                    for &kid in &nd.kids { if mine { acc = acc.max(v[kid][h]); } else { acc += v[kid][h]; } }
                    v[i][h] = acc;
                }
            }
            K::AllIn | K::Next(_) => unreachable!(),
        }
    }
    std::mem::take(&mut v[0])
}

/// a river decision solved on its own (as `resolve`, faster): the tree from the decision, the board's hands in the
/// game (vectors indexed by position in value order)
pub struct RiverGame {
    pub nodes: Vec<N>,
    pub b: Sorted,
    pub pos: Vec<i16>,        // hand number -> position in b, -1 if not in the game
    pub risk: Risk,           // how the hand's ends are scored (plain chips by default)
}

impl RiverGame {
    /// only the hands (by hand number) that `keep` accepts: the rest are taken to have no reach for either player
    pub fn build(board: &[u8], spec: &Spec, sz: &Sizes, keep: &dyn Fn(usize) -> bool) -> RiverGame {
        assert_eq!(board.len(), 5);
        let (mut nodes, mut none) = (vec![], vec![]);
        round(&mut nodes, &mut none, sz, true, true, spec.to_act, spec.c, spec.bets, spec.stack, spec.opp_acted,
              spec.min_raise, spec.last_inc, spec.raises);
        let b = Sorted::subset(&Board::new(board), keep);
        let mut pos = vec![-1i16; crate::cards::NH];
        for (p, &h) in b.hidx.iter().enumerate() { pos[h as usize] = p as i16; }
        RiverGame { nodes, b, pos, risk: Risk::default() }
    }
}

/// a river solve in progress: regrets and strategy sums, one player updated per iteration
pub struct RiverSolver { pub it: usize, st: RiverState, w: Walk, vp: Vec<f32>, tot: Vec<f32> }

impl RiverSolver {
    pub fn new(g: &RiverGame) -> RiverSolver {
        let n = g.b.n;
        RiverSolver { it: 0, st: RiverState::new(&g.nodes, n), w: Walk::new(&g.nodes, n), vp: vec![0f32; n], tot: vec![0f32; n] }
    }

    pub fn iterate(&mut self, g: &RiverGame, ranges: [&[f32]; 2]) {
        self.it += 1;
        let up = self.it % 2;
        self.st.visits[up] += 1;
        river_pass(&g.nodes, &g.b, &mut self.st, &mut self.w, ranges, up, &mut self.vp, &mut self.tot, &g.risk);
    }

    /// the root's average strategy, [position][action]
    pub fn root(&self, g: &RiverGame) -> Vec<Vec<f32>> {
        let (k, n) = (g.nodes[0].kids.len(), g.b.n);
        (0..n).map(|h| avg_row(&(0..k).map(|a| self.st.ssum[0][a * n + h]).collect::<Vec<f32>>())).collect()
    }

    /// the average strategy at node `i` for position `p` (uniform where nothing accumulated)
    pub fn avg(&self, g: &RiverGame, i: usize, p: usize) -> Vec<f32> {
        let (k, n) = (g.nodes[i].kids.len(), g.b.n);
        avg_row(&(0..k).map(|a| self.st.ssum[i][a * n + p]).collect::<Vec<f32>>())
    }

    /// what each player gains by best-responding to the other's average strategy, per unit of joint range
    pub fn best_response(&self, g: &RiverGame, ranges: [&[f32]; 2]) -> [f64; 2] {
        let n = g.b.n;
        let mut t = vec![0f32; n];
        let mut out = [0f64; 2];
        for x in 0..2 {
            let v = river_br(&g.nodes, &g.b, &self.st, x, ranges[1 - x]);
            g.b.fold(ranges[1 - x], 1.0, &mut t);
            let joint: f64 = (0..n).map(|h| ranges[x][h] as f64 * t[h] as f64).sum();
            out[x] = (0..n).map(|h| ranges[x][h] as f64 * v[h] as f64).sum::<f64>() / joint.max(1e-12);
        }
        out
    }
}

/// solve a river decision within the budget (at least `min_iters` iterations if they fit in 1.5 budgets, at most
/// `max_iters`; each updates one player): the root's average strategy for every position, and the iterations run
pub fn river_solve(g: &RiverGame, ranges: [&[f32]; 2], min_iters: usize, max_iters: usize, budget: Duration) -> (Vec<Vec<f32>>, usize) {
    let mut s = RiverSolver::new(g);
    let start = Instant::now();
    while s.it < max_iters && go_on(s.it, min_iters, start.elapsed(), budget) { s.iterate(g, ranges); }
    (s.root(g), s.it)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec_100bb_turn() -> (Vec<u8>, Spec, f64) {
        // a raised pot: 6 big blinds each before the turn, 100 big blind stacks; the big blind (0) to act first
        let bb = 10.0;
        let board = vec![0u8, 14, 28, 45];          // 2c 3d 4h 8s, say: any four distinct cards
        let spec = Spec { to_act: 0, c: [60.0, 60.0], bets: [0.0, 0.0], stack: [1000.0, 1000.0], opp_acted: false,
                          min_raise: bb, last_inc: bb, raises: 0 };
        (board, spec, bb)
    }

    fn uniform(g: &TurnGame) -> [Vec<f32>; 2] { [vec![1f32; g.ts.n], vec![1f32; g.ts.n]] }

    #[test]
    fn tree_is_consistent() {
        let (board, spec, bb) = spec_100bb_turn();
        let g = TurnGame::new(&board, &spec, bb);
        assert_eq!(g.ts.n, 1128);
        assert_eq!(g.rb.len(), 48);
        assert!(g.rb.iter().all(|b| b.n == 1081));
        // children come after their parents; contributions never shrink; leaves with chips behind have river trees
        for (i, nd) in g.nodes.iter().enumerate() {
            for &k in &nd.kids {
                assert!(k > i);
                let kc = g.nodes[k].c;
                assert!(kc[0] >= nd.c[0] - 1e-9 && kc[1] >= nd.c[1] - 1e-9);
            }
            if let K::Next(j) = nd.kind {
                assert!(j < g.rivers.len());
                assert!((nd.c[0] - nd.c[1]).abs() < 1e-6, "a river starts with the bets matched");
                assert_eq!(g.rivers[j][0].c, nd.c);
            }
            if nd.kind == K::AllIn { assert!(nd.c[0] >= 1000.0 - 1e-6 || nd.c[1] >= 1000.0 - 1e-6); }
        }
        let leaves = g.nodes.iter().filter(|x| matches!(x.kind, K::Next(_))).count();
        eprintln!("turn nodes {}, river trees {}, river nodes per card {}", g.nodes.len(), leaves,
                  g.rivers.iter().map(|r| r.len()).sum::<usize>());
    }

    #[test]
    fn a_bet_of_most_of_the_stack_is_all_in_whatever_the_limit() {
        let acts = |stack: f64, cap: f64| {
            let (board, spec, bb) = spec_100bb_turn();
            let spec = Spec { to_act: 1, opp_acted: true, stack: [stack; 2], ..spec };
            let s = Sizes { their: Some((1, 2.0, 1.0)), cap, ..Sizes::turn() };
            TurnGame::with_sizes(&board, &spec, bb, &s, &Sizes::river()).nodes[0].acts.clone()
        };
        // it bets two pots, 240, with 290 or 940 behind
        assert_eq!(acts(350.0, 2.0), [SAct::Check, SAct::Raise(290.0)]);
        assert_eq!(acts(1000.0, 2.0), [SAct::Check, SAct::Raise(240.0)]);
        assert_eq!(acts(1000.0, f64::INFINITY), [SAct::Check, SAct::Raise(240.0), SAct::Raise(940.0)]);
    }

    #[test]
    fn an_all_in_is_as_large_as_the_shorter_stack() {
        // the pot is 120: is there an all in for player 0, who has put in 60 of its chips?
        let all_in = |stack: [f64; 2]| {
            let (board, spec, bb) = spec_100bb_turn();
            let g = TurnGame::with_sizes(&board, &Spec { stack, ..spec }, bb, &Sizes { cap: 2.0, ..Sizes::turn() }, &Sizes::river());
            g.nodes[0].acts.contains(&SAct::Raise(stack[0] - 60.0))
        };
        assert!(!all_in([1000.0, 1000.0]));
        assert!(!all_in([1000.0, 400.0]));
        assert!(all_in([1000.0, 260.0]), "the other can lose 200 more, under two pots");
        assert!(all_in([260.0, 1000.0]));
    }

    #[test]
    fn a_player_with_sizes_of_its_own() {
        let (board, spec, bb) = spec_100bb_turn();
        let own = |s: Sizes| Sizes { their: Some((1, 0.4, 0.3)), ..s };
        let g = TurnGame::with_sizes(&board, &spec, bb, &own(Sizes::turn()), &own(Sizes::river()));
        let (mut bets, mut raises) = (0, 0);
        for nd in g.nodes.iter().chain(g.rivers.iter().flatten()).filter(|n| n.player == 1 && n.kind == K::Act) {
            let owed = nd.c[0] - nd.c[1];
            let to: Vec<f64> = nd.acts.iter().zip(&nd.kids).filter(|(a, _)| matches!(a, SAct::Raise(_))).map(|(_, &k)| k).map(|k| if g.nodes.iter().any(|x| std::ptr::eq(x, nd)) { g.nodes[k].c[1] } else { 0.0 }).collect();
            if to.is_empty() || to[0] == 0.0 { continue; }
            let size = (to[0] - nd.c[0]) / (2.0 * nd.c[0]);
            if to.len() == 2 { if owed <= 0.0 { assert!((size - 0.4).abs() < 1e-6, "{size}"); bets += 1; } else { assert!((size - 0.3).abs() < 1e-6, "{size}"); raises += 1; } }
        }
        assert!(bets > 0 && raises > 0, "{bets} {raises}");
        // the other's sizes are as before
        let plain = TurnGame::new(&board, &spec, bb);
        assert_eq!(g.nodes[0].acts, plain.nodes[0].acts);
    }

    #[test]
    fn converges() {
        let (board, spec, bb) = spec_100bb_turn();
        let g = TurnGame::new(&board, &spec, bb);
        let r = uniform(&g);
        let rr = [&r[0][..], &r[1][..]];
        let mut s = Solver::new(&g, 7);
        let mut last = f64::MAX;
        let pot = (spec.c[0] + spec.c[1]) as f64;
        for target in [48usize, 192, 768] {
            while s.it < target { s.iterate(&g, rr, 8); }
            let br = best_response(&g, rr, &s);
            let expl = br[0] + br[1];
            eprintln!("{} iterations: best responses {:.2} {:.2}, exploitability {:.3} chips = {:.2}% of the pot", s.it, br[0], br[1], expl, 100.0 * expl / pot);
            assert!(expl < last, "exploitability went up");
            last = expl;
        }
        assert!(last < 0.10 * pot, "exploitability {} of a {} pot", last, pot);
    }

    /// speed and convergence by wall time for a few tree shapes: cargo test --release bench -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench() {
        let (board, spec, bb) = spec_100bb_turn();
        let pot = (spec.c[0] + spec.c[1]) as f64;
        let cfgs = [
            ("default", Sizes::turn(), Sizes::river()),
            ("all in cap 3", Sizes::parse("0.33,0.75,1.25/0.75/0.8/3/3").unwrap(), Sizes::parse("0.75/0.75/-/2/3").unwrap()),
            ("all in cap 2", Sizes::parse("0.33,0.75,1.25/0.75/0.8/3/2").unwrap(), Sizes::parse("0.75/0.75/-/2/2").unwrap()),
            ("river no all-in raise", Sizes::turn(), Sizes::parse("0.75/0.75/-/1").unwrap()),
            ("no raise 0.8", Sizes::parse("0.33,0.75,1.25/0.75/-/3").unwrap(), Sizes::river()),
        ];
        for algo in [false, true] {
        use_pcfr(algo);
        for (name, ts, rs) in cfgs.iter() {
            let name = &format!("{} {}", if algo { "PCFR+" } else { "DCFR" }, name);
            let t0 = Instant::now();
            let g = TurnGame::with_sizes(&board, &spec, bb, ts, rs);
            let build = t0.elapsed().as_secs_f64() * 1e3;
            let r = uniform(&g);
            let rr = [&r[0][..], &r[1][..]];
            for cards in [8usize] {
                let mut s = Solver::new(&g, 7);
                let mut spent = 0f64;      // solving time only, the best responses not counted
                let mut line = format!("{:28} cards {:2}: turn nodes {:3}, river trees {:2}, build {:.0} ms;", name, cards, g.nodes.len(), g.rivers.len(), build);
                for budget in [0.75f64, 1.5, 4.0] {
                    while spent < budget {
                        let t1 = Instant::now();
                        s.iterate(&g, rr, cards);
                        spent += t1.elapsed().as_secs_f64();
                    }
                    let br = best_response(&g, rr, &s);
                    line += &format!(" {:.2}s {} it {:.1}% |", budget, s.it, 100.0 * (br[0] + br[1]) / pot);
                }
                line += &format!(" {:.2} ms/it", 1e3 * spent / s.it as f64);
                eprintln!("{}", line);
            }
        }
        }
        use_pcfr(false);
    }

    /// the fast river solve against `resolve`: the same tree, both converge, and the fast one gets further per second
    #[test]
    fn river_matches_resolve() {
        let bb = 10.0;
        let board = [0u8, 14, 28, 45, 51];
        let spec = Spec { to_act: 0, c: [100.0, 100.0], bets: [0.0, 0.0], stack: [1000.0, 1000.0], opp_acted: false,
                          min_raise: bb, last_inc: bb, raises: 0 };
        let g = RiverGame::build(&board, &spec, &Sizes::river_full(), &|_| true);
        let old = crate::resolve::build(&spec);
        assert_eq!(g.nodes.len(), old.len(), "same tree");
        for (a, b) in g.nodes.iter().zip(&old) { assert_eq!(a.acts, b.acts); }
        let n = g.b.n;
        let r = vec![1f32; n];
        let mut s = RiverSolver::new(&g);
        let pot = 200.0;
        let t0 = Instant::now();
        while s.it < 2000 { s.iterate(&g, [&r, &r]); }
        let fast = t0.elapsed().as_secs_f64();
        let br = s.best_response(&g, [&r, &r]);
        let expl = (br[0] + br[1]) / pot;
        let bd = Board::new(&board);
        let rr = vec![1f32; bd.nv];
        let t0 = Instant::now();
        let (avg, _) = crate::resolve::solve_all(&old, &bd, [&rr, &rr], 1000, Duration::from_secs(60));
        let slow = t0.elapsed().as_secs_f64();
        let ob = crate::resolve::best_response(&old, &bd, [&rr, &rr], &avg);
        let oexpl = (ob[0] + ob[1]) / pot;
        eprintln!("fast: 2000 updates in {:.2}s, exploitability {:.2}% of the pot; resolve: 1000 iterations in {:.2}s, {:.2}%", fast, 100.0 * expl, slow, 100.0 * oexpl);
        assert!(expl < 0.01 && oexpl < 0.02, "{} {}", expl, oexpl);
    }

    /// the largest turn solves: cargo test --release memory -- --ignored --nocapture
    #[test]
    #[ignore]
    fn memory() {
        let bb = 10.0;
        let board = [0u8, 14, 28, 45];
        let mut worst = (0usize, String::new());
        for stack_bb in [100.0, 150.0, 200.0] {
            let mut top = 0usize;
            for pot_bb in [2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0, 12.0, 16.0, 20.0, 30.0, 45.0, 60.0, 90.0] {
                let half = pot_bb * bb / 2.0;
                if half >= stack_bb * bb { continue; }
                let mut specs = vec![
                    ("first", Spec { to_act: 0, c: [half, half], bets: [0.0, 0.0], stack: [stack_bb * bb; 2], opp_acted: false,
                                     min_raise: bb, last_inc: bb, raises: 0 }),
                    ("checked to", Spec { to_act: 1, c: [half, half], bets: [0.0, 0.0], stack: [stack_bb * bb; 2], opp_acted: true,
                                          min_raise: bb, last_inc: bb, raises: 0 }),
                ];
                for f in [0.33, 0.75, 1.25] {
                    let b = (f * 2.0 * half).max(bb);
                    if half + b >= stack_bb * bb { continue; }
                    specs.push(("facing a bet", Spec { to_act: 0, c: [half, half + b], bets: [0.0, b], stack: [stack_bb * bb; 2],
                                                       opp_acted: true, min_raise: 2.0 * b, last_inc: b, raises: 1 }));
                }
                for (what, spec) in specs {
                    let (ts, rs) = match std::env::var("MEM_SIZES") { Ok(x) => { let (a, b) = x.split_once('|').unwrap(); (Sizes::parse(a).unwrap(), Sizes::parse(b).unwrap()) }, _ => (Sizes::turn(), Sizes::river()) };
                    let g = TurnGame::with_sizes(&board, &spec, bb, &ts, &rs);
                    let m = g.solver_bytes();
                    top = top.max(m);
                    if m > worst.0 {
                        worst = (m, format!("{}BB stacks, pot {}BB, {}: {} turn nodes, {} river trees, {} river nodes",
                                            stack_bb, pot_bb, what, g.nodes.len(), g.rivers.len(), g.rivers.iter().map(|r| r.len()).sum::<usize>()));
                    }
                }
            }
            eprintln!("{}BB stacks: largest solver state {:.0} MB (all 1128 hands)", stack_bb, top as f64 / 1e6);
        }
        eprintln!("largest: {:.0} MB at {}", worst.0 as f64 / 1e6, worst.1);
    }

    /// a fixed run to profile: cargo test --release prof -- --ignored
    #[test]
    #[ignore]
    fn prof() {
        let (board, spec, bb) = spec_100bb_turn();
        let g = TurnGame::new(&board, &spec, bb);
        let r = uniform(&g);
        let rr = [&r[0][..], &r[1][..]];
        let mut s = Solver::new(&g, 7);
        let mut kinds = std::collections::BTreeMap::new();
        for nd in &g.nodes { *kinds.entry(format!("turn {:?}", nd.kind).split('(').next().unwrap().to_string()).or_insert(0) += 1; }
        for tree in &g.rivers { for nd in tree { *kinds.entry(format!("river {:?}", nd.kind).split('(').next().unwrap().to_string()).or_insert(0) += 1; } }
        eprintln!("{:?}", kinds);
        let t0 = Instant::now();
        while s.it < 150 { s.iterate(&g, rr, 8); }
        eprintln!("{:.2} ms/it", t0.elapsed().as_secs_f64() * 1e3 / 150.0);
    }

    #[test]
    fn facing_all_in_calls_by_equity() {
        // the opponent is all in on the turn: fold or call, then a showdown over every river card
        let bb = 10.0;
        let board = vec![0u8, 14, 28, 45];
        let spec = Spec { to_act: 0, c: [100.0, 1000.0], bets: [0.0, 900.0], stack: [1000.0, 1000.0], opp_acted: true,
                          min_raise: 1800.0, last_inc: 900.0, raises: 1 };
        let g = TurnGame::new(&board, &spec, bb);
        assert_eq!(g.nodes[0].kids.len(), 2);
        let r = uniform(&g);
        let (root, it) = solve(&g, [&r[0], &r[1]], 48, 30, 30, Duration::from_secs(60), 3);
        assert_eq!(it, 30);
        // calling 900 to win 1100 needs 45% equity against the opponent's (uniform) range
        let mut checked = 0;
        for v in 0..g.ts.n {
            let (a, b) = g.ts.cards[v];
            let eq = crate::equity::ehs((a, b), &board);
            if eq > 0.55 { assert!(root[v][1] > 0.95, "{:?} equity {:.2} calls {:.2}", (a, b), eq, root[v][1]); checked += 1; }
            if eq < 0.35 { assert!(root[v][1] < 0.05, "{:?} equity {:.2} calls {:.2}", (a, b), eq, root[v][1]); checked += 1; }
        }
        assert!(checked > 500);
    }
}

#[cfg(test)]
mod flop_tests {
    use super::*;

    #[test]
    fn paired_runouts_have_balanced_card_counts() {
        let spec = Spec { to_act: 0, c: [100.0;2], bets:[0.0;2], stack:[1000.0;2],
            opp_acted:false, min_raise:10.0, last_inc:10.0, raises:0 };
        let g = TurnGame::sampled(&[0,1,2],&spec,10.0,&Sizes::turn(),&Sizes::river(),&|_|true,23,true);
        assert_eq!(g.rb.len(),49);
        let mut seen = [0;52];
        for run in &g.rb {
            assert_eq!(run.n,1081);
            let mut used = [false;52];
            for &h in &run.hidx {
                let (a,b) = crate::cards::hand_cards(h as usize);
                used[a as usize]=true;
                used[b as usize]=true;
            }
            for i in 3..52 { seen[i] += (!used[i]) as usize; }
        }
        assert!(seen[3..].iter().all(|&n| n==2));
        assert!((g.chance_weight*990.0-24.0).abs()<1e-5);
    }
}

/// for `vturn::exploitability`: this solver's average strategies
impl crate::vturn::Avg for (&TurnGame, &Solver) {
    fn turn(&self, i: usize, h: usize, out: &mut [f32]) {
        let k = out.len();
        for (a, o) in out.iter_mut().enumerate() { *o = self.1.ssum_avg(i, h, a, k, self.0.ts.n); }
    }
    fn river(&self, j: usize, ri: usize, i: usize, q: usize, _h: usize, out: &mut [f32]) {
        let (st, n) = (&self.1.rs[j][ri], self.0.rb[ri].n);
        for (a, o) in out.iter_mut().enumerate() { *o = st.ssum[i][a * n + q]; }
        let row = avg_row(out);
        out.copy_from_slice(&row);
    }
}
