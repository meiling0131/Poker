//! River re-solving with every hand separate, on `lanes`' per-hand street (`turn::RiverGame`'s tree and hands): what
//! `turn::RiverSolver` does, and able to hold a player to a model.
use crate::clock::Instant;
use crate::lanes::{Held, Top};
use crate::turn::RiverGame;
use std::time::Duration;

pub struct Solver { pub it: usize, pub top: Top, #[cfg(target_arch = "x86_64")] avx2: bool }

impl Solver {
    pub fn new(g: &RiverGame) -> Solver {
        Solver { it: 0, top: Top::new(&g.nodes, g.b.n),
                 #[cfg(target_arch = "x86_64")]
                 avx2: std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("fma") }
    }

    /// hold a player to a model
    pub fn hold(&mut self, g: &RiverGame, board: &[u8], player: usize, m: &crate::style::Mix) {
        let st = crate::style::Strength::new(board);
        self.top.hold(Held::new(&g.nodes, g.b.n, 3, player, m, &|nd, h, out| { let v = st.now[g.b.hidx[h] as usize]; m.node(3, nd, v, v, out) }));
    }

    /// one player's update, 1 first
    pub fn iterate(&mut self, g: &RiverGame, ranges: [&[f32]; 2]) {
        self.it += 1;
        #[cfg(target_arch = "x86_64")]
        if self.avx2 {
            // SAFETY: the machine has the features this is compiled for
            unsafe { wide::step(self, g, ranges); }
            return;
        }
        self.step(g, ranges);
    }

    #[inline(always)]
    fn step(&mut self, g: &RiverGame, ranges: [&[f32]; 2]) {
        self.top.down(&g.nodes, ranges);
        self.top.up(&g.nodes, &g.b, &g.risk, self.it % 2, self.it.div_ceil(2) as f32, 4.0);
    }

