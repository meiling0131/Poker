// The tables self-play fills in: for every row of policy.h and every action, a regret and a share. How a table is seated,
// how a hand is played by the average strategy, saving and loading.
#pragma once
#include "policy.h"
#include <chrono>
#include <mutex>

static float *REGRET[4], *SHARE[4]; // by street: 0 before the flop, 1 to 3 after it
static const size_t ROWS[4] = {PRE_ROWS, POST_ROWS, POST_ROWS, POST_ROWS};
static const int CORES = std::max(1u, std::thread::hardware_concurrency());
template <class T> static T *room(size_t n) {
  T *p = (T *)calloc(n, sizeof(T)); // the system hands out only the pages that are used
  if (!p) fprintf(stderr, "not enough memory\n"), exit(1);
  return p;
}
// whoever only plays the average strategy does without the regrets
[[maybe_unused]] static void makeRoom(bool learning = false) {
  initCards();
  initPlaces();
  STRENGTH.build();
  for (int q = 0; q < 4; q++) {
    SHARE[q] = room<float>(ROWS[q] * NS);
    if (learning) REGRET[q] = room<float>(ROWS[q] * NS);
  }
}
template <class F> static void onEvery(int threads, F f) { // f(0) .. f(threads-1), at the same time
  std::vector<std::thread> all;
  for (int k = 0; k < threads; k++) all.emplace_back(f, k);
  for (auto &t : all) t.join();
}

// ---- a table ----
struct Table {
  int n;
  float stacks[7];
  Seats seats;
  bool script[7]; // this seat is a person who plays by `who`
  Person who;
};
// Seven seats, a person and the six bots in their places; now and then fewer, heads up only the person and Turing. In
// 40% of the hands the person learns too, otherwise it is one of the five kinds. Six hands in ten start with 100 big
// blinds each, the rest with anything from 12 to 300.
[[maybe_unused]] static void seatTable(Table &t, Rng &r) {
  int who[7] = {0, 1, 2, 3, 4, 5, 6};
  const float u = r.f();
  t.n = u < .945f ? 7 : u < .948f ? 3 : u < .951f ? 4 : u < .954f ? 5 : u < .96f ? 6 : 2;
  if (t.n == 2) who[1] = 4;
  else if (t.n < 7) {
    for (int i = 6; i > 0; i--) std::swap(who[i], who[r.below(i + 1)]);
    std::sort(who, who + t.n);
  }
  const bool even = r.f() < .6f;
  for (int i = 0; i < t.n; i++) t.stacks[i] = even ? 100.f : 12.f * powf(25.f, r.f());
  t.seats.human = -1, t.seats.raised = t.seats.limped = 0;
  for (int i = 0; i < t.n; i++) {
    t.seats.style[i] = who[i], t.seats.kind[i] = STYLE[who[i]].kind;
    t.script[i] = false;
    if (who[i]) continue;
    t.seats.human = i;
    const float v = r.f();
    if (v < .4f) continue;
    const int kind = binOf(v, {.52f, .69f, .79f, .88f});
    t.script[i] = true, t.who = person(kind, r);
    t.seats.kind[i] = r.f() < .9f ? kind : 0; // the others don't always know it
  }
}

