//! At a cash table with a hundred big blinds, after some hands against a player who calls far too much: our all ins stay
//! about as large as the pot. How such a player answers one of ten or fifty pots nobody has seen, and it is not taken
//! for what it does facing usual bets.
use hucore::{blueprint::Blueprint, cards::hand_cards, game::*, past::PastHand, policy::Policy, preflop};
use std::{sync::Arc, time::Duration};

/// the bot as the browser game sets it up, from the game's file (TURING, else where it is in its repository)
fn at_a_table() -> Option<Policy> {
    let f: String = std::env::var("TURING").unwrap_or(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../js/turing/blueprints.bin").into());
    let b = std::process::Command::new("gzip").args(["-dc", &f]).output().ok()?.stdout;
    if b.is_empty() { return None; }
    let number = |at: usize| u32::from_le_bytes(b[at..at + 4].try_into().unwrap()) as usize;
    let (mut parts, mut at) = (vec![], 8);
    while at < b.len() { let n = number(at); parts.push(&b[at + 4..at + 4 + n]); at += 4 + n; }
    let count = number(4);
    let mut p = Policy::new(parts[..count].iter().map(|b| Blueprint::load(b).unwrap()).collect(), 7);
    p.configure_v11_cash();
    p.pre_v = Some(Arc::new(preflop::Values::load(parts[count]).unwrap()));
    p.edge = Some(Arc::new(preflop::Edge::parse(std::str::from_utf8(parts[count + 1]).unwrap()).unwrap()));
    p.budget = Duration::from_millis(1000);
    p.turn_budget = p.budget;
    Some(p)
}

/// sixty hands against a player who calls before the flop with anything, gives up one in `gives_up` of its hands to a bet on
/// the flop (0: none) and calls down with a pair
fn against_a_caller(gives_up: usize) -> Option<Policy> {
    let mut p = at_a_table()?;
    let a = |street, player, kind, total| HAct { street, player, kind, total };
    for i in 0..60usize {
        let me = i % 2;
        let o = 1 - me;
        let mut hist = if me == 1 { vec![a(0, 1, AKind::Raise, 2.5), a(0, 0, AKind::Call, 2.5)] }
                       else { vec![a(0, 1, AKind::Raise, 2.5), a(0, 0, AKind::Raise, 7.5), a(0, 1, AKind::Call, 7.5)] };
        let mut c = hist.last().unwrap().total;
        let stays = gives_up == 0 || i / 2 % gives_up > 0;
        for street in 1..4 {
            if me == 1 { hist.push(a(street, 0, AKind::Check, c)); }
            let to = 2.0 * c;
            hist.push(a(street, me, AKind::Raise, to));
            hist.push(a(street, o, if stays { AKind::Call } else { AKind::Fold }, if stays { to } else { c }));
            if !stays { break; }
            c = to;
        }
        // a pair of sevens, nines, kings or aces with a small card, on king, nine, seven, deuce, ace (cards: rank + 13 * suit)
        let shown = [(13 + 5, 2), (13 + 7, 3), (13 + 11, 4), (13 + 12, 3)][i / 4 % 4];
        let board = vec![11, 26 + 7, 39 + 5, 13, 26 + 12];
        p.observe(&PastHand { hist, me, hole: Some((9, 13 + 9)), shown: stays.then_some(shown), board: if stays { board } else { board[..3].to_vec() }, eff: 100.0 });
    }
    Some(p)
}

/// how large an all in is, in pots after a call
fn pots(s: &Spot) -> f64 { (s.max_raise - s.opp_bet) as f64 / (s.pot + s.to_call) as f64 }

#[test]
fn first_in_it_raises_and_does_not_move_in() {
    let Some(mut p) = against_a_caller(2) else { return };
    let mut all = vec![];
    for h in (0..1326).step_by(5) {
        let s = Spot { hole: hand_cards(h), board: vec![], street: 0, pot: 150, to_call: 50, my_stack: 9950, opp_stack: 9900, my_bet: 50, opp_bet: 100, min_raise: 200, max_raise: 10000,
                       bb: 100, button: true, can_raise: true, raises: 0, opp_aggr: 0, my_aggr_last: false, start_eff: 10000, me: 1, contrib: [1.0, 0.5], hist: vec![] };
        p.begin_hand();
        if p.decide(&s) == Some(Decision::RaiseTo(10000)) { all.push(h); }
        assert_eq!(p.last_src, "presolve", "it knows nothing of the player");
    }
    assert!(all.is_empty(), "opens all in for {:.0} pots with {} of 266 hands", 49.5, all.len());
}

#[test]
fn after_the_flop_it_bets_and_raises_in_proportion_to_the_pot() {
    let Some(mut p) = against_a_caller(0) else { return };
    let mut wild = vec![];
    // limped or raised to two and a half big blinds, then checked to us: a pair or better on the flop
    for (hole, board, paid) in [((10, 7), [23, 34, 0], 1), ((13 + 9, 7), [20, 1, 39], 1), ((8, 21), [18, 0, 36], 1), ((10, 36), [23, 26, 5], 2), ((5, 44), [18, 45, 6], 2), ((12, 24), [25, 7, 28], 2)] {
        let (to, bb) = (if paid == 1 { 100 } else { 250 }, 100);
        let hist = if paid == 1 { vec![(0, 1, AKind::Call, 1.0), (0, 0, AKind::Check, 1.0)] } else { vec![(0, 1, AKind::Raise, 2.5), (0, 0, AKind::Call, 2.5)] };
        let c = to as f64 / 100.0;
        let hist = hist.into_iter().chain([(1, 0, AKind::Check, c)]).map(|(street, player, kind, total)| HAct { street, player, kind, total }).collect();
        let s = Spot { hole, board: board.to_vec(), street: 1, pot: 2 * to, to_call: 0, my_stack: 10000 - to, opp_stack: 10000 - to, my_bet: 0, opp_bet: 0, min_raise: bb, max_raise: 10000 - to,
                       bb, button: true, can_raise: true, raises: 0, opp_aggr: 0, my_aggr_last: paid == 2, start_eff: 10000, me: 1, contrib: [c, c], hist };
        for _ in 0..2 {
            p.begin_hand();
            let d = p.decide(&s).unwrap();
            assert_eq!(p.last_src, "flop", "not solved");
            if d == Decision::RaiseTo(s.max_raise) { wild.push((hole, board, pots(&s))); }
        }
    }
    assert!(wild.is_empty(), "all in (our cards, the flop, pots): {wild:.1?}");
}

#[test]
fn a_player_who_bets_the_pot_again_and_again_is_not_met_with_all_ins() {
    let Some(mut p) = at_a_table() else { return };
    // three hands: it raises to three big blinds, then bets the pot on the flop and the turn
    let a = |street, player, kind, total| HAct { street, player, kind, total };
    for _ in 0..3 {
        let hist = vec![a(0, 1, AKind::Raise, 3.0), a(0, 0, AKind::Call, 3.0), a(1, 0, AKind::Check, 3.0), a(1, 1, AKind::Raise, 9.0), a(1, 0, AKind::Call, 9.0),
                        a(2, 0, AKind::Check, 9.0), a(2, 1, AKind::Raise, 27.0), a(2, 0, AKind::Fold, 9.0)];
        p.observe(&PastHand { hist, me: 0, hole: Some((9, 13 + 5)), shown: None, board: vec![11, 26 + 7, 39 + 5, 13], eff: 100.0 });
    }
    // now again, and we hold a pair of queens or jacks: first to act on the flop, and facing its bet
    let mut wild = vec![];
    for (hole, board) in [((23, 8), [10, 34, 5]), ((9, 14), [35, 6, 41]), ((10, 21), [36, 45, 2])] {
        for bet in [0i64, 600] {
            let mut hist = vec![a(0, 1, AKind::Raise, 3.0), a(0, 0, AKind::Call, 3.0)];
            if bet > 0 { hist.extend([a(1, 0, AKind::Check, 3.0), a(1, 1, AKind::Raise, 9.0)]); }
            let s = Spot { hole, board: board.to_vec(), street: 1, pot: 600 + bet, to_call: bet, my_stack: 9700, opp_stack: 9700 - bet, my_bet: 0, opp_bet: bet, min_raise: (2 * bet).max(100), max_raise: 9700,
                           bb: 100, button: false, can_raise: true, raises: (bet > 0) as u32, opp_aggr: 1, my_aggr_last: false, start_eff: 10000, me: 0, contrib: [3.0, 3.0 + bet as f64 / 100.0], hist };
            p.begin_hand();
            if p.decide(&s) == Some(Decision::RaiseTo(9700)) { wild.push((hole, bet, pots(&s), p.last_src)); }
        }
    }
    assert!(wild.is_empty(), "all in (our cards, the bet we face, pots, why): {wild:.1?}");
}

/// the worst hands are not worth a raise's price, nor is a flop with them worth much more against someone unknown
#[test]
fn a_strangers_raise_is_not_called_with_every_hand() {
    let Some(mut p) = at_a_table() else { return };
    let a = |street, player, kind, total| HAct { street, player, kind, total };
    let (mut folds, mut worst, mut n) = (0, 0, 0);
    for h in 0..1326 {
        let hole = hand_cards(h);
        let (x, y) = (hole.0 % 13, hole.1 % 13);
        // seven, eight or nine with a deuce or a trey, offsuit
        let bad = x.min(y) < 2 && (5..8).contains(&x.max(y)) && hole.0 / 13 != hole.1 / 13;
        if h % 5 != 0 && !bad { continue; }
        let s = Spot { hole, board: vec![], street: 0, pot: 350, to_call: 150, my_stack: 9900, opp_stack: 9750, my_bet: 100, opp_bet: 250, min_raise: 400, max_raise: 10000,
                       bb: 100, button: false, can_raise: true, raises: 1, opp_aggr: 1, my_aggr_last: false, start_eff: 10000, me: 0, contrib: [1.0, 2.5], hist: vec![a(0, 1, AKind::Raise, 2.5)] };
        p.begin_hand();
        let fold = p.decide(&s) == Some(Decision::Fold);
        if h % 5 == 0 { n += 1; folds += fold as usize; }
        if bad { worst += !fold as usize; }
    }
    assert!(folds * 100 > 15 * n && folds * 100 < 50 * n, "folds {folds} of {n} hands; balanced play a third");
    assert!(worst < 36, "plays {worst} of the 72 worst hands");
}

/// whoever the opponent, at any point before the flop and with any stack but a short one: about as often as balanced play,
/// and never for more than eight pots
#[test]
fn before_the_flop_it_moves_in_no_more_than_balanced_play() {
    use hucore::blueprint::Kid;
    let Some(p) = at_a_table() else { return };
    let values = p.pre_v.clone().unwrap();
    let mut x = 88172645463325252u64;
    let mut u = || { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x >> 40) as f32 / (1u32 << 24) as f32 };
    // someone unknown, and players with all kinds of habits, known well
    let mut players = vec![p.learner.as_ref().unwrap().mix.clone()];
    for _ in 0..8 { let mut m = hucore::learner::made_up(&mut u, 0.05); m.wide = players[0].wide; players.push(m); }
    let mut much = vec![];
    for bp in p.bps.iter().filter(|b| b.stack >= 15.0) {
        let v = values.iter().find(|v| (v.stack - bp.stack).abs() < 0.01).unwrap();
        for (who, m) in players.iter().enumerate() {
            for me in 0..2 {
                let real = preflop::Real { stack: bp.stack, path: &[], most: p.pre_most };
                let g = preflop::Game::new(bp, v, &real, &hucore::risk::Risk { me, ..Default::default() }, |_| vec![]);
                let plan = g.solve(Some((1 - me, &g.model(m), &g.free(m))), 100);
                // down the tree, with our hands that get there by balanced play
                let mut todo = vec![(0usize, String::from("first in"), vec![1f32; 169])];
                while let Some((n, path, get)) = todo.pop() {
                    let node = &bp.pre[n];
                    let ours = node.player == me;
                    let sum = |f: &dyn Fn(usize) -> f32| 100.0 * (0..169).map(|c| preflop::weight(c) * get[c] * f(c)).sum::<f32>() / (0..169).map(|c| preflop::weight(c) * get[c]).sum::<f32>().max(1e-9);
                    if ours && !matches!(node.kids[3], Kid::None) {
                        let (we, balanced) = (sum(&|c| plan[n][c][3]), sum(&|c| bp.pre_probs(n, c)[3]));
                        let to = node.c[1 - me];
                        let size = (bp.stack - to) / (2.0 * to);
                        if we > if size > 8.0 { 0.0 } else { 1.3 * balanced + 2.0 } { much.push(format!("{} big blinds, player {who}, {path}: {we:.0}% for {size:.1} pots, balanced play {balanced:.0}%", bp.stack)); }
                    }
                    for (a, name) in [(1, "call"), (2, "raise"), (3, "all in")] {
                        if let Kid::Node(k) = node.kids[a] { todo.push((k, format!("{path}, {name}"), if ours { (0..169).map(|c| get[c] * bp.pre_probs(n, c)[a]).collect() } else { get.clone() })); }
                    }
                }
            }
        }
    }
    assert!(much.is_empty(), "moves in too often:\n{}", much.join("\n"));
}

