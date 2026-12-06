//! What the opponent does, counted over the match, and bounded shifts of our strategy against it.
//!
//! Every rate starts from what balanced play shows (measured on the blueprint playing itself), worth
//! `cfg.prior` hands, so a handful of hands moves nothing; and rates near the balanced ones move nothing at all (a dead
//! zone), so a balanced opponent is met with the blueprint as it is and only a clear leak is attacked. The shifts move probability between folding, passive play (check / call)
//! and aggression, by how strong our hand is; at most a fixed share of any probability moves, so the strategy
//! never leaves equilibrium play entirely.
use crate::equity::strength;
use crate::game::{AKind, HAct};

/// knobs for experiments; the defaults are what the bot plays with
#[derive(Clone, Copy, Debug)]
pub struct OppCfg {
    pub prior: f64,          // hands' worth of balanced behaviour every rate starts from
    pub bluff_raise: bool,   // raise as a bluff against a player who folds too much
    pub aggr_prior: f64,     // the same for how often they bet when checked to (matches are short: a faster read)
    pub wide_call: bool,     // facing a frequent bettor's bet: call every hand the price allows against a wide range
    pub risk_aggr: bool,     // less match-win scoring against one who bets most hands when checked to
    pub induce: bool,        // first to act against a frequent bettor: check medium hands and let them bet
    pub size_bluff: f64,     // how much of a weak hand's checks move into the bet size they fold to most
    pub risk_dev: bool,      // match-win scoring only against one whose folding is clearly unbalanced (`unbalanced`)
}
impl Default for OppCfg {
    fn default() -> Self {
        OppCfg { prior: 10.0, bluff_raise: true, aggr_prior: 10.0, wide_call: false, risk_aggr: false, induce: false, size_bluff: 0.5,
                 risk_dev: false }
    }
}
// balanced rates, from the blueprint playing itself at 7 to 35 big blinds
const PRE_RAISE: f64 = 0.27;     // share of preflop decisions that raise
const FOLD_PRE: f64 = 0.58;      // folds when facing our preflop raise
const FOLD_OPEN: f64 = 0.35;     // folds when facing our first preflop raise
const AGGR: f64 = 0.40;          // bets when checked to after the flop
const CALL_HS: f64 = 0.69;       // strength of the hands that call our river bets

/// move a share of every smaller bet into the biggest one (all-in included, unless it is `keep_out`)
fn size_up(p: &mut [f32], kinds: &[Option<Kind>], share: f64, keep_out: Option<usize>) {
    let ag: Vec<usize> = (0..kinds.len()).filter(|&i| kinds[i] == Some(Kind::Aggro) && Some(i) != keep_out).collect();
    let Some(&big) = ag.last() else { return };
    let share = share.clamp(0.0, 0.8) as f32;
    for &i in &ag[..ag.len() - 1] {
        let m = p[i] * share;
        p[i] -= m;
        p[big] += m;
    }
}

#[derive(Default, Clone, Debug)]
pub struct OppModel {
    pub cfg: OppCfg,
    pub hands: u32,
    pub faced_bets: u32,     // after the flop, facing our bet or raise
    pub folded_to_bet: u32,
    pub raised_vs_bet: u32,
    pub bet_opps: u32,       // after the flop, nothing to call
    pub bets: u32,
    pub faced_raise_pre: u32, // preflop, facing our raise
    pub folded_to_raise_pre: u32,
    pub pre_acts: u32,       // preflop decisions
    pub pre_raises: u32,
    pub faced_open: u32,     // preflop, facing our first raise
    pub folded_to_open: u32,
    pub sd_calls: u32,       // showdowns where they called our last river bet
    pub sd_call_hs: f64,
    pub pre_free: u32,       // preflop decisions not facing our raise (first in as the small blind, or after our limp)
    pub pre_free_shoves: u32,
    pub pre_vs_raise: u32,   // preflop decisions facing our raise
    pub pre_vs_raise_shoves: u32,
    pub river_bet_hs: Vec<f32>,  // strength (against a random hand) of the hands they showed after betting or raising the river
    pub river_call_hs: Vec<f32>, // and after calling our river bet
    pub faced_sz: [u32; 4],      // after the flop, facing our bet or raise, by its size (`size_bucket`)
    pub folded_sz: [u32; 4],
    pub raise_hs: Vec<f32>,      // strength (on that street's board) of the hands they showed after raising our bet on the flop or turn
    pub river_bets: Vec<(f32, f32)>, // (size as a fraction of the pot, strength) of their last river bet or raise, called down
    pub faced_raise_post: u32,   // after the flop, facing our raise of their bet
    pub folded_raise_post: u32,
}

