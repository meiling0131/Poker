// Self-play: Monte Carlo counterfactual regret minimisation with external sampling and linear weights.
//   ./train out.bin minutes [threads] [table to go on from] [how many steps that one had]
#include "tables.h"

static const float TREMBLE = .03f; // the others now and then do anything, so that every row is learned
static std::atomic<bool> STOP{false}, PAUSE{false};
static std::atomic<int> WAITING{0};
static std::atomic<long long> DEALS{0};

struct Worker {
  Rng r;
  Deal d;
  Table t;
  int me; // the seat that learns in this pass
  explicit Worker(u64 seed) : r(seed) {}
  float finish(St &s, const Seats &x) { return (s.live >> me & 1) && advance(s) ? walk(s, x) : payoff(s, d, me); }
  // what the hand is worth to me from here: I try every action, the others take one by chance
  float walk(const St &s, const Seats &x) {
    const int i = s.actor;
    if (t.script[i]) {
      St z = s;
      Seats y = x;
      personPlays(z, y, i, t.who, d, r);
      return finish(z, y);
    }
    float to[NS], p[NS];
    const int m = choices(s, x, i, to), street = s.street;
    const size_t row = rowAt(s, x, i, d) * NS;
    float *R = REGRET[street] + row;
    byRegret(R, m, p);
    if (i != me) {
      float *A = SHARE[street] + row;
      for (int a = 0; a < NS; a++)
        if (p[a] > 0) A[a] += p[a];
      const int a = r.f() < TREMBLE ? pickAny(m, r) : pick(p, m, r);
      St z = s;
      Seats y = x;
      play(z, y, i, a, to);
      return finish(z, y);
    }
    // the bonuses that keep a style as loose and as aggressive as it should be
    const Style &style = STYLE[x.style[i]];
    const bool facing = s.cur - s.bet[i] > EPS;
    const float forBet = street ? TEMPER[style.temper].bBet * s.pot : 0;
    const bool early = !street && s.raises <= 2, firstIn = early && !(s.vp >> i & 1), firstRaise = early && !(x.raised >> i & 1);
    const bool skip = r.f() < .95f;
    float v[NS], value = 0;
    int tried = 0;
    for (int a = 0; a < NS; a++) {
      if (!(m >> a & 1) || (skip && p[a] == 0 && R[a] < -300.f)) continue; // hopeless: look again one time in twenty
      tried |= 1 << a;
      if (a == 0 && facing) v[a] = -s.tot[i];
      else {
        St z = s;
        Seats y = x;
        play(z, y, i, a, to);
        v[a] = finish(z, y);
      }
      if (firstIn && a >= 1) v[a] += style.bPlay;
      if (firstRaise && a >= 2) v[a] += style.bRaise;
      if (firstIn && a == 1 && s.raises <= 1) v[a] += style.bLimp;
      if (early && a == 3 && s.raises <= 1) v[a] += style.bBig;
      if (a > facing) v[a] += forBet;
      value += p[a] * v[a];
    }
    for (int a = 0; a < NS; a++)
      if (tried >> a & 1) R[a] = std::max(-30000.f, R[a] + v[a] - value);
    return value;
  }
  void run() {
    for (int n = 1; !STOP; n++) {
      if (PAUSE) {
        WAITING++;
        while (PAUSE) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        WAITING--;
      }
      seatTable(t, r);
      newDeal(d, r, t.n);
      St s;
      start(s, t.n, r.below(t.n), t.stacks);
      for (me = 0; me < t.n; me++)
        if (!t.script[me]) walk(s, t.seats);
      if (n % 256 == 0) DEALS += 256;
    }
  }
};

// linear weights: what was learned early counts less
static void discount(float k, int threads) {
  for (int q = 0; q < 4; q++)
    for (float *all : {REGRET[q], SHARE[q]})
      onEvery(threads, [=](int t) {
        const size_t n = ROWS[q] * NS / 64, from = n * t / threads * 64, to = t == threads - 1 ? ROWS[q] * NS : n * (t + 1) / threads * 64;
        for (size_t i = from; i < to; i += 64) {
          const size_t end = std::min(to, i + 64);
          bool any = false; // don't touch pages that are still empty
          for (size_t j = i; j < end; j++) any |= all[j] != 0;
          for (size_t j = i; any && j < end; j++) all[j] *= k;
        }
      });
}

