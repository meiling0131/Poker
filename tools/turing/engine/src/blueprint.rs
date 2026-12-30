//! The solver's blueprint for one stack depth (solver/hu_blueprint.py writes it).
//! Player 0 is the big blind, player 1 the small blind / button; amounts are in big blinds.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kid {
    None,
    Node(usize),
    Leaf(usize),
}

pub const PRE_ACTIONS: [&str; 4] = ["fold", "call", "raise", "allin"];

#[derive(Clone, Debug)]
pub struct PreNode { pub player: usize, pub c: [f32; 2], pub kids: [Kid; 4] }
#[derive(Clone, Debug)]
pub struct Leaf { pub kind: u8, pub c: [f32; 2], pub folder: i8, pub line: i32 }   // kind 0 fold, 1 show, 2 flop
#[derive(Clone, Debug)]
pub struct Line { pub kind: u8, pub pot: f32, pub behind: f32, pub root: i32 }
#[derive(Clone, Debug)]
pub struct Act { pub player: usize, pub street: usize, pub mask: u8, pub c: [f32; 2], pub kids: [i32; 6] }

pub const KID_NONE: i32 = -1;
pub const KID_FOLD: i32 = -2;
pub const KID_SHOW: i32 = -3;

pub struct Blueprint {
    pub stack: f32,
    pub nb: usize,
    pub abs: crate::abstraction::Abs,
    pub pre: Vec<PreNode>,
    pub pre_strat: Vec<f32>, // [node][169][4]
    pub leaves: Vec<Leaf>,
    pub lines: Vec<Line>,
    pub acts: Vec<Act>,
    pub post: Vec<u8>, // v3, v4 store legal probabilities except the last, which completes 255
    offsets: Vec<usize>, // one offset per act plus end, empty for dense v1/v2
    /// v4, the browser's: on each street the buckets are taken 2^this together, and an act's probabilities lie action by
    /// action, which compresses better
    joined: Option<[u32; 3]>,
}

struct Cur<'a> { b: &'a [u8], o: usize }
impl<'a> Cur<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        if self.o + n > self.b.len() { return Err("blueprint file is truncated".into()); }
        let s = &self.b[self.o..self.o + n];
        self.o += n;
        Ok(s)
    }
    fn u8(&mut self) -> Result<u8, String> { Ok(self.take(1)?[0]) }
    fn i8(&mut self) -> Result<i8, String> { Ok(self.take(1)?[0] as i8) }
    fn u32(&mut self) -> Result<u32, String> { Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap())) }
    fn i32(&mut self) -> Result<i32, String> { Ok(i32::from_le_bytes(self.take(4)?.try_into().unwrap())) }
    fn f32(&mut self) -> Result<f32, String> { Ok(f32::from_le_bytes(self.take(4)?.try_into().unwrap())) }
    fn f64(&mut self) -> Result<f64, String> { Ok(f64::from_le_bytes(self.take(8)?.try_into().unwrap())) }
}

