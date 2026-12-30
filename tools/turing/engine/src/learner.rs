//! Learning an opponent's habits from a few hands. For each kind of decision (`Ask::kind`) there is a set of
//! hypotheses, players who go by a hand's strength (`Style`) with thresholds from everywhere in the plausible range, and
//! one more: balanced play, as the blueprint has it. Every action of the opponent shifts weight to the hypotheses that
//! gave it a better chance, averaged over the hands it may hold there; at a showdown, for the very hand. What comes out
//! is a `Mix`: the likely styles, and the share of its play that still counts as unknown.
use crate::cards::{hand_cards, NH};
use crate::style::{Ask, Mix, Strength, Style, KINDS};
use std::sync::Arc;
use std::sync::OnceLock;

const EACH: usize = 192;     // styles per kind of decision
const BINS: usize = 64;

/// how to learn
#[derive(Clone, Copy, Debug)]
pub struct Cfg {
    pub keep: usize,      // styles in the mix, by kind of decision
    pub balanced: f32,    // weight of balanced play before anything is seen
    pub lapse: f32,       // any player does anything this often
    pub kept: f32,        // of the evidence at each new action of the kind (players change)
    pub most: f32,        // at most this share of a player's play is ever taken as known
    pub crowd: f32,       // how much an unknown player is taken for one like those we know (`Prior::of`)
    pub blur: f32,
    pub wide: [f32; 2],   // bets over this many pots are answered less and less as known (`Mix::wide`)
    pub sized: f32,       // how much a large bet tells of its hand (`Mix::sized`)
    pub small: f32,       // how much of the evidence on small bets counts for others, and the other way round
    pub short: f32,       // the same of first actions with a short stack and with others
    /// how often a player acts as if it held any hand (`Mix::slip`): without it the ranges tracked to a showdown claim to
    /// know more than they do
    pub slip: f32,
    pub usual: f32,       // for how many bets seen the usual size counts (`Mix::typical`)
    pub top: [f32; 2],    // `Style::top` of the styles tried
}
impl Default for Cfg { fn default() -> Self { Cfg { keep: 24, balanced: 0.15, lapse: 0.05, kept: 0.98, most: 0.95, crowd: 0.5, blur: 0.3, wide: [f32::INFINITY; 2], sized: 0.0, small: 0.25, short: 0.15, slip: 0.15, usual: 12.0, top: crate::style::TOP } } }
impl Cfg {
    /// from "keep=24,balanced=0.15,lapse=0.05,kept=0.98,most=0.95,crowd=0.5,blur=0.3" (any of them; the rest as by default)
    pub fn parse(t: &str) -> Cfg {
        let mut c = Cfg::default();
        for (k, v) in t.split(',').filter_map(|kv| kv.split_once('=')) {
            let x: f32 = v.parse().unwrap();
            match k { "keep" => c.keep = x as usize, "balanced" => c.balanced = x, "lapse" => c.lapse = x, "kept" => c.kept = x, "most" => c.most = x, "crowd" => c.crowd = x, "blur" => c.blur = x, "wide_pre" => c.wide[0] = x, "wide" => c.wide[1] = x, "sized" => c.sized = x, "small" => c.small = x, "short" => c.short = x, "slip" => c.slip = x, "usual" => c.usual = x, "top_pre" => c.top[0] = x, "top" => c.top[1] = x, _ => panic!("no such option: {k}") }
        }
        c
    }
    fn lapse(&self, p: f32) -> f32 { ((1.0 - self.lapse) * p + self.lapse / 3.0).ln() }
}

/// one action of the opponent: the decision, what it did (0 fold, 1 check or call, 2 bet or raise), the hands' strengths
/// on the board then, and by hand number the blueprint's chance of what it did (empty: the hand had left its tree); for a
/// raise before the flop its `style::jam_kind` and whether it was all in; for a bet or raise after it its size (pots)
/// and whether it was all in
pub struct Step { pub ask: Ask, pub did: usize, pub st: Arc<Strength>, pub bal: Vec<f32>, pub jam: Option<(usize, bool)>, pub size: Option<(f32, bool)> }

/// what a player's actions say, by kind of decision: for each style and for balanced play the natural logarithm of how
/// likely they make them
#[derive(Clone, Debug, PartialEq)]
pub struct Evidence { log: [Vec<f32>; KINDS], bal: [f32; KINDS], pub seen: [u32; KINDS], pub jams: [[f32; 2]; 6], pub big: [f32; 3], pub sizes: [[f32; 2]; 2] }

impl Default for Evidence { fn default() -> Self { Evidence { log: std::array::from_fn(|_| vec![0.0; EACH]), bal: [0.0; KINDS], seen: [0; KINDS], jams: [[0.0; 2]; 6], big: [0.0; 3], sizes: [[0.0; 2]; 2] } } }

impl Evidence {
    /// older evidence fades with every new action of the kind
    fn fade(&mut self, k: usize, kept: f32) {
        for l in self.log[k].iter_mut() { *l *= kept; }
        self.bal[k] *= kept;
    }

