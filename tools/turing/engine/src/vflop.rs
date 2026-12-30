//! Flop re-solving: from a flop decision, with both players' ranges and the real pot, stacks and sizes, the rest of the
//! flop with every hand separate; the turn and the river below it are played on buckets of hands shared by the cards of
//! a class (they are solved again when they come), over runouts sampled anew every iteration. The parts are `lanes`';
//! the turn inside a flop solve and every river tree behind it are walked for eight flop leaves side by side.
//!
//! One class of turn cards and one of rivers are enough, as a hand's bucket tells how it stands on that very card: what
//! more classes know of the cards they learn too late. After half a second the flop's play loses 0.3% of the pot, with
//! 12 and 24 classes 1.0% and the blueprint's 0.6% (over 200 decisions from matches).
//!
//! A hand's turn bucket: where its average strength over the rivers stands against the other player's range, and how
//! far it swings between them (a made hand or a draw). Its river bucket is the share of that range it beats.
use crate::clock::Instant;
use crate::lanes::*;
use crate::ranked::Ranker;
use crate::resolve::Spec;
use crate::risk::Risk;
use crate::showdown::{Board, Sorted};
use crate::turn::{round, Sizes, K, N};
use crate::vturn::{all_in_card, all_ins_of, shuffled};
use std::time::Duration;

pub struct FlopGame {
    pub board: [u8; 3],
    pub rem: Vec<u8>,                // the 49 cards left
    pub nodes: Vec<N>,
    pub turns: Vec<Vec<N>>,          // behind flop leaf K::Next(j): the turn
    pub rivers: Vec<Vec<Vec<N>>>,    // behind its turn leaf K::Next(m): the river, [j][m]
    pub fs: Sorted,                  // the hands in the game
    pub pos: Vec<i16>,               // hand number -> position in fs, -1 if not in the game
    pub risk: Risk,
}

impl FlopGame {
    /// sz: the flop's, the turn's and the river's bet sizes
    pub fn build(board: &[u8], spec: &Spec, bb: f64, sz: &[Sizes; 3], keep: &dyn Fn(usize) -> bool) -> FlopGame {
        let board: [u8; 3] = board.try_into().expect("a flop");
        let (mut nodes, mut nexts) = (vec![], vec![]);
        round(&mut nodes, &mut nexts, &sz[0], false, true, spec.to_act, spec.c, spec.bets, spec.stack, spec.opp_acted,
              spec.min_raise, spec.last_inc, spec.raises);
        let (mut turns, mut rivers) = (vec![], vec![]);
        for &c in &nexts {
            let (mut tn, mut tx) = (vec![], vec![]);
            round(&mut tn, &mut tx, &sz[1], false, true, 0, c, [0.0; 2], spec.stack, false, bb, bb, 0);
            rivers.push(tx.iter().map(|&c| {
                let (mut rn, mut none) = (vec![], vec![]);
                round(&mut rn, &mut none, &sz[2], true, true, 0, c, [0.0; 2], spec.stack, false, bb, bb, 0);
                rn
            }).collect());
            turns.push(tn);
        }
        let fs = Sorted::subset(&Board::new(&board), keep);
        let mut pos = vec![-1i16; crate::cards::NH];
        for (p, &h) in fs.hidx.iter().enumerate() { pos[h as usize] = p as i16; }
        let used = crate::cards::mask(&board);
        FlopGame { board, rem: (0..52).filter(|c| used >> c & 1 == 0).collect(), nodes, turns, rivers, fs, pos, risk: Risk::default() }
    }
}

#[derive(Clone, Debug)]
pub struct Opts {
    pub strength: usize,  // turn buckets: levels of strength ...
    pub swing: usize,     // ... times levels of swing
    pub turns: usize,     // turn card classes
    pub buckets: usize,   // river buckets
    pub rivers: usize,    // runout classes for the river
    pub runs: usize,      // runouts walked per iteration
    pub every: usize,     // boards solved on: each card on this many of its 48
    pub look: usize,      // boards the turn buckets are made from, likewise
    pub gamma: f32,
    pub still: bool,      // less noise from the runouts: their order keeps every hand's strength near its mean (`evenly`),
                          // values are corrected for what is left of that (`Vary`) and averaged over a hand's own runouts
}
impl Default for Opts {
    fn default() -> Self { Opts { strength: 16, swing: 3, turns: 1, buckets: 32, rivers: 1, runs: 4, every: 12, look: 12, gamma: 4.0, still: true } }
}
impl Opts {
    /// from "s=16,w=3,t=1,b=32,r=1,k=4,e=12,l=12,g=4,c=1" (any of them; the rest as by default)
    pub fn parse(t: &str) -> Opts {
        let mut o = Opts::default();
        for (k, v) in t.split(',').filter_map(|kv| kv.split_once('=')) {
            let n = || v.parse::<usize>().unwrap();
            match k {
                "s" => o.strength = n(), "w" => o.swing = n(), "t" => o.turns = n(), "b" => o.buckets = n(), "r" => o.rivers = n(),
                "k" => o.runs = n(), "e" => o.every = n(), "l" => o.look = n(), "g" => o.gamma = v.parse().unwrap(),
                "c" => o.still = n() > 0,
                _ => panic!("no such option: {k}"),
            }
        }
        o
    }
}

/// flop leaves side by side: their turns, and behind each of the turn's leaves with chips behind their rivers
struct Side { at: Vec<usize>, tree: Vec<usize>, turn: Group, rivers: Vec<(usize, Group)>, reach: [Vec<V>; 2], out: Vec<V>, vary: Vary }

/// What a hand is worth behind a flop leaf depends most of all on how strong the runout makes it. How strong it is on
/// average is known, so what a runout's strength above that average is worth to hands (`b`, by least squares: on the
/// river, its square, on the turn) is taken off its value there: the mean stays, most of the noise goes
struct Vary { face: Vec<V>, b: [[V; 3]; 2], xx: [[V; 6]; 2], xy: [[V; 3]; 2], last: [Vec<V>; 2] }
impl Vary {
    fn new(n: usize) -> Vary { Vary { face: vec![Z; n], b: [[Z; 3]; 2], xx: [[Z; 6]; 2], xy: [[Z; 3]; 2], last: [vec![Z; n], vec![Z; n]] } }

    /// the mass each hand faces, from the other player's reach
    #[inline(always)]
    fn meet(&mut self, reach: &[V], cards: &[(u8, u8)]) {
        let mut sum = Z;
        let mut cs = [Z; 52];
        for (&r, &(a, b)) in reach.iter().zip(cards) { sum += r; cs[a as usize] += r; cs[b as usize] += r; }
        for ((t, &r), &(a, b)) in self.face.iter_mut().zip(reach).zip(cards) { *t = sum - cs[a as usize] - cs[b as usize] + r; }
    }

    /// one runout's values of the updated player's hands: v by place in `own`, z their strengths there less their means
    #[inline(always)]
    fn add<const M: bool>(&mut self, up: usize, own: &[Hand], v: &[V], z: &[[f32; 2]], turn: &[f32], out: &mut [V]) {
        let (b, xx, xy) = (self.b[up], &mut self.xx[up], &mut self.xy[up]);
        for (p, ((&v, h), z)) in v.iter().zip(own).zip(z).enumerate() {
            let i = h.h as usize;
            let t = self.face[i];
            let z = [V::all(z[0]), V::all(z[1]), V::all(turn[i])];
            out[i] += t.nma::<M>(b[0].ma::<M>(z[0], b[1].ma::<M>(z[1], b[2] * z[2])), v);
            // every fourth hand is enough to tell what strength is worth
            if p % 4 == 0 {
                let x = z.map(|z| t * z);
                let mut q = 0;
                for i in 0..3 { xy[i] = x[i].ma::<M>(v, xy[i]); for j in 0..=i { xx[q] = x[i].ma::<M>(x[j], xx[q]); q += 1; } }
            }
        }
    }