// ---- what to do in a row ----
// by the regrets: in proportion to those above zero; the best if there is none
static inline void byRegret(const float *R, int m, float p[NS]) {
  float sum = 0;
  int best = -1;
  bool any = false;
  for (int a = 0; a < NS; a++) {
    const bool may = m >> a & 1;
    p[a] = may && R[a] > 0 ? R[a] : 0;
    sum += p[a];
    if (!may) continue;
    any |= R[a] != 0;
    if (best < 0 || R[a] > R[best]) best = a;
  }
  for (int a = 0; a < NS; a++) p[a] = sum > 0 ? p[a] / sum : any ? a == best : (m >> a & 1) / (float)popc(m);
}
// by the shares, the average of what self-play did; anything where it never came by
static inline void byShare(const float *A, int m, float p[NS]) {
  float sum = 0;
  for (int a = 0; a < NS; a++) sum += p[a] = m >> a & 1 ? A[a] : 0;
  for (int a = 0; a < NS; a++) p[a] = sum > 0 ? p[a] / sum : (m >> a & 1) / (float)popc(m);
}
static inline int pick(const float p[NS], int m, Rng &r) {
  float u = r.f();
  int a = 0;
  while (a < NS - 1 && (u -= p[a]) >= 0) a++;
  while (!(m >> a & 1)) a--;
  return a;
}
static inline int pickAny(int m, Rng &r) {
  int left = r.below(popc(m)), a = 0;
  while (!(m >> a & 1) || left--) a++;
  return a;
}
// a hand from the blinds to the end, everyone by the average strategy; watch(s, x, i, m, row, p) sees every learner's
// decision before it is made
template <class F>
static void playHand(St &s, Seats &x, const Table &t, Deal &d, Rng &r, float tremble, F watch, bool average = true) {
  start(s, t.n, r.below(t.n), t.stacks);
  x = t.seats;
  do {
    const int i = s.actor;
    if (t.script[i]) {
      personPlays(s, x, i, t.who, d, r);
      continue;
    }
    float to[NS], p[NS];
    const int m = choices(s, x, i, to);
    const size_t row = rowAt(s, x, i, d);
    if (average) byShare(SHARE[s.street] + row * NS, m, p);
    else byRegret(REGRET[s.street] + row * NS, m, p);
    watch(s, x, i, m, row, p);
    play(s, x, i, r.f() < tremble ? pickAny(m, r) : pick(p, m, r), to);
  } while (advance(s));
}

// ---- files ----
// the full tables (only rows that were seen: number, shares, regrets), and the bonuses
template <class F> static void eachBonus(F f) {
  for (Style &y : STYLE) f(y.bPlay), f(y.bRaise), f(y.bLimp);
  for (Style &y : STYLE) f(y.bBig);
  for (Temper &y : TEMPER) f(y.bBet);
}
[[maybe_unused]] static void save(const char *file) {
  FILE *f = fopen(file, "wb");
  if (!f) fprintf(stderr, "cannot write %s\n", file), exit(1);
  u64 total = 0;
  for (int q = 0; q < 4; q++) {
    u64 n = 0;
    const long at = ftell(f);
    fwrite(&n, 8, 1, f);
    for (size_t row = 0; row < ROWS[q]; row++) {
      const float *a = SHARE[q] + row * NS, *b = REGRET[q] + row * NS;
      bool any = false;
      for (int k = 0; k < NS; k++) any |= a[k] != 0 || b[k] != 0;
      if (!any) continue;
      const u32 id = (u32)row;
      fwrite(&id, 4, 1, f), fwrite(a, 4, NS, f), fwrite(b, 4, NS, f);
      n++;
    }
    fseek(f, at, SEEK_SET);
    fwrite(&n, 8, 1, f);
    fseek(f, 0, SEEK_END);
    total += n;
  }
  eachBonus([&](float &x) { fwrite(&x, 4, 1, f); });
  fclose(f);
  printf("%s: %.1f M rows\n", file, total / 1e6);
}
[[maybe_unused]] static void load(const char *file) {
  FILE *f = fopen(file, "rb");
  bool ok = f;
  auto get = [&](void *p, size_t bytes) { ok = ok && fread(p, 1, bytes, f) == bytes; };
  for (int q = 0; q < 4; q++) {
    u64 n = 0;
    for (get(&n, 8); ok && n; n--) {
      u32 id = 0;
      get(&id, 4);
      if (!(ok = ok && id < ROWS[q])) break;
      float *share = SHARE[q] + (size_t)id * NS, regret[NS], sum = 0;
      get(share, 4 * NS), get(regret, 4 * NS);
      for (int a = 0; a < NS; a++) sum += share[a];
      for (int a = 0; a < NS; a++)
        if (REGRET[q]) REGRET[q][(size_t)id * NS + a] = regret[a];
        else if (sum <= 0) share[a] = std::max(0.f, regret[a]) * 1e-6f; // no average here: what it would do now
    }
  }
  eachBonus([&](float &x) { get(&x, 4); });
  if (!ok) fprintf(stderr, "cannot read %s\n", file), exit(1);
  fclose(f);
}
