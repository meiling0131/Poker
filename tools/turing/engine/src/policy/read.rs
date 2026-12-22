//! Play against a modelled opponent: its range from what the model says of its actions, and re-solves in which the
//! modelled share of its play is held to the model (`lanes::Held`), so that ours is the best answer to it as far as the
//! model is trusted and stays sound against the rest.
use super::*;
use crate::learner::Step;
use crate::past::PastHand;
use crate::preflop::{Game, Plan, Pot, Real, Values};
use crate::style::{Ask, Mix, Strength};
use crate::{vflop, vriver, vturn};
use std::sync::Arc;
use std::time::Duration;

/// chances by hand number
type ByHand = Vec<f32>;

impl Policy {
    /// every hand's strength on a board, kept for the hand's boards
    fn strengths(&self, board: &[u8]) -> Arc<Strength> {
        let mut c = self.strengths.borrow_mut();
        if let Some(s) = c.iter().find(|s| s.board == board) { return s.clone(); }
        if c.len() > 8 { c.clear(); }
        c.push(Arc::new(Strength::new(board)));
        c.last().unwrap().clone()
    }

    /// the blueprint's chances, by hand, of an action (its slot at a node) and of its kind (any size of raise); with
    /// `level` as they are for the hands of about the same strength
    fn chances(&self, bi: usize, pos: Pos, slot: usize, board: &[u8]) -> (ByHand, ByHand) {
        let bp = &self.bps[bi];
        let pair = |p: &[f32]| (p[slot], if slot < 2 { p[slot] } else { p[2..].iter().sum() });
        match pos {
            Pos::Pre(n) => {
                let mut by: Vec<(f32, f32)> = (0..169).map(|c| pair(&bp.pre_probs(n, c))).collect();
                if self.level { by = level_classes(&by); }
                (0..NH).map(|h| { let (a, b) = hand_cards(h); by[preflop_class(a, b)] }).unzip()
            }
            Pos::Post(n) => {
                let board = &board[..3 + bp.acts[n].street];
                let (bk, tex) = (self.buckets(board, &bp.abs), texture(board));
                let (mut one, mut any): (ByHand, ByHand) = (0..NH).map(|h| if bk[h] == u16::MAX { (0.0, 0.0) } else { pair(&bp.post_probs(n, tex, bk[h] as usize)) }).unzip();
                if self.level {
                    let st = self.strengths(board);
                    let mut at: Vec<usize> = (0..NH).filter(|&h| bk[h] != u16::MAX).collect();
                    at.sort_by(|&a, &b| (st.now[a] + st.later[a]).total_cmp(&(st.now[b] + st.later[b])));
                    level_hands(&at, &mut one);
                    level_hands(&at, &mut any);
                }
                (one, any)
            }
        }
    }

    /// what an action was a choice of, from the chips in before it and the smaller stack at the start (big
    /// blinds; 0: not known)
    fn ask(street: usize, player: usize, raises: u32, cur: [f64; 2], eff: f64) -> Ask {
        let owed = (cur[1 - player] - cur[player]).max(0.0);
        Ask { street, odds: (owed / (cur[0] + cur[1] + owed)) as f32, open: street == 0 && raises == 0 && player == 1, last: player == 1, again: street == 0 && raises > 1, short: street == 0 && eff > 0.0 && eff < crate::style::SHORT }
    }

