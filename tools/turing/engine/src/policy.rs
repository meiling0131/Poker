//! Playing a blueprint: map the hand's real actions onto the abstract tree, look up the strategy for our class
//! (preflop) or bucket (after the flop), sample an action and turn it back into chips.
//!
//! Bets are compared as fractions of the pot: a bet's fraction is what it adds over a call, divided by the pot
//! after that call. A real size between two abstract sizes A < x < B maps to A with the pseudo-harmonic
//! probability ((B - x)(1 + A)) / ((B - A)(1 + x)) (Ganzfried & Sandholm 2013), so it cannot be exploited by
//! betting in between. Our own bets use the abstract fraction on the real pot.

use crate::abstraction::{bucket_with, Abs, FlopTable};
use crate::blueprint::{Blueprint, Kid, KID_FOLD, KID_NONE, KID_SHOW};
use crate::cards::{hand_cards, hand_index, preflop_class, NH};
use crate::opponent::{Kind, OppModel};
use crate::resolve::{build, solve, SAct, Spec};
use crate::showdown::{all_buckets, Board};
use crate::eval::texture;
use crate::game::{AKind, Decision, HAct, Spot};
use crate::turn::{self, RiverGame, Sizes, TurnGame};

/// a probability below this is dropped (noise in rarely visited rows), the rest renormalized
pub const THRESHOLD: f32 = 0.05;

pub struct Policy {
    pub bps: Vec<Blueprint>,
    pub flop: Option<FlopTable>,
    pub resolve: bool,
    pub budget: std::time::Duration,
    pub opp: OppModel,
    pub exploit: bool,
    pub turn: bool,                       // re-solve turn decisions too
    pub turn_budget: std::time::Duration,
    pub turn_cards: usize,                // river cards walked per iteration of a turn solve
    pub turn_sizes: (Sizes, Sizes),       // the turn's bet sizes, and the river's inside a turn solve
    pub turn_sizes_open: Option<(Sizes, Sizes)>,   // instead, when no bet is to be called
    pub turn_prune: f32,                  // a turn solve leaves out hands below this share of each player's most likely
    pub carry: bool,                      // our range after a re-solved decision from the solve, not the blueprint
    pub river_fast: bool,                 // river re-solves by `turn::river_solve` (else `resolve`, as first deployed)
    pub river_max_iters: usize,           // the fast river solver's cap (it converges well before)
    pub shove: bool,                      // facing an all in on the flop or turn: call or fold from `shove::ShoveGame`
    pub shove_turn: bool,                 // on the turn too (else the turn's all ins are left to the turn re-solve)
    pub shove_runs: usize,                // runouts it samples on the flop (the turn's 48 are all used)
    pub opp_floor: f32,                   // their ranges in re-solves: every after-flop action of theirs taken with at least
                                          // this probability by every hand (they may bluff or trap with anything)
    pub opp_wide: bool,                   // and (when exploiting) their raises and bets with at least the share by which
                                          // they raise or bet more often than balanced play (`OppModel::wide_floors`)
    pub river_sizes: Sizes,
    pub turn_mem_max: usize,              // a turn solve needing more memory than this is not run (the blueprint plays)
    memo: Vec<Memo>,
    flop_buckets: std::cell::RefCell<Option<(Vec<u8>, Abs, Vec<u8>)>>,   // the last flop's, computed without a table
    last_root: Option<(Vec<SAct>, Vec<Vec<f32>>)>,   // the last `strategy` that came from a re-solve
    rng: u64,
    cache: Option<(Vec<u8>, (u8, u8), usize, usize)>, // the last bucket computed: board, hole, abstraction size, bucket
}

#[derive(Clone, Copy, Debug)]
enum Pos { Pre(usize), Post(usize) }

/// one of our re-solved decisions this hand: the hand so far, the action taken, and for every hand number the
/// solved probability of that action; our range on later decisions uses it instead of the blueprint's
struct Memo { hole: (u8, u8), board: Vec<u8>, hist: Vec<HAct>, chosen: SAct, probs: Vec<f32> }

fn same_kind(a: SAct, k: AKind) -> bool {
    match a {
        SAct::Fold => k == AKind::Fold,
        SAct::Call | SAct::Check => k == AKind::Call || k == AKind::Check,
        SAct::Raise(_) => k == AKind::Raise || k == AKind::AllIn,
    }
}

/// size of a raise as a fraction of the pot after calling (contributions in big blinds)
fn frac(c: [f64; 2], p: usize, to: f64) -> f64 {
    let o = 1 - p;
    let call = (c[o] - c[p]).max(0.0);
    let pot_after = c[0] + c[1] + call;
    (to - c[o]) / pot_after.max(1e-9)
}

/// the most memory a turn solve may take (the platform allows 256 MB in all; the default trees need at most 113 MB)
const TURN_MEM_MAX: usize = 140_000_000;

impl Policy {
    pub fn new(mut bps: Vec<Blueprint>, seed: u64) -> Policy {
        bps.sort_by(|a, b| a.stack.partial_cmp(&b.stack).unwrap());
        Policy {
            bps, flop: None, resolve: true, budget: std::time::Duration::from_millis(2000), opp: OppModel::default(), exploit: true,
            turn: false, turn_budget: std::time::Duration::from_millis(2000), turn_cards: 8, turn_sizes: (Sizes::turn(), Sizes::river()), turn_sizes_open: None,
            turn_prune: 1e-3, river_fast: true, river_max_iters: 20000, river_sizes: Sizes::river_full(), shove: false, shove_turn: true, shove_runs: 400, opp_floor: 0.0, opp_wide: false,
            carry: false, turn_mem_max: TURN_MEM_MAX, memo: vec![], flop_buckets: Default::default(), last_root: None, rng: seed | 1, cache: None,
        }
    }

