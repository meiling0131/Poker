//! Facing an all in (or a bet that covers us) after the flop, when calling ends the betting: the call is decided in a
//! small game solved with exact hands. The opponent, with their range from before the all in, either moves in or
//! takes what checking it down would give them (their equity share of the pot as it stands; when they faced our bet,
//! the better of that and folding); we, with our range, call or fold. Equities run over every runout (a sample of
//! them on the flop). The blueprint's own play at such nodes is barely trained: they are rarely reached.

use crate::cards::{mask, NH};
use crate::eval::eval;
use crate::showdown::{Board, Sorted};
use crate::clock::Instant;
use crate::risk::Risk;
use std::time::Duration;

pub struct ShoveGame {
    pub n: usize,
    pub hidx: Vec<u16>,   // position -> hand number
    pub pos: Vec<i16>,    // hand number -> position, -1 if not in the game
    now: Sorted,          // the game's hands in position order (their cards say who can face whom)
    runs: Vec<Sorted>,    // one per runout, `vh` holding positions
    pairs: f32,           // runouts that two compatible hands share, among `runs`
}

impl ShoveGame {
    /// the hands on `board` (3 to 5 cards) that `keep` accepts; at most `max_runs` runouts, sampled by `seed`
    pub fn build(board: &[u8], keep: &dyn Fn(usize) -> bool, max_runs: usize, seed: u64) -> ShoveGame {
        assert!((3..=5).contains(&board.len()));
        let b = Board::new(board);
        let (mut hidx, mut cards) = (vec![], vec![]);
        let mut pos = vec![-1i16; NH];
        for v in 0..b.nv {
            let h = b.hidx[v] as usize;
            if keep(h) {
                pos[h] = hidx.len() as i16;
                hidx.push(h as u16);
                cards.push(b.cards[v]);
            }
        }
        let n = hidx.len();
        let now = Sorted::from_hands((0..n).map(|p| (0u32, cards[p], p as u16, hidx[p])).collect());
        let used = mask(board);
        let rem: Vec<u8> = (0..52u8).filter(|&c| used >> c & 1 == 0).collect();
        let mut outs: Vec<Vec<u8>> = match 5 - board.len() {
            0 => vec![vec![]],
            1 => rem.iter().map(|&c| vec![c]).collect(),
            _ => (0..rem.len()).flat_map(|i| (i + 1..rem.len()).map(move |j| (i, j))).map(|(i, j)| vec![rem[i], rem[j]]).collect(),
        };
        let all = outs.len();
        if outs.len() > max_runs {
            let mut x = seed | 1;
            for i in (1..outs.len()).rev() {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                outs.swap(i, (x % (i as u64 + 1)) as usize);
            }
            outs.truncate(max_runs);
        }
        let mut full = [0u8; 7];
        full[2..2 + board.len()].copy_from_slice(board);
        let runs = outs.iter().map(|o| {
            full[2 + board.len()..].copy_from_slice(o);
            let om = mask(o);
            Sorted::from_hands((0..n).filter(|&p| om >> cards[p].0 & 1 == 0 && om >> cards[p].1 & 1 == 0).map(|p| {
                let mut cs = full;
                cs[0] = cards[p].0;
                cs[1] = cards[p].1;
                (eval(&cs), cards[p], p as u16, hidx[p])
            }).collect())
        }).collect::<Vec<_>>();
        let unseen = (52 - board.len() - 4) as f64;
        let shared = match 5 - board.len() { 0 => 1.0, 1 => unseen, _ => unseen * (unseen - 1.0) / 2.0 };
        let pairs = (shared * runs.len() as f64 / all as f64) as f32;
        ShoveGame { n, hidx, pos, now, runs, pairs }
    }