    /// the opponent's range by the model and, for the share of its play that is not known, the blueprint
    fn their_range(&self, bi: usize, s: &Spot, path: &[(Pos, usize)], m: &Mix) -> ByHand {
        let used = crate::cards::mask(&s.board);
        let mut r: Vec<f32> = (0..NH).map(|h| { let (a, b) = hand_cards(h); if used >> a & 1 == 1 || used >> b & 1 == 1 { 0.0 } else { 1.0 } }).collect();
        let (mut cur, mut street, mut raises) = ([1.0f64, 0.5f64], 0usize, 0u32);
        for (a, &(pos, slot)) in s.hist.iter().zip(path) {
            if a.street != street { street = a.street; raises = 0; }
            if a.player != s.me {
                let q = Self::ask(street, a.player, raises, cur, s.eff_bb());
                let did = did(a.kind);
                let st = self.strengths(if street == 0 { &[] } else { &s.board[..street + 2] });
                let (size, kind) = self.chances(bi, pos, slot, &s.board);
                // how much of the kind's play takes this size: in the model the same for every hand, but for large bets as
                // far as size tells (`Mix::lean`)
                let (x, y) = r.iter().zip(size.iter().zip(&kind)).fold((0f32, 0f32), |t, (r, (s, k))| (t.0 + r * s, t.1 + r * k));
                let free = m.free_for(&q);
                // players have sizes of their own: half as the blueprint shares its raises, half one in three
                let share = if did == 2 { 0.5 * if y > 0.0 { x / y } else { 0.33 } + 0.17 } else { 1.0 };
                let act: Vec<f32> = r.iter().enumerate().map(|(h, &x)| if x > 0.0 { m.act(&q, st.now[h], st.later[h])[did] } else { 0.0 }).collect();
                let lean = Self::large(m, &q, did, a, cur, s.eff_bb(), &r, &act, &st);
                let at: Vec<usize> = (0..NH).filter(|&h| r[h] > 0.0).collect();
                let mut p: Vec<f32> = at.iter().map(|&h| free * size[h] + (1.0 - free) * share * act[h] * lean.as_ref().map_or(1.0, |l| l[h])).collect();
                crate::style::slipped(m.slip, &mut p);
                for (&h, p) in at.iter().zip(&p) { r[h] *= p; }
            }
            raises += (did(a.kind) == 2) as u32;
            cur[a.player] = a.total;
        }
        r
    }

    /// a bet's or raise's size in pots (after a call), of the chips the smaller stack can win or lose
    fn pots(o: usize, total: f64, cur: [f64; 2], eff: f64) -> f32 { ((total.min(eff) - cur[o]) / (2.0 * cur[o]).max(1e-9)) as f32 }

    /// how much more likely each hand is to make this action than the model has it, where its size tells (`Mix::lean`)
    #[allow(clippy::too_many_arguments)]
    fn large(m: &Mix, q: &Ask, did: usize, a: &HAct, cur: [f64; 2], eff: f64, r: &[f32], act: &[f32], st: &Strength) -> Option<ByHand> {
        if did != 2 || q.street == 0 || m.sized <= 0.0 { return None; }
        let strong: Vec<f32> = st.now.iter().zip(&st.later).map(|(a, b)| a + b).collect();
        m.lean(Self::pots(1 - a.player, a.total, cur, eff), &r.iter().zip(act).map(|(r, x)| r * x).collect::<Vec<_>>(), &strong)
    }

    /// facing an all in after the flop: the opponent's range before it, how often each hand moves in as far as we know this
    /// player (times that share of its play), and the share not known; None without such knowledge
    pub(super) fn known_jam(&self, bi: usize, s: &Spot, before: &[(Pos, usize)]) -> Option<(ByHand, ByHand, f32)> {
        let m = self.held().filter(|m| m.sized > 0.0)?;
        let (a, first) = s.hist.split_last()?;
        let mut cur = [1.0f64, 0.5f64];
        for x in first { cur[x.player] = x.total; }
        let r = self.their_range(bi, s, before, m);
        if r.iter().sum::<f32>() <= 0.0 { return None; }
        let (q, st) = (Self::ask(s.street, a.player, 0, cur, s.eff_bb()), self.strengths(&s.board));
        let act: Vec<f32> = r.iter().enumerate().map(|(h, &x)| if x > 0.0 { m.act(&q, st.now[h], st.later[h])[2] } else { 0.0 }).collect();
        let lean = Self::large(m, &q, 2, a, cur, s.eff_bb(), &r, &act, &st);
        // how many of its bets are all in: as many as are this large; of a usual size, with so little behind, half
        let share = (1.0 - m.free_for(&q)) * m.tail(Self::pots(s.me, a.total, cur, s.eff_bb())).unwrap_or(0.5);
        let mut jam: ByHand = act.iter().enumerate().map(|(h, x)| share * x * lean.as_ref().map_or(1.0, |l| l[h])).collect();
        if m.slip > 0.0 {
            let mean = jam.iter().sum::<f32>() / r.iter().filter(|x| **x > 0.0).count().max(1) as f32;
            for (x, r) in jam.iter_mut().zip(&r) { if *r > 0.0 { *x += m.slip * (mean - *x); } }
        }
        Some((r, jam, m.free_for(&q)))
    }

