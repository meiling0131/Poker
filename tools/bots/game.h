// The game: two to seven players, any stacks, from the blinds to the river, with the rules of js/engine.js. Amounts are
// in big blinds. Then the cards of one deal, and what each hand is on each street.
#pragma once
#include "cards.h"

struct Rng { // splitmix64
  u64 s;
  explicit Rng(u64 seed = 1) : s(seed) { s = next(); } // far apart, also for seeds that are neighbours
  inline u64 next() {
    u64 z = s += 0x9E3779B97F4A7C15ull;
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
    return z ^ (z >> 31);
  }
  inline float f() { return (next() >> 40) * (1.f / 16777216.f); }
  inline int below(int n) { return (int)(((next() >> 32) * (u64)n) >> 32); }
};

// ---- a hand being played ----
const float EPS = 1e-4f;
const int NS = 5; // actions a player chooses from (policy.h, choices)
struct St {
  float stack[7], bet[7], tot[7];     // behind; put in on this street; in all
  float cur, minr, pot, pfCur;        // the bet to call, the smallest raise, the pot, what the flop cost
  u8 live, allin, acted, vp;          // one bit per seat; vp: put money in before the flop by choice
  int8_t n, street, raises, actor, dealer, sb, bb;
  int8_t curAgg, prevAgg, pfAgg;      // who bet or raised last: on this street, the one before, before the flop
  int8_t limpers, callers, flopBets;
  u8 full, seen[7];                   // full raises so far, and how many a seat had seen when it last acted: a short
                                      // all-in doesn't let those who have acted raise again
  inline bool can(int i) const { return (live & ~allin) >> i & 1; }
};
static inline int popc(int m) { return __builtin_popcount(m); }

static inline int nextActor(const St &s, int from) {
  const int can = s.live & ~s.allin;
  if (!can || (popc(can) == 1 && s.bet[__builtin_ctz(can)] >= s.cur - EPS)) return -1;
  for (int k = 1; k <= s.n; k++) {
    const int i = (from + k) % s.n;
    if ((can >> i & 1) && (!(s.acted >> i & 1) || s.bet[i] < s.cur - EPS)) return i;
  }
  return -1;
}
static inline float coverTo(const St &s, int i) { // the most anyone else can put in on this street
  float m = 0;
  for (int j = 0; j < s.n; j++)
    if (j != i && (s.live >> j & 1)) m = std::max(m, s.bet[j] + s.stack[j]);
  return m;
}
static inline float maxTo(const St &s, int i) { return std::min(s.bet[i] + s.stack[i], std::max(s.cur, coverTo(s, i))); }
static inline bool canRaise(const St &s, int i) {
  if (s.stack[i] <= s.cur - s.bet[i] + EPS || s.seen[i] == s.full) return false;
  for (int j = 0; j < s.n; j++)
    if (j != i && s.can(j) && s.bet[j] + s.stack[j] > s.cur + EPS) return true;
  return false;
}
static inline void put(St &s, int i, float a) {
  a = std::min(a, s.stack[i]);
  s.stack[i] -= a, s.bet[i] += a, s.tot[i] += a, s.pot += a;
  if (s.stack[i] <= EPS) s.stack[i] = 0, s.allin |= 1 << i;
}
enum { FOLD, CALL, RAISE }; // CALL with nothing to call is a check
static inline void apply(St &s, int i, int type, float to) {
  const float toCall = std::max(0.f, s.cur - s.bet[i]);
  if (type == RAISE && !canRaise(s, i)) type = CALL;
  if (type == FOLD && toCall <= EPS) type = CALL;
  if (type == FOLD) s.live &= ~(1 << i);
  else if (type == CALL) {
    if (toCall > EPS) {
      (s.street == 0 && s.raises <= 1 ? s.limpers : s.callers)++;
      if (s.street == 0) s.vp |= 1 << i;
      put(s, i, toCall);
    }
  } else {
    const float prev = s.cur, most = maxTo(s, i);
    put(s, i, std::min(std::max(to, prev + s.minr), most) - s.bet[i]);
    if (s.bet[i] - prev >= s.minr - EPS) s.minr = s.bet[i] - prev, s.full++;
    if (s.bet[i] > prev + EPS) s.raises++;
    s.cur = std::max(prev, s.bet[i]);
    s.curAgg = i;
    s.callers = 0;
    if (s.street == 0) s.vp |= 1 << i;
    for (int j = 0; j < s.n; j++)
      if (j != i && s.can(j) && s.bet[j] < s.cur - EPS) s.acted &= ~(1 << j);
  }
  s.acted |= 1 << i;
  s.seen[i] = s.full;
}
// after an action: the next player to act, on the next street if this one is over; false when the betting has ended
static inline bool advance(St &s) {
  if (popc(s.live) == 1) return false;
  int a = nextActor(s, s.actor);
  while (a < 0) {
    if (s.street == 3 || popc(s.live & ~s.allin) <= 1) return false;
    if (s.street == 0) s.pfCur = s.cur, s.pfAgg = s.curAgg;
    if (s.street == 1) s.flopBets = s.raises;
    s.street++;
    s.prevAgg = s.curAgg, s.curAgg = -1;
    s.cur = 0, s.minr = 1;
    s.raises = s.callers = 0;
    s.acted = 0;
    s.full++;
    for (int j = 0; j < s.n; j++) s.bet[j] = 0;
    a = nextActor(s, s.dealer);
  }
  s.actor = a;
  return true;
}
static inline void start(St &s, int n, int dealer, const float *stacks) {
  memset(&s, 0, sizeof s);
  s.n = n, s.dealer = dealer, s.live = (1 << n) - 1;
  s.curAgg = s.prevAgg = s.pfAgg = -1;
  for (int i = 0; i < n; i++) s.stack[i] = stacks[i];
  s.sb = n == 2 ? dealer : (dealer + 1) % n;
  s.bb = (s.sb + 1) % n;
  put(s, s.sb, .5f);
  put(s, s.bb, 1);
  s.cur = s.minr = 1;
  s.raises = s.full = 1;
  s.actor = nextActor(s, s.bb);
}