/// bet sizes as fractions of the pot (after calling): small below 0.5, medium below 1, large below 1.8, huge (most
/// all ins) from there
pub fn size_bucket(x: f64) -> usize { if x < 0.5 { 0 } else if x < 1.0 { 1 } else if x < 1.8 { 2 } else { 3 } }
/// how often a balanced player folds to a bet of each size (about what keeps a bluff of that size from profiting)
const FOLD_SZ: [f64; 4] = [0.30, 0.42, 0.55, 0.66];
/// how often a balanced player folds when their bet after the flop is raised
const FOLD_RAISE_POST: f64 = 0.40;

#[derive(Clone, Copy, Debug)]
pub struct Profile {
    pub fold_vs_bet: f64,
    pub raise_vs_bet: f64,
    pub aggr: f64,
    pub fold_vs_raise_pre: f64,
    pub fold_vs_open: f64,
    pub pre_raise: f64,
    pub call_hs: f64,
}

/// how far a rate is from the balanced one beyond a dead zone, scaled to [-1, 1]
fn dev(x: f64, center: f64, dead: f64, scale: f64) -> f64 {
    let d = x - center;
    (d.signum() * (d.abs() - dead).max(0.0) / scale).clamp(-1.0, 1.0)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind { Fold, Passive, Aggro }

fn smooth(k: u32, n: u32, rate: f64, prior: f64) -> f64 { (k as f64 + rate * prior) / (n as f64 + prior) }

/// share of preflop decisions balanced play moves all in at (deep stacks: almost never)
const SHOVE_PRE: f64 = 0.03;

impl OppModel {
    /// one finished hand: every action (players 0 big blind, 1 small blind), which one we are, and the
    /// opponent's cards and the board when they were shown down
    pub fn observe(&mut self, hist: &[HAct], me: usize, shown: Option<(u8, u8)>, board: &[u8]) {
        let opp = 1 - me;
        let mut cur = [1.0f64, 0.5f64];
        let mut street_start = [0.0f64, 0.0f64];
        let mut street = 0usize;
        let mut last_aggr: Option<usize> = None;
        let mut raises = 0u32;      // this street
        let mut raised_on: Vec<usize> = vec![];   // flop and turn streets where they raised our bet
        let mut river_size: Option<f64> = None;   // their last river bet or raise, as a fraction of the pot after a call
        for a in hist {
            if a.street != street {
                street = a.street;
                street_start = cur;
                last_aggr = None;
                raises = 0;
            }
            let bets = [cur[0] - street_start[0], cur[1] - street_start[1]];
            let to_call = bets[1 - a.player] - bets[a.player];
            let aggro = matches!(a.kind, AKind::Raise | AKind::AllIn);
            if a.player == opp {
                if street == 0 {
                    self.pre_acts += 1;
                    self.pre_raises += aggro as u32;
                    let shove = (a.kind == AKind::AllIn) as u32;
                    if to_call > 1e-9 && last_aggr == Some(me) { self.pre_vs_raise += 1; self.pre_vs_raise_shoves += shove; }
                    else if last_aggr.is_none() { self.pre_free += 1; self.pre_free_shoves += shove; }
                    if to_call > 1e-9 && last_aggr == Some(me) {
                        self.faced_raise_pre += 1;
                        self.folded_to_raise_pre += (a.kind == AKind::Fold) as u32;
                        if raises == 1 {
                            self.faced_open += 1;
                            self.folded_to_open += (a.kind == AKind::Fold) as u32;
                        }
                    }
                } else if to_call > 1e-9 {
                    self.faced_bets += 1;
                    self.folded_to_bet += (a.kind == AKind::Fold) as u32;
                    self.raised_vs_bet += aggro as u32;
                    // our bet's size: what it adds over their chips, over the pot had we only called (both with theirs)
                    let b = size_bucket(to_call / (2.0 * cur[opp]).max(1e-9));
                    self.faced_sz[b] += 1;
                    self.folded_sz[b] += (a.kind == AKind::Fold) as u32;
                    if aggro && street < 3 && last_aggr == Some(me) { raised_on.push(street); }
                    if raises >= 2 && last_aggr == Some(me) {
                        self.faced_raise_post += 1;
                        self.folded_raise_post += (a.kind == AKind::Fold) as u32;
                    }
                } else {
                    self.bet_opps += 1;
                    self.bets += aggro as u32;
                }
            }
            if a.player == opp && street == 3 && aggro {
                river_size = Some((a.total - cur[me]) / (2.0 * cur[me]).max(1e-9));
            }
            cur[a.player] = a.total;
            if aggro { last_aggr = Some(a.player); raises += 1; }
        }
        if let (Some(cards), Some(last)) = (shown, hist.last()) {
            if board.len() == 5 && last.player == opp && last.kind == AKind::Call && last_aggr == Some(me) && last.street == 3 {
                self.sd_calls += 1;
                self.sd_call_hs += strength(cards, board);
                self.river_call_hs.push(strength(cards, board) as f32);
            }
            // they bet or raised the river last and we called it down
            if board.len() == 5 && last.player == me && last.kind == AKind::Call && last_aggr == Some(opp) && last.street == 3 {
                self.river_bet_hs.push(strength(cards, board) as f32);
                if let Some(x) = river_size { self.river_bets.push((x as f32, strength(cards, board) as f32)); }
            }
            if board.len() == 5 {
                for &st in &raised_on { self.raise_hs.push(strength(cards, &board[..st + 2]) as f32); }
            }
        }
        self.hands += 1;
    }

    pub fn profile(&self) -> Profile {
        Profile {
            fold_vs_bet: smooth(self.folded_to_bet, self.faced_bets, 0.45, self.cfg.prior),
            raise_vs_bet: smooth(self.raised_vs_bet, self.faced_bets, 0.08, self.cfg.prior),
            aggr: smooth(self.bets, self.bet_opps, AGGR, self.cfg.aggr_prior),
            fold_vs_raise_pre: smooth(self.folded_to_raise_pre, self.faced_raise_pre, FOLD_PRE, self.cfg.prior),
            fold_vs_open: smooth(self.folded_to_open, self.faced_open, FOLD_OPEN, self.cfg.prior),
            pre_raise: smooth(self.pre_raises, self.pre_acts, PRE_RAISE, self.cfg.prior),
            call_hs: (self.sd_call_hs + CALL_HS * 6.0) / (self.sd_calls as f64 + 6.0),
        }
    }

    /// how much wider than the blueprint's their aggression is, as a floor on the probability every hand of theirs
    /// takes it (for their ranges in re-solves): (preflop raises, bets with nothing to call after the flop, raises
    /// of a bet after the flop); 0 within a dead zone around the balanced rates, at most 0.8
    pub fn wide_floors(&self) -> (f64, f64, f64) {
        let pr = self.profile();
        let f = |x: f64, center: f64, dead: f64| ((x - center - dead) / (1.0 - center)).clamp(0.0, 0.8);
        (f(pr.pre_raise, PRE_RAISE, 0.05), f(pr.aggr, AGGR, 0.05), f(pr.raise_vs_bet, 0.08, 0.03))
    }

    /// shift probabilities after the flop; kinds: what each action is, None where it is not allowed;
    /// strength of our hand in [0, 1]; facing: a bet to call; raised: that bet raised one of ours (judged by how
    /// often they raise our bets, not by how often they bet: many players bet whenever checked to, yet raise only
    /// with strong hands)
    /// keep_out: an action (the all in) that value bets are not moved into; sizes: each action's bet as a fraction of
    /// the pot after calling (anything for the others); odds: the share of the pot after a call that calling costs
    /// (0 with nothing to call); first: nothing to call and the opponent still to act on this street after us
    pub fn adjust(&self, p: &mut [f32], kinds: &[Option<Kind>], sizes: &[f64], strength: f64, facing: bool, raised: bool, keep_out: Option<usize>,
                  odds: f64, first: bool) {
        let pr = self.profile();
        // > 0: they fold too much (bluff more); < 0: they call too much (bluff less, value bet thinner)
        let mut bluff = dev(pr.fold_vs_bet, 0.45, 0.06, 0.20);
        if pr.call_hs < 0.60 { bluff = (bluff - (0.60 - pr.call_hs) * 5.0).max(-1.0); }
        // > 0: they bet a lot (their bets are weaker, call wider); < 0: they rarely bet (their bets are strong);
        // facing a raise: wider only if they raise far more often than balanced play (0.08 of bets faced), stronger
        // if they hardly ever raise or rarely even bet
        let bets = dev(pr.aggr, AGGR, 0.07, 0.25);
        let wide = if raised {
            let r = pr.raise_vs_bet;
            let rw = if r > 0.20 { ((r - 0.20) / 0.30).min(1.0) } else if r < 0.04 { -((0.04 - r) / 0.04).min(1.0) } else { 0.0 };
            if rw > 0.0 { rw } else { rw.min(bets) }
        } else { bets };
        let idx = |k: Kind| kinds.iter().enumerate().filter(move |(_, &x)| x == Some(k)).map(|(i, _)| i);
        let mass = |p: &[f32], k: Kind| idx(k).map(|i| p[i]).sum::<f32>();
        let mv_c = |p: &mut [f32], from: Kind, to: Kind, share: f64, cap: f64| {
            let share = share.clamp(0.0, cap) as f32;
            let m = mass(p, from) * share;
            let tot_to = mass(p, to);
            let Some(first_i) = idx(to).next() else { return };
            if m <= 0.0 { return; }
            for i in idx(from) { p[i] *= 1.0 - share; }
            // in proportion to what is already there; into the first (smallest) action of the kind when nothing is
            if tot_to > 0.0 { for i in idx(to) { p[i] += m * p[i] / tot_to; } } else { p[first_i] += m; }
        };
        let mv = |p: &mut [f32], from: Kind, to: Kind, share: f64| mv_c(p, from, to, share, 0.8);
        if !facing {
            if bluff < 0.0 && strength < 0.45 { mv(p, Kind::Aggro, Kind::Passive, -bluff); }       // no bluffs into a station
            if bluff < 0.0 && strength > 0.62 { mv(p, Kind::Passive, Kind::Aggro, -bluff * 0.6); } // thinner value
            if bluff < 0.0 && strength > 0.75 { size_up(p, kinds, -bluff * 0.6, keep_out); }       // and bigger
            if bluff > 0.0 && strength < 0.45 { mv(p, Kind::Passive, Kind::Aggro, bluff * 0.5); }  // bluff an over-folder
            // first to act against one who bets most hands when checked to: check medium hands and let them bet (their
            // bets come with worse hands more often than their calls would); strong hands still bet
            if self.cfg.induce && first && bets > 0.0 && strength > 0.45 && strength < 0.80 { mv(p, Kind::Aggro, Kind::Passive, bets * 0.5); }
            // by size: many bots call or fold by their hand alone, whatever the bet. No bluffs at a size they fold to
            // less than balanced play does (no bluffing a calling station all in); bluffs at the size they fold to most
            // when that is more than balanced (one who folds to big bets); value at the biggest size they call too often
            let ag: Vec<usize> = (0..kinds.len()).filter(|&i| kinds[i] == Some(Kind::Aggro)).collect();
            let d = |i: usize| { let b = size_bucket(sizes[i]); dev(self.fold_rate_sz(b), FOLD_SZ[b], 0.08, 0.20) };
            let Some(pi) = idx(Kind::Passive).next() else { return };
            if strength < 0.45 {
                for &i in &ag {
                    let di = d(i);
                    if di < 0.0 { let m = p[i] * (-di * 0.9).min(0.9) as f32; p[i] -= m; p[pi] += m; }
                }
                if let Some(&best) = ag.iter().filter(|&&i| Some(i) != keep_out).max_by(|&&a, &&b| d(a).partial_cmp(&d(b)).unwrap()) {
                    let db = d(best);
                    if db > 0.0 { let m = p[pi] * (db * self.cfg.size_bluff).min(0.8) as f32; p[pi] -= m; p[best] += m; }
                }
            } else if strength > 0.70 {
                if let Some(&big) = ag.iter().filter(|&&i| Some(i) != keep_out).max_by(|&&a, &&b| sizes[a].partial_cmp(&sizes[b]).unwrap()) {
                    let db = d(big);
                    if db < 0.0 && size_bucket(sizes[big]) >= 2 {
                        let share = (-db * 0.6).min(0.8) as f32;
                        for &i in &ag { if i != big && Some(i) != keep_out { let m = p[i] * share; p[i] -= m; p[big] += m; } }
                    }
                }
            }
        } else {
            if self.cfg.wide_call && !raised {
                // their bet, from one who bets most hands when checked to: a range close to every hand, so call every
                // hand whose strength (against a random hand) clears the price by a margin that shrinks as their bets
                // widen, most of the time
                if wide > 0.0 && strength > odds + 0.05 + 0.20 * (1.0 - wide) { mv_c(p, Kind::Fold, Kind::Passive, wide, 0.95); }
            } else if wide > 0.0 && strength > 0.30 { mv(p, Kind::Fold, Kind::Passive, wide * 0.7); }      // catch the maniac
            if wide < 0.0 && strength < 0.60 { mv(p, Kind::Passive, Kind::Fold, -wide * 0.5); }     // a rare bet is strong
            if bluff < 0.0 && strength < 0.50 { mv(p, Kind::Aggro, Kind::Passive, -bluff); }       // no bluff raises
            // raise as a bluff against one who bets a lot and folds a lot: their bets are often weak (one who rarely
            // bets has it when they do)
            if !raised && bluff > 0.0 && wide > 0.0 && strength < 0.30 && self.cfg.bluff_raise { mv(p, Kind::Fold, Kind::Aggro, bluff.min(wide) * 0.3); }
            // and by how they answer raises: one who bets most hands when checked to and folds to raises more than
            // balanced play gets weak hands raised (into our smallest raise), as a bluff, instead of folded
            let fr = dev(self.fold_vs_raise_post(), FOLD_RAISE_POST, 0.08, 0.20);
            if !raised && fr > 0.0 && wide > 0.0 && strength < 0.35 && self.cfg.bluff_raise {
                let share = (fr.min(wide) * 0.6).min(0.8) as f32;
                if let Some(&small) = (0..kinds.len()).filter(|&i| kinds[i] == Some(Kind::Aggro) && Some(i) != keep_out)
                    .collect::<Vec<_>>().iter().min_by(|&&a, &&b| sizes[a].partial_cmp(&sizes[b]).unwrap()) {
                    if let Some(fi) = idx(Kind::Fold).next() { let m = p[fi] * share; p[fi] -= m; p[small] += m; }
                }
            }
        }
    }

    /// preflop (fold, call, raise, all-in): steal more from a player who folds to raises, less from one who never
    /// does; against raises, defend wider when they raise nearly everything, tighter when they rarely raise
    /// how often a hand of strength `st` (against a random hand) beats the hands in `seen`, ties half, and how much
    /// that count is worth: n / (n + 3); None before any
    fn beats(seen: &[f32], st: f64) -> Option<(f64, f64)> {
        let n = seen.len();
        if n == 0 { return None; }
        let won: f64 = seen.iter().map(|&x| { let x = x as f64; if x < st - 0.005 { 1.0 } else if x <= st + 0.005 { 0.5 } else { 0.0 } }).sum();
        Some((won / n as f64, n as f64 / (n as f64 + 3.0)))
    }

    /// how much of the match-win scoring (`risk::Risk`) to use against them, 0 to 1: none against a player who raises
    /// most hands preflop (a maniac or a shover: our edge there is in calling them down, which a careful player gives
    /// up), all of it once they raise at most 55% of their preflop decisions. Their rate is smoothed over only 4
    /// decisions, since such matches are short
    pub fn risk_scale(&self) -> f64 {
        let r = smooth(self.pre_raises, self.pre_acts, PRE_RAISE, 4.0);
        let mut s = ((0.70 - r) / 0.15).clamp(0.0, 1.0);
        if self.cfg.risk_dev { s = s.min(self.unbalanced()); }
        if !self.cfg.risk_aggr { return s; }
        // nor against one who bets most hands when checked to after the flop (all of it up to 55% of the chances,
        // none from 75%): beating them takes calling big pots down with medium hands
        let a = smooth(self.bets, self.bet_opps, AGGR, 4.0);
        s.min(((0.75 - a) / 0.20).clamp(0.0, 1.0))
    }

    /// how clearly unbalanced their folding is, 0 to 1: to our preflop raises (balanced play folds about 0.41 of the
    /// time at 100 big blinds, more when shallower: a dead zone of 0.12 around 0.45) or to our bets after the flop
    /// (about 0.51: 0.10 around 0.50), the larger. The match-win scoring pays against such players (one who folds to
    /// most raises, a calling station: elimination sims against the sparring pool) and costs against a balanced one,
    /// who wins 62% of matches against it (sim/runs aggrA: 38% for us with it, 52% without)
    pub fn unbalanced(&self) -> f64 {
        let p = self.profile();
        let d = |x: f64, center: f64, dead: f64| (((x - center).abs() - dead) / 0.15).clamp(0.0, 1.0);
        d(p.fold_vs_raise_pre, 0.45, 0.12).max(d(p.fold_vs_bet, 0.50, 0.10))
    }

    /// how often they fold when we raise their bet after the flop (smoothed toward balanced play's 0.40)
    pub fn fold_vs_raise_post(&self) -> f64 { smooth(self.folded_raise_post, self.faced_raise_post, FOLD_RAISE_POST, self.cfg.prior) }

    /// how often they fold to our bets of size bucket `b` (smoothed toward the balanced rate)
    pub fn fold_rate_sz(&self, b: usize) -> f64 { smooth(self.folded_sz[b], self.faced_sz[b], FOLD_SZ[b], self.cfg.prior) }

    /// facing their raise of our bet on the flop or turn: how often our hand beats what they showed after such raises
    pub fn raise_beat(&self, st: f64) -> Option<(f64, f64)> { Self::beats(&self.raise_hs, st) }

    /// the river, facing their bet or raise of size `x` (fraction of the pot after a call): how often our hand beats what
    /// they showed after river bets of about that size (many bots size by strength: one size for value, another for
    /// bluffs); None before two such
    pub fn river_bet_beat_sized(&self, x: f64, st: f64) -> Option<(f64, f64)> {
        let tol = 0.06 + 0.10 * x;
        let seen: Vec<f32> = self.river_bets.iter().filter(|(sz, _)| (*sz as f64 - x).abs() <= tol).map(|&(_, h)| h).collect();
        if seen.len() < 2 { return None; }
        Self::beats(&seen, st)
    }

    /// the river, facing their bet or raise: how often our hand beats what they showed after betting the river
    pub fn river_bet_beat(&self, st: f64) -> Option<(f64, f64)> { Self::beats(&self.river_bet_hs, st) }

    /// the river, our bet called: how often our hand beats what they showed after calling our river bets
    pub fn river_call_beat(&self, st: f64) -> Option<(f64, f64)> { Self::beats(&self.river_call_hs, st) }

    /// the share of their preflop decisions (facing our raise, or not) that go all in: how wide their all ins are
    pub fn shove_share(&self, facing_raise: bool) -> f64 {
        let (k, n) = if facing_raise { (self.pre_vs_raise_shoves, self.pre_vs_raise) } else { (self.pre_free_shoves, self.pre_free) };
        smooth(k, n, SHOVE_PRE, self.cfg.prior).clamp(0.01, 1.0)
    }

    pub fn adjust_pre(&self, p: &mut [f32; 4], eq: f64, facing_raise: bool) {
        let pr = self.profile();
        let (fold, limp, raise) = (0usize, 1usize, 2usize);
        if facing_raise {
            let wide = dev(pr.pre_raise, PRE_RAISE, 0.10, 0.25) as f32;
            if wide > 0.0 && eq >= 0.40 {
                let m = p[fold] * wide * 0.6;
                p[fold] -= m;
                p[limp] += m;
            } else if wide < 0.0 && eq < 0.55 {
                let m = p[limp] * -wide * 0.4;
                p[limp] -= m;
                p[fold] += m;
            }
            return;
        }
        let dev = dev(pr.fold_vs_raise_pre, FOLD_PRE, 0.10, 0.20) as f32;
        if dev > 0.0 {
            let m = (p[fold] + p[limp] * 0.5) * dev * 0.6;
            p[fold] *= 1.0 - dev * 0.6;
            p[limp] *= 1.0 - dev * 0.3;
            p[raise] += m;
        } else if dev < 0.0 && eq < 0.45 {
            let m = p[raise] * -dev * 0.6;
            p[raise] -= m;
            p[limp] += m;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // facing a bet from one who bets 17 of 20 times checked to: with wide_call, a hand that clears the price calls
    // (fold mass mostly moved to call), one below it keeps folding
    #[test]
    fn wide_call_calls_what_the_price_allows() {
        let mut m = OppModel { bets: 17, bet_opps: 20, ..Default::default() };
        m.cfg.wide_call = true;
        m.cfg.aggr_prior = 5.0;
        let kinds = [Some(Kind::Fold), Some(Kind::Passive), Some(Kind::Aggro)];
        let sizes = [0.0, 0.0, 1.0];
        let mut p = [0.5f32, 0.3, 0.2];
        m.adjust(&mut p, &kinds, &sizes, 0.50, true, false, None, 0.30, false);
        assert!(p[0] < 0.05 && (p.iter().sum::<f32>() - 1.0).abs() < 1e-5, "{p:?}");
        let mut q = [0.5f32, 0.3, 0.2];
        m.adjust(&mut q, &kinds, &sizes, 0.30, true, false, None, 0.30, false);
        assert!((q[0] - 0.5).abs() < 1e-6, "{q:?}");
        // and without wide_call the old rule: 70% of the shift at most
        m.cfg.wide_call = false;
        let mut r = [0.5f32, 0.3, 0.2];
        m.adjust(&mut r, &kinds, &sizes, 0.50, true, false, None, 0.30, false);
        assert!(r[0] > 0.1 && r[0] < 0.5, "{r:?}");
    }

    // first to act against a frequent bettor: a medium hand's bets move into checks; not when they act first
    #[test]
    fn induce_checks_medium_hands_first_to_act() {
        let mut m = OppModel { bets: 17, bet_opps: 20, ..Default::default() };
        m.cfg.induce = true;
        let kinds = [None, Some(Kind::Passive), Some(Kind::Aggro)];
        let sizes = [0.0, 0.0, 0.66];
        let mut p = [0.0f32, 0.4, 0.6];
        m.adjust(&mut p, &kinds, &sizes, 0.60, false, false, None, 0.0, true);
        assert!(p[2] < 0.6 && p[1] > 0.4, "{p:?}");
        let mut q = [0.0f32, 0.4, 0.6];
        m.adjust(&mut q, &kinds, &sizes, 0.60, false, false, None, 0.0, false);
        assert!((q[2] - 0.6).abs() < 1e-6, "{q:?}");
    }

    // risk_aggr: no match-win scoring against a frequent bettor, all of it against a balanced one
    #[test]
    fn risk_scale_by_aggression() {
        let mut m = OppModel { bets: 17, bet_opps: 20, pre_raises: 5, pre_acts: 20, ..Default::default() };
        assert_eq!(m.risk_scale(), 1.0);
        m.cfg.risk_aggr = true;
        assert!(m.risk_scale() < 0.1, "{}", m.risk_scale());
        let b = OppModel { bets: 8, bet_opps: 20, pre_raises: 5, pre_acts: 20, cfg: m.cfg, ..Default::default() };
        assert_eq!(b.risk_scale(), 1.0);
    }
}

#[cfg(test)]
mod tests_dev {
    use super::*;

    // risk_dev: none against balanced folding, all of it against one who folds to most preflop raises (and to none of
    // our bets), none before the counts say so
    #[test]
    fn unbalanced_gates_the_match_win_scoring() {
        let cfg = OppCfg { risk_dev: true, ..Default::default() };
        let balanced = OppModel { cfg, faced_raise_pre: 40, folded_to_raise_pre: 16, faced_bets: 40, folded_to_bet: 20, pre_acts: 60, pre_raises: 24, ..Default::default() };
        assert_eq!(balanced.risk_scale(), 0.0);
        let nit = OppModel { cfg, faced_raise_pre: 40, folded_to_raise_pre: 35, faced_bets: 40, folded_to_bet: 20, pre_acts: 60, pre_raises: 6, ..Default::default() };
        assert!(nit.risk_scale() > 0.9, "{}", nit.risk_scale());
        let station = OppModel { cfg, faced_raise_pre: 40, folded_to_raise_pre: 1, faced_bets: 40, folded_to_bet: 0, pre_acts: 60, pre_raises: 3, ..Default::default() };
        assert!(station.risk_scale() > 0.9, "{}", station.risk_scale());
        let fresh = OppModel { cfg, ..Default::default() };
        assert!(fresh.risk_scale() < 0.1, "{}", fresh.risk_scale());
    }
}