    /// the opponent's range for a solve, with what we know of it
    pub(super) fn blend(&self, bi: usize, s: &Spot, path: &[(Pos, usize)], rr: &mut [Vec<f32>; 2]) {
        let Some(l) = &self.learner else { return };
        let r = self.their_range(bi, s, path, &l.mix);
        if r.iter().sum::<f32>() > 0.0 { rr[1 - s.me] = r; }
    }

    /// a finished hand for the learner (`observe`)
    pub(super) fn study(&mut self, h: &PastHand) {
        let Some(mut l) = self.learner.take() else { return };
        let bi = if h.eff > 0.0 { self.pick(h.eff) } else { None };
        let mut steps = vec![];
        let (mut cur, mut street, mut raises) = ([1.0f64, 0.5f64], 0usize, 0u32);
        for (i, a) in h.hist.iter().enumerate() {
            if a.street != street { street = a.street; raises = 0; }
            if a.player != h.me {
                let d = did(a.kind);
                let bal = bi.and_then(|bi| {
                    let before = Spot { hole: (0, 1), board: h.board.clone(), street, pot: 0, to_call: 0, my_stack: 1, opp_stack: 1, my_bet: 0, opp_bet: 0, min_raise: 0, max_raise: 0,
                                        bb: 100, button: h.me == 1, can_raise: false, raises, opp_aggr: 0, my_aggr_last: false, start_eff: (h.eff * 100.0) as i64, me: h.me,
                                        hist: h.hist[..i].to_vec(), contrib: cur };
                    self.navigate(bi, &before).map(|(pos, _)| self.chances(bi, pos, d, &h.board).1)
                }).unwrap_or_default();
                let jam = (street == 0 && d == 2 && h.eff > 0.0).then(|| (crate::style::jam_kind(raises, h.eff), a.kind == AKind::AllIn || a.total >= 0.9 * h.eff));
                let size = (street > 0 && d == 2 && h.eff > 0.0).then(|| (Self::pots(h.me, a.total, cur, h.eff), a.kind == AKind::AllIn || a.total >= 0.95 * h.eff));
                steps.push(Step { ask: Self::ask(street, a.player, raises, cur, h.eff), did: d, st: self.strengths(if street == 0 { &[] } else { &h.board[..street + 2] }), bal, jam, size });
            }
            raises += (did(a.kind) == 2) as u32;
            cur[a.player] = a.total;
        }
        let ours = h.hole.map_or(0, |(a, b)| 1u64 << a | 1u64 << b);
        l.learn(&steps, crate::cards::mask(&h.board) | ours, h.shown.map(|(a, b)| hand_index(a, b)));
        self.learner = Some(l);
    }

    /// what a flop is worth to us beyond the preflop tables, in pots, as far as the opponent is known
    fn beyond<'a>(&'a self, m: &'a Mix, stack: f32) -> impl Fn(&Pot) -> Vec<f32> + 'a {
        let edge = self.edge.as_ref().filter(|_| self.edge_share > 0.0);
        let traits = if edge.is_some() { crate::learner::traits(m) } else { [0.0; crate::learner::TRAITS] };
        move |pot| {
            let Some(e) = edge else { return vec![self.pre_x; crate::preflop::NC] };
            // nor do solves live reach all that the fit's did, knowing them wholly
            let known = 1.0 - crate::style::LATER.iter().map(|&k| m.free[k]).sum::<f32>() / 8.0;
            e.pots(stack, pot, &traits).iter().map(|x| x * known * self.edge_share).collect()
        }
    }

    /// what we win a hand on average, and its mean square, from a seat (big blinds), by our plan before the flop
    /// (None: solved here)
    fn measure(&self, bp: &Blueprint, v: &Values, real: &Real, me: usize, plan: Option<&Plan>) -> Option<(f64, f64)> {
        let m = &self.learner.as_ref()?.mix;
        let g = Game::new(bp, v, real, &Risk { me, ..Default::default() }, self.beyond(m, real.stack));
        let (model, free) = (g.model(m), g.free(m));
        let solved;
        let ours = match plan { Some(p) => p, None => { solved = g.solve(Some((1 - me, &model, &free)), 100); &solved } };
        let theirs = g.held(1 - me, ours, &model, &free);
        Some((g.worth(me, ours, &theirs, false), Game::squares(bp, v, real).worth(me, ours, &theirs, false).abs()))
    }

