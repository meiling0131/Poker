//! Optional CPU extensions. V8 uses an empty feature mask.
use super::*;
use crate::resolve::SNode;
use std::time::Duration;

pub const RANGES: u8 = 1;
pub const LOCK: u8 = 2;
pub const FLOP: u8 = 4;
pub const SIZING: u8 = 8;
pub const VALUE: u8 = 16;
pub const CLOCK: u8 = 32;
pub const ALL: u8 = RANGES | LOCK | FLOP | SIZING | VALUE | CLOCK;

impl Policy {
    /// V8's play with the faster and more exact turn and river solvers, and habits learned of the opponent hand by hand
    /// (`learner`): turn and river solves are held to them, and once enough is known the flop is solved as well.
    /// Against simulated bots that won 50 bb/100 more at 50 big blinds, and more the deeper, from the first 50 hands.
    /// With the preflop tables and network (`pre_v`, `edge`: the caller's to load) preflop is solved against them too
    /// (+62 bb/100), and big pots are avoided as far as the hands to come are worth more (`k_share`: 83% of elimination
    /// matches against the sparring pool, 72% without, V8 61%)
    pub fn configure_v11(&mut self) {
        self.edge_share = 0.5;
        self.k_share = 1.0;
        self.configure_chipzen(0);
        self.turn_v = Some(Default::default());
        self.river_v = true;
        self.flop_v = Some(Default::default());
        self.learner = Some(Default::default());
        // our first bet in four sizes, up to three pots: many players fold to a large bet far too often
        for s in [&mut self.flop_sizes[0], &mut self.turn_sizes.0, &mut self.river_sizes] { s.root = vec![0.33, 0.75, 1.5, 3.0]; }
    }

    /// V11 at a cash table, where a lost stack is bought back at once: hands are scored in chips throughout
    pub fn configure_v11_cash(&mut self) {
        self.configure_v11();
        self.risk_k = 0.0;
        self.vs_shover = false;
        self.k_share = 0.0;
        // the rules for matches of a few hands move in on whoever bets the pot four times in a row; here there is time to learn
        self.opp.cfg.fast_reads = false;
        // with a hundred big blinds or more the pot is mostly small against the stacks. How a player answers a bet of many
        // pots nobody has seen: it does not follow from its answers to usual ones
        self.learner = Some(crate::learner::Learner::new(crate::learner::Cfg { wide: [1.5; 2], balanced: 0.7, ..Default::default() }));
        self.limit_all_ins(8.0, 2.0);
        self.pre_free = 1.0;             // from the first hand: the blueprint now and then moves in for many pots
        for s in [&mut self.flop_sizes[0], &mut self.turn_sizes.0, &mut self.river_sizes] { s.root = vec![0.33, 0.75, 1.5]; }
        // the network that says what a flop is worth beyond the tables is fitted on players with wild habits only, and takes
        // a sound or an unknown one for such a player too (two pots more in a limped pot): with it no hand is ever folded
        // before the flop, and most are limped. What is learned of a player still counts, before the flop and after it
        self.edge_share = 0.0;
    }

    /// our solves without all ins of more than so many pots, before the flop and after it; before it we then move in only
    /// with hands that balanced play moves in with (`preflop::Real::most`)
    pub fn limit_all_ins(&mut self, before: f32, after: f64) {
        self.pre_most = before;
        for s in self.flop_sizes.iter_mut().chain([&mut self.turn_sizes.0, &mut self.turn_sizes.1, &mut self.river_sizes]) { s.cap = after; }
    }

    /// whether to move in here, after the flop, is more than that limit; the other can lose no more than its own stack
    pub(super) fn too_large(&self, s: &Spot) -> bool {
        let most = [&self.flop_sizes[0], &self.turn_sizes.0, &self.river_sizes][s.street - 1].cap;
        (s.max_raise.min(s.opp_bet + s.opp_stack) - s.opp_bet) as f64 > most * (s.pot + s.to_call) as f64
    }

