//! Every hand's value on a five-card board at once, for solvers that need many boards. Without a flush only a hand's
//! two ranks count, so the 91 pairs of ranks are valued once and looked up; a flush is worth its cards of the suit
//! (seven cards that hold one hold no full house), looked up likewise. The values are `eval`'s.
use crate::cards::{rank, suit};

const NONE: usize = 13;

#[inline]
fn straight_high(m: u32) -> u32 {
    let e = m << 1 | (m >> 12 & 1);
    let runs = e & e >> 1 & e >> 2 & e >> 3 & e >> 4;
    if runs == 0 { 0 } else { 31 - runs.leading_zeros() + 5 }
}

/// the best k ranks of a mask, as `eval` writes them: 4 bits each (2..14), left aligned in five places
#[inline]
fn top(mut m: u32, k: u32, mut place: i32) -> u32 {
    let mut v = 0;
    for _ in 0..k {
        if m == 0 { break; }
        let r = 31 - m.leading_zeros();
        v += (r + 2) << (4 * place);
        place -= 1;
        m &= !(1 << r);
    }
    v
}

/// the value of seven cards by their ranks alone (`eval` for cards without a flush): how many of each rank as masks
/// of the ranks held at least once, twice, three and four times
#[inline]
fn by_ranks(one: u32, two: u32, three: u32, four: u32) -> u32 {
    let hi = |m: u32| 31 - m.leading_zeros();
    if four != 0 { let q = hi(four); return (7 << 20) + ((q + 2) << 16) + top(one & !(1 << q), 1, 3); }
    if three != 0 {
        let t = hi(three);
        let rest = two & !(1 << t);
        if rest != 0 { return (6 << 20) + ((t + 2) << 16) + ((hi(rest) + 2) << 12); }
    }
    let st = straight_high(one);
    if st > 0 { return (4 << 20) + (st << 16); }
    if three != 0 { let t = hi(three); return (3 << 20) + ((t + 2) << 16) + top(one & !(1 << t), 2, 3); }
    if two != 0 {
        let p = hi(two);
        let rest = two & !(1 << p);
        if rest != 0 { let q = hi(rest); return (2 << 20) + ((p + 2) << 16) + ((q + 2) << 12) + top(one & !(1 << p) & !(1 << q), 1, 2); }
        return (1 << 20) + ((p + 2) << 16) + top(one & !(1 << p), 3, 3);
    }
    top(one, 5, 4)
}

#[inline]
fn by_suit(m: u32) -> u32 {
    let s = straight_high(m);
    if s > 0 { (8 << 20) + (s << 16) } else { (5 << 20) + top(m, 5, 4) }
}

#[derive(Default)]
pub struct Ranker { vals: Vec<u32>, group: Vec<u16>, count: Vec<u16> }

