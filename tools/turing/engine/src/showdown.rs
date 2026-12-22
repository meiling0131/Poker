//! One board for all hands at once (the CPU twin of the solver's board.cuh): the hands that miss the board, their
//! values sorted with equal-value groups, and for every card the hands holding it, ranked the same way. From it:
//! every hand's strength numerator 2L+E, and for any opponent reach vector the mass each hand beats (L), ties (E)
//! and faces (T), with exact card removal.
use crate::cards::hand_index;
use crate::eval::eval;

/// scratch for `Board::lte_buf`
#[derive(Default)]
pub struct LteBuf { cum: Vec<f32>, ccum: Vec<f32> }

pub struct Board {
    pub m: usize,             // cards left
    pub nv: usize,            // hands that miss the board ("vh" 0..nv)
    pub cards: Vec<(u8, u8)>, // vh -> the hand's real cards
    pub cc: Vec<(u8, u8)>,    // vh -> compact card indices i < j (into `rem`)
    pub hidx: Vec<u16>,       // vh -> poker.py hand number
    pub vh_of: Vec<i16>,      // hand number -> vh, -1 if it hits the board
    pub val: Vec<u32>,
    pub order: Vec<u16>,      // sorted position -> vh
    pub gs: Vec<u16>,         // vh -> first sorted position of its value
    pub ge: Vec<u16>,         // vh -> one past its value's last position
    pub lord: Vec<Vec<u16>>,  // per compact card: member vh in value order
    pub lgs: Vec<Vec<u8>>,    // per compact card, per member index: group start inside the list
    pub lge: Vec<Vec<u8>>,
}

impl Board {
    pub fn new(board: &[u8]) -> Board {
        let used = crate::cards::mask(board);
        let rem: Vec<u8> = (0..52u8).filter(|&c| used >> c & 1 == 0).collect();
        let m = rem.len();
        let nv = m * (m - 1) / 2;
        let (mut cards, mut cc, mut hidx, mut val) = (Vec::with_capacity(nv), Vec::with_capacity(nv), Vec::with_capacity(nv), Vec::with_capacity(nv));
        let mut vh_of = vec![-1i16; crate::cards::NH];
        let mut cs = [0u8; 7];
        cs[2..2 + board.len()].copy_from_slice(board);
        for i in 0..m {
            for j in i + 1..m {
                let (a, b) = (rem[i], rem[j]);
                cs[0] = a;
                cs[1] = b;
                vh_of[hand_index(a, b)] = cards.len() as i16;
                cards.push((a, b));
                cc.push((i as u8, j as u8));
                hidx.push(hand_index(a, b) as u16);
                val.push(eval(&cs[..2 + board.len()]));
            }
        }
        let mut order: Vec<u16> = (0..nv as u16).collect();
        order.sort_by_key(|&v| val[v as usize]);
        let (mut gs, mut ge) = (vec![0u16; nv], vec![0u16; nv]);
        let mut p = 0;
        while p < nv {
            let mut q = p;
            while q < nv && val[order[q] as usize] == val[order[p] as usize] { q += 1; }
            for k in p..q { gs[order[k] as usize] = p as u16; ge[order[k] as usize] = q as u16; }
            p = q;
        }
        // card lists: member m of list i is the hand (i, m < i ? m : m + 1)
        let pair = |i: usize, j: usize| { let (i, j) = if i < j { (i, j) } else { (j, i) }; i * (2 * m - i - 1) / 2 + (j - i - 1) };
        let mut lord = vec![vec![0u16; m - 1]; m];
        let mut lgs = vec![vec![0u8; m - 1]; m];
        let mut lge = vec![vec![0u8; m - 1]; m];
        for i in 0..m {
            let members: Vec<usize> = (0..m - 1).map(|mm| pair(i, if mm < i { mm } else { mm + 1 })).collect();
            let mut idx: Vec<usize> = (0..m - 1).collect();
            idx.sort_by_key(|&mm| (val[members[mm]], mm));
            for (pos, &mm) in idx.iter().enumerate() { lord[i][pos] = members[mm] as u16; }
            let mut p = 0;
            while p < m - 1 {
                let mut q = p;
                while q < m - 1 && val[members[idx[q]]] == val[members[idx[p]]] { q += 1; }
                for k in p..q { lgs[i][idx[k]] = p as u8; lge[i][idx[k]] = q as u8; }
                p = q;
            }
        }
        Board { m, nv, cards, cc, hidx, vh_of, val, order, gs, ge, lord, lgs, lge }
    }

    #[inline]
    fn list_pos(&self, v: usize) -> (usize, usize, usize, usize) {
        let (i, j) = (self.cc[v].0 as usize, self.cc[v].1 as usize);
        (i, j - 1, j, i)     // (list a, member in a, list b, member in b)
    }