// ---- how the styles play ----
struct Tally {
  double hands[NSTYLE] = {0}, plays[NSTYLE] = {0}, raises[NSTYLE] = {0}, limps[NSTYLE] = {0}, net[NSTYLE] = {0};
  double opens[NSTYLE] = {0}, bigs[NSTYLE] = {0}, acts[NSTYLE] = {0}, bets[NSTYLE] = {0}; // expected, by the shares
  void operator+=(const Tally &y) {
    for (size_t k = 0; k < sizeof(Tally) / sizeof(double); k++) ((double *)this)[k] += ((const double *)&y)[k];
  }
};
static Tally survey(int threads, int hands, u64 seed, bool average) {
  Tally all;
  std::mutex lock;
  onEvery(threads, [&](int k) {
    Rng r(seed * 1000 + k);
    Deal d;
    Table t;
    Tally y;
    for (int g = 0; g < hands; g++) {
      do seatTable(t, r);
      while (t.n != 7);
      newDeal(d, r, 7);
      St s;
      Seats x;
      playHand(s, x, t, d, r, 0, [&](const St &s, const Seats &x, int i, int, size_t, const float *p) {
        const int j = x.style[i];
        if (s.street) {
          y.acts[j]++;
          for (int a = NS - 1; a > (s.cur - s.bet[i] > EPS); a--) y.bets[j] += p[a];
        } else if (s.raises <= 1) y.opens[j] += p[2] + p[3], y.bigs[j] += p[3];
      }, average);
      for (int i = 0; i < 7; i++) {
        const int j = x.style[i];
        y.hands[j]++;
        y.plays[j] += s.vp >> i & 1;
        y.raises[j] += x.raised >> i & 1;
        y.limps[j] += x.limped >> i & 1;
        y.net[j] += payoff(s, d, i);
      }
    }
    std::lock_guard<std::mutex> hold(lock);
    all += y;
  });
  return all;
}
static void show(const Tally &y) {
  for (int j = 0; j < NSTYLE; j++)
    printf("  %-8s plays %4.1f%%  raises %4.1f%% (large %2.0f%%)  limps %4.1f%%  bets %4.1f%%  %+7.1f BB/100   bonuses %+.2f %+.2f %+.2f %+.2f %+.3f\n",
           STYLE[j].name, 100 * y.plays[j] / y.hands[j], 100 * y.raises[j] / y.hands[j], 100 * y.bigs[j] / y.opens[j],
           100 * y.limps[j] / y.hands[j], 100 * y.bets[j] / y.acts[j], 100 * y.net[j] / y.hands[j], STYLE[j].bPlay,
           STYLE[j].bRaise, STYLE[j].bLimp, STYLE[j].bBig, TEMPER[STYLE[j].temper].bBet);
  fflush(stdout);
}
// a step toward each style's share of hands played, raised and limped, and each temper's share of bets
static void adjust(const Tally &y) {
  auto move = [](float &bonus, float want, double is, float lo, float hi, float step = .8f) {
    bonus = std::max(lo, std::min(hi, bonus + step * (want - (float)is)));
  };
  for (int j = 1; j < NSTYLE; j++) {
    Style &z = STYLE[j];
    move(z.bPlay, z.plays, y.plays[j] / y.hands[j], -.6f, .8f);
    move(z.bRaise, z.raises, y.raises[j] / y.hands[j], -.8f, 2.2f);
    if (z.limps) move(z.bLimp, z.limps, y.limps[j] / y.hands[j], -.5f, .5f);
    if (z.bigs) move(z.bBig, z.bigs, y.bigs[j] / y.opens[j], -.5f, 3);
  }
  for (int k : {FIERCE, CALM}) {
    double bets = 0, acts = 0;
    for (int j = 1; j < NSTYLE; j++)
      if (STYLE[j].temper == k) bets += y.bets[j], acts += y.acts[j];
    move(TEMPER[k].bBet, TEMPER[k].bets, bets / acts, -.2f, .2f, .2f);
  }
}

int main(int argc, char **argv) {
  if (argc < 3) return fprintf(stderr, "./train out.bin minutes [threads] [table to go on from] [its steps]\n"), 1;
  const double minutes = atof(argv[2]);
  const int threads = argc > 3 ? atoi(argv[3]) : CORES;
  makeRoom(true);
  if (argc > 4) load(argv[4]);
  const int had = argc > 5 ? atoi(argv[5]) : 0;
  std::vector<std::thread> workers;
  for (int k = 0; k < threads; k++) workers.emplace_back([=] { Worker(1000000000 + had * 1000 + k).run(); }); // other hands than last time
  const auto t0 = std::chrono::steady_clock::now();
  auto spent = [&] { return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() / 60; };
  double said = 0;
  for (int step = had; spent() < minutes;) {
    // a step takes half a minute; then everyone waits for the bookkeeping
    std::this_thread::sleep_for(std::chrono::duration<double>(60 * std::min(.5, minutes / 60)));
    step++;
    PAUSE = true;
    while (WAITING < threads) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    adjust(survey(threads, 20000, step, false));
    if (spent() < minutes * .6) discount((float)step / (step + 1), threads);
    if (spent() - said > minutes / 8 || spent() >= minutes) {
      said = spent();
      printf("%.0f min, %.0f M deals, %d steps\n", spent(), DEALS / 1e6, step);
      show(survey(threads, 40000, 77, true));
    }
    PAUSE = false;
    while (WAITING > 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  STOP = true;
  for (auto &t : workers) t.join();
  save(argv[1]);
}
