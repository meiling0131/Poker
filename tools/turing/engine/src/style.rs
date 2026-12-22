//! Players who go by a hand's strength, as most hand-written bots do: they raise, bet, call and fold at thresholds with
//! soft edges, and bluff at a fixed rate. Strength is equity against a random hand: preflop from the table, after the
//! flop now, over the cards to come, or a mix of the two. A `Style` is one such player; it tells how likely each kind
//! of action is with any hand, which is what range tracking and the solves held to a model need.
use crate::cards::{hand_index, mask, preflop_class, NH};
use crate::ranked::Ranker;
use crate::resolve::SAct;
use crate::showdown::Board;
use crate::turn::N;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Style {
    pub open: [f32; 2],   // small blind, first in: raises from, plays from
    pub iso: f32,         // big blind after a limp: raises from
    pub vs: [f32; 3],     // preflop facing a raise: raises from; stays in from a + b * (the pot share a call costs)
    pub pre: f32,         // width of the preflop thresholds' edges
    pub later: f32,       // after the flop: the share of strength over the cards to come in what it goes by (else now)
    pub bet: [f32; 3],    // nothing to call: bets from; how often above that; how often below
    pub raise: [f32; 3],  // facing a bet: raises from; how often above that; how often below
    pub call: [f32; 2],   // stays in from a + b * odds (a large b: it goes by the price alone)
    pub soft: f32,        // width of the edges
    pub top: [f32; 2],    // it stays in with hands from this strength, whatever the price: before the flop, after it
}
/// `Style::top` of a usual player: about one hand in fifteen after the flop, queens or better before it. Without it a
/// player whom the price moves much would fold even its best hands to an all in of many pots
pub const TOP: [f32; 2] = [0.80, 0.93];

/// what a decision looks like to a `Style`
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ask { pub street: usize, pub odds: f32, /** first in as the small blind */ pub open: bool, /** after the flop: acts last */ pub last: bool, /** preflop: two raises or more so far */ pub again: bool, /** first in with less than `SHORT` big blinds */ pub short: bool }

/// the kinds of decision a player's habits are learned for one by one: before the flop first in, after a limp and facing
/// the first raise; after it with nothing to call (first to act on the flop, then later; last to act on the flop, then
/// later), and facing a bet on the flop, then later; before the flop facing a reraise; and after it facing a small bet on
/// the flop, then later (many players raise small bets far more often than larger ones); and first in with a short stack
/// (many move in or fold then)
pub const KINDS: usize = 13;
pub const SHORT: f64 = 12.0;
/// the kinds for play after the flop
pub const LATER: [usize; 8] = [3, 4, 5, 6, 7, 8, 10, 11];
/// the odds a bet of 0.4 pots gives
pub const SMALL: f32 = 0.4 / 1.8;
impl Ask {
    pub fn kind(&self) -> usize {
        match (self.street, self.odds > 0.0) {
            (0, _) if self.open => if self.short { 12 } else { 0 },
            (0, false) => 1,
            (0, true) => if self.again { 9 } else { 2 },
            (s, false) => 3 + 2 * self.last as usize + (s > 1) as usize,
            (s, true) => (if self.odds < SMALL { 10 } else { 7 }) + (s > 1) as usize,
        }
    }
}

fn edge(x: f32, at: f32, w: f32) -> f32 { let z = (x - at) / w; if z > 8.0 { 1.0 } else if z < -8.0 { 0.0 } else { 1.0 / (1.0 + (-z).exp()) } }

impl Style {
    pub const N: usize = 15;
    pub fn from(x: &[f32]) -> Style {
        Style { open: [x[0], x[1]], iso: x[2], vs: [x[3], x[4], x[5]], pre: x[6], later: x[7], bet: [x[8], x[9], x[10]], raise: [x[11], x[12], 0.0], call: [x[13], x[14]], soft: 0.03, top: TOP }
    }