    /// 2L + E against every valid opponent hand (reach 1), for all hands
    pub fn strength_nums(&self) -> Vec<u32> {
        (0..self.nv).map(|v| {
            let (a, ma, b, mb) = self.list_pos(v);
            let (la, ea, lb, eb) = (self.lgs[a][ma] as i64, self.lge[a][ma] as i64, self.lgs[b][mb] as i64, self.lge[b][mb] as i64);
            let l = self.gs[v] as i64 - la - lb;
            let e = (self.ge[v] as i64 - self.gs[v] as i64) - (ea - la) - (eb - lb) + 1;
            (2 * l + e) as u32
        }).collect()
    }

    /// for opponent reach r (by vh): every hand's T (the opponent mass it can face), from per-card sums
    pub fn totals(&self, r: &[f32], t: &mut [f32]) {
        let mut cs = [0f32; 52];
        let mut tot = 0f32;
        for v in 0..self.nv { tot += r[v]; cs[self.cc[v].0 as usize] += r[v]; cs[self.cc[v].1 as usize] += r[v]; }
        for v in 0..self.nv { t[v] = tot - cs[self.cc[v].0 as usize] - cs[self.cc[v].1 as usize] + r[v]; }
    }

    /// for opponent reach r (by vh): every hand's L (beats), E (ties), T (faces), card removal exact
    pub fn lte(&self, r: &[f32], l: &mut [f32], e: &mut [f32], t: &mut [f32]) {
        self.lte_buf(r, l, e, t, &mut LteBuf::default());
    }

    /// `lte` with its prefix sums in `buf`, for callers that do it many times
    pub fn lte_buf(&self, r: &[f32], l: &mut [f32], e: &mut [f32], t: &mut [f32], buf: &mut LteBuf) {
        let n = self.nv;
        let k = self.m - 1;
        buf.cum.resize(n + 1, 0.0);
        buf.ccum.resize(self.m * (k + 1), 0.0);
        let (cum, ccum) = (&mut buf.cum, &mut buf.ccum);
        cum[0] = 0.0;
        for p in 0..n { cum[p + 1] = cum[p] + r[self.order[p] as usize]; }
        for i in 0..self.m {
            let base = i * (k + 1);
            ccum[base] = 0.0;
            for p in 0..k { ccum[base + p + 1] = ccum[base + p] + r[self.lord[i][p] as usize]; }
        }
        let tot = cum[n];
        for v in 0..n {
            let (a, ma, b, mb) = self.list_pos(v);
            let (ba, bb) = (a * (k + 1), b * (k + 1));
            let (la, ea, lb, eb) = (self.lgs[a][ma] as usize, self.lge[a][ma] as usize, self.lgs[b][mb] as usize, self.lge[b][mb] as usize);
            let lall = cum[self.gs[v] as usize];
            let eall = cum[self.ge[v] as usize] - lall;
            let (lca, lcb) = (ccum[ba + la], ccum[bb + lb]);
            l[v] = lall - lca - lcb;
            e[v] = eall - (ccum[ba + ea] - lca) - (ccum[bb + eb] - lcb) + r[v];
            t[v] = tot - ccum[ba + k] - ccum[bb + k] + r[v];
        }
    }
}

/// a board's valid hands in value order (weakest first), for showdowns in two passes with running per-card sums
/// (as in b-inary's postflop-solver): vectors are indexed by position in this order
pub struct Sorted {
    pub n: usize,
    pub cards: Vec<(u8, u8)>, // position -> the hand's real cards
    pub vh: Vec<u16>,         // position -> the Board's vh
    pub hidx: Vec<u16>,       // position -> hand number
    pub(crate) groups: Vec<u16>, // boundaries of equal-value groups: groups[g]..groups[g + 1]
}

impl Sorted {
    pub fn new(b: &Board) -> Sorted { Self::subset(b, |_| true) }

    /// only the hands (by hand number) that `keep` accepts
    pub fn subset(b: &Board, keep: impl Fn(usize) -> bool) -> Sorted {
        let vh: Vec<u16> = b.order.iter().cloned().filter(|&v| keep(b.hidx[v as usize] as usize)).collect();
        let n = vh.len();
        let cards = vh.iter().map(|&v| b.cards[v as usize]).collect();
        let hidx = vh.iter().map(|&v| b.hidx[v as usize]).collect();
        let mut groups = vec![0u16];
        for p in 1..n {
            if b.val[vh[p] as usize] != b.val[vh[p - 1] as usize] { groups.push(p as u16); }
        }
        if n > 0 { groups.push(n as u16); }
        Sorted { n, cards, vh, hidx, groups }
    }