    /// the match-win scoring's k with a learner: with a result per hand of mean m and mean square q the chance to win all
    /// T chips from x is (1 - e^(-kx/T)) / (1 - e^-k), k = 2mT/q (a drifting random walk). `total`: T in big blinds. None:
    /// not to be had, or not wanted
    pub(super) fn expected_k(&self, total: f64) -> Option<f64> {
        const MOST: f64 = 3.0;
        self.learner.as_ref()?;
        if self.k_set.is_some() { return self.k_set; }
        let (a, b) = (self.expect[0]?, self.expect[1]?);
        (self.k_share > 0.0).then(|| (self.k_share * 2.0 * (a.0 + b.0) * total / (a.1 + b.1)).clamp(0.0, MOST))
    }

    /// a preflop decision solved with the opponent held to what we know of it, once that is something; None: the
    /// blueprint's (what we expect to win is worked out all the same)
    pub(super) fn pre_solve(&mut self, s: &Spot) -> Option<Decision> {
        const ROUNDS: usize = 200;
        let m = &self.learner.as_ref()?.mix;
        let known = [0, 1, 2, 9, 12].iter().any(|&k| m.free[k] <= self.pre_free);
        if !known && self.k_share <= 0.0 { return None; }
        let v = self.pre_v.clone()?;
        let bi = self.pick(s.eff_bb())?;
        let v = v.iter().find(|v| (v.stack - self.bps[bi].stack).abs() < 0.01)?;
        let (Pos::Pre(n), path) = self.navigate(bi, s)? else { return None };
        let bp = &self.bps[bi];
        if bp.pre[n].player != s.me { return None; }
        let real: Vec<(usize, usize, f32)> = path.iter().zip(&s.hist).filter_map(|(&(p, slot), a)| match p { Pos::Pre(n) => Some((n, slot, a.total as f32)), _ => None }).collect();
        let bb = s.bb as f64;
        let stack = s.eff_bb() as f32;
        if self.k_share > 0.0 && self.expect.contains(&None) {
            let e = [0, 1].map(|me| self.measure(bp, v, &Real { stack, path: &[], most: self.pre_most }, me, None));
            self.expect = e;
        }
        let bp = &self.bps[bi];
        let mut r = self.risk(s);
        r.k = r.k.max(self.shover_k());
        let m = &self.learner.as_ref()?.mix;
        let real = Real { stack, path: &real, most: self.pre_most };
        let g = Game::new(bp, v, &real, &Risk { s0: r.s0 / bb, total: r.total / bb, ..r }, self.beyond(m, stack));
        let plan = g.solve(Some((1 - s.me, &g.model(m), &g.free(m))), ROUNDS);
        if self.k_share > 0.0 { let e = self.measure(bp, v, &real, s.me, Some(&plan)); self.expect[s.me] = e; }
        if !known { return None; }
        let a = self.sample(plan[n][preflop_class(s.hole.0, s.hole.1)]);
        let to = g.raise_to(n, a).map(|to| Self::to_chips(s, to as f64));
        let act = match a { 0 => SAct::Fold, 1 => SAct::Call, _ => SAct::Raise(to.unwrap_or(0) as f64) };
        self.remember(s, act, (0..NH).map(|h| { let (c, d) = hand_cards(h); plan[n][preflop_class(c, d)][a] }).collect());
        Some(s.legal(match a { 0 => Decision::Fold, 1 => Decision::Call, 3 => Decision::RaiseTo(s.max_raise), _ => Decision::RaiseTo(to?) }))
    }

    /// bet sizes for a solve: the opponent's its own, as far as they are learned
    pub(super) fn suited(&self, me: usize, sz: &Sizes) -> Sizes {
        let their = self.held().and_then(|m| Some((1 - me, m.typical(false)?, m.typical(true)?)));
        Sizes { their, ..sz.clone() }
    }

    /// the opponent held to what we know of it in a solve
    pub(super) fn held(&self) -> Option<&Mix> { self.learner.as_ref().map(|l| &l.mix) }