    /// `b` for the next iteration, from what has been seen (the older the less of it)
    fn fit(&mut self, up: usize) {
        let (xx, xy) = (&mut self.xx[up], &mut self.xy[up]);
        for l in 0..W {
            let mut a = [[0f32; 4]; 3];
            let mut q = 0;
            for i in 0..3 { for j in 0..=i { a[i][j] = xx[q].0[l]; a[j][i] = xx[q].0[l]; q += 1; } a[i][3] = xy[i].0[l]; }
            // Gauss, without pivots: the matrix is positive (a touch of ridge)
            for i in 0..3 { a[i][i] = a[i][i] * 1.001 + 1e-12; }
            for i in 0..3 { for r in i + 1..3 { let f = a[r][i] / a[i][i]; for c in i..4 { a[r][c] -= f * a[i][c]; } } }
            for i in (0..3).rev() {
                a[i][3] = (a[i][3] - (i + 1..3).map(|c| a[i][c] * a[c][3]).sum::<f32>()) / a[i][i];
                self.b[up][i].0[l] = if a[i][3].is_finite() { a[i][3] } else { 0.0 };
            }
        }
        for x in xx.iter_mut().chain(xy) { *x = *x * V::all(0.9); }
    }

    /// values summed over the runouts walked: for each hand their average over those it can be held on (cnt), times w;
    /// if there were none, as last time
    #[inline(always)]
    fn even(&mut self, up: usize, cnt: &[f32], out: &mut [V], w: f32) {
        for ((v, l), &c) in out.iter_mut().zip(self.last[up].iter_mut()).zip(cnt) { if c > 0.0 { *v = *v * V::all(w / c); *l = *v; } else { *v = *l; } }
    }
}

/// a turn and a river card: the board's hands, the turn card's number, the class the river's strategies go by
#[derive(Clone, Copy)]
struct Run { card: u16, turn: u8, class: u8 }

pub struct Solver {
    pub it: usize,
    pub o: Opts,
    rem: Vec<u8>,                // turn card number -> card
    runs: Vec<Run>,
    order: Vec<usize>,
    cards: Vec<Card>,
    tclass: Vec<u8>,             // turn card -> class
    tbk: Vec<[Vec<u16>; 2]>,     // turn card -> [player][flop position]: turn bucket
    sides: Vec<Side>,
    allin: Vec<(Vec<usize>, [(V, V); 2])>,
    ain: Vec<V>,
    aout: Vec<V>,
    avary: Vec<Vary>,            // of the flop's all ins
    hc: Vec<(u8, u8)>,           // flop position -> cards
    zs: Vec<[Vec<[f32; 2]>; 2]>, // board -> [player][place in its list]: strength and its square, less the hand's means
    zt: [Vec<f32>; 2],           // [player][turn card * n + hand]: strength on the turn, likewise
    cnt: Vec<f32>,               // runouts walked that a hand can be held on
    seen: [Vec<bool>; 2],        // turn and river classes walked this iteration
    visits: [Vec<[u32; 2]>; 2],
    top: Top,
    #[cfg(target_arch = "x86_64")]
    avx2: bool,
    // scratch by hand
    ib: [Vec<u16>; 2],
    r0: Vec<V>,
    m0: Vec<V>,
    rr: Vec<V>,
    rm: Vec<V>,
    rb: Vec<V>,
    x: Vec<V>,
    ro: Vec<V>,
    acc: Vec<V>,
}

/// the other player's hand leaves 45 x 44 of the 47 x 46 runouts that our own does
const OWN: f32 = (47.0 * 46.0) / (45.0 * 44.0);

/// the boards {i, i + d} (of 49 cards in a circle) for the first `every` / 2 distances d: each card on `every` boards
fn boards(cards: usize, every: usize) -> impl Iterator<Item = (usize, usize)> {
    (1..=(every / 2).clamp(1, cards / 2)).flat_map(move |d| (0..cards).map(move |i| (i, (i + d) % cards)))
}