    /// from (value, cards, id, hand number) items in any order: sorted weakest first, `vh` holding the ids
    pub fn from_hands(mut items: Vec<(u32, (u8, u8), u16, u16)>) -> Sorted {
        items.sort_by_key(|x| x.0);
        let n = items.len();
        let mut groups = vec![0u16];
        for p in 1..n {
            if items[p].0 != items[p - 1].0 { groups.push(p as u16); }
        }
        if n > 0 { groups.push(n as u16); }
        Sorted {
            n,
            cards: items.iter().map(|x| x.1).collect(),
            vh: items.iter().map(|x| x.2).collect(),
            hidx: items.iter().map(|x| x.3).collect(),
            groups,
        }
    }

    /// out = c * (opponent mass each hand beats - mass that beats it), card removal exact; r: opponent reach
    pub fn showdown(&self, r: &[f32], c: f32, out: &mut [f32]) { self.showdown2(r, c, c, out) }

    /// out = win * (opponent mass each hand beats) - lose * (mass that beats it)
    pub fn showdown2(&self, r: &[f32], win: f32, lose: f32, out: &mut [f32]) {
        let (r, out, cards) = (&r[..self.n], &mut out[..self.n], &self.cards[..self.n]);
        let mut cs = [0f64; 52];
        let mut sum = 0f64;
        for w in self.groups.windows(2) {
            let (s, e) = (w[0] as usize, w[1] as usize);
            for p in s..e {
                let (a, b) = cards[p];
                out[p] = win * (sum - cs[a as usize] - cs[b as usize]) as f32;
            }
            for p in s..e {
                let x = r[p] as f64;
                let (a, b) = cards[p];
                sum += x;
                cs[a as usize] += x;
                cs[b as usize] += x;
            }
        }
        let mut cs = [0f64; 52];
        let mut sum = 0f64;
        for w in self.groups.windows(2).rev() {
            let (s, e) = (w[0] as usize, w[1] as usize);
            for p in s..e {
                let (a, b) = cards[p];
                out[p] -= lose * (sum - cs[a as usize] - cs[b as usize]) as f32;
            }
            for p in s..e {
                let x = r[p] as f64;
                let (a, b) = cards[p];
                sum += x;
                cs[a as usize] += x;
                cs[b as usize] += x;
            }
        }
    }

    /// out = c * the opponent mass each hand can face (T), card removal exact
    pub fn fold(&self, r: &[f32], c: f32, out: &mut [f32]) {
        let (r, out, cards) = (&r[..self.n], &mut out[..self.n], &self.cards[..self.n]);
        let mut cs = [0f64; 52];
        let mut tot = 0f64;
        for (&x, &(a, b)) in r.iter().zip(cards) {
            let x = x as f64;
            tot += x;
            cs[a as usize] += x;
            cs[b as usize] += x;
        }
        for ((o, &x), &(a, b)) in out.iter_mut().zip(r).zip(cards) {
            *o = c * (tot - cs[a as usize] - cs[b as usize] + x as f64) as f32;
        }
    }
}