    pub(super) fn flop_root(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<(Vec<SAct>, Vec<Vec<f32>>)> {
        let o = self.flop_v.clone()?;
        if s.board.len() != 3 || s.opp_stack == 0 || s.to_call >= s.my_stack { return None; }
        let start = crate::clock::Instant::now();
        let (me, ours) = (s.me, hand_index(s.hole.0, s.hole.1));
        let (rr, keep) = self.solve_ranges(bi, s, path)?;
        let sizes = [0, 1, 2].map(|i| self.suited(me, &self.flop_sizes[i]));
        let mut g = vflop::FlopGame::build(&s.board, &Self::spec(s), s.bb as f64, &sizes, &|h| keep[h]);
        g.risk = self.risk(s);
        let mine = g.pos[ours];
        if mine < 0 || g.nodes[0].kids.len() < 2 { return None; }
        let mut rv = rr.map(|r| g.fs.hidx.iter().map(|&h| r[h as usize]).collect::<Vec<f32>>());
        if rv[1 - me].iter().sum::<f32>() <= 0.0 { return None; }
        if rv[me][mine as usize] <= 0.0 { rv[me][mine as usize] = 1e-3; }
        let seed = self.coin().to_bits();
        let r = [&rv[0][..], &rv[1][..]];
        let mut v = vflop::Solver::new(&g, r, o, seed);
        if let Some(m) = self.held() { v.hold(&g, 1 - me, m); }
        let budget = self.timed(s, self.turn_budget);
        while start.elapsed() < budget || (v.it < 40 && start.elapsed() < budget * 8 / 7) { v.iterate(&g, r); }
        if v.it < 40 { return None; }
        let mut rows = vec![vec![]; NH];
        for (row, &h) in v.root(&g).into_iter().zip(&g.fs.hidx) { rows[h as usize] = row; }
        Some((g.nodes[0].acts.clone(), rows))
    }

    pub(super) fn turn_new(&mut self, g: &TurnGame, r: [&[f32]; 2], me: usize, budget: Duration, seed: u64) -> Option<Vec<Vec<f32>>> {
        let start = crate::clock::Instant::now();
        let mut v = vturn::Solver::new(g, r, self.turn_v.clone()?, seed);
        if let Some(m) = self.held() { v.hold(g, 1 - me, m); }
        while start.elapsed() < budget || (v.it < 40 && start.elapsed() < budget * 8 / 7) { v.iterate(g, r); }
        (v.it >= 40).then(|| v.root(g))      // else too slow a machine for this tree: the blueprint's play instead
    }

    pub(super) fn river_new(&mut self, bi: usize, s: &Spot, path: &[(Pos, usize)]) -> Option<(Vec<SAct>, Vec<Vec<f32>>)> {
        let (me, ours) = (s.me, hand_index(s.hole.0, s.hole.1));
        let (rr, keep) = self.solve_ranges(bi, s, path)?;
        let mut g = RiverGame::build(&s.board, &Self::spec(s), &self.suited(me, &self.river_sizes), &|h| keep[h]);
        g.risk = self.risk(s);
        let mine = g.pos[ours];
        if mine < 0 { return None; }
        let mut rv = rr.map(|r| g.b.hidx.iter().map(|&h| r[h as usize]).collect::<Vec<f32>>());
        if rv[1 - me].iter().sum::<f32>() <= 0.0 { return None; }
        if rv[me][mine as usize] <= 0.0 { rv[me][mine as usize] = 1e-3; }
        let r = [&rv[0][..], &rv[1][..]];
        let mut v = vriver::Solver::new(&g);
        if let Some(m) = self.held() { v.hold(&g, &s.board, 1 - me, m); }
        let v = vriver::solve_run(&g, r, v, 40, 4000, self.timed(s, self.budget));
        let mut rows = vec![vec![]; NH];
        for (row, &h) in v.root(&g).into_iter().zip(&g.b.hidx) { rows[h as usize] = row; }
        Some((g.nodes[0].acts.clone(), rows))
    }
}

/// after the flop: each hand's chance averaged over the hundred hands below and above it, `at` in order of strength
fn level_hands(at: &[usize], v: &mut [f32]) {
    const SIDE: usize = 100;
    let mut sum = vec![0f32; at.len() + 1];
    for (i, &h) in at.iter().enumerate() { sum[i + 1] = sum[i] + v[h]; }
    for (i, &h) in at.iter().enumerate() {
        let (a, b) = (i.saturating_sub(SIDE), (i + SIDE + 1).min(at.len()));
        v[h] = (sum[b] - sum[a]) / (b - a) as f32;
    }
}

/// before the flop: each class's chances averaged over the classes near it in equity against any hand, less with their
/// distance and none more than six in a hundred hands away
fn level_classes(by: &[(f32, f32)]) -> Vec<(f32, f32)> {
    const WIDTH: f32 = 0.06;
    let hands = |c: usize| if c < 13 { 6f32 } else if c < 91 { 4.0 } else { 12.0 };
    let eq = crate::equity::preflop_equity();
    let mut at: Vec<usize> = (0..169).collect();
    at.sort_by(|&a, &b| eq[a].total_cmp(&eq[b]));
    let (mut place, mut below) = ([0f32; 169], 0.0);
    for &c in &at { place[c] = (below + hands(c) / 2.0) / 1326.0; below += hands(c); }
    (0..169).map(|c| {
        let mut t = (0f32, 0f32, 0f32);
        for d in 0..169 {
            let w = (1.0 - (place[c] - place[d]).abs() / WIDTH).max(0.0) * hands(d);
            t = (t.0 + w * by[d].0, t.1 + w * by[d].1, t.2 + w);
        }
        (t.0 / t.2, t.1 / t.2)
    }).collect()
}

/// one hand's chances in a strategy by hand (`Policy::strategy`, no solving), as for the hands of about its strength: how
/// the simulator's partners play what we do not know of them
pub fn leveled(rows: &[Vec<f32>], board: &[u8], hand: usize) -> Vec<f32> {
    let k = rows[hand].len();
    let class = |h: usize| { let (a, b) = hand_cards(h); preflop_class(a, b) };
    let mut p: Vec<f32> = if board.is_empty() {
        let mut of = vec![0usize; 169];
        for h in 0..NH { of[class(h)] = h; }
        (0..k).map(|a| level_classes(&of.iter().map(|&h| (rows[h][a], 0.0)).collect::<Vec<_>>())[class(hand)].0).collect()
    } else {
        let st = Strength::new(board);
        let used = crate::cards::mask(board);
        let mut at: Vec<usize> = (0..NH).filter(|&h| { let (a, b) = hand_cards(h); used >> a & 1 == 0 && used >> b & 1 == 0 && rows[h].len() == k && rows[h].iter().sum::<f32>() > 0.0 }).collect();
        at.sort_by(|&a, &b| (st.now[a] + st.later[a]).total_cmp(&(st.now[b] + st.later[b])));
        (0..k).map(|a| { let mut v: Vec<f32> = rows.iter().map(|r| r.get(a).copied().unwrap_or(0.0)).collect(); level_hands(&at, &mut v); v[hand] }).collect()
    };
    let t: f32 = p.iter().sum();
    if t > 0.0 { for x in p.iter_mut() { *x /= t; } }
    p
}

/// 0 fold, 1 check or call, 2 bet or raise
fn did(k: AKind) -> usize { match k { AKind::Fold => 0, AKind::Check | AKind::Call => 1, _ => 2 } }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hands_of_about_the_same_strength_play_alike() {
        // every other hand bluffs, the best third bets for value: what is left is how often a hand of its strength bets
        let at: Vec<usize> = (0..1100).rev().collect();
        let mut v: Vec<f32> = (0..1100).map(|h| if h >= 733 || h % 2 == 0 { 1.0 } else { 0.0 }).collect();
        level_hands(&at, &mut v);
        assert!((0..600).all(|h| (v[h] - 0.5).abs() < 0.01) && (850..1100).all(|h| v[h] > 0.999));
        assert!((734..832).all(|h| v[h] <= v[h + 1] + 0.006));
        // hands that are not there stay as they are
        let mut v = vec![0.25f32, 7.0, 0.75];
        level_hands(&[0, 2], &mut v);
        assert_eq!(v, [0.5, 7.0, 0.5]);
    }

    #[test]
    fn classes_of_about_the_same_equity_play_alike() {
        let same = level_classes(&[(0.3, 0.6); 169]);
        assert!(same.iter().all(|x| (x.0 - 0.3).abs() < 1e-5 && (x.1 - 0.6).abs() < 1e-5));
        // of all hands only seven-two offsuit raises: now the weak hands do, each a little, and the best still do not
        let mut by = [(0.0, 0.0); 169];
        by[91 + 5 * 4 / 2] = (1.0, 1.0);
        let l = level_classes(&by);
        let n: f32 = l.iter().map(|x| x.0).sum();
        assert!(l.iter().all(|x| x.0 < 0.5) && n > 0.5 && l[12].0 == 0.0 && l[11].0 == 0.0);
    }
}