impl Ranker {
    /// the hands of `cards` that miss the board, weakest first (their positions in `cards`), and the bounds of the
    /// groups of equal hands in that order: groups[g]..groups[g + 1]
    pub fn rank(&mut self, board: &[u8; 5], cards: &[(u8, u8)]) -> (Vec<u16>, Vec<u16>) {
        let used = crate::cards::mask(board);
        let mut n = [0u32; 13];
        let mut sm = [0u32; 4];
        for &c in board { n[rank(c) as usize] += 1; sm[suit(c) as usize] |= 1 << rank(c); }
        let at_least = |k: u32| (0..13).filter(|&r| n[r] >= k).map(|r| 1u32 << r).sum::<u32>();
        let m: [u32; 6] = [0x1FFF, at_least(1), at_least(2), at_least(3), at_least(4), 0];
        // by ranks: a rank pair adds one to each of its ranks
        let mut plain = [[0u32; 13]; 13];
        self.vals.clear();
        for a in 0..13usize {
            for b in a..13usize {
                let (x, y) = (1u32 << a, 1u32 << b);
                // held at least k times now: before, or k - 1 times before and one of the two (k - 2 and both)
                let up = |k: usize| if a == b { m[k] | m[k - 1] & x | if k >= 2 { m[k - 2] & x } else { 0 } } else { m[k] | m[k - 1] & (x | y) };
                if n[a] + if a == b { 2 } else { 1 } > 4 || n[b] + 1 > 4 { continue; }
                let v = by_ranks(up(1), up(2), up(3), up(4));
                plain[a][b] = v;
                self.vals.push(v);
            }
        }
        // by suit: the ranks of the suit the hand adds (13: none)
        let fs = (0..4).find(|&s| sm[s].count_ones() >= 3);
        let mut flush = [[0u32; 14]; 14];
        if let Some(s) = fs {
            let bit = |r: usize| if r == NONE { 0 } else { 1u32 << r };
            for a in 0..14usize {
                for b in a..14usize {
                    if (a == b && a != NONE) || (bit(a) | bit(b)) & sm[s] != 0 { continue; }
                    let all = sm[s] | bit(a) | bit(b);
                    if all.count_ones() < 5 { continue; }
                    let v = by_suit(all);
                    flush[a][b] = v;
                    self.vals.push(v);
                }
            }
        }
        self.vals.sort_unstable();
        self.vals.dedup();
        let vals = &self.vals;
        let at = |v: u32| if v == 0 { u16::MAX } else { vals.binary_search(&v).unwrap() as u16 };
        let (mut pg, mut fg) = ([[0u16; 13]; 13], [[u16::MAX; 14]; 14]);
        for a in 0..13 { for b in a..13 { let g = at(plain[a][b]); pg[a][b] = g; pg[b][a] = g; } }
        if fs.is_some() { for a in 0..14 { for b in a..14 { let g = at(flush[a][b]); fg[a][b] = g; fg[b][a] = g; } } }
        // every hand's group, then a counting sort
        self.count.clear();
        self.count.resize(vals.len() + 1, 0);
        self.group.clear();
        let fs = fs.map(|s| s as u8).unwrap_or(9);
        for &(a, b) in cards {
            let g = if (used >> a | used >> b) & 1 == 1 { u16::MAX } else {
                let (ra, rb) = (rank(a) as usize, rank(b) as usize);
                let f = fg[if suit(a) == fs { ra } else { NONE }][if suit(b) == fs { rb } else { NONE }];
                if f != u16::MAX { f } else { pg[ra][rb] }
            };
            if g != u16::MAX { self.count[g as usize + 1] += 1; }
            self.group.push(g);
        }
        let mut groups = vec![0u16];
        for g in 0..vals.len() {
            self.count[g + 1] += self.count[g];
            if self.count[g + 1] != self.count[g] { groups.push(self.count[g + 1]); }
        }
        let mut order = vec![0u16; *self.count.last().unwrap() as usize];
        for (p, &g) in self.group.iter().enumerate() {
            if g != u16::MAX { let c = &mut self.count[g as usize]; order[*c as usize] = p as u16; *c += 1; }
        }
        (order, groups)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::{hand_cards, NH};
    use crate::eval::eval;

    #[test]
    fn as_eval_orders_them() {
        let cards: Vec<(u8, u8)> = (0..NH).map(hand_cards).collect();
        let mut x = 88172645463325252u64;
        let mut r = Ranker::default();
        // special boards, then random ones: paired, tripled, quads, suited, straights, straight flushes
        let mut boards = vec![[0u8, 13, 26, 39, 1], [0, 13, 26, 1, 14], [0, 1, 2, 3, 4], [8, 9, 10, 11, 12], [0, 1, 2, 3, 12], [0, 1, 2, 16, 17],
                              [0, 5, 7, 9, 20], [0, 5, 7, 9, 11], [0, 14, 28, 42, 12], [12, 25, 38, 11, 24]];
        for _ in 0..400 {
            let mut b = vec![];
            while b.len() < 5 { x ^= x << 13; x ^= x >> 7; x ^= x << 17; let c = (x % 52) as u8; if !b.contains(&c) { b.push(c); } }
            boards.push([b[0], b[1], b[2], b[3], b[4]]);
        }
        for b in &boards {
            let (order, groups) = r.rank(b, &cards);
            assert_eq!(order.len(), 1081);
            assert_eq!((groups[0], *groups.last().unwrap()), (0, 1081));
            let v = |p: u16| { let (a, c) = cards[p as usize]; eval(&[a, c, b[0], b[1], b[2], b[3], b[4]]) };
            let mut last = 0;
            for (g, w) in groups.windows(2).enumerate() {
                let val = v(order[w[0] as usize]);
                assert!(g == 0 || val > last, "board {b:?}: groups in order");
                for p in w[0]..w[1] { assert_eq!(v(order[p as usize]), val, "board {b:?}: a group's hands are equal"); }
                last = val;
            }
        }
        let t = std::time::Instant::now();
        for b in &boards { std::hint::black_box(r.rank(b, &cards)); }
        eprintln!("{:.1} us per board", t.elapsed().as_secs_f64() * 1e6 / boards.len() as f64);
    }
}