    /// chances to fold, check or call, bet or raise with a hand of these strengths (preflop both are its equity)
    pub fn act(&self, q: &Ask, now: f32, later: f32) -> [f32; 3] {
        if q.street == 0 {
            if q.open {
                let r = edge(now, self.open[0], self.pre);
                let p = edge(now, self.open[1], self.pre).max(r);
                return [1.0 - p, p - r, r];
            }
            if q.odds <= 0.0 { let r = edge(now, self.iso, self.pre); return [0.0, 1.0 - r, r]; }
            let r = edge(now, self.vs[0], self.pre);
            let p = edge(now, (self.vs[1] + self.vs[2] * q.odds).min(self.top[0]), self.pre).max(r);
            return [1.0 - p, p - r, r];
        }
        let v = self.later * later + (1.0 - self.later) * now;
        if q.odds <= 0.0 {
            let b = self.bet[2] + (self.bet[1] - self.bet[2]) * edge(v, self.bet[0], self.soft);
            return [0.0, 1.0 - b, b];
        }
        let r = self.raise[2] + (self.raise[1] - self.raise[2]) * edge(v, self.raise[0], self.soft);
        let p = edge(v, (self.call[0] + self.call[1] * q.odds).min(self.top[1]), self.soft).max(r);
        [1.0 - p, p - r, r]
    }
}

/// a player as a mix of styles: for each kind of decision the styles with their weights (they sum to one), whose chances
/// are averaged, and the share of its play there that is not known (`free`)
#[derive(Clone, Debug)]
pub struct Mix {
    pub of: [Vec<(f32, Style)>; KINDS],
    pub free: [f32; KINDS],
    /// its raises before the flop that were not and that were all in, by `jam_kind`
    pub jams: [[f32; 2]; 6],
    /// the answer to a bet of more than this many pots (before the flop, after it), which few players have shown, is known
    /// the less the larger the bet
    pub wide: [f32; 2],
    /// its bets and raises after the flop: all, those of 0.9 pots or more, those of 1.5 or more
    pub big: [f32; 3],
    /// how much a large bet of its tells: 0 nothing but that it bet, 1 that it holds one of the strongest hands it bets
    pub sized: f32,
    /// how often it acts as if it held any hand: its actions tell that much less of its cards (`slipped`)
    pub slip: f32,
    /// its bets, and its raises, after the flop that were not all in: how many, and the sum of their sizes' logarithms (pots)
    pub sizes: [[f32; 2]; 2],
    /// for how many seen of this player the usual size counts (`typical`); 0: its sizes are not learned
    pub usual: f32,
}

/// a player's chances of one action, by hand, when with the chance `slip` it acts as if it held any of the hands
pub fn slipped(slip: f32, p: &mut [f32]) {
    if slip <= 0.0 || p.is_empty() { return; }
    let mean = p.iter().sum::<f32>() / p.len() as f32;
    for x in p.iter_mut() { *x += slip * (mean - *x); }
}

/// by how many raises there were before (none, one, more) and whether the stacks were short (under 11 big blinds)
pub fn jam_kind(raises: u32, stack: f64) -> usize { 2 * raises.min(2) as usize + (stack < 11.0) as usize }

impl Mix {
    /// one known style
    pub fn one(s: Style, free: f32) -> Mix { Mix { of: std::array::from_fn(|_| vec![(1.0, s)]), free: [free; KINDS], jams: [[0.0; 2]; 6], wide: [f32::INFINITY; 2], big: [0.0; 3], sized: 0.0, slip: 0.0, sizes: [[0.0; 2]; 2], usual: 0.0 } }

    /// chances of folding, passive and aggressive play as far as it is known
    pub fn act(&self, q: &Ask, now: f32, later: f32) -> [f32; 3] {
        let mut o = [0f32; 3];
        for (w, s) in &self.of[q.kind()] { let p = s.act(q, now, later); for (o, p) in o.iter_mut().zip(p) { *o += w * p; } }
        o
    }

