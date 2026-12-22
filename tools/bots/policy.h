// What a player sees, as a row of a table: before the flop its style, position, what has happened, the stacks and its
// starting hand; after it the kind of pot, the players, who led, the bet it faces, the stacks, the board and its hand.
// js/strategy.js finds the same rows in the game (tests/strategy.test.js plays hands of hands.cpp through both).
// Then the five actions, the six styles, and rough imitations of people.
#pragma once
#include "game.h"

// ---- the styles ----
const int NSTYLE = 7, NT = 5;
struct Style {
  const char *name;
  float open, big;            // the usual and the large first raise, in big blinds; big 0: has only one
  float plays, raises, limps; // the share of hands it is meant to play, to raise, and to just call the blind with
  float bigs;                 // the share of its first raises that should be large; 0: as it likes
  int kind;                   // how the others see it (Seats::kind)
  int temper;                 // how it plays after the flop (TEMPER)
  float bPlay, bRaise, bLimp, bBig; // the small bonuses, in big blinds, that keep it so (train.cpp adjusts them)
};
// 0 is a person who learns too; then the bots, in their seats
static Style STYLE[NSTYLE] = {
    {"you", 2.5f, 5.0f, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
    {"Joe", 12.5f, 25.f, .275f, .20f, .00f, .20f, 4, 1, .2f, .6f, -.3f, 0},
    {"sc", 2.5f, 0, .175f, .045f, .09f, 0, 2, 2, -.4f, -.5f, .3f, 0},
    {"ST", 3.5f, 6.0f, .28f, .165f, .07f, 0, 4, 0, .1f, .4f, -.05f, 0},
    {"Turing", 2.5f, 5.0f, .25f, .195f, .00f, 0, 0, 0, 0, .5f, -.3f, 0},
    {"Kmetsch", 3.0f, 0, .18f, .145f, .00f, 0, 0, 0, -.4f, .5f, -.3f, 0},
    {"dwan", 3.0f, 6.0f, .365f, .28f, .00f, 0, 4, 1, .4f, .7f, -.3f, 0},
};
// after the flop: the share of its actions that should be bets and raises, how much larger than usual its bets are, and
// the bonus for a bet, in pots, that keeps it so
struct Temper {
  float bets, size, bBet;
};
enum { PLAIN, FIERCE, CALM };
static Temper TEMPER[3] = {{0, 1, 0}, {.37f, 1.25f, .04f}, {.19f, 1, -.04f}};
// what is known about the seats of a hand
struct Seats {
  int8_t style[7];
  u8 kind[7]; // how a seat plays, as everyone can see it: 0 like anyone, 1 calls too much, 2 tight and timid, 3 bets
              // everything, 4 loose and aggressive
  int human;  // the person's seat, -1 none
  u8 raised, limped; // one bit per seat: raised before the flop, just called the blind
};

// ---- the rows ----
const int NPOS = 8, NBEFORE = 207, NDEPTH = 5;
const int PRE[6] = {NSTYLE, NT, NPOS, NBEFORE, NDEPTH, 169}; // the classes of a row before the flop
const int NWHO = NT + 3; // the rival's kind for a plain player; a fierce one only asks who calls too much, a calm one nothing
const int POST[10] = {NWHO, 4, 3, 3, 4, 12, 6, 2, TX, HB};   // and on each street after it
template <int N> constexpr size_t product(const int (&a)[N]) {
  size_t x = 1;
  for (int k = 0; k < N; k++) x *= a[k];
  return x;
}
const size_t PRE_ROWS = product(PRE), POST_ROWS = product(POST);
template <int N> static inline size_t rowOf(const int (&sizes)[N], const int (&classes)[N]) {
  size_t row = 0;
  for (int k = 0; k < N; k++) row = row * sizes[k] + classes[k];
  return row;
}
// who acts first after the flop: 0
static inline int orderOf(const St &s, int i) {
  const int k = i - s.dealer - 1;
  return k < 0 ? k + s.n : k;
}
// before the flop: 0 the button, 1-4 seats before it, 5 and 6 the blinds, 7 the small blind heads up
static inline int positionOf(const St &s, int i) {
  if (i == s.bb) return 6;
  if (i == s.sb) return s.n == 2 ? 7 : 5;
  const int d = s.dealer - i;
  return std::min(4, d < 0 ? d + s.n : d);
}
static const int GROUP[NPOS] = {2, 1, 1, 0, 0, 3, 4, 3}; // a raiser's position, more roughly
// the kind of the one who matters most: whoever bet or raised, else the person, else the only one left
static inline int kindSeen(const St &s, const Seats &x, int i) {
  if (s.raises >= (s.street ? 1 : 2) && s.curAgg >= 0) return s.curAgg == i ? 0 : x.kind[s.curAgg];
  if (x.human >= 0 && x.human != i && (s.live >> x.human & 1)) return x.kind[x.human];
  const int others = s.live & ~(1 << i);
  return popc(others) == 1 ? x.kind[__builtin_ctz(others)] : 0;
}
static inline int whoAt(const St &s, const Seats &x, int i) {
  const int kind = kindSeen(s, x, i), temper = STYLE[x.style[i]].temper;
  return temper == PLAIN ? kind : temper == FIERCE ? NT + (kind == 1) : NT + 2;
}
static inline size_t preRow(const St &s, const Seats &x, int i, const Deal &d) {
  int before;
  if (s.raises <= 1) before = std::min<int>(s.limpers, 2);
  else if (s.raises == 2) {
    const int size = binOf(s.cur, {3.3f, 6.5f, 16.f, 30.f}), callers = std::min<int>(s.callers, 2);
    before = 3 + ((GROUP[positionOf(s, s.curAgg)] * 5 + size) * 3 + callers) * 2 + (s.vp >> i & 1);
  } else if (s.raises == 3) {
    const int part = x.raised >> i & 1 ? 2 : s.vp >> i & 1; // raised before, called before, neither
    const bool last = orderOf(s, i) > orderOf(s, s.curAgg);
    before = 153 + ((part * 4 + binOf(s.cur, {10.f, 25.f, 50.f})) * 2 + last) * 2 + (s.callers > 0);
  } else before = 201 + (x.raised >> i & 1) * 3 + binOf(s.cur, {25.f, 50.f});
  const float depth = std::min(s.bet[i] + s.stack[i], coverTo(s, i));
  // once there has been a second raise every style plays the same, and all learn together
  return rowOf(PRE, {s.raises <= 2 ? x.style[i] : 0, kindSeen(s, x, i), positionOf(s, i), before, binOf(depth, {12.f, 25.f, 60.f, 150.f}), d.start[i]});
}
struct View { // after the flop: the row, and the plain numbers the networks get besides
  size_t row;
  float size, spr, odds;
};
static inline View postView(const St &s, const Seats &x, int i, Deal &d) {
  View v;
  const int me = orderOf(s, i), a = s.prevAgg;
  bool before = false, after = false;
  float most = 0;
  for (int j = 0; j < s.n; j++)
    if (j != i && s.can(j)) {
      (orderOf(s, j) < me ? before : after) = true;
      most = std::max(most, s.bet[j] + s.stack[j]);
    }
  const float toCall = std::min(std::max(0.f, s.cur - s.bet[i]), s.stack[i]);
  const float behind = std::min(s.stack[i] - toCall, std::max(0.f, most - std::max(s.cur, s.bet[i])));
  float share = 0; // each pot is won up to what I have put in, from everyone
  for (int j = 0; j < s.n; j++) share += std::min(s.tot[j], s.tot[i] + toCall);
  v.size = toCall > EPS ? toCall / std::max(.01f, s.pot - toCall) : 0; // the bet as a share of the pot before it
  v.spr = behind / std::max(.01f, s.pot + toCall);                    // the stacks still to play for, in pots
  v.odds = toCall > EPS ? toCall / (share + toCall) : 0;
  const bool final = toCall > EPS && behind <= EPS; // calling ends the betting
  const int facing = final              ? 8 + binOf(v.odds, {.18f, .27f, .36f})
                     : toCall <= EPS    ? 0
                     : s.raises <= 1    ? 1 + binOf(v.size, {.45f, .9f, 1.6f})
                     : s.raises == 2    ? 5 + (v.size > .75f)
                                        : 7;
  // the flop: has the bet been called; the turn: was the flop raised, or checked round though I had raised before it;
  // the river: did the flop have a bet
  const bool past = s.street == 1 ? s.callers > 0 : s.street == 2 && !s.flopBets ? s.pfAgg == i : s.flopBets >= (s.street == 2 ? 2 : 1);
  v.row = rowOf(POST, {
                          whoAt(s, x, i),
                          binOf(s.pfCur, {1.05f, 6.5f, 16.f}),
                          std::min(popc(s.live) - 2, 2),
                          !after ? 2 : before,
                          a < 0 || !(s.live >> a & 1) ? 0 : a == i ? 1 : orderOf(s, a) > me ? 2 : 3,
                          facing,
                          final ? 0 : binOf(v.spr, {.35f, 1.f, 2.5f, 6.f, 14.f}),
                          past,
                          boardOf(d, s.street - 1),
                          handOf(d, i, s.street - 1),
                      });
  return v;
}
static inline size_t rowAt(const St &s, const Seats &x, int i, Deal &d) {
  return s.street ? postView(s, x, i, d).row : preRow(s, x, i, d);
}

// ---- the actions ----
// 0 fold or check, 1 call (or the smallest bet), 2 and 3 bets and raises, 4 all in. → which there are, as bits; `to`:
// the bet each makes.
static inline int choices(const St &s, const Seats &x, int i, float to[NS]) {
  const float toCall = std::max(0.f, s.cur - s.bet[i]);
  const bool facing = toCall > EPS;
  const Style &y = STYLE[x.style[i]];
  int m = facing ? 3 : 1;
  bool all = false;
  for (int a = 0; a < NS; a++) to[a] = 0;
  if (!canRaise(s, i)) return m;
  const float most = maxTo(s, i), least = s.cur + s.minr;
  auto add = [&](int a, float x, float room) {
    if (x < room) m |= 1 << a, to[a] = std::max(x, least);
    else all = true;
  };
  if (s.street == 0) {
    const float room = .55f * most;
    if (s.raises <= 1) {
      if (i != s.sb && facing && x.style[i] && !y.limps) m &= ~2; // only sc and ST ever just call the blind
      add(2, i == s.bb ? std::max(4.f, y.open + s.limpers) : y.open + (i == s.sb && s.n > 2 ? .5f : 0) + s.limpers, room);
      if (y.big && y.big + 1.5f * s.limpers < room) add(3, y.big + 1.5f * s.limpers, room);
      all |= most <= 20.f;
    } else if (s.raises == 2) {
      const float to3 = s.cur * (orderOf(s, i) > orderOf(s, s.curAgg) ? 3.f : 3.8f) + s.callers * s.cur;
      add(2, to3, room);
      if (y.big && to3 * 1.5f < room) add(3, to3 * 1.5f, room);
      all |= most <= 40.f; // deeper than that all in only where an ordinary raise would be most of the stack
    } else {
      if (s.raises == 3) add(2, s.cur * 2.3f + s.callers * s.cur, room);
      all |= s.raises > 3 || most <= 8 * s.cur;
    }
  } else {
    const float behind = most - std::max(s.cur, s.bet[i]), pot = s.pot + toCall, room = s.cur + .6f * behind;
    if (!facing) {
      const float size = TEMPER[y.temper].size * pot;
      add(1, s.cur + std::max(1.f, .33f * size), room);
      add(2, s.cur + std::max(1.f, .75f * size), room);
      if (popc(s.live) < 4 || s.street > 1) add(3, s.cur + std::max(1.f, 1.25f * size), room);
      all |= behind <= 2.2f * pot;
    } else {
      if (s.raises <= 2) {
        add(2, s.cur + std::max(s.minr, .55f * pot), room);
        add(3, s.cur + std::max(s.minr, 1.1f * pot), room);
      }
      all |= s.raises >= 3 || behind <= 2.5f * pot;
    }
  }
  if (all) m |= 16, to[4] = most;
  return m;
}
static inline void act(St &s, Seats &x, int i, int type, float to) {
  const int raises = s.raises, limpers = s.limpers;
  apply(s, i, type, to);
  if (s.street == 0 && s.raises > raises) x.raised |= 1 << i;
  if (s.limpers > limpers) x.limped |= 1 << i;
}
static inline void play(St &s, Seats &x, int i, int a, const float to[NS]) {
  const bool facing = s.cur - s.bet[i] > EPS;
  if (a == 0) act(s, x, i, facing ? FOLD : CALL, 0);
  else if (a == 1 && facing) act(s, x, i, CALL, 0);
  else act(s, x, i, RAISE, to[a]);
}

// ---- people, roughly ----
// Every hand draws its own version of one of five kinds: how many hands one raises first in, and calls with; how good a
// hand has to be to call a bet, and how much better a bigger one; how often one bets without much, and with a strong
// hand; how large the bets are. One in ten also goes all in, before the flop with a share of all hands or later
// instead of an ordinary bet; of those who bet everything, one in three.
struct Person {
  int kind;
  float raises, calls, need, more, bluff, value;
  float size = 1, shove = 0, over = 0;
};
static inline Person person(int kind, Rng &r) {
  static const float RANGE[5][6][2] = {
      {{.17f, .32f}, {.12f, .22f}, {.58f, .68f}, {.10f, .20f}, {.10f, .30f}, {.60f, .85f}}, // an ordinary regular
      {{.03f, .10f}, {.35f, .80f}, {.30f, .56f}, {.08f, .30f}, {.02f, .14f}, {.30f, .70f}}, // calls too much
      {{.06f, .14f}, {.05f, .10f}, {.74f, .84f}, {.04f, .12f}, {.00f, .06f}, {.60f, .90f}}, // folds too much
      {{.40f, .95f}, {.40f, .80f}, {.32f, .50f}, {.08f, .20f}, {.45f, .90f}, {.08f, .30f}}, // bets everything
      {{.24f, .48f}, {.14f, .24f}, {.52f, .64f}, {.10f, .20f}, {.28f, .50f}, {.70f, .92f}}, // loose and aggressive
  };
  static const float SHOVES[5][2] = {{.02f, .14f}, {.04f, .30f}, {.015f, .05f}, {.15f, 1.f}, {.06f, .32f}};
  auto in = [&](const float (&x)[2]) { return x[0] + (x[1] - x[0]) * r.f(); };
  Person p;
  p.kind = kind;
  float *trait[6] = {&p.raises, &p.calls, &p.need, &p.more, &p.bluff, &p.value};
  for (int k = 0; k < 6; k++) *trait[k] = in(RANGE[kind][k]);
  if (r.f() < .18f) p.size = 1.6f + 4.4f * r.f(), p.raises *= .4f + .6f * r.f(); // some bet large, most of them with less
  if (r.f() < (kind == 3 ? .35f : .10f)) {
    if (r.f() < .7f) p.shove = in(SHOVES[kind]);
    if (r.f() < .7f) p.over = .15f + .75f * r.f();
  }
  return p;
}
static inline void personPlays(St &s, Seats &x, int i, const Person &p, Deal &d, Rng &r) {
  enum { REGULAR, CALLER, TIMID, WILD, LOOSE };
  const float toCall = std::max(0.f, s.cur - s.bet[i]), u = r.f(), ALL = 1e9f;
  if (s.street == 0) {
    const float h = PLACE[d.start[i]]; // 0 the best starting hand, 1 the worst
    if (h < p.shove * (s.raises <= 1 ? 1.f : s.raises == 2 ? .7f : .4f) && r.f() < .9f) return act(s, x, i, RAISE, ALL);
    if (s.raises <= 1) {
      const bool late = positionOf(s, i) <= 1 || i == s.sb;
      const float open = p.kind == CALLER || p.kind == TIMID ? p.raises : p.raises * (late ? 1.35f : .8f);
      if (h < open && (p.kind != WILD || u < .8f))
        return act(s, x, i, RAISE, ((p.kind == CALLER ? 3.f + 3 * r.f() : 2.5f + r.f()) + s.limpers) * p.size);
      const bool limp = (p.kind == CALLER && (h < p.calls || u < .05f)) || (p.kind == WILD && h < p.calls);
      return act(s, x, i, limp || toCall <= EPS ? CALL : FOLD, 0);
    }
    static const float AGAIN[5] = {.045f, .025f, .02f, 0, .07f}; // raises a raise with these
    static const float PRICE[5] = {.85f, .6f, .32f, .13f, .05f}; // and calls less the more it costs
    const float again = p.kind == WILD ? (h < .06f ? 1.f : h < .5f ? p.value : .05f) : h < AGAIN[p.kind] / (s.raises - 1) ? .85f : 0;
    if (u < again && s.raises < 5) return act(s, x, i, RAISE, s.raises >= 3 ? ALL : s.cur * (2.7f + r.f()));
    const float price = p.kind == TIMID ? (s.cur <= 6.6f ? 1.f : .4f) : PRICE[binOf(s.cur, {3.6f, 6.6f, 16.f, 40.f})];
    return act(s, x, i, h < p.calls * price ? CALL : FOLD, 0);
  }
  const int q = s.street - 1, hand = handOf(d, i, q);
  const float now = d.now[i][q], size = toCall / std::max(.01f, s.pot - toCall);
  const bool draw = q < 2 && (hand & 3) >= 2;
  auto bet = [&](float f) {
    act(s, x, i, RAISE, p.over > 0 && r.f() < p.over ? ALL : s.cur + f * std::min(2.2f, p.size) * (s.pot + toCall));
  };
  if (toCall <= EPS) {
    const float strong = p.kind == CALLER ? .90f : p.kind == TIMID ? .87f : .80f;
    float often = p.bluff;
    if (now > strong) often = p.value + .1f;
    else if (p.kind == CALLER && now > .75f) often = .3f;
    else if ((p.kind == REGULAR || p.kind == LOOSE) && s.prevAgg == i && q == 0) often = p.kind == LOOSE ? .75f : .55f;
    else if (draw) often = p.bluff + .15f;
    if (p.kind == WILD) often = std::max(often, p.bluff);
    return u < often ? bet(p.kind == WILD ? .4f + r.f() : .4f + .4f * r.f()) : act(s, x, i, CALL, 0);
  }
  const float need = p.need + p.more * std::min(size, 2.f) + (s.raises >= 2 && p.kind != WILD ? .1f : 0);
  if (now > (p.kind == CALLER ? .975f : p.kind == TIMID ? .97f : .94f) && u < .6f) return bet(.7f);
  if (p.kind == WILD && u < p.value) return bet(.6f + .5f * r.f());
  if (now > need || (draw && size <= (p.kind == CALLER ? 1.2f : p.kind == TIMID ? .5f : .75f))) return act(s, x, i, CALL, 0);
  return p.kind == REGULAR && u < .03f ? act(s, x, i, RAISE, s.cur * 3) : act(s, x, i, FOLD, 0);
}