    /// with a later match's evidence
    pub fn then(mut self, later: &Evidence, cfg: &Cfg) -> Evidence {
        for k in 0..KINDS {
            self.fade(k, cfg.kept.powi(later.seen[k] as i32));
            for (d, l) in self.log[k].iter_mut().zip(&later.log[k]) { *d += l; }
            self.bal[k] += later.bal[k];
            self.seen[k] += later.seen[k];
        }
        for (d, l) in self.jams.iter_mut().zip(&later.jams) { *d = std::array::from_fn(|i| d[i] * cfg.kept.powf(l[0] + l[1]) + l[i]); }
        for i in [1, 2, 0] { self.big[i] = self.big[i] * cfg.kept.powf(later.big[0]) + later.big[i]; }
        for (d, l) in self.sizes.iter_mut().zip(&later.sizes) { *d = std::array::from_fn(|i| d[i] * cfg.kept.powf(l[0]) + l[i]); }
        self
    }

    /// one line of text: the styles' number (`version`), and by kind the actions seen, balanced play's evidence and each
    /// style's (only differences between them count: the largest is zero), hundredths; last the counts in `jams`, `big` and `sizes`, hundredths
    pub fn write(&self) -> String {
        let kind = |k: usize| {
            let top = self.log[k].iter().cloned().fold(self.bal[k], f32::max);
            let c = |x: f32| (((x - top) * 100.0).round() as i64).to_string();
            format!("{},{},{}", self.seen[k], c(self.bal[k]), self.log[k].iter().map(|&x| c(x)).collect::<Vec<_>>().join(","))
        };
        let jams = self.jams.iter().flatten().chain(&self.big).chain(self.sizes.iter().flatten()).map(|x| ((x * 100.0).round() as i64).to_string()).collect::<Vec<_>>().join(",");
        format!("{:08x};{};{jams}", version(), (0..KINDS).map(kind).collect::<Vec<_>>().join(";"))
    }

    /// None if the text is broken or about other styles than ours
    pub fn read(text: &str) -> Option<Evidence> {
        let mut parts = text.trim().split(';');
        if u32::from_str_radix(parts.next()?, 16).ok()? != version() { return None; }
        let mut e = Evidence::default();
        for k in 0..KINDS {
            let v: Vec<f32> = parts.next()?.split(',').map(|x| x.parse().ok()).collect::<Option<_>>()?;
            if v.len() != EACH + 2 { return None; }
            e.seen[k] = v[0] as u32;
            e.bal[k] = v[1] / 100.0;
            for (d, x) in e.log[k].iter_mut().zip(&v[2..]) { *d = x / 100.0; }
        }
        let v: Vec<f32> = parts.next()?.split(',').map(|x| x.parse().ok()).collect::<Option<_>>()?;
        if ![12, 15, 19].contains(&v.len()) { return None; }       // (fewer: written before sizes were counted)
        for (d, x) in e.jams.iter_mut().flatten().chain(&mut e.big).chain(e.sizes.iter_mut().flatten()).zip(&v) { *d = x / 100.0; }
        parts.next().is_none().then_some(e)
    }
}

/// how likely each style and balanced play are before a player's first action, by kind of decision, natural logarithm
#[derive(Clone, Debug)]
pub struct Prior { log: [Vec<f32>; KINDS], bal: [f32; KINDS] }

impl Prior {
    /// every style alike
    pub fn even(cfg: &Cfg) -> Prior { Prior { log: std::array::from_fn(|_| vec![((1.0 - cfg.balanced) / EACH as f32).ln(); EACH]), bal: [cfg.balanced.ln(); KINDS] } }

    /// from other players we know: with the weight cfg.crowd as one of them (whose evidence counts by the power
    /// cfg.blur, so that what is likely for one of them makes similar styles likely too), else every style alike
    pub fn of(players: &[Evidence], cfg: &Cfg) -> Prior {
        let mut p = Prior::even(cfg);
        if players.is_empty() || cfg.crowd <= 0.0 { return p; }
        let own: Vec<([Vec<f32>; KINDS], [f32; KINDS])> = players.iter().map(|e| {
            let mut own = (std::array::from_fn(|_| vec![]), [0f32; KINDS]);
            for k in 0..KINDS {
                let (log, bal) = pooled(k, &[e], cfg);
                let w: Vec<f32> = log.iter().zip(&p.log[k]).map(|(l, q)| cfg.blur * l + q).chain([cfg.blur * bal + p.bal[k]]).collect();
                let peak = w.iter().cloned().fold(f32::MIN, f32::max);
                let tot: f32 = w.iter().map(|x| (x - peak).exp()).sum();
                own.0[k] = w[..EACH].iter().map(|x| (x - peak).exp() / tot).collect();
                own.1[k] = (w[EACH] - peak).exp() / tot;
            }
            own
        }).collect();
        let n = players.len() as f32;
        for k in 0..KINDS {
            for (i, x) in p.log[k].iter_mut().enumerate() { *x = ((1.0 - cfg.crowd) * x.exp() + cfg.crowd * own.iter().map(|o| o.0[k][i]).sum::<f32>() / n).ln(); }
            p.bal[k] = ((1.0 - cfg.crowd) * p.bal[k].exp() + cfg.crowd * own.iter().map(|o| o.1[k]).sum::<f32>() / n).ln();
        }
        p
    }
}