    pub fn coin(&mut self) -> f64 {
        self.rng ^= self.rng << 13;
        self.rng ^= self.rng >> 7;
        self.rng ^= self.rng << 17;
        (self.rng >> 11) as f64 / (1u64 << 53) as f64
    }

    /// the blueprint closest to the effective stack (in log terms)
    fn pick(&self, eff_bb: f64) -> Option<usize> {
        let x = eff_bb.max(1.0).ln();
        (0..self.bps.len()).min_by(|&a, &b| {
            let da = (self.bps[a].stack as f64).ln() - x;
            let db = (self.bps[b].stack as f64).ln() - x;
            da.abs().partial_cmp(&db.abs()).unwrap()
        })
    }

    /// choose among abstract sizes (fraction, child) for a real fraction x; u uniform in [0, 1)
    fn map_size(opts: &mut Vec<(f64, usize)>, x: f64, u: f64) -> Option<usize> {
        if opts.is_empty() { return None; }
        opts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        if x <= opts[0].0 { return Some(opts[0].1); }
        let last = opts[opts.len() - 1];
        if x >= last.0 { return Some(last.1); }
        for w in opts.windows(2) {
            let (a, b) = (w[0].0, w[1].0);
            if x >= a && x <= b {
                let pa = ((b - x) * (1.0 + a)) / ((b - a) * (1.0 + x));
                return Some(if u < pa { w[0].1 } else { w[1].1 });
            }
        }
        Some(last.1)
    }

    /// walk the real actions down the abstract tree; None if the hand left the tree
    fn navigate(&mut self, bi: usize, s: &Spot) -> Option<(Pos, Vec<(Pos, usize)>)> {
        let mut pos = Pos::Pre(0);
        let mut path = Vec::with_capacity(s.hist.len());
        let mut real = [1.0f64, 0.5f64];
        for a in &s.hist {
            let u = self.coin();
            let bp = &self.bps[bi];
            match pos {
                Pos::Pre(n) => {
                    let node = &bp.pre[n];
                    if node.player != a.player { return None; }
                    let mut taken = 1;
                    let kid = match a.kind {
                        AKind::Fold => return None,
                        AKind::Check | AKind::Call => node.kids[1],
                        AKind::Raise | AKind::AllIn => {
                            let stack = bp.stack as f64;
                            let allin_x = frac([node.c[0] as f64, node.c[1] as f64], a.player, stack);
                            let mut opts = Vec::new();
                            if let Kid::Node(k) | Kid::Leaf(k) = node.kids[2] {
                                let to = match node.kids[2] { Kid::Node(_) => bp.pre[k].c[a.player], _ => bp.leaves[k].c[a.player] } as f64;
                                opts.push((frac([node.c[0] as f64, node.c[1] as f64], a.player, to), 2));
                            }
                            if node.kids[3] != Kid::None { opts.push((allin_x, 3)); }
                            let slot = if a.kind == AKind::AllIn && node.kids[3] != Kid::None {
                                3
                            } else {
                                let x = frac(real, a.player, a.total);
                                Self::map_size(&mut opts, x, u)?
                            };
                            taken = slot;
                            node.kids[slot]
                        }
                    };
                    path.push((pos, taken));
                    real[a.player] = a.total;
                    pos = match kid {
                        Kid::Node(k) => Pos::Pre(k),
                        Kid::Leaf(l) => {
                            let lf = &bp.leaves[l];
                            if lf.kind != 2 { return None; }
                            let root = bp.lines[lf.line as usize].root;
                            if root < 0 { return None; }
                            Pos::Post(root as usize)
                        }
                        Kid::None => return None,
                    };
                }
                Pos::Post(n) => {
                    let act = &bp.acts[n];
                    if act.player != a.player { return None; }
                    let slot = match a.kind {
                        AKind::Fold => return None,
                        AKind::Check | AKind::Call => 1,
                        AKind::Raise | AKind::AllIn => {
                            if a.kind == AKind::AllIn && act.kids[5] != KID_NONE {
                                5
                            } else {
                                let c = [act.c[0] as f64, act.c[1] as f64];
                                let mut opts = Vec::new();
                                for slot in 2..6 {
                                    let k = act.kids[slot];
                                    if k < 0 { continue; }
                                    let to = bp.acts[k as usize].c[a.player] as f64;
                                    opts.push((frac(c, a.player, to), slot));
                                }
                                let x = frac(real, a.player, a.total);
                                Self::map_size(&mut opts, x, u)?
                            }
                        }
                    };
                    real[a.player] = a.total;
                    path.push((pos, slot));
                    let k = act.kids[slot];
                    if k == KID_NONE || k == KID_FOLD || k == KID_SHOW { return None; }
                    pos = Pos::Post(k as usize);
                }
            }
        }
        Some((pos, path))
    }