/// after the flop the blueprint itself plays where nothing is solved: on the flop against someone unknown, and on the turn
/// when the time is not enough for a solve. The same limit holds there
#[test]
fn the_blueprints_own_play_has_no_all_in_of_many_pots() {
    let Some(mut p) = at_a_table() else { return };
    (p.budget, p.turn_budget) = (Duration::ZERO, Duration::ZERO);
    let a = |street, player, kind, total| HAct { street, player, kind, total };
    let mut x = 88172645463325252u64;
    let mut u = |n: usize| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; (x >> 20) as usize % n };
    // pots that leave from two to five pots behind: the big blinds of both, and the betting before the flop
    let before = [(20.0, vec![a(0, 1, AKind::Raise, 2.5), a(0, 0, AKind::Call, 2.5)]), (45.0, vec![a(0, 1, AKind::Raise, 2.5), a(0, 0, AKind::Raise, 7.5), a(0, 1, AKind::Call, 7.5)]),
                  (100.0, vec![a(0, 1, AKind::Raise, 2.0), a(0, 0, AKind::Raise, 6.0), a(0, 1, AKind::Raise, 10.0), a(0, 0, AKind::Call, 10.0)])];
    let (mut wild, mut own) = (vec![], [0; 3]);
    for i in 0..132 {
        let mut deck: Vec<u8> = (0..52).collect();
        for k in 0..6 { let j = k + u(52 - k); deck.swap(k, j); }
        let (street, me, (stack, hist)) = (if i % 11 > 0 { 1 } else { 2 }, u(2), &before[i % 3]);
        let (hole, board, mut hist) = ((deck[0], deck[1]), deck[2..4 + street].to_vec(), hist.clone());
        let c = hist.last().unwrap().total;
        for st in 1..street { hist.extend([a(st, 0, AKind::Check, c), a(st, 1, AKind::Check, c)]); }
        // first to bet, or facing a bet of up to half the pot
        let bet = [0.0, 1.0, 0.4 * c, c][u(4)];
        if (me == 1) == (bet == 0.0) { hist.push(a(street, 0, AKind::Check, c)); }
        if bet > 0.0 { hist.push(a(street, 1 - me, AKind::Raise, c + bet)); }
        let [paid, owe, all] = [c, bet, *stack].map(|x| (x * 100.0) as i64);
        let mut contrib = [c; 2];
        contrib[1 - me] += bet;
        let s = Spot { hole, board, street, pot: 2 * paid + owe, to_call: owe, my_stack: all - paid, opp_stack: all - paid - owe, my_bet: 0, opp_bet: owe, min_raise: (2 * owe).max(100), max_raise: all - paid,
                       bb: 100, button: me == 1, can_raise: true, raises: (owe > 0) as u32, opp_aggr: 0, my_aggr_last: false, start_eff: all, me, contrib, hist };
        if pots(&s) <= 2.0 { continue; }
        for _ in 0..12 {
            p.begin_hand();
            let d = p.decide(&s);
            own[street] += (p.last_src == "post") as usize;
            if d == Some(Decision::RaiseTo(s.max_raise)) { wild.push(format!("street {street}, for {:.1} pots, facing {:.2} pots, with {hole:?} on {:?}, by {}", pots(&s), bet / 2.0 / c, s.board, p.last_src)); }
            if street == 2 { break; }
        }
    }
    assert!(own[1] > 700 && own[2] > 6, "decisions of the blueprint's on the flop and the turn: {own:?}");
    assert!(wild.is_empty(), "{} all ins: {:#?}", wild.len(), &wild[..wild.len().min(8)]);
}