impl Solver {
    pub fn new(g: &FlopGame, ranges: [&[f32]; 2], o: Opts, seed: u64) -> Solver {
        let n = g.fs.n;
        let nc = g.rem.len();
        let nb = o.buckets.clamp(1, 256);
        let rem: Vec<u8> = shuffled(nc, seed.rotate_left(20)).into_iter().map(|i| g.rem[i]).collect();
        let tot = [0, 1].map(|x| ranges[x].iter().sum::<f32>().max(1e-12));
        let mix: Vec<f32> = (0..n).map(|h| ranges[0][h] / tot[0] + ranges[1][h] / tot[1]).collect();
        // every board's hands in order; how strong each hand is on it, summed for both its cards as the turn
        let mut rk = Ranker::default();
        let mut sums = vec![(0f32, 0f32, 0f32); nc * n];
        let mut s = vec![];
        let mut cards = vec![];
        let mut river: Vec<Vec<f32>> = vec![];
        let (solve, look) = (boards(nc, o.every).count(), o.look.max(o.every));
        let mut eq = [vec![], vec![]];
        let mut zs: Vec<[Vec<[f32; 2]>; 2]> = vec![];
        for (k, (i, j)) in boards(nc, look).enumerate() {
            let (order, groups) = rk.rank(&[g.board[0], g.board[1], g.board[2], rem[i], rem[j]], &g.fs.cards);
            beaten(&order, &groups, &mix, &mut s);
            for t in [i, j] {
                let row = &mut sums[t * n..(t + 1) * n];
                for (&h, &v) in order.iter().zip(&s) { let e = &mut row[h as usize]; e.0 += v; e.1 += v * v; e.2 += 1.0; }
            }
            if k < solve {
                for x in 0..2 { beaten(&order, &groups, ranges[1 - x], &mut eq[x]); }
                cards.push(Card::new(&order, &groups, &g.fs.cards, ranges, [&eq[0], &eq[1]], nb));
                let mut f = vec![f32::NAN; n];
                for (&h, &v) in order.iter().zip(&s) { f[h as usize] = v; }
                river.push(f);
                if o.still {
                    zs.push([0, 1].map(|x| order.iter().zip(&eq[x]).filter(|(&h, _)| ranges[x][h as usize] > 0.0).map(|(_, &v)| [v, v * v]).collect()));
                }
            }
        }
        // turn buckets. Swing levels: by how much of both ranges swings less, over all turn cards
        let mut dev = vec![f32::NAN; nc * n];
        let mut hist = [0f32; 256];
        for (d, (q, e)) in dev.iter_mut().zip(sums.iter_mut().enumerate()) {
            if e.2 == 0.0 { continue; }
            e.0 /= e.2;
            *d = (e.1 / e.2 - e.0 * e.0).max(0.0).sqrt();
            hist[((*d * 512.0) as usize).min(255)] += mix[q % n];
        }
        let total: f32 = hist.iter().sum();
        let mut level = [0u16; 256];
        let mut below = 0f32;
        // most hands swing little: the levels split them at equal shares of the upper two thirds
        for (l, &m) in level.iter_mut().zip(&hist) {
            let c = (below + 0.5 * m) / total.max(1e-12);
            below += m;
            *l = if o.swing <= 1 { 0 } else { ((c - 1.0 / 3.0).max(0.0) * 1.5 * o.swing as f32).min(o.swing as f32 - 1.0) as u16 };
        }
        let mut tbk = vec![];
        let mut feat = vec![];
        for t in 0..nc {
            let row = &sums[t * n..(t + 1) * n];
            let at = |v: f32| ((v * 512.0) as usize).min(511);
            let bk = [0, 1].map(|x| {
                let mut cdf = [0f32; 512];
                for (e, &r) in row.iter().zip(ranges[1 - x]) { if e.2 > 0.0 { cdf[at(e.0)] += r; } }
                let tot = cdf.iter().sum::<f32>().max(1e-12);
                let mut below = 0f32;
                for c in cdf.iter_mut() { let m = *c; *c = (below + 0.5 * m) / tot; below += m; }
                (0..n).map(|h| {
                    if row[h].2 == 0.0 { return 0; }
                    let st = ((cdf[at(row[h].0)] * o.strength as f32) as usize).min(o.strength - 1) as u16;
                    st * o.swing as u16 + level[((dev[t * n + h] * 512.0) as usize).min(255)]
                }).collect::<Vec<u16>>()
            });
            tbk.push(bk);
            feat.push(row.iter().map(|e| if e.2 > 0.0 { e.0 } else { f32::NAN }).collect::<Vec<f32>>());
        }
        let tclass = classes(&feat, &mix, o.turns, 192);
        // the river's classes go by both cards: what the turn did to the hands, and the board
        let list: Vec<(usize, usize, usize)> = boards(nc, o.every).enumerate().flat_map(|(k, (i, j))| [(k, i, j), (k, j, i)]).collect();
        let mut top: Vec<usize> = (0..n).collect();
        top.sort_unstable_by(|&a, &b| mix[b].total_cmp(&mix[a]));
        top.truncate(96);
        let two: Vec<Vec<f32>> = list.iter().map(|&(k, t, _)| top.iter().map(|&h| feat[t][h]).chain(top.iter().map(|&h| river[k][h])).collect()).collect();
        let w2: Vec<f32> = top.iter().chain(&top).map(|&h| mix[h]).collect();
        let rclass = classes(&two, &w2, o.rivers, w2.len());
        let runs: Vec<Run> = list.iter().zip(&rclass).map(|(&(k, t, _), &c)| Run { card: k as u16, turn: t as u8, class: c }).collect();
        // strengths less the hand's means over the runs
        let mut zt = [vec![], vec![]];
        if o.still {
            for x in 0..2 {
                let mut m = vec![[0f32; 4]; n];
                for r in &runs {
                    for (h, z) in cards[r.card as usize].hands[x].iter().zip(&zs[r.card as usize][x]) {
                        let e = &mut m[h.h as usize];
                        e[0] += z[0]; e[1] += z[1]; e[2] += feat[r.turn as usize][h.h as usize]; e[3] += 1.0;
                    }
                }
                for (c, z) in cards.iter().zip(zs.iter_mut()) {
                    for (h, z) in c.hands[x].iter().zip(z[x].iter_mut()) { let e = &m[h.h as usize]; z[0] -= e[0] / e[3]; z[1] -= e[1] / e[3]; }
                }
                zt[x] = (0..nc * n).map(|q| { let (v, e) = (feat[q / n][q % n], &m[q % n]); if v.is_nan() || e[3] == 0.0 { 0.0 } else { v - e[2] / e[3] } }).collect();
            }
        }
        let used = |c: &[u8]| c.iter().map(|&x| x as usize + 1).max().unwrap_or(1);
        let (ntc, nrc) = (used(&tclass), used(&rclass));
        let ntb = o.strength * o.swing;
        let mut at = vec![0usize; g.turns.len()];
        for (i, nd) in g.nodes.iter().enumerate() { if let K::Next(j) = nd.kind { at[j] = i; } }
        let sides = side_by_side(g).into_iter().map(|s| {
            let turn = Group::new(&s.iter().map(|&j| Some(&g.turns[j][..])).collect::<Vec<_>>(), &g.risk, ntc, ntb);
            let rivers = behind(g, &s).unwrap().into_iter().map(|(m, trees)| (m, Group::new(&trees, &g.risk, nrc, nb))).collect();
            Side { at: s.iter().map(|&j| at[j]).collect(), tree: s, turn, rivers, reach: [vec![Z; n], vec![Z; n]], out: vec![Z; n], vary: Vary::new(n) }
        }).collect();
        let allin = all_ins_of(&g.nodes, &g.risk);
        let order = if o.still { evenly(&two, &w2, seed) } else { shuffled(runs.len(), seed) };
        Solver {
            it: 0, rem, order, runs, cards, tclass, tbk, sides, avary: allin.iter().map(|_| Vary::new(n)).collect(), allin,
            hc: g.fs.cards.clone(), zs, zt, cnt: vec![0.0; n],
            ain: vec![Z; n], aout: vec![Z; n],
            seen: [vec![false; ntc], vec![false; nrc]], visits: [vec![[0; 2]; ntc], vec![[0; 2]; nrc]],
            top: Top::new(&g.nodes, n),
            #[cfg(target_arch = "x86_64")]
            avx2: std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("fma"),
            ib: [vec![0; n], vec![0; n]],
            r0: vec![Z; n], m0: vec![Z; n], rr: vec![Z; n], rm: vec![Z; n], rb: vec![Z; 2 * (n + 1)], x: vec![Z; 2 * n], ro: vec![Z; n], acc: vec![Z; n],
            o: Opts { buckets: nb, ..o },
        }
    }

    /// hold a player to a model
    pub fn hold(&mut self, g: &FlopGame, player: usize, m: &crate::style::Mix) {
        use crate::style::{hands, shares, Strength};
        let n = g.fs.n;
        let st = Strength::new(&g.board);
        self.top.hold(Held::new(&g.nodes, n, 1, player, m, &|nd, h, out| {
            let num = g.fs.hidx[h] as usize;
            m.node(1, nd, st.now[num], st.later[num], out)
        }));
        // strengths by class and bucket: the turn's (now, over the river cards solved on) and the river's
        let (ntb, nb) = (self.o.strength * self.o.swing, self.o.buckets);
        let (ntc, nrc) = (self.seen[0].len(), self.seen[1].len());
        let (all, num) = hands(&g.board);
        let at: Vec<i16> = num.iter().map(|&h| g.pos[h as usize]).collect();
        let mut rk = Ranker::default();
        let mut s = vec![0f32; all.len()];
        let mut later = vec![(0f32, 0f32); self.rem.len() * n];
        let mut river = vec![(0f32, 0f32); nrc * nb];
        let mut by_pos = vec![f32::NAN; n];
        let mut last = usize::MAX;
        for (i, r) in self.runs.iter().enumerate() {
            // the runs come in pairs: the same board, either card first
            if r.card as usize != last {
                last = r.card as usize;
                let (a, b) = (self.rem[r.turn as usize], self.rem[self.runs[i + 1].turn as usize]);
                shares(&mut rk, &[g.board[0], g.board[1], g.board[2], a, b], &all, &mut s);
                for (&p, &x) in at.iter().zip(&s) { if p >= 0 { by_pos[p as usize] = x; } }
            }
            let row = &mut later[r.turn as usize * n..(r.turn as usize + 1) * n];
            for (e, &x) in row.iter_mut().zip(&by_pos) { if !x.is_nan() { e.0 += x; e.1 += 1.0; } }
            for h in &self.cards[r.card as usize].hands[player] {
                let x = by_pos[h.h as usize];
                if !x.is_nan() { let e = &mut river[r.class as usize * nb + h.bk as usize]; e.0 += x; e.1 += 1.0; }
            }
        }
        let (mut tn, mut tl) = (vec![(0f32, 0f32); ntc * ntb], vec![(0f32, 0f32); ntc * ntb]);
        for (t, &card) in self.rem.iter().enumerate() {
            let b = Board::new(&[g.board[0], g.board[1], g.board[2], card]);
            let c = self.tclass[t] as usize;
            for (&h, x) in b.hidx.iter().zip(b.strength_nums()) {
                let p = g.pos[h as usize];
                if p < 0 { continue; }
                let e = later[t * n + p as usize];
                let q = c * ntb + self.tbk[t][player][p as usize] as usize;
                tn[q].0 += x as f32 / (2.0 * 990.0);
                tn[q].1 += 1.0;
                if e.1 > 0.0 { tl[q].0 += e.0 / e.1; tl[q].1 += 1.0; }
            }
        }
        let fill = crate::vturn::fill_means;
        let (tn, tl, rv) = (fill(&tn, ntb), fill(&tl, ntb), fill(&river, nb));
        for s in self.sides.iter_mut() {
            let t: Vec<Option<&[N]>> = s.tree.iter().map(|&j| Some(&g.turns[j][..])).collect();
            s.turn.hold(&t, 2, player, ntc, ntb, m, &|c, b| (tn[c * ntb + b], tl[c * ntb + b]));
            for ((_, trees), (_, r)) in behind(g, &s.tree).unwrap().iter().zip(s.rivers.iter_mut()) {
                r.hold(trees, 3, player, nrc, nb, m, &|c, b| (rv[c * nb + b], rv[c * nb + b]));
            }
        }
    }