/// all evidence that bears on one kind of decision (`lent`): the styles', balanced play's
fn pooled(k: usize, from: &[&Evidence], cfg: &Cfg) -> (Vec<f32>, f32) {
    let (mut log, mut bal) = (vec![0f32; EACH], 0f32);
    for f in (0..KINDS).filter(|&f| lent(k, f, cfg) > 0.0) {
        let c = lent(k, f, cfg);
        for e in from {
            for (d, l) in log.iter_mut().zip(&e.log[f]) { *d += c * l; }
            bal += c * e.bal[f];
        }
    }
    (log, bal)
}

/// goes up whenever balanced play's part of the evidence is worked out in another way or from another blueprint (1: by
/// strength alone, `Policy::level`; 2: hand by hand again, from the blueprints with 256 buckets)
const BALANCED: u32 = 2;

/// tells sets of styles apart: evidence is of use only with the styles it was gathered for
fn version() -> u32 {
    styles().iter().flatten().flat_map(|s| [s.open[0], s.open[1], s.iso, s.vs[0], s.vs[1], s.vs[2], s.pre, s.later, s.bet[0], s.bet[1], s.bet[2], s.raise[0], s.raise[1], s.raise[2], s.call[0], s.call[1], s.soft])
        .fold(0x811C9DC5u32 ^ BALANCED, |h, x| (h ^ x.to_bits()).wrapping_mul(0x01000193))
}

#[derive(Clone)]
pub struct Learner {
    pub now: Evidence,               // this match's
    pub past: Option<Evidence>,      // and earlier ones' against the same player
    pub score: [[f32; 2]; KINDS],    // how surprising its actions were, before each was learned from, and to balanced play (nats)
    pub mix: Mix,
    pub prior: Prior,
    pub cfg: Cfg,
    fixed: bool,
}

/// how much of the evidence from another kind of decision counts for one: a player who bets a lot first to act likely
/// does so last to act as well
fn lent(k: usize, from: usize, cfg: &Cfg) -> f32 {
    // tuned by hand; it matters little
    // small bets and others, short stacks and others
    let of = |k: usize| match k { 10 | 11 => k - 3, 12 => 0, _ => k };
    if k > 9 || from > 9 {
        let c = if k > 9 && from > 9 { 1.0 } else if k.max(from) == 12 { cfg.short } else { cfg.small };
        return c * lent(of(k), of(from), cfg);
    }
    match (k, from) {
        _ if k == from => 1.0,
        (3..=6, 3..=6) => match (k - 3) ^ (from - 3) { 2 => 0.1, 1 => 0.3, _ => 0.05 },     // the other position, other streets, both
        (7..=8, 7..=8) => 0.5,
        (2 | 9, 2 | 9) => 0.3,
        _ => 0.0,
    }
}

/// where a player stays in: from the strength a + b * odds, drawn so that at usual odds (0.3) it is between lo and
/// lo + width. b: how much the price matters, up to where it alone decides
fn price(u: &mut impl FnMut() -> f32, to: &mut [f32], lo: f32, width: f32) {
    const B: [f32; 8] = [0.0, 0.0, 0.5, 1.0, 1.0, 2.0, 4.0, 15.0];
    to[1] = B[((8.0 * u()) as usize).min(7)];
    // by the price alone: the odds it stays in for, a third of the pot's bet to twice the pot's
    to[0] = if to[1] > 10.0 { 0.5 - to[1] * (0.18 + 0.24 * u()) } else { lo + width * u() - 0.3 * to[1] };
}