/// at the table itself: with 45 big blinds, over the limp of someone unknown, and of a player who limps any two cards and
/// gives half of them up
#[test]
fn a_limp_is_not_met_with_an_all_in_of_many_pots() {
    let a = |street, player, kind, total| HAct { street, player, kind, total };
    for hands in [0usize, 60] {
        let Some(mut p) = at_a_table() else { return };
        for i in 0..hands {
            let stays = i % 4 > 1;
            let mut hist = vec![a(0, 1, AKind::Call, 1.0), a(0, 0, AKind::Raise, 4.0), if stays { a(0, 1, AKind::Call, 4.0) } else { a(0, 1, AKind::Fold, 1.0) }];
            if stays { hist.extend([a(1, 0, AKind::Raise, 8.0), a(1, 1, AKind::Fold, 4.0)]); }
            p.observe(&PastHand { hist, me: 0, hole: Some((9, 13 + 9)), shown: None, board: if stays { vec![11, 26 + 7, 39 + 5] } else { vec![] }, eff: 45.0 });
        }
        let (mut all, mut raises, mut seen) = (0, 0, [false; 169]);
        for h in 0..1326 {
            let hole = hand_cards(h);
            // one hand of each kind, for the player we know a third of them
            let c = hucore::cards::preflop_class(hole.0, hole.1);
            if std::mem::replace(&mut seen[c], true) || hands > 0 && c % 3 > 0 { continue; }
            let s = Spot { hole, board: vec![], street: 0, pot: 200, to_call: 0, my_stack: 4400, opp_stack: 4400, my_bet: 100, opp_bet: 100, min_raise: 200, max_raise: 4500,
                           bb: 100, button: false, can_raise: true, raises: 0, opp_aggr: 0, my_aggr_last: false, start_eff: 4500, me: 0, contrib: [1.0, 1.0], hist: vec![a(0, 1, AKind::Call, 1.0)] };
            p.begin_hand();
            match p.decide(&s) { Some(Decision::RaiseTo(4500)) => all += 1, Some(Decision::RaiseTo(_)) => raises += 1, _ => {} }
        }
        assert!(all == 0 && raises > 5, "after {hands} hands it moves in with {all} kinds of hands and raises less with {raises}");
    }
}