    /// one iteration: `runs` runouts walked, one player's regrets and strategies updated (1 first, then 0, ...)
    pub fn iterate(&mut self, g: &FlopGame, ranges: [&[f32]; 2]) {
        self.it += 1;
        let up = self.it % 2;
        let k = self.o.runs.clamp(1, self.runs.len());
        let from = (self.it - 1) / 2 * k;
        let pick: Vec<Run> = (0..k).map(|q| self.runs[self.order[(from + q) % self.runs.len()]]).collect();
        // two hands leave 45 x 44 of the 49 x 48 runouts
        let w = (49.0 * 48.0) / (45.0 * 44.0) / k as f32;
        #[cfg(target_arch = "x86_64")]
        if self.avx2 {
            // SAFETY: the machine has the features these are compiled for
            unsafe {
                wide::down(self, g, ranges, &pick);
                wide::walk(self, up, &pick);
                wide::learn(self, up, w);
                wide::all_ins(self, up, w, &pick);
                wide::up(self, g, up);
            }
            return;
        }
        self.down(g, ranges, &pick);
        self.walk::<false>(up, &pick);
        self.learn(up, w);
        self.all_ins::<false>(up, w, &pick);
        self.up(g, up);
    }

    #[inline(always)]
    fn down(&mut self, g: &FlopGame, ranges: [&[f32]; 2], pick: &[Run]) {
        self.top.down(&g.nodes, ranges);
        for s in self.sides.iter_mut() {
            for x in 0..2 { self.top.lanes(&s.at, x, &mut s.reach[x]); }
            s.out.fill(Z);
        }
        for s in self.seen.iter_mut() { s.fill(false); }
        for r in pick { self.seen[0][self.tclass[r.turn as usize] as usize] = true; self.seen[1][r.class as usize] = true; }
        for s in self.sides.iter_mut() {
            for (c, &y) in self.seen[0].iter().enumerate() { if y { s.turn.begin(c, self.o.strength * self.o.swing); } }
            for (c, &y) in self.seen[1].iter().enumerate() { if y { for (_, r) in s.rivers.iter_mut() { r.begin(c, self.o.buckets); } } }
        }
    }

    #[inline(always)]
    fn walk<const M: bool>(&mut self, up: usize, pick: &[Run]) {
        let nt = self.o.strength * self.o.swing;
        let (still, n) = (self.o.still, self.hc.len());
        if still { for s in self.sides.iter_mut() { s.vary.meet(&s.reach[1 - up], &self.hc); } }
        self.cnt.fill(0.0);
        for run in pick {
            let card = &self.cards[run.card as usize];
            let (own, opp) = (&card.hands[up][..], &card.hands[1 - up][..]);
            let (no, np) = (own.len(), opp.len());
            let tb = &self.tbk[run.turn as usize];
            let [iu, io] = &mut self.ib;
            let (iu, io) = (&mut iu[..no], &mut io[..np]);
            for (d, h) in iu.iter_mut().zip(own) { *d = tb[up][h.h as usize]; }
            for (d, h) in io.iter_mut().zip(opp) { *d = tb[1 - up][h.h as usize]; }
            let c = self.tclass[run.turn as usize] as usize;
            for s in self.sides.iter_mut() {
                for (d, h) in self.r0.iter_mut().zip(opp) { *d = s.reach[1 - up][h.h as usize]; }
                for (d, h) in self.m0.iter_mut().zip(own) { *d = s.reach[up][h.h as usize]; }
                let t = &mut s.turn;
                let (ne, nn) = (t.ne, t.nodes.len());
                let mass = &mut t.mass[c * nt..(c + 1) * nt];
                for (&i, &m) in iu.iter().zip(&self.m0) { mass[i as usize] += m; }
                let path = &t.path[c * (ne + 1) * nt..(c + 1) * (ne + 1) * nt];
                let val = &mut t.val[c * nn * nt..(c + 1) * nn * nt];
                self.acc[..no].fill(Z);
                // the rivers behind the turn's leaves
                for (m, r) in s.rivers.iter_mut() {
                    let [eu, eo] = [up, 1 - up].map(|x| &path[t.prev[*m][x] * nt..(t.prev[*m][x] + 1) * nt]);
                    for ((d, &v), &i) in self.rr[..np].iter_mut().zip(&self.r0).zip(io.iter()) { *d = v * eo[i as usize]; }
                    for ((d, &v), &i) in self.rm[..no].iter_mut().zip(&self.m0).zip(iu.iter()) { *d = v * eu[i as usize]; }
                    r.walk::<M>(run.class as usize, self.o.buckets, up, card, &self.rr, &self.rm, &mut self.rb, &mut self.x, &mut self.ro);
                    let here = &mut val[*m * nt..(*m + 1) * nt];
                    for ((a, &v), &i) in self.acc[..no].iter_mut().zip(&self.ro).zip(iu.iter()) {
                        here[i as usize] += v;
                        *a = eu[i as usize].ma::<M>(v, *a);
                    }
                }
                // its folds and all ins
                let ps = &t.passes[up];
                let kind = |p: &Pass| (p.show.is_some(), p.fold.is_some());
                let mut i = 0;
                while i < ps.len() {
                    let two = i + 1 < ps.len() && kind(&ps[i]) == kind(&ps[i + 1]);
                    macro_rules! run { ($s:literal, $f:literal) => {
                        if two { pass_by::<2, $s, $f, M>([&ps[i], &ps[i + 1]], nt, up, card, iu, io, path, val, &self.r0, &mut self.rb, &mut self.x, &mut self.acc) }
                        else { pass_by::<1, $s, $f, M>([&ps[i]], nt, up, card, iu, io, path, val, &self.r0, &mut self.rb, &mut self.x, &mut self.acc) }
                    } }
                    match kind(&ps[i]) { (true, true) => run!(true, true), (true, false) => run!(true, false), _ => run!(false, true) }
                    i += 1 + two as usize;
                }
                if still {
                    let t = run.turn as usize * n;
                    s.vary.add::<M>(up, own, &self.acc[..no], &self.zs[run.card as usize][up], &self.zt[up][t..t + n], &mut s.out);
                } else { for (&v, h) in self.acc.iter().zip(own) { s.out[h.h as usize] += v; } }
            }
            for h in own { self.cnt[h.h as usize] += 1.0; }
        }
        if still { for s in self.sides.iter_mut() { s.vary.fit(up); } }
    }