    /// out[p] = the sum over the other player's weights `w` of (win - lose) for hand p, averaged over the runouts:
    /// its equity edge (2 * equity - 1) times the mass it faces
    pub fn edge(&self, w: &[f32], out: &mut [f32]) {
        out[..self.n].iter_mut().for_each(|x| *x = 0.0);
        let (mut wr, mut o) = (Vec::with_capacity(self.n), vec![0f32; self.n]);
        for r in &self.runs {
            wr.clear();
            wr.extend(r.vh.iter().map(|&p| w[p as usize]));
            r.showdown(&wr, 1.0, &mut o);
            for (k, &p) in r.vh.iter().enumerate() { out[p as usize] += o[k]; }
        }
        let inv = 1.0 / self.pairs.max(1e-9);
        out[..self.n].iter_mut().for_each(|x| *x *= inv);
    }

    /// out[p] = the mass of `w` hand p can face
    pub fn mass(&self, w: &[f32], out: &mut [f32]) { self.now.fold(w, 1.0, out); }

    /// our call probability at every position, and the iterations run. `me`, `opp`: reach by position (theirs from
    /// before the all in); chips: `ours` we have in, `theirs_before` they had in before moving in, `stake` what each
    /// has in once we call
    pub fn solve(&self, me: &[f32], opp: &[f32], ours: f32, theirs_before: f32, stake: f32, max_iters: usize,
                 budget: Duration) -> (Vec<f32>, usize) {
        self.solve_risk(me, opp, None, ours, theirs_before, stake, max_iters, budget, &Risk::default(), 0, 1)
    }