    fn sample<const N: usize>(&mut self, mut p: [f32; N]) -> usize {
        let tot: f32 = p.iter().sum();
        if tot <= 0.0 { return 1; }
        for x in p.iter_mut() { *x /= tot; if *x < THRESHOLD { *x = 0.0; } }
        let tot: f32 = p.iter().sum();
        let mut r = self.coin() as f32 * tot;
        for (i, &x) in p.iter().enumerate() {
            if x > 0.0 { if r < x { return i; } r -= x; }
        }
        p.iter().rposition(|&x| x > 0.0).unwrap_or(1)
    }

    fn bucket_of(&mut self, s: &Spot, abs: &Abs) -> usize {
        if let Some((b, h, n, k)) = &self.cache {
            if *b == s.board && *h == s.hole && *n == abs.nb { return *k; }
        }
        let k = bucket_with(s.hole, &s.board, abs, self.flop.as_ref());
        self.cache = Some((s.board.clone(), s.hole, abs.nb, k));
        k
    }

    /// every hand's bucket on this board (by hand number, 255 if it hits the board); a flop's without a flop table
    /// takes about a tenth of a second (more in a browser), so the last one is kept
    fn buckets(&self, board: &[u8], abs: &Abs) -> Vec<u8> {
        if board.len() != 3 || self.flop.as_ref().is_some_and(|t| t.fits(abs)) { return all_buckets(board, abs, self.flop.as_ref()); }
        if let Some((b, a, v)) = self.flop_buckets.borrow().as_ref() {
            if b == board && a == abs { return v.clone(); }
        }
        let v = all_buckets(board, abs, None);
        *self.flop_buckets.borrow_mut() = Some((board.to_vec(), abs.clone(), v.clone()));
        v
    }