    #[inline(always)]
    fn learn(&mut self, up: usize, w: f32) {
        for (level, nb) in [self.o.strength * self.o.swing, self.o.buckets].into_iter().enumerate() {
            for c in 0..self.seen[level].len() {
                if !self.seen[level][c] { continue; }
                self.visits[level][c][up] += 1;
                let t = self.visits[level][c][up] as f32;
                for s in self.sides.iter_mut() {
                    if level == 0 { s.turn.update(c, nb, up, t, self.o.gamma); }
                    else { for (_, r) in s.rivers.iter_mut() { r.update(c, nb, up, t, self.o.gamma); } }
                }
            }
        }
        for s in self.sides.iter_mut() {
            if self.o.still { s.vary.even(up, &self.cnt, &mut s.out, OWN); self.top.take(&s.at, &s.out, 1.0); } else { self.top.take(&s.at, &s.out, w); }
        }
    }

    /// all ins on the flop: showdowns on the same runouts
    #[inline(always)]
    fn all_ins<const M: bool>(&mut self, up: usize, w: f32, pick: &[Run]) {
        let n = self.hc.len();
        for ((nodes, pay), vary) in self.allin.iter().zip(self.avary.iter_mut()) {
            self.top.lanes(nodes, 1 - up, &mut self.ain);
            self.aout.fill(Z);
            if !self.o.still {
                for r in pick { all_in_card::<M>(&self.cards[r.card as usize], up, pay[up], &self.ain, &mut self.aout, &mut self.rb, &mut self.x); }
                self.top.take(nodes, &self.aout, w);
                continue;
            }
            vary.meet(&self.ain, &self.hc);
            for r in pick {
                let card = &self.cards[r.card as usize];
                let own = &card.hands[up][..];
                self.r0.fill(Z);
                all_in_card::<M>(card, up, pay[up], &self.ain, &mut self.r0, &mut self.rb, &mut self.x);
                for (d, h) in self.acc.iter_mut().zip(own) { *d = self.r0[h.h as usize]; }
                let t = r.turn as usize * n;
                vary.add::<M>(up, own, &self.acc[..own.len()], &self.zs[r.card as usize][up], &self.zt[up][t..t + n], &mut self.aout);
            }
            vary.fit(up);
            vary.even(up, &self.cnt, &mut self.aout, OWN);
            self.top.take(nodes, &self.aout, 1.0);
        }
    }

    #[inline(always)]
    fn up(&mut self, g: &FlopGame, up: usize) { self.top.up(&g.nodes, &g.fs, &g.risk, up, self.it.div_ceil(2) as f32, self.o.gamma); }

    /// the flop root's average strategy, [flop position][action]
    pub fn root(&self, g: &FlopGame) -> Vec<Vec<f32>> { self.top.root(&g.nodes) }

    pub fn shape(&self) -> String {
        format!("{} hands, {} boards, {} turn and {} river classes, sides {:?}", self.top.n, self.cards.len(), self.seen[0].len(), self.seen[1].len(),
                self.sides.iter().map(|s| (s.at.len(), s.turn.nodes.len(), s.rivers.iter().map(|r| r.1.nodes.len()).collect::<Vec<_>>())).collect::<Vec<_>>())
    }
}

/// an order of the runouts (f: [runout][hand's strength], NaN where it cannot be held; w: the hands' weights) that keeps
/// the strengths seen so far near their means over all of them: each time the one that brings their sums closest to it
fn evenly(f: &[Vec<f32>], w: &[f32], seed: u64) -> Vec<usize> {
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("fma") {
        // SAFETY: the machine has the features it is compiled for
        return unsafe { wide::evenly(f, w, seed) };
    }
    evenly_by(f, w, seed)
}

#[inline(always)]
fn evenly_by(f: &[Vec<f32>], w: &[f32], seed: u64) -> Vec<usize> {
    let (d, full) = (w.len(), w.len().next_multiple_of(8));
    let (mut mean, mut seen) = (vec![0f32; full], vec![0f32; full]);
    for x in f { for ((m, s), &v) in mean.iter_mut().zip(seen.iter_mut()).zip(x) { if !v.is_nan() { *m += v; *s += 1.0; } } }
    for (m, s) in mean.iter_mut().zip(&seen) { *m /= s.max(1.0); }
    // [runout][hand]: strength less the mean, by the root of the hand's weight
    let mut rows = vec![0f32; f.len() * full];
    for (r, x) in rows.chunks_exact_mut(full).zip(f) {
        for h in 0..d { if !x[h].is_nan() { r[h] = (x[h] - mean[h]) * w[h].sqrt(); } }
    }
    let row = |i: usize| &rows[i * full..(i + 1) * full];
    let mut own = vec![0f32; f.len()];
    for (i, o) in own.iter_mut().enumerate() { *o = dot(row(i), row(i)); }
    let mut left = shuffled(f.len(), seed);
    let mut sum = vec![0f32; full];
    let mut out = Vec::with_capacity(f.len());
    while !left.is_empty() {
        let mut best = (f32::MAX, 0);
        for (q, &i) in left.iter().enumerate() {
            let v = 2.0 * dot(&sum, row(i)) + own[i];
            if v < best.0 { best = (v, q); }
        }
        let c = left.swap_remove(best.1);
        for (s, x) in sum.iter_mut().zip(row(c)) { *s += x; }
        out.push(c);
    }
    out
}

/// of rows as long as a multiple of eight
#[inline(always)]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut s = [0f32; 8];
    for (x, y) in a.chunks_exact(8).zip(b.chunks_exact(8)) { for l in 0..8 { s[l] += x[l] * y[l]; } }
    s.iter().sum()
}

/// flop leaves in sets of at most W whose turns and rivers all fit into the largest's, largest first
fn side_by_side(g: &FlopGame) -> Vec<Vec<usize>> {
    let mut by: Vec<usize> = (0..g.turns.len()).collect();
    by.sort_by_key(|&j| std::cmp::Reverse(g.turns[j].len() * 1000 + g.rivers[j].iter().map(|r| r.len()).sum::<usize>()));
    let mut sets: Vec<Vec<usize>> = vec![];
    for j in by {
        // two that both fit into a third need not fit one another where the third has no such river
        match sets.iter_mut().find(|s| s.len() < W && behind(g, &[&s[..], &[j]].concat()).is_some()) { Some(s) => s.push(j), None => sets.push(vec![j]) }
    }
    sets
}

