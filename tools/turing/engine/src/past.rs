//! What the bot is told of hands that are over: each one as it was played, for learning the opponent
//! (`Policy::observe`), and what is remembered of one from earlier matches (`Policy::meet`).
use crate::game::HAct;
use crate::learner::Evidence;
use crate::opponent::OppModel;

/// one finished hand, for learning the opponent (`Policy::observe`)
#[derive(Clone, Debug, PartialEq)]
pub struct PastHand {
    pub hist: Vec<HAct>,
    pub me: usize,                  // which player we were: 0 big blind, 1 small blind / button
    pub hole: Option<(u8, u8)>,     // our cards, if known
    pub shown: Option<(u8, u8)>,    // the opponent's, if it had to show them
    pub board: Vec<u8>,             // as far as it was dealt
    pub eff: f64,                   // the smaller stack at the start, big blinds (0: unknown)
}

/// what is remembered of one opponent
pub struct Recall {
    pub model: OppModel,
    pub habits: Option<Evidence>,
    pub matches: usize,
    pub hands: usize,
    pub exact: bool,        // this very bot; else an earlier version of it, by its name (`family`)
}
impl Recall {
    pub fn of(model: OppModel) -> Recall { Recall { hands: model.hands as usize, model, habits: None, matches: 1, exact: true } }
}