/// the styles tried, by kind of decision (only the numbers for that kind matter in each); kinds that lend each other
/// evidence have the same ones
fn styles() -> &'static [Vec<Style>; KINDS] {
    static S: OnceLock<[Vec<Style>; KINDS]> = OnceLock::new();
    S.get_or_init(|| {
        std::array::from_fn(|k| {
            let k = match k { 3..=6 => 3, 7..=8 | 10..=11 => 4, 9 => 2, 12 => 0, _ => k };
            let mut x = 0x9E3779B97F4A7C15u64.wrapping_mul(2 * k as u64 + 1);
            let mut u = move || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x >> 40) as f32 / (1u64 << 24) as f32 };
            (0..EACH).map(|_| {
            let mut s = Style { open: [0.0; 2], iso: 0.0, vs: [0.0; 3], pre: 0.0, later: 0.0, bet: [0.0; 3], raise: [0.0; 3], call: [0.0; 2], soft: 0.0, top: crate::style::TOP };
            s.pre = if u() < 0.5 { 0.01 } else { 0.04 };
            s.soft = if u() < 0.5 { 0.02 } else { 0.07 };
            s.later = (u() < 0.5) as u8 as f32;
            match k {
                0 => { s.open[0] = 0.30 + 0.34 * u(); s.open[1] = if u() < 0.5 { s.open[0] } else { 0.30 + (s.open[0] - 0.30) * u() }; }
                1 => s.iso = 0.38 + 0.36 * u(),
                2 => { s.vs[0] = if u() < 0.1 { 0.28 + 0.14 * u() } else { 0.42 + 0.42 * u() }; price(&mut u, &mut s.vs[1..], 0.28, 0.36); }
                3 => { s.bet = [0.35 + 0.60 * u(), 0.5 + 0.5 * u(), 0.0]; let b = u(); s.bet[2] = 0.95 * b * b * s.bet[1]; }
                _ => {
                    s.raise = [0.60 + 0.40 * u(), 0.4 + 0.6 * u(), 0.0];
                    if u() < 0.25 { let b = u(); s.raise[2] = b * b * s.raise[1]; }     // raises with anything now and then, or always
                    price(&mut u, &mut s.call, 0.25, 0.60);
                }
            }
            s
            }).collect()
        })
    })
}

impl Default for Learner { fn default() -> Self { Learner::new(Cfg::default()) } }

impl Learner {
    pub fn new(cfg: Cfg) -> Learner {
        let mut l = Learner { now: Default::default(), past: None, score: [[0.0; 2]; KINDS], mix: Mix { of: Default::default(), free: [1.0; KINDS], jams: [[0.0; 2]; 6], wide: cfg.wide, big: [0.0; 3], sized: cfg.sized, slip: cfg.slip, sizes: [[0.0; 2]; 2], usual: cfg.usual }, prior: Prior::even(&cfg), cfg, fixed: false };
        for k in 0..KINDS { l.weigh(k); }
        l
    }

    /// a new match, with what earlier ones against this player taught and what others we know are like (a given style
    /// stays)
    pub fn meet(&mut self, past: Option<Evidence>, others: &[Evidence]) {
        if self.fixed { return; }
        *self = Learner { past, prior: Prior::of(others, &self.cfg), ..Learner::new(self.cfg) };
        for k in 0..KINDS { self.weigh(k); }
        self.count_jams();
    }

    /// it no longer plays as it did: only this match counts
    pub fn forget(&mut self) {
        if self.past.take().is_some() { for k in 0..KINDS { self.weigh(k); } self.count_jams(); }
    }

    fn count_jams(&mut self) {
        (self.mix.jams, self.mix.big, self.mix.sizes) = (self.now.jams, self.now.big, self.now.sizes);
        if let Some(p) = &self.past {
            for (d, x) in self.mix.jams.iter_mut().flatten().chain(&mut self.mix.big).chain(self.mix.sizes.iter_mut().flatten()).zip(p.jams.iter().flatten().chain(&p.big).chain(p.sizes.iter().flatten())) { *d += x; }
        }
    }

    /// everything known of the player, to remember it by
    pub fn evidence(&self) -> Evidence { self.past.clone().unwrap_or_default().then(&self.now, &self.cfg) }
}

/// a player made up at random: for each kind of decision one of the styles tried; three times in five the same one
/// wherever kinds share theirs
pub fn made_up(u: &mut impl FnMut() -> f32, free: f32) -> Mix {
    let mut one: [usize; KINDS] = std::array::from_fn(|_| ((u() * EACH as f32) as usize).min(EACH - 1));
    for (k, like) in [(4, 3), (5, 3), (6, 3), (8, 7), (9, 2), (10, 7), (11, 8), (12, 0)] { if u() < 0.6 { one[k] = one[like]; } }
    Mix { of: std::array::from_fn(|k| vec![(1.0, styles()[k][one[k]])]), free: [free; KINDS], jams: [[0.0; 2]; 6], wide: [f32::INFINITY; 2], big: [0.0; 3], sized: 0.0, slip: 0.0, sizes: [[0.0; 2]; 2], usual: 0.0 }
}

pub const TRAITS: usize = 16;
/// what a player is like after the flop, in numbers: with nothing to call (`Ask::kind` 3 to 6) how often it bets and the
/// mean strength of the hands it bets; facing a bet (7, 8) how often it folds and raises, the mean strength of the hands
/// it raises and calls with
pub fn traits(m: &Mix) -> [f32; TRAITS] {
    let mut out = [0f32; TRAITS];
    for k in 3..9 {
        let (mut n, mut s) = ([0f32; 3], [0f32; 3]);
        // a third of the bets it faces are small
        let of: &[(usize, f32)] = if k < 7 { &[(k, 1.0)] } else { &[(k, 0.65), (k + 3, 0.35)] };
        for &(k, w) in of {
            over_hands(k, |q, now, later| { let p = m.act(q, now, later); let v = (now + later) / 2.0; for a in 0..3 { n[a] += w * p[a]; s[a] += w * v * p[a]; } });
        }
        let mean = |a: usize| { let x = if n[a] > 1e-3 { s[a] / n[a] } else { 0.5 }; x + m.slip * (0.5 - x) };
        let tot = n[0] + n[1] + n[2];
        if k < 7 { out[2 * (k - 3)] = n[2] / tot; out[2 * (k - 3) + 1] = mean(2); }
        else { let o = 8 + 4 * (k - 7); out[o] = n[0] / tot; out[o + 1] = n[2] / tot; out[o + 2] = mean(2); out[o + 3] = mean(1); }
    }
    out
}