// ---- starting hands ----
// 169 as a square: pairs on the diagonal, suited above it (higher rank first), the rest below
static inline int startOf(int a, int b) {
  const int x = std::max(rk(a), rk(b)), y = std::min(rk(a), rk(b));
  return x == y || st(a) == st(b) ? x * 13 + y : y * 13 + x;
}
static float PLACE[169]; // how high each stands among all 1,326: 0 the best, 1 the worst
static inline void initPlaces() {
  struct Start {
    double strength;
    int k, combos;
  };
  std::vector<Start> all;
  for (int k = 0; k < 169; k++) {
    const int row = k / 13, col = k % 13, hi = std::max(row, col) + 2, lo = std::min(row, col) + 2, gap = hi - lo;
    const double x = hi == lo ? std::min(.99, .5 + (hi - 2) * .041)
                              : std::max(.05, std::min(.95, (hi + lo - 4) / 30.0 + (row > col ? .07 : 0) +
                                                               (gap == 1 ? .045 : 0) - std::max(0, gap - 2) * .025));
    all.push_back({x, k, hi == lo ? 6 : row > col ? 4 : 12});
  }
  std::sort(all.begin(), all.end(), [](const Start &a, const Start &b) {
    return a.strength != b.strength ? a.strength > b.strength : a.k < b.k;
  });
  double seen = 0;
  for (const Start &x : all) PLACE[x.k] = (seen + x.combos / 2.0) / 1326, seen += x.combos;
}

// ---- boards and hands after the flop ----
const int TX = 10, HB = 48; // kinds of board, kinds of hand
static inline int bits(int m) { return __builtin_popcount(m); }
static inline int low(int m) { return m << 1 | (m >> 12 & 1); } // the ace counts below the two as well
// ten kinds of board on each street: paired, one suit, connected, by its highest card
static inline int boardKind(const int *b, int k) {
  int suit[4] = {0}, m = 0, run = 0;
  for (int i = 0; i < k; i++) suit[st(b[i])]++, m |= 1 << rk(b[i]);
  for (int lo = 0; lo <= 9; lo++) run = std::max(run, bits(low(m) >> lo & 31)); // of five ranks in a row, how many
  const int suited = *std::max_element(suit, suit + 4), high = hib(m);         // high: 12 an ace
  const bool paired = bits(m) < k;
  const int byHigh = high >= 11 ? 0 : high >= 8 ? 1 : 2;
  if (k == 3) {
    if (paired) return high >= 8 ? 0 : 1;
    if (suited == 3) return 2;
    if (run >= 3) return suited == 2 ? 3 : 4;
    return suited == 2 ? (high >= 11 ? 5 : 6) : 7 + byHigh;
  }
  if (k == 4) {
    if (suited == 4) return 2;
    if (paired) return suited >= 3 ? 1 : 0;
    if (suited == 3) return 3;
    if (run >= 4) return 4;
    return run == 3 ? (high >= 11 ? 5 : 6) : 7 + byHigh;
  }
  if (suited >= 4) return 2;
  if (paired) return suited >= 3 ? 1 : 0;
  if (run >= 4) return suited == 3 ? 5 : 4;
  if (suited == 3) return 3;
  return run == 3 ? (high >= 11 ? 6 : 7) : high >= 11 ? 8 : 9;
}
template <int N> static inline int binOf(float x, const float (&edges)[N]) {
  int k = 0;
  while (k < N && x > edges[k]) k++;
  return k;
}
// 48 kinds of hand: before the river by its strength to come and what it draws to, on the river by its strength and
// whether it holds an ace or king of a suit with three on the board
static inline int handKind(int a, int b, const int *board, int k, float now, float later) {
  static const float LATER[11] = {.25f, .33f, .40f, .47f, .54f, .61f, .68f, .75f, .82f, .88f, .94f};
  static const float RIVER[19] = {.10f, .20f, .30f, .40f, .48f, .55f, .62f, .68f, .74f, .79f,
                                  .835f, .87f, .90f, .925f, .945f, .963f, .978f, .989f, .996f};
  Masks on = {{0, 0, 0, 0}}, all;
  for (int i = 0; i < k; i++) addCard(on, board[i]);
  all = on;
  addCard(all, a);
  addCard(all, b);
  if (k == 5) {
    bool blocks = false;
    for (int c : {a, b}) blocks |= rk(c) >= 11 && bits(on.s[st(c)]) >= 3 && bits(all.s[st(c)]) < 5;
    return binOf(now, RIVER) * 2 + blocks;
  }
  bool flush = false, nut = false, open = false, gutshot = false;
  for (int s = 0; s < 4; s++) {
    const int mine = all.s[s] & ~on.s[s];
    if (!mine || bits(all.s[s]) != 4) continue;
    flush = true;
    nut |= hib(mine) == hib(8191 & ~on.s[s]); // with the best card of the suit that is not on the board
  }
  const int ranks = on.s[0] | on.s[1] | on.s[2] | on.s[3];
  const int w = low(all.s[0] | all.s[1] | all.s[2] | all.s[3]);
  for (int lo = 0; lo <= 9; lo++) {
    const int five = w >> lo & 31;
    if (bits(five) != 4) continue;
    if ((!(five & 1) && lo <= 8) || (!(five & 16) && lo >= 1)) open = true;
    else gutshot = true;
  }
  const bool paired = rk(a) == rk(b) || (ranks >> rk(a) & 1) || (ranks >> rk(b) & 1);
  return binOf(later, LATER) * 4 + (nut || (flush && (open || gutshot)) ? 3 : flush || open ? 2 : paired ? 1 : 0);
}