    /// the size of its bets, or raises, after the flop, in pots; until some are seen, half a pot
    pub fn typical(&self, raise: bool) -> Option<f64> {
        const USUAL: f32 = 0.5;
        let [n, sum] = self.sizes[raise as usize];
        (self.usual > 0.0).then(|| ((self.usual * USUAL.ln() + sum) / (self.usual + n)).exp().clamp(0.2, 2.0) as f64)
    }

    /// the share of its bets and raises after the flop that are this large or larger; None for usual sizes. Before any are
    /// seen a fifth are taken to be of 0.9 pots or more and one in fourteen of 1.5: that counts as ten seen of this player
    pub fn tail(&self, pots: f32) -> Option<f32> {
        let (i, usual) = if pots >= 1.5 { (2, 0.07) } else if pots >= 0.9 { (1, 0.21) } else { return None };
        Some((10.0 * usual + self.big[i]) / (10.0 + self.big[0]))
    }

    /// how much more likely each hand is to make a bet this large than the hands it bets are on average, by position in
    /// `bets` (how much of its range each is, and bets) and `strong`; None if the size tells nothing
    pub fn lean(&self, pots: f32, bets: &[f32], strong: &[f32]) -> Option<Vec<f32>> {
        if self.sized <= 0.0 { return None; }
        let top = self.tail(pots)?;
        let all: f32 = bets.iter().sum();
        if all <= 0.0 { return None; }
        let mut by: Vec<u32> = (0..bets.len() as u32).filter(|&h| bets[h as usize] > 0.0).collect();
        by.sort_unstable_by(|&a, &b| strong[b as usize].total_cmp(&strong[a as usize]));
        let mut out = vec![0f32; bets.len()];
        let mut above = 0f32;
        for h in by {
            let x = bets[h as usize] / all;
            // the strongest `top` of its bets, with a soft edge: 1 down to 0 from half of it to one and a half
            out[h as usize] = 1.0 - self.sized + self.sized * ((1.5 * top - above - 0.5 * x) / top).clamp(0.0, 1.0) / top;
            above += x;
        }
        Some(out)
    }

    pub fn ask(street: usize, nd: &N) -> Ask {
        let (p, o) = (nd.player, 1 - nd.player);
        let owed = (nd.c[o] - nd.c[p]).max(0.0);
        Ask { street, odds: (owed / (nd.c[0] + nd.c[1] + owed)) as f32, open: false, last: p == 1, again: false, short: false }
    }

    /// chances of a tree node's actions: raises go to its sizes evenly, all in only when it is the only size
    pub fn node(&self, street: usize, nd: &N, now: f32, later: f32, out: &mut [f32]) {
        let k = self.act(&Self::ask(street, nd), now, later);
        let raises = nd.acts.iter().filter(|a| matches!(a, SAct::Raise(_))).count();
        let sizes = raises.saturating_sub(1).max(1);
        let mut seen = 0;
        for (a, x) in nd.acts.iter().zip(out.iter_mut()) {
            *x = match a {
                SAct::Fold => k[0],
                SAct::Call | SAct::Check => if raises == 0 { k[1] + k[2] } else { k[1] },
                SAct::Raise(_) => { seen += 1; if seen <= sizes { k[2] / sizes as f32 } else { 0.0 } }
            };
        }
    }
    pub fn free_at(&self, street: usize, nd: &N) -> f32 { self.free_for(&Self::ask(street, nd)) }

    /// the share of its play at a decision that is not known
    pub fn free_for(&self, q: &Ask) -> f32 {
        let pots = q.odds / (1.0 - 2.0 * q.odds).max(1e-3);              // the bet, in pots before it
        let wide = self.wide[(q.street > 0) as usize];
        1.0 - (1.0 - self.free[q.kind()]) * if pots <= wide { 1.0 } else { wide / pots }
    }
}

/// all hands that miss the board, and their numbers
pub fn hands(board: &[u8]) -> (Vec<(u8, u8)>, Vec<u16>) {
    let used = mask(board);
    let mut v = (vec![], vec![]);
    for a in 0..52u8 { for b in a + 1..52 { if used >> a & 1 == 0 && used >> b & 1 == 0 { v.0.push((a, b)); v.1.push(hand_index(a, b) as u16); } } }
    v
}