    /// Shared tournament preset for the arena and local benchmarks.
    /// Zero selects the V8 baseline.
    pub fn configure_chipzen(&mut self, mask: u8) {
        self.exploit = true;
        self.resolve = true;
        // bot matches are elimination: re-solves, all-in calls and answers to preflop shoves can score a hand by the chance
        // of winning the match (hucore::risk), as a favourite would (k = 1: 62% from even stacks). That pays only against a
        // clearly weak opponent: against a balanced one as strong as us it lost (38% of matches, 52% playing for chips).
        // So k is scaled by how clearly unbalanced their folding is (OppModel::unbalanced: none until the
        // counts show it), and to none against one who raises most hands preflop or bets most hands when checked to; against
        // a shover all ins use at least 1.5 (Policy::vs_shover). Elimination sims: 70% of matches against the
        // sparring pool (v6: 68%), 50% against the balanced bot (v6: 38%)
        // turn decisions re-solved too (2 s, like the river's: about 1 s of compute on half a CPU), and our range
        // after a re-solved decision taken from the solve
        self.turn = true;
        self.carry = true;
        // the river re-solve as first deployed: the faster solver converges further, yet played worse head to head
        self.river_fast = false;
        // facing an all in on the flop or turn: call or fold from a small game solved with their range from before
        // the all in (LBR's winnings 404 -> 185 bb/100)
        self.shove = true;
        self.risk_k = 1.0;
        self.opp.cfg.risk_dev = true;
        self.opp.cfg.risk_aggr = true;
        self.vs_shover = true;
        // facing the bet of one who bets most hands when checked to: call every hand the price allows against a wide
        // range, their betting rate read with half the prior (cash against the lag sparring bot: +22 -> +71 bb/100)
        self.opp.cfg.wide_call = true;
        self.opp.cfg.aggr_prior = 5.0;
        self.opp.cfg.fast_reads = true;
        self.flop_defense = true;
        self.v9 = mask;
    }

    pub(super) fn active(&self, bit: u8) -> bool {
        self.v9 & bit != 0 && self.exploit
    }

    // A Bayesian reach update uses a mixture likelihood. For a very frequent
    // action an increasing fraction of the range acts independently of strength.
    // Rare bets get a small value tilt, with a separate read for raises.
    pub(super) fn likelihood(&self, a: &HAct, facing: bool, other: f64) -> (f32, f32, f32) {
        let m = &self.opp;
        let ag = matches!(a.kind, AKind::Raise | AKind::AllIn);
        let size = (a.total - other) / (2.0 * other).max(1e-6);
        let (k, n, center) = if a.street == 0 {
            if !ag && !facing && a.player == 1 {
                (m.limps, m.buttons, 0.36)
            } else if ag && a.player == 1 && other <= 1.0 && (a.total - 2.0).abs() < 0.01 {
                (m.min_open, m.buttons, 0.30)
            } else if ag {
                (m.pre_raises, m.pre_acts, 0.30)
            } else {
                return (0.0, 0.0, 0.0);
            }
        } else if facing {
            if ag {
                (m.raised_vs_bet, m.faced_bets, 0.10)
            } else {
                (m.faced_bets - m.folded_to_bet - m.raised_vs_bet, m.faced_bets, 0.47)
            }
        } else {
            let i = a.street - 1;
            if ag {
                (m.street_bets[i], m.street_free[i], 0.40)
            } else {
                (m.street_free[i] - m.street_bets[i], m.street_free[i], 0.60)
            }
        };
        if n < 6 {
            return (0.0, 0.0, 0.0);
        }
        let rate = (k as f64 + 7.0 * center) / (n as f64 + 7.0);
        let wide = ((rate - center - 0.12) / (1.0 - center)).clamp(0.0, 0.30);
        let narrow = if ag {
            ((center - rate - 0.08) * 1.5).max(0.0)
        } else {
            0.0
        };
        let mut tilt = narrow;
        if a.street > 0 && ag {
            let shown = if a.street == 3 {
                m.river_bet_beat_sized(size, 0.55)
            } else if facing {
                m.raise_beat(0.55)
            } else {
                None
            };
            if let Some((weak, conf)) = shown {
                tilt += (0.30 - weak) * conf;
            }
        }
        // The prior probability of this size is shared by all hands.
        let flat = rate
            * if ag && size >= 1.8 {
                0.10
            } else if ag {
                0.33
            } else {
                1.0
            };
        (wide as f32, flat as f32, tilt.clamp(-0.35, 0.5) as f32)
    }

    pub(super) fn river_locks(&self, nodes: &[SNode], b: &Board, me: usize) -> Option<Vec<Vec<f32>>> {
        if !self.active(LOCK) || self.opp.faced_bets < 8 {
            return None;
        }
        let mut rows = vec![vec![]; nodes.len()];
        let mut any = false;
        for (i, node) in nodes.iter().enumerate() {
            if node.player == me || !node.acts.starts_with(&[SAct::Fold, SAct::Call]) {
                continue;
            }
            let paid = node.c[1 - me];
            let size = (node.c[me] - paid) / (2.0 * paid).max(1.0);
            let bucket = crate::opponent::size_bucket(size);
            if self.opp.faced_sz[bucket] < 8 {
                continue;
            }
            let delta = self.opp.fold_rate_sz(bucket) - [0.30, 0.42, 0.55, 0.66][bucket];
            let w = delta.signum() * ((delta.abs() - 0.075) * 1.3).clamp(0.0, 0.30);
            if w == 0.0 {
                continue;
            }
            any = true;
            rows[i] = (0..b.nv)
                .map(|h| {
                    let strength = (b.gs[h] as f64 + b.ge[h] as f64) / (2.0 * b.nv as f64);
                    let scale = if w > 0.0 {
                        (0.90 - strength) * 3.0
                    } else {
                        (strength - 0.12) * 3.0
                    };
                    (w * scale.clamp(0.0, 1.0)) as f32
                })
                .collect();
        }
        any.then_some(rows)
    }

