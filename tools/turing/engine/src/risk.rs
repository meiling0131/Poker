//! Chips against the chance of winning the match. Chipzen's bot matches are elimination: the match goes to whoever
//! takes every chip, and seasons count matches won. When we are the better player, losing a big pot costs more of
//! that chance than winning one gains, so a coin flip for most of the stacks is worth less than its chips say (the
//! better player wants to keep playing small pots). `Risk` scores how a hand ends by that chance, scaled back to
//! chips at our stack: u(d) = (V(s + d) - V(s)) / V'(s), V(x) = (1 - e^{-k x / T}) / (1 - e^{-k}), s our stack when
//! the hand began, T all the chips in play (both stacks). k = 0 is plain chips; k > 0 the favourite's view (from even
//! stacks V = 0.62 at k = 1, 0.68 at k = 1.5), k < 0 the underdog's, who wants the flips.
//!
//! The chance of winning is constant-sum (theirs is one minus ours), so a game scored this way is still zero-sum
//! and the solvers solve it unchanged: only the payoffs at the ends of the hand differ.

#[derive(Clone, Copy, Debug)]
pub struct Risk {
    pub me: usize,    // which player we are, in the solver's numbering
    pub s0: f64,      // our stack when the hand began, chips
    pub total: f64,   // both stacks when the hand began, chips
    pub k: f64,
}

impl Default for Risk { fn default() -> Self { Risk { me: 0, s0: 1.0, total: 2.0, k: 0.0 } } }

impl Risk {
    pub fn on(&self) -> bool { self.k.abs() > 1e-6 && self.total > 0.0 && self.s0 > 0.0 && self.s0 < self.total }

    fn v(&self, x: f64) -> f64 {
        let z = (x / self.total).clamp(0.0, 1.0);
        (1.0 - (-self.k * z).exp()) / (1.0 - (-self.k).exp())
    }

    /// the chance of winning the match with stack `x`, by this curve
    pub fn win_chance(&self, x: f64) -> f64 { if self.on() { self.v(x) } else { (x / self.total).clamp(0.0, 1.0) } }

    /// ending the hand `d` chips up (down when negative), for us, in chips at our stack's slope
    pub fn u(&self, d: f64) -> f64 {
        if !self.on() { return d; }
        let z0 = self.s0 / self.total;
        let slope = self.k / self.total * (-self.k * z0).exp() / (1.0 - (-self.k).exp());
        (self.v(self.s0 + d) - self.v(self.s0)) / slope
    }

    /// player x's value when the hand ends with us `d` chips up
    pub fn val(&self, x: usize, d: f64) -> f32 { (if x == self.me { self.u(d) } else { -self.u(d) }) as f32 }

    /// a showdown with `c` each in, for player x: (what winning it gains, what losing it costs), both positive
    pub fn show(&self, x: usize, c: f64) -> (f32, f32) {
        let (w, l) = (self.u(c) as f32, -self.u(-c) as f32);
        if x == self.me { (w, l) } else { (l, w) }
    }

    /// player f folds with `c` in the pot (totals this hand): player x's value
    pub fn fold(&self, x: usize, f: usize, c: [f64; 2]) -> f32 {
        let d = if f == self.me { -c[self.me] } else { c[1 - self.me] };
        self.val(x, d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_chips_at_zero() {
        let r = Risk { me: 1, s0: 1000.0, total: 2000.0, k: 0.0 };
        assert_eq!(r.u(250.0), 250.0);
        assert_eq!(r.show(1, 300.0), (300.0, 300.0));
        assert_eq!(r.fold(0, 1, [100.0, 40.0]), 40.0);
        assert_eq!(r.fold(1, 1, [100.0, 40.0]), -40.0);
    }

    #[test]
    fn small_pots_are_chips_big_ones_cost_more() {
        let r = Risk { me: 0, s0: 1000.0, total: 2000.0, k: 1.0 };
        assert!((r.u(10.0) - 10.0).abs() < 0.1 && (r.u(-10.0) + 10.0).abs() < 0.1);
        let (w, l) = r.show(0, 1000.0);
        assert!(l > 1000.0 && w < 1000.0, "{w} {l}");
        assert_eq!(r.show(1, 1000.0), (l, w));
        // from even stacks, k = 1: about 62% to win
        assert!((r.win_chance(1000.0) - 0.6225).abs() < 1e-3);
    }
}