/// for flop leaves side by side: every turn leaf with chips behind in the largest turn tree, with each lane's river
/// tree there (None: that lane has no such leaf); None if the trees do not fit into one shape
#[allow(clippy::type_complexity)]
fn behind<'a>(g: &'a FlopGame, set: &[usize]) -> Option<Vec<(usize, Vec<Option<&'a [N]>>)>> {
    let shape = &g.turns[*set.iter().max_by_key(|&&j| g.turns[j].len())?];
    let fits: Vec<Fit> = set.iter().map(|&j| fit(&g.turns[j], shape)).collect::<Option<_>>()?;
    let mut out = vec![];
    for (m, nd) in shape.iter().enumerate() {
        if !matches!(nd.kind, K::Next(_)) { continue; }
        let trees: Vec<Option<&[N]>> = set.iter().zip(&fits).map(|(&j, f)| {
            let i = f.node.iter().position(|&x| x == m)?;
            match g.turns[j][i].kind { K::Next(q) => Some(&g.rivers[j][q][..]), _ => None }
        }).collect();
        let large = trees.iter().flatten().max_by_key(|t| t.len())?;
        if !trees.iter().flatten().all(|t| fit(t, large).is_some()) { return None; }
        out.push((m, trees));
    }
    Some(out)
}

/// `lanes`' pass for leaves of the turn: the buckets are the turn's, given for every hand (own: iu, the other's: io)
#[allow(clippy::too_many_arguments)]
#[inline(always)]
fn pass_by<const E: usize, const S: bool, const F: bool, const M: bool>(ps: [&Pass; E], nb: usize, up: usize, card: &Card, iu: &[u16], io: &[u16], path: &[V], val: &mut [V],
                                                                        rr: &[V], rb: &mut [V], x: &mut [V], ro: &mut [V]) {
    let (own, opp) = (&card.hands[up][..], &card.hands[1 - up][..]);
    let (no, nr) = (own.len(), opp.len() + 1);
    for (k, p) in ps.iter().enumerate() {
        let f = &path[p.opp * nb..(p.opp + 1) * nb];
        let out = &mut rb[k * nr..(k + 1) * nr];
        for ((d, &r), &i) in out.iter_mut().zip(rr).zip(io) { *d = r * f[i as usize]; }
        out[nr - 1] = Z;
    }
    let none = Leaf { node: 0, own: 0, win: Z, lose: Z };
    let show: [&Leaf; E] = std::array::from_fn(|k| ps[k].show.as_ref().unwrap_or(&none));
    let fold: [&Leaf; E] = std::array::from_fn(|k| ps[k].fold.as_ref().unwrap_or(&none));
    let (win, lose, gain): ([V; E], [V; E], [V; E]) = (std::array::from_fn(|k| show[k].win), std::array::from_fn(|k| show[k].lose), std::array::from_fn(|k| fold[k].win));
    let (sum, cs) = if S { showdown::<E, M>(up, &card.ends, own, opp, rb, win, lose, x) } else { masses::<E>(opp, rb) };
    assert!(ro.len() >= no && iu.len() == no && x.len() >= E * no && rb.len() >= E * nr);
    for (p, (h, &i)) in own.iter().zip(iu).enumerate() {
        let i = i as usize;
        let mut v = ro[p];
        for k in 0..E {
            // SAFETY: offsets are cards' (below 52) times a vector's 32 bytes
            let t = unsafe { sum[k] - *off(cs[k].as_ptr(), h.a) - *off(cs[k].as_ptr(), h.b) };
            if S {
                let y = lose[k].nma::<M>(t, x[k * no + p]);
                val[show[k].node * nb + i] += y;
                v = path[show[k].own * nb + i].ma::<M>(y, v);
            }
            if F {
                let y = gain[k] * (t + rb[k * nr + h.same as usize]);
                val[fold[k].node * nb + i] += y;
                v = path[fold[k].own * nb + i].ma::<M>(y, v);
            }
        }
        ro[p] = v;
    }
}