/// how often the known part of a player folds, checks or calls, and bets or raises in a kind of decision, over all hands
/// on a few boards (a bet costs three tenths of the pot after the call)
pub fn rates(m: &Mix, k: usize) -> [f32; 3] {
    let (mut o, mut n) = ([0f32; 3], 0f32);
    over_hands(k, |q, now, later| { for (o, p) in o.iter_mut().zip(m.act(q, now, later)) { *o += p; } n += 1.0; });
    o.map(|x| x / n)
}

fn over_hands(k: usize, mut f: impl FnMut(&Ask, f32, f32)) {
    static B: OnceLock<[Vec<Strength>; 3]> = OnceLock::new();
    let on = |b: &[&str]| b.iter().map(|b| Strength::new(&(0..b.len() / 2).map(|i| crate::cards::parse_card(&b[2 * i..2 * i + 2]).unwrap()).collect::<Vec<u8>>())).collect::<Vec<_>>();
    let boards = B.get_or_init(|| [on(&[""]), on(&["Ks8d3c", "Jh9h5s", "Ad7c7h", "6s4d2h"]), on(&["Ks8d3c5h", "Jh9h5sQd", "Ad7c7h2s", "6s4d2hTc"])]);
    const ASK: [(usize, f32, bool); KINDS] = [(0, 0.3, true), (0, 0.0, false), (0, 0.3, true), (1, 0.0, false), (2, 0.0, false), (1, 0.0, true), (2, 0.0, true), (1, 0.3, true), (2, 0.3, true), (0, 0.33, true), (1, 0.2, true), (2, 0.2, true), (0, 0.3, true)];
    let q = Ask { street: ASK[k].0, odds: ASK[k].1, open: k == 0 || k == 12, last: ASK[k].2, again: k == 9, short: k == 12 };
    for s in &boards[q.street] {
        let used = crate::cards::mask(&s.board);
        for h in (0..NH).step_by(5) {
            let (a, b) = hand_cards(h);
            if used >> a & 1 == 1 || used >> b & 1 == 1 { continue; }
            f(&q, s.now[h], s.later[h]);
        }
    }
}


impl Learner {
    /// a player whose style is given
    pub fn known(s: Style, free: f32) -> Learner { Self::given(Mix::one(s, free)) }
    pub fn given(mix: Mix) -> Learner { Learner { mix, fixed: true, ..Default::default() } }

    /// the evidence for all styles together, natural logarithm
    fn total(&self, k: usize) -> f32 {
        let past = self.past.as_ref();
        let all: Vec<f32> = self.now.log[k].iter().zip(&self.prior.log[k]).enumerate().map(|(i, (l, q))| l + q + past.map_or(0.0, |p| p.log[k][i])).collect();
        let peak = all.iter().cloned().fold(f32::MIN, f32::max);
        peak + all.iter().map(|l| (l - peak).exp()).sum::<f32>().ln()
    }

    /// the weights and the mix for one kind of decision
    fn weigh(&mut self, k: usize) {
        let from: Vec<&Evidence> = self.past.iter().chain([&self.now]).collect();
        let (log, bal) = pooled(k, &from, &self.cfg);
        let bal = bal + self.prior.bal[k];
        let mut w: Vec<(f32, usize)> = log.iter().zip(&self.prior.log[k]).map(|(l, p)| l + p).zip(0..).collect();
        let peak = w.iter().map(|x| x.0).fold(bal, f32::max);
        for x in w.iter_mut() { x.0 = (x.0 - peak).exp(); }
        let bal = (bal - peak).exp();
        let styles_w: f32 = w.iter().map(|x| x.0).sum();
        self.mix.free[k] = (bal / (bal + styles_w)).max(1.0 - self.cfg.most);
        w.sort_unstable_by(|a, b| b.0.total_cmp(&a.0));
        w.truncate(self.cfg.keep);
        let tot: f32 = w.iter().map(|x| x.0).sum::<f32>().max(1e-30);
        self.mix.of[k] = w.into_iter().map(|(w, i)| (w / tot, Style { top: self.cfg.top, ..styles()[k][i] })).collect();
    }