    pub fn root(&self, g: &RiverGame) -> Vec<Vec<f32>> { self.top.root(&g.nodes) }
}

#[cfg(target_arch = "x86_64")]
mod wide {
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn step(s: &mut super::Solver, g: &super::RiverGame, ranges: [&[f32]; 2]) { s.step(g, ranges) }
}

/// solve within the budget (as `turn::river_solve`)
pub fn solve_run(g: &RiverGame, ranges: [&[f32]; 2], mut s: Solver, min_iters: usize, max_iters: usize, budget: Duration) -> Solver {
    let start = Instant::now();
    while s.it < max_iters {
        let e = start.elapsed();
        if e >= budget && (s.it >= min_iters || e >= budget * 8 / 7) { break; }
        s.iterate(g, ranges);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resolve::Spec;
    use crate::style::{Mix, Style};
    use crate::turn::{RiverSolver, Sizes, K};

    fn game() -> RiverGame {
        let spec = Spec { to_act: 0, c: [100.0, 100.0], bets: [0.0, 0.0], stack: [1000.0, 1000.0], opp_acted: false, min_raise: 10.0, last_inc: 10.0, raises: 0 };
        RiverGame::build(&[0u8, 14, 28, 45, 51], &spec, &Sizes::river_full(), &|_| true)
    }

    /// what player x gets a hand (chips) by the strategies `play` gives, x's own replaced by its best answer if `best`
    fn value(g: &RiverGame, r: [&[f32]; 2], x: usize, best: bool, play: &dyn Fn(usize, usize, &mut [f32])) -> f64 {
        let n = g.b.n;
        let mut ro = vec![vec![0f32; n]; g.nodes.len()];
        ro[0].copy_from_slice(r[1 - x]);
        let mut row = [0f32; 8];
        for (i, nd) in g.nodes.iter().enumerate().filter(|(_, nd)| nd.kind == K::Act) {
            for h in 0..n {
                if nd.player != x { play(i, h, &mut row[..nd.kids.len()]); } else { row.fill(1.0); }
                for (a, &k) in nd.kids.iter().enumerate() { ro[k][h] = ro[i][h] * row[a]; }
            }
        }
        let mut v = vec![vec![0f32; n]; g.nodes.len()];
        for i in (0..g.nodes.len()).rev() {
            let nd = &g.nodes[i];
            let mut out = vec![0f32; n];
            match nd.kind {
                K::Fold(f) => g.b.fold(&ro[i], if f == x { -nd.c[f] as f32 } else { nd.c[f] as f32 }, &mut out),
                K::Show => g.b.showdown(&ro[i], nd.c[0].min(nd.c[1]) as f32, &mut out),
                _ => for h in 0..n {
                    let it = nd.kids.iter().map(|&k| v[k][h]);
                    out[h] = if nd.player != x { it.sum() } else if best { it.fold(f32::MIN, f32::max) }
                             else { play(i, h, &mut row[..nd.kids.len()]); it.zip(&row).map(|(v, p)| v * p).sum() };
                },
            }
            v[i] = out;
        }
        let mut t = vec![0f32; n];
        g.b.fold(r[1 - x], 1.0, &mut t);
        let joint: f64 = (0..n).map(|h| r[x][h] as f64 * t[h] as f64).sum();
        (0..n).map(|h| r[x][h] as f64 * v[0][h] as f64).sum::<f64>() / joint
    }

    #[test]
    fn as_good_as_the_other_river_solver() {
        let g = game();
        // ranges that differ: the first player has no very strong hands
        let r = [(0..g.b.n).map(|h| if h * 10 < g.b.n * 9 { 1.0 } else { 0.1 }).collect::<Vec<f32>>(), vec![1f32; g.b.n]];
        let r = [&r[0][..], &r[1][..]];
        let (mut a, mut b) = (Solver::new(&g), RiverSolver::new(&g));
        for _ in 0..600 { a.iterate(&g, r); b.iterate(&g, r); }
        let gain = |play: &dyn Fn(usize, usize, &mut [f32])| 100.0 * (value(&g, r, 0, true, play) + value(&g, r, 1, true, play)) / 200.0;
        let new = gain(&|i, h, o| a.top.avg(i, h, o));
        let old = gain(&|i, h, o| o.copy_from_slice(&b.avg(&g, i, h)));
        eprintln!("exploitable by {new:.3}% of the pot, the other solver by {old:.3}%");
        assert!(new < 0.5 && new < 2.0 * old + 0.1);
    }

    #[test]
    fn the_best_answer_to_a_model() {
        let g = game();
        let ones = vec![1f32; g.b.n];
        let r = [&ones[..], &ones[..]];
        // folds two hands in three to a bet and never bluffs
        let s = Style { open: [0.5; 2], iso: 0.5, vs: [0.7, 0.5, 0.0], pre: 0.02, later: 0.0, bet: [0.85, 1.0, 0.0], raise: [0.95, 1.0, 0.0], call: [0.66, 0.0], soft: 0.02, top: crate::style::TOP };
        let m = Mix::one(s, 0.0);
        let mut v = Solver::new(&g);
        v.hold(&g, &[0u8, 14, 28, 45, 51], 1, &m);
        for _ in 0..400 { v.iterate(&g, r); }
        let st = crate::style::Strength::new(&[0u8, 14, 28, 45, 51]);
        let play = |i: usize, h: usize, o: &mut [f32]| {
            let x = st.now[g.b.hidx[h] as usize];
            if g.nodes[i].player == 1 { m.node(3, &g.nodes[i], x, x, o) } else { v.top.avg(i, h, o) }
        };
        let (ours, best) = (value(&g, r, 0, false, &play), value(&g, r, 0, true, &play));
        let mut even = Solver::new(&g);
        for _ in 0..400 { even.iterate(&g, r); }
        let base = value(&g, r, 0, false, &|i, h, o| if g.nodes[i].player == 1 { play(i, h, o) } else { even.top.avg(i, h, o) });
        eprintln!("against the model: balanced play {base:.1} chips, held {ours:.1}, best {best:.1}");
        assert!(best - ours < 1.0, "within half a percent of the pot of the best answer");
        assert!(ours > base + 5.0, "and well above balanced play");
        // half known: between the two
        let mut half = Solver::new(&g);
        half.hold(&g, &[0u8, 14, 28, 45, 51], 1, &Mix::one(s, 0.5));
        for _ in 0..400 { half.iterate(&g, r); }
        let mid = value(&g, r, 0, false, &|i, h, o| if g.nodes[i].player == 1 { play(i, h, o) } else { half.top.avg(i, h, o) });
        eprintln!("half known {mid:.1}");
        assert!(mid > base && mid <= best);
        // one who plays three hands in ten as if they were any others: the solve that knows it does best against that
        let m = Mix { slip: 0.3, ..Mix::one(s, 0.0) };
        let mean: Vec<Vec<f32>> = g.nodes.iter().enumerate().map(|(i, nd)| {
            let (mut t, mut o) = (vec![0f32; nd.kids.len()], vec![0f32; nd.kids.len()]);
            if nd.player == 1 && !t.is_empty() { for h in 0..g.b.n { play(i, h, &mut o); for (t, o) in t.iter_mut().zip(&o) { *t += o / g.b.n as f32; } } }
            t
        }).collect();
        let slips = |i: usize, h: usize, o: &mut [f32]| { play(i, h, o); for (o, x) in o.iter_mut().zip(&mean[i]) { *o += 0.3 * (x - *o); } };
        let mut knows = Solver::new(&g);
        knows.hold(&g, &[0u8, 14, 28, 45, 51], 1, &m);
        for _ in 0..400 { knows.iterate(&g, r); }
        let against = |v: &Solver, best: bool| value(&g, r, 0, best, &|i, h, o| if g.nodes[i].player == 1 { slips(i, h, o) } else { v.top.avg(i, h, o) });
        let (best, knows, not) = (against(&knows, true), against(&knows, false), against(&v, false));
        eprintln!("against slips: best {best:.1}, held to them {knows:.1}, held to the style without {not:.1}");
        assert!(best - knows < 1.0 && knows > not);
    }
}