    pub(super) fn pre_sizes(&self, s: &Spot, p: &mut [f32; 4], eq: f64) {
        let m = &self.opp;
        if s.button || s.eff_bb() < 15.0 || m.buttons < 5 {
            return;
        }
        if s.raises == 0 && s.to_call == 0 && m.limps * 3 >= m.buttons * 2 {
            let fold = (m.limp_fold as f64 + 1.5) / (m.limp_faced_iso as f64 + 4.0);
            let shift = if eq >= 0.55 {
                0.42
            } else {
                ((fold - 0.46) * 1.4).clamp(0.0, 0.36)
            };
            let mass = p[1] * shift as f32;
            p[1] -= mass;
            p[2] += mass;
        } else if s.raises == 1 && s.opp_bet == 2 * s.bb && m.min_open * 2 >= m.buttons && eq >= 0.39 {
            let mass = p[0] * 0.45;
            p[0] -= mass;
            p[1] += mass;
        }
    }

    pub(super) fn timed(&self, s: &Spot, base: Duration) -> Duration {
        // Do not shorten an already small budget. On short clocks the
        // turn solver may otherwise miss its minimum iteration count.
        if !self.active(CLOCK) || base < Duration::from_millis(250) {
            return base;
        }
        let pot_bb = s.pot as f64 / s.bb.max(1) as f64;
        let weight = if pot_bb >= 18.0 || s.raises >= 2 || s.to_call >= s.my_stack {
            1.0
        } else if pot_bb >= 7.0 {
            0.78
        } else {
            0.55
        };
        base.mul_f64(weight)
    }
}

pub(super) fn update(base: f32, strength: f64, (share, flat, tilt): (f32, f32, f32)) -> f32 {
    ((base * (1.0 - share) + flat * share) * (1.0 + tilt * (2.0 * strength as f32 - 1.0))).clamp(0.0, 1.0)
}

impl Policy {
    // Concentrate work on 3-bet pots and large bets. Mix into the blueprint
    // only when the sampled game has completed several full board passes.
    pub(super) fn flop_mix(
        &self,
        s: &Spot,
        bi: usize,
        path: &[(Pos, usize)],
        sizes: &[f64; 6],
        p: &mut [f32; 6],
    ) -> bool {
        if !self.active(FLOP)
            || s.street != 1
            || s.board.len() != 3
            || s.opp_stack == 0
            || s.to_call >= s.my_stack
            || (s.pot < 14 * s.bb && s.raises < 2)
        {
            return false;
        }
        let start = crate::clock::Instant::now();
        let budget = self.timed(s, self.turn_budget).min(Duration::from_millis(900));
        if budget < Duration::from_millis(15) {
            return false;
        }
        let Some((rr, keep)) = self.solve_ranges(bi, s, path) else {
            return false;
        };
        let ours = hand_index(s.hole.0, s.hole.1);
        let seed = self.rng;
        let mut first = Sizes::turn();
        first.cap = 2.5;
        let mut last = Sizes::river();
        last.cap = 2.5;
        let mut game = TurnGame::sampled(&s.board, &Self::spec(s), s.bb as f64, &first, &last, &|h| keep[h], seed, true);
        if game.pos[ours] < 0 || game.solver_bytes() > self.turn_mem_max || start.elapsed() >= budget {
            return false;
        }
        game.risk = self.risk(s);
        let mut r = rr.map(|v| game.ts.hidx.iter().map(|&h| v[h as usize]).collect::<Vec<_>>());
        let mine = game.pos[ours] as usize;
        r[s.me][mine] = r[s.me][mine].max(1e-5);
        let solver = turn::solve_run(
            &game,
            [&r[0], &r[1]],
            7,
            0,
            320,
            budget.saturating_sub(start.elapsed()),
            seed.rotate_left(17),
        );
        if solver.it < 56 {
            return false;
        }
        let root = solver.root(&game);
        let mut q = [0.0; 6];
        for (a, &prob) in game.nodes[0].acts.iter().zip(&root[mine]) {
            let index = match a {
                SAct::Fold => 0,
                SAct::Call | SAct::Check => 1,
                SAct::Raise(to) => {
                    let x = (to - s.opp_bet as f64) / (s.pot + s.to_call).max(1) as f64;
                    let Some(j) = (2..6)
                        .filter(|&j| sizes[j] > 0.0)
                        .min_by(|&a, &b| (sizes[a] - x).abs().total_cmp(&(sizes[b] - x).abs()))
                    else {
                        continue;
                    };
                    if (sizes[j] - x).abs() > 0.08 * x.max(0.5) {
                        continue;
                    }
                    j
                }
            };
            q[index] += prob;
        }
        let sum: f32 = q.iter().sum();
        let old: f32 = p.iter().sum();
        if sum < 0.75 || old <= 0.0 {
            return false;
        }
        // With no clear reads preserve the full-game strategy on standard
        // lines. Larger deviations from the trained sizes warrant a larger mix.
        let unusual = s
            .hist
            .iter()
            .any(|a| a.player != s.me && a.street == 0 && a.kind == AKind::Raise && a.total > 3.0 && a.total < 7.0);
        let mix = if unusual || self.opp.unbalanced() > 0.45 {
            0.30
        } else {
            0.14
        };
        for i in 0..6 {
            p[i] = p[i] * (1.0 - mix) / old + mix * q[i] / sum;
        }
        true
    }
}