    /// for logs: by kind of decision how many were seen, the share known, and how often it folds and raises there
    pub fn describe(&self) -> String {
        const NAMES: [&str; KINDS] = ["first in", "after a limp", "facing a raise", "first on the flop", "first later", "last on the flop", "last later", "facing a flop bet", "facing a later bet", "facing a reraise", "facing a small flop bet", "facing a small later bet", "first in, short"];
        (0..KINDS).map(|k| { let p = rates(&self.mix, k); format!("{} {}: known {:.2} fold {:.2} raise {:.2}", NAMES[k], self.now.seen[k] + self.past.as_ref().map_or(0, |p| p.seen[k]), 1.0 - self.mix.free[k], p[0], p[2]) }).collect::<Vec<_>>().join("; ")
    }

    /// a finished hand: the opponent's actions in order; dead: the cards we know it did not have; shown: its hand's
    /// number, if it was shown
    pub fn learn(&mut self, steps: &[Step], dead: u64, shown: Option<usize>) {
        if self.fixed { return; }
        let c = self.cfg;
        let mut r: Vec<f32> = (0..NH).map(|h| { let (a, b) = hand_cards(h); if dead >> a & 1 == 1 || dead >> b & 1 == 1 { 0.0 } else { 1.0 } }).collect();
        for s in steps {
            if let Some((i, all)) = s.jam {
                for e in self.past.iter_mut().chain([&mut self.now]) { for x in e.jams[i].iter_mut() { *x *= c.kept; } }
                self.now.jams[i][all as usize] += 1.0;
                self.count_jams();
            }
            if let Some((pots, all)) = s.size {
                if !all && pots > 0.0 {
                    let i = (s.ask.odds > 0.0) as usize;
                    for e in self.past.iter_mut().chain([&mut self.now]) { for x in e.sizes[i].iter_mut() { *x *= c.kept; } }
                    for (d, x) in self.now.sizes[i].iter_mut().zip([1.0, pots.clamp(0.1, 4.0).ln()]) { *d += x; }
                }
                for e in self.past.iter_mut().chain([&mut self.now]) { for x in e.big.iter_mut() { *x *= c.kept; } }
                for (x, least) in self.now.big.iter_mut().zip([0.0, 0.9, 1.5]) { *x += (pots >= least) as u8 as f32; }
                self.count_jams();
            }
            let k = s.ask.kind();
            self.now.seen[k] += 1;
            self.now.fade(k, c.kept);
            if let Some(p) = &mut self.past { p.fade(k, c.kept); }
            let before = self.total(k);
            let known = self.mix.of[k].clone();
            let free = self.mix.free_for(&s.ask);
            let mut foretold = [0f32; 2];
            // the range by strength now and later, so that a style costs bins, not hands; with slips, the share `slip` of it
            // is any hand it could have been dealt
            let mut m = [[0f32; BINS]; 2];
            let mut bal = 0f32;
            let bin = |v: f32| ((v * BINS as f32) as usize).min(BINS - 1);
            let mut add = |h: usize, x: f32| {
                m[0][bin(s.st.now[h])] += x;
                m[1][bin(s.st.later[h])] += x;
                if !s.bal.is_empty() { bal += x * s.bal[h]; }
            };
            if shown.is_none() {
                let tot: f32 = r.iter().sum();
                if tot <= 0.0 { return; }
                for (h, &x) in r.iter().enumerate() { if x > 0.0 { add(h, (1.0 - c.slip) * x / tot); } }
            }
            if c.slip > 0.0 {
                let any = r.iter().filter(|x| **x > 0.0).count().max(1) as f32;
                for (h, &x) in r.iter().enumerate() { if x > 0.0 { add(h, c.slip / any); } }
            }
            let own = shown.map_or(0.0, |_| 1.0 - c.slip);
            let chance = |p: &Style| {
                let row = &m[(p.later > 0.5) as usize];
                let y = row.iter().enumerate().filter(|(_, &x)| x > 0.0).map(|(b, &x)| { let v = (b as f32 + 0.5) / BINS as f32; x * p.act(&s.ask, v, v)[s.did] }).sum::<f32>();
                y + shown.map_or(0.0, |h| own * p.act(&s.ask, s.st.now[h], s.st.later[h])[s.did])
            };
            foretold[0] = known.iter().map(|(w, p)| w * chance(p)).sum();
            for (l, p) in self.now.log[k].iter_mut().zip(&styles()[k]) { *l += c.lapse(chance(&Style { top: c.top, ..*p })); }
            if !s.bal.is_empty() {
                foretold[1] = bal + shown.map_or(0.0, |h| own * s.bal[h]);
                self.now.bal[k] += c.lapse(foretold[1]);
            }
            if !s.bal.is_empty() {
                self.score[k][0] -= c.lapse((1.0 - free) * foretold[0] + free * foretold[1]);
                self.score[k][1] -= c.lapse(foretold[1]);
            }
            if s.bal.is_empty() {
                // the blueprint cannot say: balanced play is given the styles' average chance and keeps its share
                self.now.bal[k] += self.total(k) - before;
            }
            for to in 0..KINDS { if lent(to, k, &c) > 0.0 { self.weigh(to); } }
            if shown.is_none() {
                let free = if s.bal.is_empty() { 0.0 } else { self.mix.free_for(&s.ask) };
                let at: Vec<usize> = (0..NH).filter(|&h| r[h] > 0.0).collect();
                let mut p: Vec<f32> = at.iter().map(|&h| (1.0 - free) * self.mix.act(&s.ask, s.st.now[h], s.st.later[h])[s.did] + if free > 0.0 { free * s.bal[h] } else { 0.0 }).collect();
                crate::style::slipped(c.slip, &mut p);
                for (&h, p) in at.iter().zip(&p) { r[h] *= p; }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// decisions of one kind on random flops with random hands, played by a style; the learner sees the actions only.
    /// How often the player folds (facing a bet) or bets (last to act), and what the learner takes it for on average
    /// over a few such matches
    fn study(s: Style, free: bool, n: usize) -> (f32, f32) {
        let q = Ask { street: 1, odds: if free { 0.0 } else { 0.3 }, open: false, last: true, again: false, short: false };
        let (k, x) = (q.kind(), if free { 2 } else { 0 });
        const MATCHES: u64 = 8;
        let mut seen = 0f32;
        for m in 0..MATCHES {
            let mut x64 = 0x2545F4914F6CDD1Du64.wrapping_mul(2 * m + 1);
            let mut u = move || { x64 ^= x64 << 13; x64 ^= x64 >> 7; x64 ^= x64 << 17; (x64 >> 40) as f32 / (1u64 << 24) as f32 };
            let mut l = Learner::default();
            for _ in 0..n {
                let mut c = [0u8; 5];
                for i in 0..5 { loop { let y = (u() * 52.0) as u8 % 52; if !c[..i].contains(&y) { c[i] = y; break; } } }
                let st = Arc::new(Strength::new(&c[..3]));
                let h = crate::cards::hand_index(c[3], c[4]);
                let p = s.act(&q, st.now[h], st.later[h]);
                let z = u();
                let did = if z < p[0] { 0 } else if z < p[0] + p[1] { 1 } else { 2 };
                l.learn(&[Step { ask: q, did, st, bal: vec![], jam: None, size: None }], crate::cards::mask(&c[..3]), None);
            }
            seen += rates(&l.mix, k)[x] / MATCHES as f32;
        }
        (rates(&Mix::one(s, 0.0), k)[x], seen)
    }

    #[test]
    fn finds_how_often_a_player_folds_and_bets() {
        let base = Style { open: [0.5; 2], iso: 0.5, vs: [0.7, 0.5, 0.0], pre: 0.02, later: 0.0, bet: [0.7, 1.0, 0.05], raise: [0.9, 1.0, 0.0], call: [0.68, 0.0], soft: 0.03, top: crate::style::TOP };
        let tight = Style { later: 1.0, call: [0.62, 0.0], ..base };
        let bettor = Style { bet: [0.5, 1.0, 0.85], ..base };
        for (name, s, free, n, within) in [("folds to a bet", base, false, 15, 0.12), ("folds to a bet", base, false, 60, 0.06), ("folds by its chances", tight, false, 60, 0.06),
                                           ("bets last to act", base, true, 15, 0.12), ("bets last to act", base, true, 60, 0.06), ("bets nearly always", bettor, true, 15, 0.12)] {
            let (truth, seen) = study(s, free, n);
            eprintln!("{name}: {truth:.2} of the time, after {n} decisions taken for {seen:.2}");
            assert!((truth - seen).abs() < within);
        }
    }

    /// a few actions of a player who bets everything
    fn some() -> Learner {
        let mut l = Learner::default();
        for i in 0..12u8 {
            let b = [i, i + 13, i + 27];
            let st = Arc::new(Strength::new(&b));
            for last in [false, true] { l.learn(&[Step { ask: Ask { street: 1, odds: 0.0, open: false, last, again: false, short: false }, did: 2, st: st.clone(), bal: vec![0.3; NH], jam: None, size: None }], crate::cards::mask(&b), None); }
        }
        l
    }

    #[test]
    fn small_bets_are_answered_in_their_own_way() {
        // a third of the pot is small, a half is not
        let to = |pots: f32, street: usize| Ask { street, odds: pots / (1.0 + 2.0 * pots), open: false, last: true, again: false, short: false };
        assert_eq!([to(0.33, 1), to(0.5, 1), to(0.33, 3), to(0.75, 2)].map(|q| q.kind()), [10, 7, 11, 8]);
        // raises every small bet, folds to every larger one
        let after = |small: f32| {
            let mut l = Learner::new(Cfg { small, ..Default::default() });
            for i in 0..10u8 {
                let b = [i, i + 13, i + 27];
                let st = Arc::new(Strength::new(&b));
                for (pots, did, bal) in [(0.33, 2, 0.15), (0.75, 0, 0.45)] {
                    l.learn(&[Step { ask: to(pots, 1), did, st: st.clone(), bal: vec![bal; NH], jam: None, size: None }], crate::cards::mask(&b), None);
                }
            }
            (rates(&l.mix, 10), rates(&l.mix, 7))
        };
        let (own, one) = (after(Cfg::default().small), after(1.0));
        eprintln!("small bets fold/call/raise {:.2?}, larger {:.2?}; taken for one kind {:.2?} {:.2?}", own.0, own.1, one.0, one.1);
        assert!(own.0[2] > 0.5 && own.1[0] > 0.6 && own.1[2] < 0.2);
        assert!(one.0[2] < own.0[2] - 0.15 && one.1[2] > own.1[2] + 0.1);
    }

    #[test]
    fn a_short_stack_is_played_in_its_own_way() {
        // plays every hand with a deep stack, moves in or folds with a short one
        let q = |short: bool| Ask { street: 0, odds: 1.0 / 3.0, open: true, last: true, again: false, short };
        assert_eq!([q(false).kind(), q(true).kind()], [0, 12]);
        let after = |short: f32| {
            let mut l = Learner::new(Cfg { short, ..Default::default() });
            let st = Arc::new(Strength::new(&[]));
            for i in 0..24 { let s = i % 3 == 0; l.learn(&[Step { ask: q(s), did: if s && i % 2 == 0 { 0 } else { 2 }, st: st.clone(), bal: vec![0.4; NH], jam: None, size: None }], 0, None); }
            (rates(&l.mix, 0), rates(&l.mix, 12))
        };
        let (own, one) = (after(Cfg::default().short), after(1.0));
        eprintln!("deep fold/call/raise {:.2?}, short {:.2?}; taken for one kind {:.2?} {:.2?}", own.0, own.1, one.0, one.1);
        assert!(own.0[0] < 0.1 && own.1[0] > 0.25 && one.1[0] < own.1[0] - 0.05);
    }

    #[test]
    fn evidence_survives_being_written_down() {
        let l = some();
        let e = Evidence::read(&l.evidence().write()).unwrap();
        assert_eq!(e.seen, l.now.seen);
        let mut back = Learner::default();
        back.meet(Some(e), &[]);
        for k in 0..KINDS {
            assert!((back.mix.free[k] - l.mix.free[k]).abs() < 0.01, "{} {}", back.mix.free[k], l.mix.free[k]);
            assert!((rates(&back.mix, k)[2] - rates(&l.mix, k)[2]).abs() < 0.01);
        }
        // cut short, or of other styles: not used
        let t = l.evidence().write();
        assert!(Evidence::read(&t[..t.len() / 2]).is_none() && Evidence::read(&t.replacen(&t[..8], "00000000", 1)).is_none() && Evidence::read("").is_none());
    }

    #[test]
    fn a_new_match_goes_on_where_the_last_one_ended() {
        // the same actions in one match, or in two with the first remembered
        let one = { let mut l = some(); let more = some_more(&mut l); more };
        let two = { let mut l = Learner::default(); l.meet(Some(some().evidence()), &[]); some_more(&mut l) };
        assert!((one - two).abs() < 0.02, "{one} {two}");
        // and forgetting leaves this match alone
        let mut l = Learner::default();
        l.meet(Some(some().evidence()), &[]);
        let k = 3;
        assert!(rates(&l.mix, k)[2] > 0.8);
        l.forget();
        assert_eq!(l.mix.free[k], Learner::default().mix.free[k]);
    }
    fn some_more(l: &mut Learner) -> f32 {
        let b = [3u8, 17, 40];
        for _ in 0..5 { l.learn(&[Step { ask: Ask { street: 1, odds: 0.0, open: false, last: false, again: false, short: false }, did: 1, st: Arc::new(Strength::new(&b)), bal: vec![0.7; NH], jam: None, size: None }], crate::cards::mask(&b), None); }
        rates(&l.mix, 3)[2]
    }

    #[test]
    fn an_unknown_player_is_taken_for_one_like_those_we_know() {
        let mut l = Learner::default();
        let even = rates(&l.mix, 3)[2];
        l.meet(None, &[some().evidence(), some().evidence()]);
        let crowd = rates(&l.mix, 3)[2];
        eprintln!("bets first to act: {even:.2} of the time with nothing known, {crowd:.2} if the others we know bet everything");
        assert!(crowd > even + 0.1);
        // a kind of decision never seen: as before
        assert!((rates(&l.mix, 0)[2] - rates(&Learner::default().mix, 0)[2]).abs() < 0.01);
        // and its own actions soon count for more
        let b = [3u8, 17, 40];
        for _ in 0..15 { l.learn(&[Step { ask: Ask { street: 1, odds: 0.0, open: false, last: false, again: false, short: false }, did: 1, st: Arc::new(Strength::new(&b)), bal: vec![0.7; NH], jam: None, size: None }], crate::cards::mask(&b), None); }
        assert!(rates(&l.mix, 3)[2] < 0.25);
    }
}