    /// both players' reach for every hand (by hand number) after the hand's actions, from the blueprint
    fn ranges(&self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> [Vec<f32>; 2] {
        let bp = &self.bps[bi];
        let mut r = [vec![1f32; NH], vec![1f32; NH]];
        let mut bk: [Option<Vec<u8>>; 3] = [None, None, None];
        // floors on their raises and bets when they are wider than balanced play: preflop, after the flop with nothing
        // to call, after the flop facing a bet
        let wide = if self.exploit && self.opp_wide { self.opp.wide_floors() } else { (0.0, 0.0, 0.0) };
        let (mut cur, mut street, mut start) = ([1.0f64, 0.5f64], 0usize, [1.0f64, 0.5f64]);
        for (k, (a, &(pos, slot))) in s.hist.iter().zip(path.iter()).enumerate() {
            let p = a.player;
            if a.street != street { street = a.street; start = cur; }
            let facing = (cur[1 - p] - start[1 - p]) - (cur[p] - start[p]) > 1e-9;
            cur[p] = a.total;
            if p == s.me {
                if let Some(m) = self.memo.iter().find(|m| m.hist.len() == k) {
                    for h in 0..NH { r[p][h] *= m.probs[h]; }
                    continue;
                }
            }
            match pos {
                Pos::Pre(n) => {
                    let floor = if p != s.me && slot >= 2 { wide.0 as f32 } else { 0.0 };
                    for h in 0..NH {
                        let (c1, c2) = hand_cards(h);
                        r[p][h] *= bp.pre_probs(n, preflop_class(c1, c2))[slot].max(floor);
                    }
                }
                Pos::Post(n) => {
                    let st = bp.acts[n].street;
                    let board = &s.board[..3 + st];
                    if bk[st].is_none() { bk[st] = Some(self.buckets(board, &bp.abs)); }
                    let b = bk[st].as_ref().unwrap();
                    let tex = texture(board);
                    let floor = if p == s.me { 0.0 } else {
                        self.opp_floor + if slot >= 2 { (if facing { wide.2 } else { wide.1 }) as f32 } else { 0.0 }
                    };
                    for h in 0..NH {
                        r[p][h] *= if b[h] == 255 { 0.0 } else { bp.post_probs(n, tex, b[h] as usize)[slot].max(floor) };
                    }
                }
            }
        }
        r
    }

    /// whether this decision is facing an all in (or a bet that covers us) on the flop or turn: calling ends the betting
    fn facing_shove(&self, s: &Spot) -> bool {
        self.shove && (s.street == 1 || (s.street == 2 && self.shove_turn)) && s.to_call > 0 && (s.opp_stack == 0 || s.to_call >= s.my_stack)
    }

    /// call or fold facing an all in, as `shove_root` solves it
    fn shove_response(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<Decision> {
        let (acts, rows) = self.shove_root(bi, s, path)?;
        let st = crate::equity::strength(s.hole, &s.board);
        Some(self.play_root(s, acts, rows, st))
    }

    /// facing an all in when calling ends the betting: fold and call, and every hand number's probabilities as
    /// `shove::ShoveGame` solves them with their range from before they moved in; None if anything does not fit
    fn shove_root(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<(Vec<SAct>, Vec<Vec<f32>>)> {
        let (me, o) = (s.me, 1 - s.me);
        if path.len() != s.hist.len() || s.hist.last()?.player != o { return None; }
        let now = self.ranges(bi, s, path);
        let before = self.ranges(bi, s, &path[..path.len() - 1]);
        let (rm, ro) = (&now[me], &before[o]);
        let ours = hand_index(s.hole.0, s.hole.1);
        let (mm, mo) = (rm.iter().cloned().fold(0f32, f32::max), ro.iter().cloned().fold(0f32, f32::max));
        if !(mo > 0.0) { return None; }
        let (fm, fo) = (self.turn_prune * mm, self.turn_prune * mo);
        let seed = self.coin().to_bits();
        let g = crate::shove::ShoveGame::build(&s.board, &|h| h == ours || rm[h] > fm || ro[h] > fo, self.shove_runs, seed);
        let mine = g.pos[ours];
        if mine < 0 { return None; }
        let mut rv = [vec![0f32; g.n], vec![0f32; g.n]];
        for (p, &h) in g.hidx.iter().enumerate() {
            rv[0][p] = rm[h as usize];
            rv[1][p] = ro[h as usize];
        }
        if rv[0][mine as usize] <= 0.0 { rv[0][mine as usize] = 1e-3; }   // we got here, whatever the blueprint says
        let bb = s.bb as f32;
        let ours_in = s.contrib[me] as f32 * bb;
        let theirs = s.contrib[o] as f32 * bb;
        // what they had in before moving in: their previous action's total (big blinds), else their blind
        let k = s.hist.len() - 1;
        let before_bb = s.hist[..k].iter().rev().find(|a| a.player == o).map(|a| a.total).unwrap_or(if o == 1 { 0.5 } else { 1.0 });
        let stake = theirs.min(ours_in + s.my_stack as f32);
        let (call, it) = g.solve(&rv[0], &rv[1], ours_in, before_bb as f32 * bb, stake, 300, self.budget);
        if std::env::var("SHOVE_DEBUG").is_ok() {
            let tot: f32 = rv[0].iter().sum();
            let freq: f32 = (0..g.n).map(|p| rv[0][p] * call[p]).sum::<f32>() / tot.max(1e-12);
            eprintln!("SHOVEDBG street {} pot before {:.0} stake {:.0} hands {} iterations {} our range calls {:.3} our hand {:.3}",
                      s.street, ours_in + before_bb as f32 * bb, stake, g.n, it, freq, call[mine as usize]);
        }
        let mut rows = vec![vec![]; NH];
        for (p, &h) in g.hidx.iter().enumerate() { rows[h as usize] = vec![1.0 - call[p], call[p]]; }
        Some((vec![SAct::Fold, SAct::Call], rows))
    }

    /// re-solve the river from this decision with exact hands; None if anything does not fit
    fn river(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<Decision> {
        let (acts, rows) = self.river_root(bi, s, path)?;
        let st = crate::equity::strength(s.hole, &s.board);
        Some(self.play_root(s, acts, rows, st))
    }

    /// re-solve from a turn decision: the turn with real sizes, every river card (with a coarser river) inside,
    /// exact hands throughout; None if anything does not fit
    fn turn_solve(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<Decision> {
        let (acts, rows) = self.turn_root(bi, s, path)?;
        let st = crate::equity::ehs(s.hole, &s.board);
        Some(self.play_root(s, acts, rows, st))
    }

    /// play our hand from a re-solve's root (actions, and every hand number's solved strategy): adapted to the
    /// opponent, thinned, sampled; remembered for our range later in the hand
    fn play_root(&mut self, s: &Spot, acts: Vec<SAct>, rows: Vec<Vec<f32>>, strength: f64) -> Decision {
        let ours = hand_index(s.hole.0, s.hole.1);
        let pick = self.pick_root(rows[ours].clone(), &acts, strength, s);
        let probs = rows.iter().map(|r| r.get(pick).cloned().unwrap_or(0.0)).collect();
        self.remember(s, acts[pick], probs);
        Self::act_of(s, acts[pick])
    }

    /// both players' reach at this decision by hand number, and which hands a re-solve keeps: the ones either
    /// player holds with a meaningful weight, and ours; None if the opponent cannot be here
    fn solve_ranges(&self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<([Vec<f32>; 2], Vec<bool>)> {
        let rr = self.ranges(bi, s, path);
        if rr[1 - s.me].iter().sum::<f32>() <= 0.0 { return None; }
        let (m0, m1) = (rr[0].iter().cloned().fold(0f32, f32::max), rr[1].iter().cloned().fold(0f32, f32::max));
        let (f0, f1) = (self.turn_prune * m0, self.turn_prune * m1);
        let ours = hand_index(s.hole.0, s.hole.1);
        let keep = (0..NH).map(|h| h == ours || rr[0][h] > f0 || rr[1][h] > f1).collect();
        Some((rr, keep))
    }

    /// a river re-solve's root: its actions, and per hand number the solved strategy (empty if not in the game)
    fn river_root(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<(Vec<SAct>, Vec<Vec<f32>>)> {
        if s.board.len() != 5 { return None; }
        let me = s.me;
        let o = 1 - me;
        let ours = hand_index(s.hole.0, s.hole.1);
        let spec = Self::spec(s);
        let mut rows = vec![vec![]; NH];
        if !self.river_fast {
            // as first deployed
            let rr = self.ranges(bi, s, path);
            let board = Board::new(&s.board);
            let mut rv = [vec![0f32; board.nv], vec![0f32; board.nv]];
            for v in 0..board.nv {
                let h = board.hidx[v] as usize;
                rv[0][v] = rr[0][h];
                rv[1][v] = rr[1][h];
            }
            let mine = board.vh_of[ours];
            if mine < 0 || rv[o].iter().sum::<f32>() <= 0.0 { return None; }
            if rv[me][mine as usize] <= 0.0 { rv[me][mine as usize] = 1e-3; }   // we got here, whatever the blueprint says
            let nodes = build(&spec);
            let (root, _iters) = solve(&nodes, &board, [&rv[0], &rv[1]], 4000, self.budget);
            for v in 0..board.nv { rows[board.hidx[v] as usize] = root[v].clone(); }
            return Some((nodes[0].acts.clone(), rows));
        }
        let (rr, keep) = self.solve_ranges(bi, s, path)?;
        let g = RiverGame::build(&s.board, &spec, &self.river_sizes, &|h| keep[h]);
        let mine = g.pos[ours];
        if mine < 0 { return None; }
        let mut rv = [vec![0f32; g.b.n], vec![0f32; g.b.n]];
        for (p, &h) in g.b.hidx.iter().enumerate() {
            rv[0][p] = rr[0][h as usize];
            rv[1][p] = rr[1][h as usize];
        }
        if rv[o].iter().sum::<f32>() <= 0.0 { return None; }
        if rv[me][mine as usize] <= 0.0 { rv[me][mine as usize] = 1e-3; }
        let (root, _iters) = turn::river_solve(&g, [&rv[0], &rv[1]], 40, self.river_max_iters, self.budget);
        for (p, &h) in g.b.hidx.iter().enumerate() { rows[h as usize] = root[p].clone(); }
        if std::env::var("RIVER_DEBUG").is_ok() {
            // against the first solver on the same spot (all hands, same budget): our root strategies' distance
            let board = Board::new(&s.board);
            let mut ov = [vec![0f32; board.nv], vec![0f32; board.nv]];
            for v in 0..board.nv { let h = board.hidx[v] as usize; ov[0][v] = rr[0][h]; ov[1][v] = rr[1][h]; }
            let mv = board.vh_of[ours] as usize;
            if ov[me][mv] <= 0.0 { ov[me][mv] = 1e-3; }
            let nodes = build(&spec);
            let (avg, oit) = crate::resolve::solve_all(&nodes, &board, [&ov[0], &ov[1]], 4000, self.budget);
            let k = nodes[0].kids.len();
            let obr = crate::resolve::best_response(&nodes, &board, [&ov[0], &ov[1]], &avg);
            let mut sv = turn::RiverSolver::new(&g);
            while sv.it < _iters { sv.iterate(&g, [&rv[0], &rv[1]]); }
            let nbr = sv.best_response(&g, [&rv[0], &rv[1]]);
            // the new strategy, every node, judged by the first solver's best response on all hands (pruned ones uniform)
            let mut nav = vec![vec![]; nodes.len()];
            for i in 0..nodes.len() {
                if nodes[i].kind != crate::resolve::SKind::Act { continue; }
                let k = nodes[i].kids.len();
                let mut row = vec![1.0 / k as f32; board.nv * k];
                for v in 0..board.nv {
                    let p = g.pos[board.hidx[v] as usize];
                    if p >= 0 { row[v * k..v * k + k].copy_from_slice(&sv.avg(&g, i, p as usize)); }
                }
                nav[i] = row;
            }
            let xbr = crate::resolve::best_response(&nodes, &board, [&ov[0], &ov[1]], &nav);
            eprintln!("RIVERXBR new strategy judged on all hands: {:.3}% of the pot (new solver's own: {:.3}%, old strategy {:.3}%)",
                      100.0 * (xbr[0] + xbr[1]) / (spec.c[0] + spec.c[1]), 100.0 * (nbr[0] + nbr[1]) / (spec.c[0] + spec.c[1]),
                      100.0 * (obr[0] + obr[1]) / (spec.c[0] + spec.c[1]));
            let (mut tv, mut wt, mut tvo) = (0f64, 0f64, 0f64);
            for v in 0..board.nv {
                let h = board.hidx[v] as usize;
                let w = ov[me][v] as f64;
                let old = &avg[0][v * k..v * k + k];
                let new = &rows[h];
                if new.is_empty() { continue; }
                tv += w * old.iter().zip(new).map(|(a, b)| (a - b).abs() as f64).sum::<f64>() / 2.0;
                wt += w;
                let _ = &mut tvo;
            }
            let pot = spec.c[0] + spec.c[1];
            eprintln!("RIVERDBG pot {:.0} facing {} hands {} of {} | new {} updates expl {:.2}% | old {} iterations expl {:.2}% | distance {:.3} | our hand: new {:?} old {:?}",
                      pot, s.to_call, g.b.n, board.nv, _iters, 100.0 * (nbr[0] + nbr[1]) / pot, oit, 100.0 * (obr[0] + obr[1]) / pot,
                      tv / wt.max(1e-12), rows[ours].iter().map(|x| (x * 100.0).round() / 100.0).collect::<Vec<_>>(),
                      avg[0][mv * k..mv * k + k].iter().map(|x| (x * 100.0).round() / 100.0).collect::<Vec<_>>());
        }
        Some((g.nodes[0].acts.clone(), rows))
    }

    /// a turn re-solve's root, as `river_root`
    fn turn_root(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<(Vec<SAct>, Vec<Vec<f32>>)> {
        if s.board.len() != 4 { return None; }
        let t_in = crate::clock::Instant::now();
        let me = s.me;
        let o = 1 - me;
        let ours = hand_index(s.hole.0, s.hole.1);
        let (rr, keep) = self.solve_ranges(bi, s, path)?;
        let spec = Self::spec(s);
        let sz = match &self.turn_sizes_open { Some(o) if s.to_call == 0 => o, _ => &self.turn_sizes };
        let g = TurnGame::build(&s.board, &spec, s.bb as f64, &sz.0, &sz.1, &|h| keep[h]);
        let mine = g.pos[ours];
        if mine < 0 || g.solver_bytes() > self.turn_mem_max { return None; }
        let mut rv = [vec![0f32; g.ts.n], vec![0f32; g.ts.n]];
        for (p, &h) in g.ts.hidx.iter().enumerate() {
            rv[0][p] = rr[0][h as usize];
            rv[1][p] = rr[1][h as usize];
        }
        if rv[o].iter().sum::<f32>() <= 0.0 { return None; }
        if rv[me][mine as usize] <= 0.0 { rv[me][mine as usize] = 1e-3; }   // we got here, whatever the blueprint says
        let seed = self.coin().to_bits();
        let t_solve = crate::clock::Instant::now();
        let solver = turn::solve_run(&g, [&rv[0], &rv[1]], self.turn_cards, 20, usize::MAX, self.turn_budget, seed);
        if solver.it < 20 { return None; }  // too slow a machine for this tree: the blueprint's play instead
        let root = solver.root(&g);
        if std::env::var("TURN_TIME").is_ok() {
            eprintln!("TURNTIME before the solve {:.3}s, solve {:.3}s ({} iterations), turn nodes {}, river trees {}, river nodes {}, hands {}, facing {}, pot {:.0}",
                      (t_solve - t_in).as_secs_f64(), t_solve.elapsed().as_secs_f64(), solver.it, g.nodes.len(), g.rivers.len(),
                      g.rivers.iter().map(|r| r.len()).sum::<usize>(), g.ts.n, s.to_call, spec.c[0] + spec.c[1]);
        }
        if std::env::var("TURN_DEBUG").is_ok() {
            // how far from equilibrium the solve got, in this subgame: both best responses, % of the pot
            let br = turn::best_response(&g, [&rv[0], &rv[1]], &solver);
            let pot = spec.c[0] + spec.c[1];
            // and how far our root strategy is from one solved ten times as long (total variation, by our range)
            let long = turn::solve_run(&g, [&rv[0], &rv[1]], self.turn_cards, 20, usize::MAX, self.turn_budget * 10, seed ^ 1);
            let (lroot, lbr) = (long.root(&g), turn::best_response(&g, [&rv[0], &rv[1]], &long));
            let (mut tv, mut wt) = (0f64, 0f64);
            for p in 0..g.ts.n {
                let w = rv[me][p] as f64;
                tv += w * root[p].iter().zip(&lroot[p]).map(|(a, b)| (a - b).abs() as f64).sum::<f64>() / 2.0;
                wt += w;
            }
            eprintln!("TURNDBG pot {:.0} eff {:.0} hands {} iterations {} turn nodes {} river trees {} facing {} exploitability {:.1}% long {:.1}% distance {:.3}",
                      pot, (spec.stack[0] - spec.c[0]).min(spec.stack[1] - spec.c[1]), g.ts.n, solver.it, g.nodes.len(), g.rivers.len(),
                      s.to_call, 100.0 * (br[0] + br[1]) / pot, 100.0 * (lbr[0] + lbr[1]) / pot, tv / wt.max(1e-12));
        }
        let mut rows = vec![vec![]; NH];
        for (p, &h) in g.ts.hidx.iter().enumerate() { rows[h as usize] = root[p].clone(); }
        Some((g.nodes[0].acts.clone(), rows))
    }

    /// a re-solve's start at this decision, in chips
    fn spec(s: &Spot) -> Spec {
        let me = s.me;
        let o = 1 - me;
        let bb = s.bb as f64;
        let mut c = [0f64; 2];
        c[me] = s.contrib[me] * bb;
        c[o] = s.contrib[o] * bb;
        let mut bets = [0f64; 2];
        bets[me] = s.my_bet as f64;
        bets[o] = s.opp_bet as f64;
        let mut stack = [0f64; 2];
        stack[me] = c[me] + s.my_stack as f64;
        stack[o] = c[o] + s.opp_stack as f64;
        Spec {
            to_act: me, c, bets, stack,
            opp_acted: s.hist.iter().any(|a| a.street == s.street && a.player == o),
            min_raise: s.min_raise as f64,
            last_inc: (s.min_raise - s.opp_bet).max(s.bb) as f64,
            raises: s.raises,
        }
    }

    /// our hand's strategy at a re-solve's root, adapted to the opponent and thinned: the action to take
    fn pick_root(&mut self, mut p: Vec<f32>, acts: &[SAct], strength: f64, s: &Spot) -> usize {
        if self.exploit {
            let kinds: Vec<Option<Kind>> = acts.iter().map(|a| Some(match a {
                SAct::Fold => Kind::Fold,
                SAct::Call | SAct::Check => Kind::Passive,
                SAct::Raise(_) => Kind::Aggro,
            })).collect();
            self.opp.adjust(&mut p, &kinds, strength, s.to_call > 0, s.street > 0 && s.to_call > 0 && s.my_bet > 0);
        }
        let passive = acts.iter().position(|a| matches!(a, SAct::Call | SAct::Check)).unwrap_or(0);
        let tot: f32 = p.iter().sum();
        if !(tot > 0.0) { return passive; }
        for x in p.iter_mut() { *x /= tot; if *x < THRESHOLD { *x = 0.0; } }
        let tot: f32 = p.iter().sum();
        if !(tot > 0.0) { return passive; }
        let mut r = self.coin() as f32 * tot;
        for (i, &x) in p.iter().enumerate() { if x > 0.0 { if r < x { return i; } r -= x; } }
        p.iter().rposition(|&x| x > 0.0).unwrap_or(passive)
    }

    fn act_of(s: &Spot, a: SAct) -> Decision {
        match a {
            SAct::Fold => s.legal(Decision::Fold),
            SAct::Call | SAct::Check => s.legal(Decision::Call),
            SAct::Raise(to) => s.legal(Decision::RaiseTo(to.round() as i64)),
        }
    }

    fn remember(&mut self, s: &Spot, chosen: SAct, probs: Vec<f32>) {
        if !self.carry { return; }
        self.memo.retain(|m| m.hist.len() != s.hist.len());
        self.memo.push(Memo { hole: s.hole, board: s.board.clone(), hist: s.hist.clone(), chosen, probs });
    }

    /// raise-to on this street, in chips, for a new hand total of `total_bb`
    fn to_chips(s: &Spot, total_bb: f64) -> i64 {
        let street_start = s.contrib[s.me] * s.bb as f64 - s.my_bet as f64;
        (total_bb * s.bb as f64 - street_start).round() as i64
    }

    /// keep only our re-solved decisions earlier in this hand that we went on to take
    fn keep_memo(&mut self, s: &Spot) {
        self.memo.retain(|m| m.hole == s.hole && s.board.starts_with(&m.board) && s.hist.len() > m.hist.len()
            && s.hist[..m.hist.len()] == m.hist[..] && same_kind(m.chosen, s.hist[m.hist.len()].kind));
    }

    /// a probability row as play uses it: normalized, entries under THRESHOLD dropped, normalized again (the passive
    /// action alone when nothing is left)
    fn thin(p: &mut [f32], passive: usize) {
        let tot: f32 = p.iter().sum();
        if tot > 0.0 { for x in p.iter_mut() { *x /= tot; if *x < THRESHOLD { *x = 0.0; } } }
        let tot: f32 = p.iter().sum();
        if tot > 0.0 { for x in p.iter_mut() { *x /= tot; } } else { p.fill(0.0); p[passive] = 1.0; }
    }

    /// every hand's play at this decision as `decide` would play it, without adapting to the opponent: the
    /// decisions, and per hand number the probability of each (zero for hands that cannot be held here). None when
    /// the hand is outside what the blueprint covers. The hole cards in `s` only matter as `decide`'s own hand. After
    /// playing one of the decisions, call `taken` so our range follows the solve (when `carry` is on).
    pub fn strategy(&mut self, s: &Spot) -> Option<(Vec<Decision>, Vec<Vec<f32>>)> {
        self.last_root = None;
        if self.bps.is_empty() { return None; }
        self.keep_memo(s);
        let bi = self.pick(s.eff_bb())?;
        let (pos, path) = self.navigate(bi, s)?;
        let mut solved = if self.facing_shove(s) { self.shove_root(bi, s, &path) } else { None };
        if solved.is_none() {
            solved = if s.street == 3 && self.resolve { self.river_root(bi, s, &path) }
                     else if s.street == 2 && self.turn { self.turn_root(bi, s, &path) } else { None };
        }
        if let Some((acts, rows)) = solved {
            let k = acts.len();
            let passive = acts.iter().position(|a| matches!(a, SAct::Call | SAct::Check)).unwrap_or(0);
            let decs = acts.iter().map(|&a| Self::act_of(s, a)).collect();
            let out = rows.iter().map(|r| {
                if r.is_empty() { return vec![0f32; k]; }
                let mut p = r.clone();
                Self::thin(&mut p, passive);
                p
            }).collect();
            self.last_root = Some((acts, rows));
            return Some((decs, out));
        }
        let me = s.me;
        let o = 1 - me;
        let pot_after = s.contrib[0] + s.contrib[1] + (s.contrib[o] - s.contrib[me]).max(0.0);
        match pos {
            Pos::Pre(n) => {
                let bp = &self.bps[bi];
                if bp.pre[n].player != me || s.street != 0 { return None; }
                let node = &bp.pre[n];
                let k = match node.kids[2] { Kid::Node(k) => bp.pre[k].c[me], Kid::Leaf(l) => bp.leaves[l].c[me], Kid::None => 0.0 } as f64;
                let f = frac([node.c[0] as f64, node.c[1] as f64], me, k);
                let decs = vec![s.legal(Decision::Fold), s.legal(Decision::Call),
                                s.legal(Decision::RaiseTo(Self::to_chips(s, s.contrib[o] + f * pot_after))), s.legal(Decision::RaiseTo(s.max_raise))];
                let rows = (0..NH).map(|h| {
                    let (c1, c2) = hand_cards(h);
                    let mut p = bp.pre_probs(n, preflop_class(c1, c2));
                    for a in 0..4 { if node.kids[a] == Kid::None { p[a] = 0.0; } }
                    Self::thin(&mut p, 1);
                    p.to_vec()
                }).collect();
                Some((decs, rows))
            }
            Pos::Post(n) => {
                let bp = &self.bps[bi];
                let act = &bp.acts[n];
                if act.player != me || act.street + 1 != s.street { return None; }
                let tex = texture(&s.board);
                let bk = self.buckets(&s.board, &bp.abs);
                let decs = (0..6).map(|slot| match slot {
                    0 => s.legal(Decision::Fold),
                    1 => s.legal(Decision::Call),
                    5 => s.legal(Decision::RaiseTo(s.max_raise)),
                    _ if act.kids[slot] < 0 => s.legal(Decision::Call),    // not in the tree: never played
                    _ => {
                        let to = bp.acts[act.kids[slot] as usize].c[me] as f64;
                        let f = frac([act.c[0] as f64, act.c[1] as f64], me, to);
                        s.legal(Decision::RaiseTo(Self::to_chips(s, s.contrib[o] + f * pot_after)))
                    }
                }).collect();
                let rows = (0..NH).map(|h| {
                    if bk[h] == 255 { return vec![0f32; 6]; }
                    let mut p = bp.post_probs(n, tex, bk[h] as usize);
                    for slot in 0..6 { if act.kids[slot] == KID_NONE { p[slot] = 0.0; } }
                    Self::thin(&mut p, 1);
                    p.to_vec()
                }).collect();
                Some((decs, rows))
            }
        }
    }

    /// after `strategy`: which of its decisions was played
    pub fn taken(&mut self, s: &Spot, idx: usize) {
        if let Some((acts, rows)) = self.last_root.take() {
            let probs = rows.iter().map(|r| r.get(idx).cloned().unwrap_or(0.0)).collect();
            self.remember(s, acts[idx], probs);
        }
    }

    /// the blueprint's decision, or None when the hand is outside what it covers
    pub fn decide(&mut self, s: &Spot) -> Option<Decision> {
        let t0 = crate::clock::Instant::now();
        let d = self.decide_inner(s);
        if s.street == 2 && std::env::var("TURN_TIME").is_ok() {
            eprintln!("TURNDECIDE {:.3}s {}", t0.elapsed().as_secs_f64(), if d.is_some() { "decided" } else { "none" });
        }
        d
    }

    fn decide_inner(&mut self, s: &Spot) -> Option<Decision> {
        if self.bps.is_empty() { return None; }
        self.keep_memo(s);
        let bi = self.pick(s.eff_bb())?;
        let (pos, path) = self.navigate(bi, s)?;
        if self.facing_shove(s) {
            if let Some(d) = self.shove_response(bi, s, &path) { return Some(d); }
        }
        if s.street == 3 && self.resolve {
            if let Some(d) = self.river(bi, s, &path) { return Some(d); }
        }
        if s.street == 2 && self.turn {
            if let Some(d) = self.turn_solve(bi, s, &path) { return Some(d); }
        }
        let bp = &self.bps[bi];
        let me = s.me;
        let o = 1 - me;
        match pos {
            Pos::Pre(n) => {
                if bp.pre[n].player != me || s.street != 0 { return None; }
                let node = bp.pre[n].clone();
                let cls = preflop_class(s.hole.0, s.hole.1);
                let mut p = bp.pre_probs(n, cls);
                if self.exploit { self.opp.adjust_pre(&mut p, crate::equity::preflop_equity()[cls], s.to_call > 0 && s.raises > 0); }
                for a in 0..4 { if node.kids[a] == Kid::None { p[a] = 0.0; } }
                let a = self.sample(p);
                Some(match a {
                    0 => s.legal(Decision::Fold),
                    1 => s.legal(Decision::Call),
                    2 => {
                        let k = match node.kids[2] { Kid::Node(k) => self.bps[bi].pre[k].c[me], Kid::Leaf(l) => self.bps[bi].leaves[l].c[me], Kid::None => 0.0 } as f64;
                        let f = frac([node.c[0] as f64, node.c[1] as f64], me, k);
                        let pot_after = s.contrib[0] + s.contrib[1] + (s.contrib[o] - s.contrib[me]).max(0.0);
                        s.legal(Decision::RaiseTo(Self::to_chips(s, s.contrib[o] + f * pot_after)))
                    }
                    _ => s.legal(Decision::RaiseTo(s.max_raise)),
                })
            }
            Pos::Post(n) => {
                let act = bp.acts[n].clone();
                if act.player != me || act.street + 1 != s.street { return None; }
                let abs = bp.abs.clone();
                let tex = texture(&s.board);
                let b = self.bucket_of(s, &abs);
                let mut p = self.bps[bi].post_probs(n, tex, b);
                for slot in 0..6 { if act.kids[slot] == KID_NONE { p[slot] = 0.0; } }
                if self.exploit {
                    // strength from the bucket: where its strength bin stands among all hands
                    let st = abs.strength(s.street, b);
                    const K: [Kind; 6] = [Kind::Fold, Kind::Passive, Kind::Aggro, Kind::Aggro, Kind::Aggro, Kind::Aggro];
                    let kinds: [Option<Kind>; 6] = std::array::from_fn(|i| (act.kids[i] != KID_NONE).then_some(K[i]));
                    self.opp.adjust(&mut p, &kinds, st, s.to_call > 0, s.to_call > 0 && s.my_bet > 0);
                }
                let slot = self.sample(p);
                Some(match slot {
                    0 => s.legal(Decision::Fold),
                    1 => s.legal(Decision::Call),
                    5 => s.legal(Decision::RaiseTo(s.max_raise)),
                    _ => {
                        let k = act.kids[slot] as usize;
                        let to = self.bps[bi].acts[k].c[me] as f64;
                        let f = frac([act.c[0] as f64, act.c[1] as f64], me, to);
                        let pot_after = s.contrib[0] + s.contrib[1] + (s.contrib[o] - s.contrib[me]).max(0.0);
                        s.legal(Decision::RaiseTo(Self::to_chips(s, s.contrib[o] + f * pot_after)))
                    }
                })
            }
        }
    }
}