include!("curves.rs");
impl Policy {
    pub(super) fn match_risk(&self, share: f64) -> f64 {
        let base = self.risk_now();
        if !self.active(VALUE) || self.opp.hands < 5 || base <= 0.0 {
            return base;
        }
        let x = (share * 5.0 - 0.5).clamp(0.0, 4.0);
        let i = x.floor() as usize;
        let weights = self.opp.styles();
        let mut k = base;
        for j in 1..6 {
            let row = CURVES[j];
            let approx = row[i] + (row[(i + 1).min(4)] - row[i]) * (x - i as f64);
            k += 0.4 * weights[j] * (approx * self.risk_k - base);
        }
        k.clamp(0.0, 1.5 * base)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resolve::solve_locked;

    #[test]
    fn wide_bets_keep_unexpected_hands_live() {
        let mut p = Policy::new(vec![], 1);
        let a = HAct {
            player: 1,
            street: 1,
            kind: AKind::Raise,
            total: 6.0,
        };
        let prior = p.likelihood(&a, false, 3.0);
        assert_eq!(update(0.0, 0.1, prior), 0.0);
        p.opp.street_free[0] = 18;
        p.opp.street_bets[0] = 17;
        let read = p.likelihood(&a, false, 3.0);
        assert!(update(0.0, 0.1, read) > 0.0);
        assert!(update(0.9, 0.9, read) < 0.9);
        p.opp.street_bets[0] = 1;
        let tight = p.likelihood(&a, false, 3.0);
        assert!(update(0.5, 0.9, tight) > update(0.5, 0.1, tight));
    }

    #[test]
    fn capped_lock_only_shifts_opponent_and_preserves_mass() {
        let mut p = Policy::new(vec![], 1);
        p.v9 = ALL;
        let b = Board::new(&[1, 14, 27, 40, 7]);
        let spec = Spec {
            to_act: 0,
            c: [50.0; 2],
            bets: [0.0; 2],
            stack: [120.0; 2],
            opp_acted: true,
            min_raise: 10.0,
            last_inc: 10.0,
            raises: 0,
        };
        let nodes = build(&spec);
        assert!(p.river_locks(&nodes, &b, 0).is_none());
        p.opp.faced_bets = 24;
        p.opp.faced_sz = [12, 12, 0, 0];
        p.opp.folded_sz = [12, 12, 0, 0];
        let locks = p.river_locks(&nodes, &b, 0).unwrap();
        assert!(locks[0].is_empty());
        let i = locks.iter().position(|w| !w.is_empty()).unwrap();
        assert_eq!(nodes[i].player, 1);
        let weakest = b.order[0] as usize;
        assert!(locks[i][weakest] > 0.0 && locks[i][weakest] <= 0.30);
        assert_eq!(locks[i][*b.order.last().unwrap() as usize], 0.0);
        let r = vec![1.0; b.nv];
        let (avg, _) = solve_locked(&nodes, &b, [&r, &r], 1, Duration::ZERO, &Risk::default(), Some(&locks));
        let k = nodes[i].acts.len();
        assert!(avg[i][k * weakest] > 1.0 / k as f32);
        for row in avg[i].chunks_exact(k) {
            assert!((row.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        }
    }

    #[test]
    fn short_histories_do_not_change_risk() {
        let mut p = Policy::new(vec![], 1);
        p.v9 = ALL;
        p.risk_k = 1.0;
        assert_eq!(p.match_risk(0.35), p.risk_now());
        p.opp.hands = 25;
        p.opp.pre_acts = 25;
        p.opp.pre_raises = 1;
        p.opp.faced_bets = 15;
        p.opp.folded_to_bet = 13;
        assert!(p.match_risk(0.15) < p.match_risk(0.70));
    }
}