#[cfg(target_arch = "x86_64")]
mod wide {
    use super::{FlopGame, Run, Solver};
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn down(s: &mut Solver, g: &FlopGame, ranges: [&[f32]; 2], pick: &[Run]) { s.down(g, ranges, pick) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn walk(s: &mut Solver, up: usize, pick: &[Run]) { s.walk::<true>(up, pick) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn learn(s: &mut Solver, up: usize, w: f32) { s.learn(up, w) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn all_ins(s: &mut Solver, up: usize, w: f32, pick: &[Run]) { s.all_ins::<true>(up, w, pick) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn up(s: &mut Solver, g: &FlopGame, up: usize) { s.up(g, up) }
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn evenly(f: &[Vec<f32>], w: &[f32], seed: u64) -> Vec<usize> { super::evenly_by(f, w, seed) }
}

/// solve within the budget (as `vturn::solve_run`)
pub fn solve_run(g: &FlopGame, ranges: [&[f32]; 2], o: Opts, min_iters: usize, max_iters: usize, budget: Duration, seed: u64) -> Solver {
    let start = Instant::now();
    let mut s = Solver::new(g, ranges, o, seed);
    while s.it < max_iters {
        let e = start.elapsed();
        if e >= budget && (s.it >= min_iters || e >= budget * 3 / 2) { break; }
        s.iterate(g, ranges);
    }
    s
}

/// what each player gains by best-responding, hand by hand on every turn and river, to the solver's average
/// strategies (which must cover all runouts: `every` = 48), in chips per unit of joint range; and for the player to act
/// at the root the value of each action for every hand (chips times the other's reach) when it plays its best after it.
/// `own`: on the turn and river the player follows its own average strategies instead: the values inside the solve's
/// game, where a strategy that is the same for a whole bucket meets one that is too
pub fn best_values(g: &FlopGame, ranges: [&[f32]; 2], s: &Solver, own: bool) -> ([f64; 2], Vec<Vec<f32>>) {
    let n = g.fs.n;
    let nc = s.tclass.len();
    assert_eq!(s.runs.len(), nc * (nc - 1), "the solver must have every runout");
    // the hands on each board, by the solver's lists: every own or opponent hand, in value order
    struct B { sorted: Sorted, at: Vec<u16> }
    let boards: Vec<B> = s.cards.iter().map(|c| {
        let (mut at, mut groups) = (vec![], vec![0u16]);
        let mut from = [0usize; 2];
        for e in &c.ends {
            for x in 0..2 {
                for h in &c.hands[x][from[x]..e[x] as usize] { if x == 0 || h.same as usize >= c.hands[0].len() { at.push(h.h); } }
                from[x] = e[x] as usize;
            }
            groups.push(at.len() as u16);
        }
        let cards: Vec<(u8, u8)> = at.iter().map(|&h| g.fs.cards[h as usize]).collect();
        B { sorted: Sorted { n: at.len(), hidx: at.iter().map(|&h| g.fs.hidx[h as usize]).collect(), vh: vec![], cards, groups }, at }
    }).collect();
    let runs_of: Vec<Vec<&Run>> = (0..nc).map(|t| s.runs.iter().filter(|r| r.turn as usize == t).collect()).collect();
    let w = 1.0 / (45.0 * 44.0) as f32;
    let mut out = [0f64; 2];
    let mut q = vec![];
    let nt = s.o.strength * s.o.swing;
    for x in 0..2 {
        let o = 1 - x;
        let mut row = [0f32; 16];
        let mut ro = vec![vec![0f32; n]; g.nodes.len()];
        ro[0].copy_from_slice(&ranges[o][..n]);
        for (i, nd) in g.nodes.iter().enumerate() {
            let k = nd.kids.len();
            if k == 0 { continue; }
            for h in 0..n {
                if nd.player == o { s.top.avg(i, h, &mut row[..k]); } else { row[..k].fill(1.0); }
                for (a, &kid) in nd.kids.iter().enumerate() { ro[kid][h] = ro[i][h] * row[a]; }
            }
        }
        let mut v = vec![vec![0f32; n]; g.nodes.len()];
        let mut sd = vec![0f32; n];
        for i in (0..g.nodes.len()).rev() {
            let nd = &g.nodes[i];
            match nd.kind {
                K::Fold(f) => { let l = nd.c[f] as f32; g.fs.fold(&ro[i], if x == f { -l } else { l }, &mut v[i]); }
                K::AllIn => {
                    let c = nd.c[0].min(nd.c[1]) as f32 * w * 2.0;     // each board twice: either card first
                    for b in &boards {
                        let r: Vec<f32> = b.at.iter().map(|&h| ro[i][h as usize]).collect();
                        b.sorted.showdown(&r, c, &mut sd);
                        for (&y, &h) in sd.iter().zip(&b.at) { v[i][h as usize] += y; }
                    }
                }
                K::Next(j) => {
                    let (side, l) = s.sides.iter().find_map(|d| d.tree.iter().position(|&t| t == j).map(|l| (d, l))).unwrap();
                    let tf = side.turn.fit[l].as_ref().unwrap();
                    let tree = &g.turns[j];
                    for (t, runs) in runs_of.iter().enumerate() {
                        let c = s.tclass[t] as usize;
                        let mut rt = vec![vec![0f32; n]; tree.len()];
                        rt[0].copy_from_slice(&ro[i]);
                        // with `own`: node -> [hand * actions], x's strategy
                        let mix = |c: usize, sg: &Group, nb: usize, f: &Fit, tree: &[N], bk: &dyn Fn(usize) -> usize, n: usize| -> Vec<Vec<f32>> {
                            if !own { return vec![vec![]; tree.len()]; }
                            tree.iter().enumerate().map(|(m, nd)| {
                                if nd.kind != K::Act || nd.player != x { return vec![]; }
                                let k = nd.kids.len();
                                let mut v = vec![0f32; n * k];
                                for h in 0..n { sg.avg(c, nb, f.node[m], &f.act[m], l, bk(h), &mut v[h * k..h * k + k]); }
                                v
                            }).collect()
                        };
                        let xt = mix(c, &side.turn, nt, tf, tree, &|h| s.tbk[t][x][h] as usize, n);
                        for (m, nd) in tree.iter().enumerate() {
                            let k = nd.kids.len();
                            if k == 0 { continue; }
                            for h in 0..n {
                                if nd.player == o { side.turn.avg(c, nt, tf.node[m], &tf.act[m], l, s.tbk[t][o][h] as usize, &mut row[..k]); } else { row[..k].fill(1.0); }
                                for (a, &kid) in nd.kids.iter().enumerate() { rt[kid][h] = rt[m][h] * row[a]; }
                            }
                        }
                        let mut vt = vec![vec![0f32; n]; tree.len()];
                        for run in runs {
                            let (b, card) = (&boards[run.card as usize], &s.cards[run.card as usize]);
                            let nb = b.at.len();
                            // the river bucket of the other player's hands, by place on the board
                            let mut bk = vec![0u16; n];
                            for h in &card.hands[o] { bk[h.h as usize] = h.bk; }
                            let mut xb = vec![0u16; n];
                            for h in &card.hands[x] { xb[h.h as usize] = h.bk; }
                            for (m, nd) in tree.iter().enumerate() {
                                match nd.kind {
                                    K::Fold(_) | K::AllIn => {
                                        let r: Vec<f32> = b.at.iter().map(|&h| rt[m][h as usize]).collect();
                                        if let K::Fold(f) = nd.kind { let l = nd.c[f] as f32; b.sorted.fold(&r, if x == f { -l } else { l }, &mut sd); }
                                        else { b.sorted.showdown(&r, nd.c[0].min(nd.c[1]) as f32, &mut sd); }
                                        for (&y, &h) in sd.iter().zip(&b.at) { vt[m][h as usize] += y; }
                                    }
                                    K::Next(q) => {
                                        let river = &g.rivers[j][q];
                                        let rg = &side.rivers.iter().find(|r| r.0 == tf.node[m]).unwrap().1;
                                        let rf = rg.fit[l].as_ref().unwrap();
                                        let mut rr = vec![vec![0f32; nb]; river.len()];
                                        for (d, &h) in rr[0].iter_mut().zip(&b.at) { *d = rt[m][h as usize]; }
                                        for (z, nd) in river.iter().enumerate() {
                                            let k = nd.kids.len();
                                            if k == 0 { continue; }
                                            for (p, &h) in b.at.iter().enumerate() {
                                                if nd.player == o { rg.avg(run.class as usize, s.o.buckets, rf.node[z], &rf.act[z], l, bk[h as usize] as usize, &mut row[..k]); } else { row[..k].fill(1.0); }
                                                for (a, &kid) in nd.kids.iter().enumerate() { rr[kid][p] = rr[z][p] * row[a]; }
                                            }
                                        }
                                        let xr = mix(run.class as usize, rg, s.o.buckets, rf, river, &|p| xb[b.at[p] as usize] as usize, nb);
                                        let mut vr = vec![vec![0f32; nb]; river.len()];
                                        for z in (0..river.len()).rev() {
                                            let nd = &river[z];
                                            match nd.kind {
                                                K::Fold(f) => { let l = nd.c[f] as f32; b.sorted.fold(&rr[z], if x == f { -l } else { l }, &mut vr[z]); }
                                                K::Show => b.sorted.showdown(&rr[z], nd.c[0].min(nd.c[1]) as f32, &mut vr[z]),
                                                _ if xr[z].is_empty() => crate::vturn::best(&nd.kids, nd.player == x, z, &mut vr),
                                                _ => follow(&nd.kids, &xr[z], z, &mut vr),
                                            }
                                        }
                                        for (&y, &h) in vr[0].iter().zip(&b.at) { vt[m][h as usize] += y; }
                                    }
                                    _ => {}
                                }
                            }
                        }
                        for m in (0..tree.len()).rev() {
                            if tree[m].kind != K::Act { continue; }
                            if xt[m].is_empty() { crate::vturn::best(&tree[m].kids, tree[m].player == x, m, &mut vt); } else { follow(&tree[m].kids, &xt[m], m, &mut vt); }
                        }
                        for (d, &y) in v[i].iter_mut().zip(&vt[0]) { *d += w * y; }
                    }
                }
                K::Act => crate::vturn::best(&nd.kids, nd.player == x, i, &mut v),
                K::Show => unreachable!(),
            }
        }
        if x == g.nodes[0].player { q = g.nodes[0].kids.iter().map(|&k| v[k].clone()).collect(); }
        let mut t = vec![0f32; n];
        g.fs.fold(ranges[o], 1.0, &mut t);
        let joint: f64 = (0..n).map(|h| ranges[x][h] as f64 * t[h] as f64).sum();
        out[x] = (0..n).map(|h| ranges[x][h] as f64 * v[0][h] as f64).sum::<f64>() / joint.max(1e-12);
    }
    (out, q)
}

/// a node's values when its player follows `s` ([hand * actions])
fn follow(kids: &[usize], s: &[f32], i: usize, v: &mut [Vec<f32>]) {
    let k = kids.len();
    let out: Vec<f32> = (0..v[i].len()).map(|h| kids.iter().enumerate().map(|(a, &c)| s[h * k + a] * v[c][h]).sum()).collect();
    v[i] = out;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::{Mix, Strength, Style};

    fn game() -> (FlopGame, [Vec<f32>; 2]) {
        let spec = Spec { to_act: 0, c: [30.0, 30.0], bets: [0.0, 0.0], stack: [300.0, 300.0], opp_acted: false, min_raise: 10.0, last_inc: 10.0, raises: 0 };
        let sz = ["0.5/0.75/0.8/2", "0.75/0.75/-/2", "0.75/0.75/-/1"].map(|x| Sizes::parse(x).unwrap());
        // every third hand, to be quick
        let g = FlopGame::build(&[0, 14, 28], &spec, 10.0, &sz, &|h| h % 3 == 0);
        let n = g.fs.n;
        (g, [vec![1f32; n], vec![1f32; n]])
    }

    /// how far from balanced (% of the pot, later streets by the solve's own play) after 40, 200 and 1000 iterations
    fn gaps(o: &str) -> [f64; 3] {
        let (g, r) = game();
        let r = [&r[0][..], &r[1][..]];
        let mut s = Solver::new(&g, r, Opts::parse(o), 5);
        let e = [40, 200, 1000].map(|to| {
            while s.it < to { s.iterate(&g, r); }
            let (e, _) = best_values(&g, r, &s, true);
            100.0 * (e[0] + e[1]) / 60.0
        });
        eprintln!("{o}: exploitable by {:.2}%, {:.2}%, {:.2}% of the pot after 40, 200 and 1000 iterations", e[0], e[1], e[2]);
        e
    }

    #[test]
    fn converges_in_its_own_game() {
        let e = gaps("s=12,w=2,t=8,b=16,r=12,e=48,l=48,k=8,c=0");
        assert!(e[1] < e[0] && e[2] < e[1] && e[2] < 3.0);
    }

    /// with a few runouts an iteration the corrections for their luck leave the answer the same and bring it nearer sooner
    #[test]
    fn corrections_only_quiet_the_noise() {
        let [a, b] = [0, 1].map(|c| gaps(&format!("s=12,w=2,t=1,b=16,r=1,e=48,l=48,k=4,c={c}")));
        assert!(b[1] < a[1] && b[2] < a[2] && b[2] < 3.0);
    }

    /// trees without huge all ins have more shapes than others: whatever the stacks and bets, those side by side all fit
    /// into one
    #[test]
    fn trees_side_by_side_fit_into_one() {
        let mut x = 7u64;
        let mut u = || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x >> 11) as f64 / (1u64 << 53) as f64 };
        let mut bad = vec![];
        for i in 0..12000 {
            let of = |s: &str| Sizes::parse(&format!("{s}/{}", [2.0, f64::INFINITY][i % 2])).unwrap();
            let their = Some(((u() * 2.0) as usize, 0.2 * 10f64.powf(u()), 0.2 * 10f64.powf(u())));
            let sz = [of(["0.33,0.75,1.5/0.75/0.8/3", "0.33,0.75,1.5,3/0.75/0.8/3"][i / 2 % 2]), of("0.75/0.75/0.8/2"), of("0.75/0.75/-/2")].map(|s| Sizes { their, ..s });
            // the pot, the stacks behind and a bet to answer (or none)
            let (paid, bet) = (10.0 + (u() * 200.0).round(), if u() < 0.5 { 0.0 } else { 1.0 });
            let stack = [0; 2].map(|_| paid + (2.0 * paid * 0.2 * 200f64.powf(u())).round());
            let bet = (bet * 2.0 * paid * (0.3 + u())).round().clamp(0.0, stack[0].min(stack[1]) - paid - 1.0);
            let spec = Spec { to_act: 1, c: [paid + bet, paid], bets: [bet, 0.0], stack, opp_acted: u() < 0.5 || bet > 0.0, min_raise: 2.0 * bet.max(10.0), last_inc: bet.max(10.0), raises: (bet > 0.0) as u32 };
            let g = FlopGame::build(&[0, 14, 28], &spec, 10.0, &sz, &|h| h == 1000);
            let sets = side_by_side(&g);
            assert_eq!(sets.iter().map(|s| s.len()).sum::<usize>(), g.turns.len());
            // the turn's solver does the same with the rivers after a turn
            for rivers in &g.rivers {
                let trees: Vec<&[N]> = rivers.iter().map(|r| &r[..]).collect();
                for s in crate::vturn::side_by_side(&trees) {
                    let large = s.iter().map(|&j| trees[j]).max_by_key(|t| t.len()).unwrap();
                    assert!(s.iter().all(|&j| fit(trees[j], large).is_some()));
                }
            }
            if !sets.iter().all(|s| behind(&g, s).is_some()) { bad.push((i % 2, stack.map(|s| s / paid / 2.0), bet / paid / 2.0)); }
        }
        assert!(bad.is_empty(), "{} of 12000, as in (0: with a limit on all ins; stacks and bet in pots) {:.2?}", bad.len(), &bad[..bad.len().min(5)]);
    }

    #[test]
    fn an_even_order_stays_near_the_mean() {
        let mut x = 7u64;
        let mut u = || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x >> 40) as f32 / (1 << 24) as f32 };
        // 200 runouts, 30 hands, some of which some runouts leave out
        let f: Vec<Vec<f32>> = (0..200).map(|_| (0..30).map(|_| { let v = u(); if u() < 0.08 { f32::NAN } else { v } }).collect()).collect();
        let far = |order: &[usize]| -> f32 {
            (0..30).map(|h| {
                let m = f.iter().map(|x| x[h]).filter(|v| !v.is_nan()).sum::<f32>() / f.iter().filter(|x| !x[h].is_nan()).count() as f32;
                let mut s = 0f32;
                order.iter().map(|&i| { if !f[i][h].is_nan() { s += f[i][h] - m; } s * s }).sum::<f32>()
            }).sum()
        };
        let e = evenly(&f, &[1.0; 30], 3);
        let mut all = e.clone();
        all.sort();
        assert_eq!(all, (0..200).collect::<Vec<_>>());
        assert!(far(&e) < 0.2 * far(&shuffled(200, 3)));
    }