/// all hands' buckets on a street (flop: the training table when given; turn and river: exact), by hand number
pub fn all_buckets(board: &[u8], abs: &crate::abstraction::Abs, flop: Option<&crate::abstraction::FlopTable>) -> Vec<u16> {
    let mut out = vec![u16::MAX; crate::cards::NH];
    match board.len() {
        3 if flop.is_some_and(|t| t.fits(abs)) => {
            let b = Board::new(board);
            for v in 0..b.nv {
                let h = b.cards[v];
                out[b.hidx[v] as usize] = flop.unwrap().get(h, board).expect("valid flop combo") as u16;
            }
        }
        3 => {
            // no flop table (the browser): every hand at once, its strength now and summed over every turn and river
            // card (each hand sees the 1081 runouts that miss it), as `abstraction::bucket` computes one hand's
            let now = Board::new(board);
            let k_now = now.strength_nums();
            let t_now = ((now.m - 2) * (now.m - 3) / 2) as f64;
            let mut sum = vec![0u64; crate::cards::NH];
            let used = crate::cards::mask(board);
            let mut full = [0u8; 5];
            full[..3].copy_from_slice(board);
            for t in 0..52u8 {
                if used >> t & 1 == 1 { continue; }
                for r in t + 1..52u8 {
                    if used >> r & 1 == 1 { continue; }
                    full[3] = t;
                    full[4] = r;
                    let rb = Board::new(&full);
                    for (v, k) in rb.strength_nums().into_iter().enumerate() { sum[rb.hidx[v] as usize] += k as u64; }
                }
            }
            for v in 0..now.nv {
                let h = now.hidx[v] as usize;
                let ehs = sum[h] as f64 / (1081.0 * 1980.0);
                let cur = k_now[v] as f64 / (2.0 * t_now);
                out[h] = abs.ft(1, ehs, cur) as u16;
            }
        }
        4 => {
            let now = Board::new(board);
            let k_now = now.strength_nums();
            let t_now = ((now.m - 2) * (now.m - 3) / 2) as f64;
            let mut sum = vec![0u64; crate::cards::NH];
            let used = crate::cards::mask(board);
            let mut full = [0u8; 5];
            full[..4].copy_from_slice(board);
            for r in 0..52u8 {
                if used >> r & 1 == 1 { continue; }
                full[4] = r;
                let rb = Board::new(&full);
                for (v, k) in rb.strength_nums().into_iter().enumerate() { sum[rb.hidx[v] as usize] += k as u64; }
            }
            for v in 0..now.nv {
                let h = now.hidx[v] as usize;
                let ehs = sum[h] as f64 / (46.0 * 1980.0);
                let cur = k_now[v] as f64 / (2.0 * t_now);
                out[h] = abs.ft(2, ehs, cur) as u16;
            }
        }
        5 => {
            let b = Board::new(board);
            for (v, k) in b.strength_nums().into_iter().enumerate() {
                let hs = k as f64 / 1980.0;
                out[b.hidx[v] as usize] = abs.river(hs) as u16;
            }
        }
        _ => {}
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flop_buckets_without_the_table() {
        // every hand at once (no table) against one hand at a time, exactly
        let e = vec![0.22, 0.42, 0.58, 0.71, 0.81, 0.89, 0.95];
        let g = [-0.04, 0.0, 0.04].repeat(8);
        let abs = crate::abstraction::Abs { version: 2, nb: 32, ne: 8, np: 4, e: [e.clone(), e], g: [g.clone(), g],
                                            r: (1..32).map(|i| i as f64 / 32.0).collect() };
        for board in [[0u8, 13, 27], [5, 18, 44], [12, 25, 38]] {
            let t0 = std::time::Instant::now();
            let all = all_buckets(&board, &abs, None);
            let ms = t0.elapsed().as_secs_f64() * 1e3;
            let b = Board::new(&board);
            for v in (0..b.nv).step_by(97) {
                let one = crate::abstraction::bucket(b.cards[v], &board, &abs);
                assert_eq!(all[b.hidx[v] as usize] as usize, one, "board {:?} hand {:?}", board, b.cards[v]);
            }
            eprintln!("flop {:?}: all buckets in {:.0} ms", board, ms);
        }
    }

    #[test]
    fn sorted_matches_lte() {
        let mut x = 12345u64;
        let mut rnd = || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x % 1000) as f32 / 1000.0 };
        for (k, board) in [[0u8, 14, 28, 45, 51], [0, 4, 8, 12, 16], [3, 7, 11, 15, 19], [20, 21, 22, 33, 46]].iter().enumerate() {
            let b = Board::new(board);
            // every other board: a subset, and the dropped hands' reach zero for the full computation
            let drop: Vec<bool> = (0..crate::cards::NH).map(|h| k % 2 == 1 && (h * 7919) % 3 == 0).collect();
            let s = Sorted::subset(&b, |h| !drop[h]);
            let r: Vec<f32> = (0..b.nv).map(|v| if drop[b.hidx[v] as usize] || rnd() < 0.3 { 0.0 } else { rnd() }).collect();
            let (mut l, mut e, mut t) = (vec![0f32; b.nv], vec![0f32; b.nv], vec![0f32; b.nv]);
            b.lte(&r, &mut l, &mut e, &mut t);
            let rs: Vec<f32> = s.vh.iter().map(|&v| r[v as usize]).collect();
            let (mut sd, mut fo) = (vec![0f32; s.n], vec![0f32; s.n]);
            s.showdown(&rs, 3.0, &mut sd);
            s.fold(&rs, 2.0, &mut fo);
            if k % 2 == 1 { assert!(s.n < b.nv); } else { assert_eq!(s.n, b.nv); }
            for p in 0..s.n {
                let v = s.vh[p] as usize;
                let want = 3.0 * (2.0 * l[v] + e[v] - t[v]);
                assert!((sd[p] - want).abs() < 1e-3 + 2e-5 * want.abs(), "showdown {} vs {}", sd[p], want);
                assert!((fo[p] - 2.0 * t[v]).abs() < 1e-3 + 2e-5 * t[v].abs(), "fold {} vs {}", fo[p], 2.0 * t[v]);
            }
        }
    }
}