    /// `solve`, the hand's ends scored by `risk` (the chance of winning the match; `us`, `them`: our and their player
    /// numbers in it). Wins and losses are told apart as (mass + edge) / 2 and (mass - edge) / 2 (ties as half each).
    /// `known`: by position how often they move in as far as we know them (times that share of their play), and the share
    /// that is not known, which plays the game's solution
    #[allow(clippy::too_many_arguments)]
    pub fn solve_risk(&self, me: &[f32], opp: &[f32], known: Option<(&[f32], f32)>, ours: f32, theirs_before: f32, stake: f32, max_iters: usize,
                      budget: Duration, risk: &Risk, us: usize, them: usize) -> (Vec<f32>, usize) {
        let n = self.n;
        let (mut e, mut t) = (vec![0f32; n], vec![0f32; n]);
        self.edge(me, &mut e);
        self.mass(me, &mut t);
        let facing = theirs_before < ours - 1e-3;
        // payoffs: (win, lose) of a called all in for us and for them; our fold; their check-down of the pot as it
        // stands (each with `ours` in), and their fold when they face our bet
        let (cw, cl) = risk.show(us, stake as f64);
        let (tw, tl) = risk.show(them, stake as f64);
        let fold_us = risk.val(us, -(ours as f64));
        let fold_them_vs_shove = risk.val(them, -(ours as f64));
        let (dw, dl) = risk.show(them, ours as f64);
        let fold_them = risk.val(them, theirs_before as f64);
        let alt: Vec<f32> = (0..n).map(|p| {
            let down = dw * (t[p] + e[p]) / 2.0 - dl * (t[p] - e[p]) / 2.0;
            if facing { down.max(fold_them * t[p]) } else { down }
        }).collect();
        let (mut rc, mut rf, mut rs, mut ra) = (vec![0f32; n], vec![0f32; n], vec![0f32; n], vec![0f32; n]);
        let (mut call, mut shove) = (vec![0.5f32; n], vec![0.5f32; n]);
        let (mut avg, mut wsum) = (vec![0f64; n], 0f64);
        let (mut w, mut tc) = (vec![0f32; n], vec![0f32; n]);
        let start = Instant::now();
        let mut it = 0;
        while it < max_iters && (it < 20 || start.elapsed() < budget) {
            it += 1;
            // ours, against their range moving in (CFR+, averages weighted by iteration)
            match known {
                None => for p in 0..n { w[p] = opp[p] * shove[p]; },
                Some((jam, free)) => for p in 0..n { w[p] = opp[p] * (free * shove[p] + jam[p]); },
            }
            self.edge(&w, &mut e);
            self.mass(&w, &mut t);
            for p in 0..n {
                let (vc, vf) = (cw * (t[p] + e[p]) / 2.0 - cl * (t[p] - e[p]) / 2.0, fold_us * t[p]);
                let v = call[p] * vc + (1.0 - call[p]) * vf;
                rc[p] = (rc[p] + vc - v).max(0.0);
                rf[p] = (rf[p] + vf - v).max(0.0);
                avg[p] += it as f64 * call[p] as f64;
                let s = rc[p] + rf[p];
                call[p] = if s > 0.0 { rc[p] / s } else { 0.5 };
            }
            wsum += it as f64;
            // theirs, against our range calling
            for p in 0..n { w[p] = me[p] * call[p]; }
            self.edge(&w, &mut e);
            self.mass(&w, &mut tc);
            for p in 0..n { w[p] = me[p] * (1.0 - call[p]); }
            self.mass(&w, &mut t);
            for p in 0..n {
                let (vs, va) = (tw * (tc[p] + e[p]) / 2.0 - tl * (tc[p] - e[p]) / 2.0 + fold_them_vs_shove * t[p], alt[p]);
                let v = shove[p] * vs + (1.0 - shove[p]) * va;
                rs[p] = (rs[p] + vs - v).max(0.0);
                ra[p] = (ra[p] + va - v).max(0.0);
                let s = rs[p] + ra[p];
                shove[p] = if s > 0.0 { rs[p] / s } else { 0.5 };
            }
        }
        ((0..n).map(|p| (avg[p] / wsum.max(1e-12)) as f32).collect(), it)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// equity edges against a range match counting every runout by hand
    #[test]
    fn edge_matches_enumeration() {
        let board = [0u8, 14, 28, 45];          // a turn
        let g = ShoveGame::build(&board, &|_| true, 1000, 1);
        let mut w = vec![0f32; g.n];
        for p in 0..g.n { w[p] = ((p * 7919) % 13) as f32 / 13.0; }
        let mut e = vec![0f32; g.n];
        g.edge(&w, &mut e);
        for &p in &[0usize, 100, 555, 1000] {
            let (h, (a, b)) = (g.hidx[p], crate::cards::hand_cards(g.hidx[p] as usize));
            let _ = h;
            let mut want = 0f64;
            for q in 0..g.n {
                let (c, d) = crate::cards::hand_cards(g.hidx[q] as usize);
                if [c, d].contains(&a) || [c, d].contains(&b) { continue; }
                let (mut win, mut cnt) = (0f64, 0f64);
                for r in 0..52u8 {
                    if board.contains(&r) || [a, b, c, d].contains(&r) { continue; }
                    let x = eval(&[a, b, board[0], board[1], board[2], board[3], r]);
                    let y = eval(&[c, d, board[0], board[1], board[2], board[3], r]);
                    win += if x > y { 1.0 } else if x < y { -1.0 } else { 0.0 };
                    cnt += 1.0;
                }
                want += w[q] as f64 * win / cnt;
            }
            assert!((e[p] as f64 - want).abs() < 1e-2 + 1e-4 * want.abs(), "{} {}", e[p], want);
        }
    }

    /// against an all in many times the pot, only the top of a range calls, about as often as keeps the all in
    /// from profiting with any two cards (the pot over pot plus bet)
    #[test]
    fn huge_all_in_called_by_the_top() {
        let board = [0u8, 14, 28, 45];
        let g = ShoveGame::build(&board, &|_| true, 1000, 1);
        let r = vec![1f32; g.n];
        let (c, it) = g.solve(&r, &r, 20.0, 20.0, 1000.0, 400, Duration::from_secs(30));
        let freq = c.iter().sum::<f32>() / g.n as f32;
        // our hands by equity against a uniform range
        let mut e = vec![0f32; g.n];
        g.edge(&r, &mut e);
        let mut by: Vec<usize> = (0..g.n).collect();
        by.sort_by(|&a, &b| e[b].partial_cmp(&e[a]).unwrap());
        let top: f32 = by[..g.n / 10].iter().map(|&p| c[p]).sum::<f32>() / c.iter().sum::<f32>().max(1e-9);
        eprintln!("{} iterations: call frequency {:.3} (pot / (pot + bet) = {:.3}); share of calls in the top tenth {:.2}",
                  it, freq, 40.0 / 1020.0, top);
        assert!(freq < 0.12 && top > 0.8);
    }
}