impl Blueprint {
    pub fn load(bytes: &[u8]) -> Result<Blueprint, String> {
        let mut c = Cur { b: bytes, o: 0 };
        if c.take(4)? != b"HUBP" { return Err("not a blueprint file".into()); }
        let version = c.u32()?;
        if !(1..=4).contains(&version) { return Err("unknown blueprint version".into()); }
        let stack = c.f32()?;
        let nb = c.u32()? as usize;
        let abs = if version == 1 {
            let mut edges = [0f64; 17];
            for e in edges.iter_mut() { *e = c.f64()?; }
            crate::abstraction::Abs::v1(&edges)
        } else {
            let mut r = crate::abstraction::Rd { b: c.b, o: c.o };
            let a = crate::abstraction::Abs::read_v2(&mut r)?;
            c.o = r.o;
            a
        };
        if abs.nb != nb { return Err("bucket count and abstraction differ".into()); }
        let joined = if version == 4 { Some([c.u32()?, c.u32()?, c.u32()?]) } else { None };
        if joined.is_some_and(|j| j.iter().any(|&j| j > 8 || nb >> j << j != nb)) { return Err("buckets that do not divide".into()); }
        let (npn, nleaves, nlines, nact) = (c.u32()? as usize, c.u32()? as usize, c.u32()? as usize, c.u32()? as usize);
        let mut pre = Vec::with_capacity(npn);
        for _ in 0..npn {
            let player = c.u8()? as usize;
            let cc = [c.f32()?, c.f32()?];
            let mut kids = [Kid::None; 4];
            for k in kids.iter_mut() {
                let kind = c.i8()?;
                let idx = c.i32()?;
                *k = match kind { 0 => Kid::Node(idx as usize), 1 => Kid::Leaf(idx as usize), _ => Kid::None };
            }
            pre.push(PreNode { player, c: cc, kids });
        }
        let mut pre_strat = Vec::with_capacity(npn * 169 * 4);
        for _ in 0..npn * 169 * 4 { pre_strat.push(c.f32()?); }
        let mut leaves = Vec::with_capacity(nleaves);
        for _ in 0..nleaves {
            let kind = c.u8()?;
            let cc = [c.f32()?, c.f32()?];
            leaves.push(Leaf { kind, c: cc, folder: c.i8()?, line: c.i32()? });
        }
        let mut lines = Vec::with_capacity(nlines);
        for _ in 0..nlines {
            lines.push(Line { kind: c.u8()?, pot: c.f32()?, behind: c.f32()?, root: c.i32()? });
        }
        let mut acts = Vec::with_capacity(nact);
        for _ in 0..nact {
            let player = c.u8()? as usize;
            let street = c.u8()? as usize;
            let mask = c.u8()?;
            let cc = [c.f32()?, c.f32()?];
            let mut kids = [0i32; 6];
            for k in kids.iter_mut() { *k = c.i32()?; }
            acts.push(Act { player, street, mask, c: cc, kids });
        }
        let mut offsets = Vec::new();
        let len = if version >= 3 {
            offsets.push(0usize);
            for a in &acts {
                if a.mask == 0 || a.mask >= 64 || a.street > 2 { return Err("invalid compact mask".into()); }
                let stride = a.mask.count_ones() as usize - 1;
                offsets.push(offsets.last().unwrap() + stride * 4 * (nb >> joined.map_or(0, |j| j[a.street])));
            }
            *offsets.last().unwrap()
        } else { nact * 4 * nb * 6 };
        let post = c.take(len)?.to_vec();
        if c.o != bytes.len() { return Err("trailing blueprint data".into()); }
        Ok(Blueprint { stack, nb, abs, pre, pre_strat, leaves, lines, acts, post, offsets, joined })
    }

    pub fn pre_probs(&self, node: usize, cls: usize) -> [f32; 4] {
        let o = (node * 169 + cls) * 4;
        [self.pre_strat[o], self.pre_strat[o + 1], self.pre_strat[o + 2], self.pre_strat[o + 3]]
    }