/// the share of all hands each one beats on a full board (ties half, card removal left out), NaN where it hits the
/// board; `cards` as `hands` gives them for a part of the board
pub fn shares(rk: &mut Ranker, board: &[u8; 5], cards: &[(u8, u8)], out: &mut [f32]) {
    let (order, groups) = rk.rank(board, cards);
    out.fill(f32::NAN);
    let n = order.len().max(1) as f32;
    for w in groups.windows(2) {
        let x = (w[0] as f32 + w[1] as f32) * 0.5 / n;
        for &h in &order[w[0] as usize..w[1] as usize] { out[h as usize] = x; }
    }
}

/// every hand's strength against a random one on a board, by hand number: now, and over the cards to come
#[derive(Clone, Debug, Default)]
pub struct Strength { pub board: Vec<u8>, pub now: Vec<f32>, pub later: Vec<f32> }

impl Strength {
    pub fn new(board: &[u8]) -> Strength {
        if board.len() < 3 {
            let eq = crate::equity::preflop_equity();
            let v: Vec<f32> = (0..NH).map(|h| { let (a, b) = crate::cards::hand_cards(h); eq[preflop_class(a, b)] as f32 }).collect();
            return Strength { board: board.to_vec(), now: v.clone(), later: v };
        }
        let b = Board::new(board);
        let mut now = vec![0f32; NH];
        let n = ((b.m - 2) * (b.m - 3) / 2) as f32;
        for (&h, s) in b.hidx.iter().zip(b.strength_nums()) { now[h as usize] = s as f32 / (2.0 * n); }
        if board.len() == 5 { return Strength { board: board.to_vec(), later: now.clone(), now }; }
        let (cards, num) = hands(board);
        let rem: Vec<u8> = (0..52).filter(|&c| mask(board) >> c & 1 == 0).collect();
        let mut rk = Ranker::default();
        let mut one = vec![0f32; cards.len()];
        let mut sum = vec![(0f32, 0f32); cards.len()];
        let mut full = [0u8; 5];
        full[..board.len()].copy_from_slice(board);
        let mut add = |full: &[u8; 5]| {
            shares(&mut rk, full, &cards, &mut one);
            for (s, &x) in sum.iter_mut().zip(&one) { if !x.is_nan() { s.0 += x; s.1 += 1.0; } }
        };
        if board.len() == 4 { for &r in &rem { full[4] = r; add(&full); } }
        else {
            // every card on eight of the runouts
            for d in [1, 5, 12, 23] { for i in 0..rem.len() { full[3] = rem[i]; full[4] = rem[(i + d) % rem.len()]; add(&full); } }
        }
        let mut later = vec![0f32; NH];
        for (&h, s) in num.iter().zip(&sum) { later[h as usize] = if s.1 > 0.0 { s.0 / s.1 } else { now[h as usize] }; }
        Strength { board: board.to_vec(), now, later }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_huge_bet_is_a_strong_hand_as_far_as_sizes_tell() {
        let mut m = Mix::one(Style::from(&[0.5; Style::N]), 0.2);
        let (bets, strong) = (vec![1.0f32; 1000], (0..1000).map(|i| i as f32 / 1000.0).collect::<Vec<_>>());
        assert!(m.lean(3.0, &bets, &strong).is_none());
        m.sized = 0.5;
        assert!(m.lean(0.5, &bets, &strong).is_none());
        let l = m.lean(3.0, &bets, &strong).unwrap();
        // on average one; half of all huge bets come from the strongest 7% (and a soft edge), half from anywhere
        assert!((l.iter().sum::<f32>() / 1000.0 - 1.0).abs() < 0.01);
        assert!((l[0] - 0.5).abs() < 1e-6 && (l[999] - (0.5 + 0.5 / 0.07)).abs() < 0.01, "{} {}", l[0], l[999]);
        // one who made many has them with more hands
        m.big = [20.0, 12.0, 10.0];
        assert!((m.tail(3.0).unwrap() - 10.7 / 30.0).abs() < 1e-6 && m.lean(3.0, &bets, &strong).unwrap()[999] < 2.0);
    }

    #[test]
    fn nobody_folds_its_best_hands_to_a_huge_bet() {
        // it goes by the price alone, up to a bet of the pot's size; the price of fifteen pots would be too much for any hand
        let s = Style::from(&[0.5, 0.5, 0.6, 0.9, 0.35, 2.0, 0.01, 0.0, 0.7, 1.0, 0.0, 0.99, 0.0, -4.5, 15.0]);
        let ask = |street: usize, pots: f32| Ask { street, odds: pots / (1.0 + 2.0 * pots), open: false, last: true, again: false, short: false };
        assert!(s.act(&ask(2, 0.5), 0.5, 0.5)[0] < 0.01 && s.act(&ask(2, 1.5), 0.5, 0.5)[0] > 0.99);
        assert!(s.act(&ask(2, 15.0), 0.85, 0.85)[0] > 0.9 && s.act(&ask(2, 15.0), 0.99, 0.99)[0] < 0.15);
        assert!(s.act(&ask(0, 15.0), 0.70, 0.70)[0] > 0.9 && s.act(&ask(0, 15.0), 0.85, 0.85)[0] < 0.05);
        // as it would play without that
        assert!(Style { top: [9.0; 2], ..s }.act(&ask(2, 15.0), 0.99, 0.99)[0] > 0.99);
    }

    #[test]
    fn sizes_are_learned_from_the_usual_one() {
        let mut m = Mix::one(Style::from(&[0.5; Style::N]), 0.2);
        assert_eq!(m.typical(false), None);
        m.usual = 4.0;
        assert!((m.typical(false).unwrap() - 0.5).abs() < 1e-6);
        // four bets of the pot: halfway (by ratio), raises untouched
        m.sizes[0] = [4.0, 0.0];
        assert!((m.typical(false).unwrap() - 0.5f64.sqrt()).abs() < 1e-6 && (m.typical(true).unwrap() - 0.5).abs() < 1e-6);
    }

    #[test]
    fn slips_leave_how_often_it_acts_so_and_blur_with_what() {
        let mut p = vec![0.0f32, 0.0, 1.0, 0.6];
        slipped(0.0, &mut p);
        assert_eq!(p, [0.0, 0.0, 1.0, 0.6]);
        slipped(0.25, &mut p);
        assert!(p.iter().zip([0.1, 0.1, 0.85, 0.55]).all(|(a, b)| (a - b).abs() < 1e-6), "{p:?}");
    }

    #[test]
    fn answers_to_huge_bets_are_known_less() {
        let mut m = Mix::one(Style::from(&[0.5; Style::N]), 0.2);
        let to = |pots: f32, street: usize| Ask { street, odds: pots / (1.0 + 2.0 * pots), open: false, last: true, again: false, short: false };
        assert!((m.free_for(&to(30.0, 1)) - 0.2).abs() < 1e-6);
        m.wide = [f32::INFINITY, 1.5];
        for (pots, free) in [(0.0, 0.2), (0.75, 0.2), (1.5, 0.2), (3.0, 0.6), (30.0, 0.96)] { assert!((m.free_for(&to(pots, 1)) - free).abs() < 0.005, "{pots}: {}", m.free_for(&to(pots, 1))); }
        // before the flop on its own: with short stacks all ins are common there
        assert!((m.free_for(&to(30.0, 0)) - 0.2).abs() < 1e-6);
        m.wide = [2.0, 1.5];
        for (pots, free) in [(1.0, 0.2), (2.0, 0.2), (4.0, 0.6), (49.5, 0.968)] { assert!((m.free_for(&to(pots, 0)) - free).abs() < 0.005, "{pots}: {}", m.free_for(&to(pots, 0))); }
    }
}