// ---- one deal: worked out as it is needed ----
struct Deal {
  int hole[7][2], board[5], start[7];
  u32 value[7];             // the final hand; 0: not known yet
  Strength::View view[3];   // flop, turn, river
  int kind[3];              // the boards; -1: not looked at yet
  int hand[7][3];           // the hands on them; -1: not known yet
  float now[7][3], later[7][3];
};
static Strength STRENGTH;
static inline void newDeal(Deal &d, Rng &r, int n) {
  int c[52];
  for (int i = 0; i < 52; i++) c[i] = i;
  for (int i = 0; i < 2 * n + 5; i++) std::swap(c[i], c[i + r.below(52 - i)]);
  for (int i = 0; i < n; i++) {
    d.hole[i][0] = c[2 * i], d.hole[i][1] = c[2 * i + 1];
    d.start[i] = startOf(c[2 * i], c[2 * i + 1]);
    d.value[i] = 0;
    for (int q = 0; q < 3; q++) d.hand[i][q] = -1;
  }
  for (int i = 0; i < 5; i++) d.board[i] = c[2 * n + i];
  for (int q = 0; q < 3; q++) d.kind[q] = -1;
}
static inline int boardOf(Deal &d, int q) { // q: 0 flop, 1 turn, 2 river
  if (d.kind[q] < 0) d.view[q] = STRENGTH.view(d.board, q + 3), d.kind[q] = boardKind(d.board, q + 3);
  return d.kind[q];
}
static inline int handOf(Deal &d, int i, int q) {
  if (d.hand[i][q] >= 0) return d.hand[i][q];
  boardOf(d, q);
  const int a = d.hole[i][0], b = d.hole[i][1], at = Strength::at(d.view[q], a, b);
  d.now[i][q] = d.view[q].now[at] / 65535.f;
  d.later[i][q] = d.view[q].later[at] / 65535.f;
  return d.hand[i][q] = handKind(a, b, d.board, q + 3, d.now[i][q], d.later[i][q]);
}
static inline u32 valueOf(Deal &d, int i) {
  if (!d.value[i]) {
    Masks m = {{0, 0, 0, 0}};
    for (int c : d.board) addCard(m, c);
    for (int c : d.hole[i]) addCard(m, c);
    d.value[i] = evalM(m);
  }
  return d.value[i];
}
// what a player has won or lost when the hand is over
static inline float payoff(const St &s, Deal &d, int i) {
  if (!(s.live >> i & 1)) return -s.tot[i];
  if (popc(s.live) == 1) return s.pot - s.tot[i];
  float level[7], win = 0, prev = 0; // side pots: one per different amount among those still in
  int levels = 0;
  for (int j = 0; j < s.n; j++)
    if (s.live >> j & 1) level[levels++] = s.tot[j];
  std::sort(level, level + levels);
  const u32 mine = valueOf(d, i);
  for (int k = 0; k < levels && s.tot[i] >= level[k] - EPS; k++) {
    const float top = level[k];
    if (top <= prev + EPS) continue;
    const bool last = top >= level[levels - 1] - EPS;
    float pot = 0;
    int ties = 0;
    bool lost = false;
    for (int j = 0; j < s.n; j++) {
      const bool in = s.live >> j & 1;
      pot += (last && !in ? s.tot[j] : std::min(s.tot[j], top)) - std::min(s.tot[j], prev);
      if (!in || s.tot[j] < top - EPS || lost) continue;
      const u32 v = valueOf(d, j);
      if (v > mine) lost = true;
      else ties += v == mine;
    }
    if (!lost) win += pot / ties;
    prev = top;
  }
  return win - s.tot[i];
}