    pub fn post_probs(&self, act: usize, tex: usize, bucket: usize) -> [f32; 6] {
        if !self.offsets.is_empty() {
            let mut mask = self.acts[act].mask;
            let stride = mask.count_ones() as usize - 1;
            // the first probability's place, and how far the next action's is
            let (mut o, step) = match self.joined {
                None => (self.offsets[act] + (tex * self.nb + bucket) * stride, 1),
                Some(j) => { let j = j[self.acts[act].street]; (self.offsets[act] + tex * (self.nb >> j) + (bucket >> j), 4 * (self.nb >> j)) }
            };
            let mut p = [0.0; 6];
            let mut remaining = 255u8;
            loop {
                let sl = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                if mask == 0 { p[sl] = remaining as f32 / 255.0; return p; }
                let x = self.post[o];
                remaining -= x;
                p[sl] = x as f32 / 255.0;
                o += step;
            }
        }
        let o = ((act * 4 + tex) * self.nb + bucket) * 6;
        let r = &self.post[o..o + 6];
        let tot: u32 = r.iter().map(|&x| x as u32).sum();
        let mut p = [0f32; 6];
        if tot == 0 {
            let n = (0..6).filter(|s| self.acts[act].mask >> s & 1 == 1).count().max(1) as f32;
            for s in 0..6 { if self.acts[act].mask >> s & 1 == 1 { p[s] = 1.0 / n; } }
        } else {
            for s in 0..6 { p[s] = r[s] as f32 / tot as f32; }
        }
        p
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NB: usize = 16;
    const MASKS: [(u8, u8); 3] = [(0, 0b100011), (1, 0b000010), (2, 0b010111)];     // three decisions: street, legal actions

    /// a blueprint without a preflop tree in the layout of a version, and its probabilities
    fn file(version: u32, joined: &[u32], post: &[u8]) -> Vec<u8> {
        let mut b = b"HUBP".to_vec();
        let u = |b: &mut Vec<u8>, x: u32| b.extend(x.to_le_bytes());
        u(&mut b, version);
        b.extend(20f32.to_le_bytes());
        for x in [NB as u32, 4, 4, NB as u32] { u(&mut b, x); }
        let edges = |n: usize| (1..=n).map(move |i| i as f64 / (n + 1) as f64);
        for x in edges(15).chain(edges(15)).chain(edges(NB - 1)) { b.extend(x.to_le_bytes()); }
        for &x in joined { u(&mut b, x); }
        for x in [0, 0, 0, MASKS.len() as u32] { u(&mut b, x); }
        for (street, mask) in MASKS {
            b.extend([0, street, mask]);
            for _ in 0..2 { b.extend(1f32.to_le_bytes()); }
            for a in 0..6 { b.extend((if mask >> a & 1 == 1 { KID_SHOW } else { KID_NONE }).to_le_bytes()); }
        }
        b.extend(post);
        b
    }

    /// each decision's rows, for four textures and every bucket: the chances of all its actions but the last (of 255)
    fn rows() -> Vec<Vec<Vec<u8>>> {
        let mut x = 7u32;
        MASKS.iter().map(|&(_, m)| (0..4 * NB).map(|_| (1..m.count_ones()).map(|_| { x = x.wrapping_mul(1103515245).wrapping_add(12345); (x >> 16) as u8 % 80 }).collect()).collect()).collect()
    }

    #[test]
    fn the_browsers_layout_says_the_same() {
        let rows = rows();
        let v3 = Blueprint::load(&file(3, &[], &rows.concat().concat())).unwrap();
        // action by action, the river's buckets eight together (as the first of each eight plays)
        let mut post = vec![];
        for (rows, &(street, m)) in rows.iter().zip(&MASKS) {
            let every = if street == 2 { 8 } else { 1 };
            for a in 0..m.count_ones() as usize - 1 { post.extend(rows.iter().step_by(every).map(|r| r[a])); }
        }
        let v4 = Blueprint::load(&file(4, &[0, 0, 3], &post)).unwrap();
        for act in 0..MASKS.len() {
            for tex in 0..4 {
                for b in 0..NB {
                    let p = v4.post_probs(act, tex, b);
                    assert_eq!(p, v3.post_probs(act, tex, if MASKS[act].0 == 2 { b / 8 * 8 } else { b }), "decision {act}, texture {tex}, bucket {b}");
                    assert!((p.iter().sum::<f32>() - 1.0).abs() < 1e-6);
                }
            }
        }
        assert!(Blueprint::load(&file(4, &[0, 0, 5], &post)).is_err(), "sixteen buckets are not 32 together");
        assert!(Blueprint::load(&file(4, &[0, 0, 3], &post[1..])).is_err(), "a byte is missing");
    }
}
