//! Check-down equity against a weighted range. Used only to soften marginal
//! flop folds. Future bets make this an estimate, not a solved action value.
use crate::{cards::{hand_cards, mask, NH}, eval::eval};

pub fn equity(hole: (u8,u8), board: &[u8], range: &[f32], seed: u64) -> Option<f64> {
    if board.len() != 3 || range.len() != NH { return None; }
    let known = mask(board) | mask(&[hole.0, hole.1]);
    let mut total = 0.0;
    let mut cdf = Vec::with_capacity(NH);
    for (i, &w) in range.iter().enumerate() {
        if w <= 0.0 { continue; }
        let (a, b) = hand_cards(i);
        if known & mask(&[a,b]) != 0 { continue; }
        total += w as f64;
        cdf.push((total, a, b));
    }
    if total <= 0.0 { return None; }
    let mut x = seed | 1;
    let mut next = || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; x };
    let mut score = 0;
    const SAMPLES: usize = 2048;
    for _ in 0..SAMPLES {
        let u = (next() >> 11) as f64 / (1u64 << 53) as f64 * total;
        let (_, a, b) = cdf[cdf.partition_point(|v| v.0 <= u).min(cdf.len()-1)];
        let mut used = known | mask(&[a,b]);
        let mut draw = || loop {
            let c = (next() % 52) as u8;
            if used & (1 << c) == 0 { used |= 1 << c; break c; }
        };
        let (t,r) = (draw(), draw());
        let rank = |i,j| eval(&[i,j,board[0],board[1],board[2],t,r]);
        let (our, their) = (rank(hole.0,hole.1), rank(a,b));
        score += if our > their { 2 } else if our == their { 1 } else { 0 };
    }
    Some(score as f64 / (2*SAMPLES) as f64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::hand_index;
    #[test]
    fn blockers_and_nuts() {
        let mut range = [0.0; NH];
        range[hand_index(12,13)] = 1.0;
        let eq = |r: &[f32]| equity((12,11), &[8,9,10], r, 11);
        assert_eq!(eq(&range), None);
        range[hand_index(20,21)] = 1.0;
        assert_eq!(eq(&range), Some(1.0));
    }
}