    #[test]
    fn bluffs_who_folds_and_not_who_calls() {
        let (g, r) = game();
        let r = [&r[0][..], &r[1][..]];
        let s = Style { open: [0.5; 2], iso: 0.5, vs: [0.7, 0.5, 0.0], pre: 0.02, later: 1.0, bet: [1.5, 0.0, 0.0], raise: [1.5, 0.0, 0.0], call: [-1.0, 0.0], soft: 0.03, top: crate::style::TOP };
        let st = Strength::new(&g.board);
        let bets = |m: Option<Style>, lo: f32, hi: f32| {
            let mut v = Solver::new(&g, r, Opts::default(), 5);
            if let Some(m) = m { v.hold(&g, 1, &Mix::one(m, 0.0)); }
            for _ in 0..300 { v.iterate(&g, r); }
            let root = v.root(&g);
            let v: Vec<f32> = (0..g.fs.n).filter(|&h| { let x = st.later[g.fs.hidx[h] as usize]; x > lo && x < hi }).map(|h| 1.0 - root[h][0]).collect();
            v.iter().sum::<f32>() / v.len() as f32
        };
        let weak = [Some(Style { call: [0.75, 0.0], ..s }), None, Some(s)].map(|m| bets(m, 0.0, 0.4));
        eprintln!("bets its weak hands {:.2} of the time against a player who folds three in four, {:.2} in balanced play, {:.2} against one who never folds", weak[0], weak[1], weak[2]);
        assert!(weak[0] > 0.9 && weak[1] < 0.8 && weak[2] < 0.05);
    }
}
