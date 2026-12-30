// From a trained table to lessons for the small networks the game carries. First a second pass of self-play in which
// everyone plays the average strategy, to measure what every action is worth in every row; then played hands written
// out, one lesson per decision.
//   ./lessons table.bin minutes lessons.bin millions
#include "tables.h"

static float *WORTH[4], *TIMES[4]; // what every action was worth so far, added up, and how often the row was seen
static std::atomic<bool> STOP{false};
static std::atomic<long long> DEALS{0};
struct Judge {
  Rng r;
  Deal d;
  Table t;
  int me;
  explicit Judge(u64 seed) : r(seed) {}
  float finish(St &s, const Seats &x) { return (s.live >> me & 1) && advance(s) ? walk(s, x) : payoff(s, d, me); }
  float walk(const St &s, const Seats &x) {
    const int i = s.actor;
    if (t.script[i]) {
      St z = s;
      Seats y = x;
      personPlays(z, y, i, t.who, d, r);
      return finish(z, y);
    }
    float to[NS], p[NS], value = 0;
    const int m = choices(s, x, i, to), street = s.street;
    const size_t row = rowAt(s, x, i, d);
    byShare(SHARE[street] + row * NS, m, p);
    if (i != me) {
      St z = s;
      Seats y = x;
      play(z, y, i, r.f() < .02f ? pickAny(m, r) : pick(p, m, r), to);
      return finish(z, y);
    }
    for (int a = 0; a < NS; a++) {
      if (!(m >> a & 1)) continue;
      float v = -s.tot[i];
      if (a || s.cur - s.bet[i] <= EPS) {
        St z = s;
        Seats y = x;
        play(z, y, i, a, to);
        v = finish(z, y);
      }
      WORTH[street][row * NS + a] += v;
      value += p[a] * v;
    }
    TIMES[street][row]++;
    return value;
  }
  void run() {
    for (int n = 1; !STOP; n++) {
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

struct Lesson { // distil.py reads these
  u32 row;
  u8 street, choices, style, players;
  float often[NS], worth[NS]; // of the five actions
  float seen, judged;         // how much the row had to learn from: in self-play, in the second pass
  float now, later, size, spr, odds, pot;
};
static_assert(sizeof(Lesson) == 80, "distil.py expects 80 bytes");
static void write(std::vector<Lesson> &out, u64 seed, size_t want) {
  Rng r(seed);
  Deal d;
  Table t;
  while (out.size() < want) {
    seatTable(t, r);
    newDeal(d, r, t.n);
    St end;
    Seats seats;
    // half of the hands wander off the strategy now and then: the game has to know its way there too
    playHand(end, seats, t, d, r, r.f() < .5f ? .02f : .12f, [&](const St &s, const Seats &x, int i, int m, size_t row, const float *p) {
      const int q = s.street;
      const bool dull = !q && p[0] > .995f; // a plain fold before the flop: one in eight will do
      if (popc(m) < 2 || !x.style[i] || (dull && r.f() >= .125f)) return;
      Lesson l = {(u32)row, (u8)q, (u8)m, (u8)x.style[i], (u8)t.n};
      l.judged = TIMES[q][row], l.pot = s.pot;
      for (int a = 0; a < NS; a++) {
        l.often[a] = p[a];
        l.worth[a] = l.judged > 0 ? WORTH[q][row * NS + a] / l.judged : 0;
        l.seen += SHARE[q][row * NS + a];
      }
      if (q) {
        const View v = postView(s, x, i, d);
        l.now = d.now[i][q - 1], l.later = d.later[i][q - 1];
        l.size = v.size, l.spr = v.spr, l.odds = v.odds;
      } else {
        const float toCall = std::min(s.cur - s.bet[i], s.stack[i]);
        l.now = PLACE[d.start[i]];
        l.size = s.cur, l.spr = std::min(s.bet[i] + s.stack[i], coverTo(s, i)), l.odds = toCall / (s.pot + toCall);
      }
      out.push_back(l);
    });
  }
}

int main(int argc, char **argv) {
  if (argc < 5) return fprintf(stderr, "./lessons table.bin minutes lessons.bin millions\n"), 1;
  makeRoom();
  load(argv[1]);
  for (int q = 0; q < 4; q++) WORTH[q] = room<float>(ROWS[q] * NS), TIMES[q] = room<float>(ROWS[q]);
  std::vector<std::thread> judges;
  for (int k = 0; k < CORES; k++) judges.emplace_back([k] { Judge(77000 + k * 7919).run(); });
  std::this_thread::sleep_for(std::chrono::duration<double>(60 * atof(argv[2])));
  STOP = true;
  for (auto &t : judges) t.join();
  printf("second pass: %.0f M deals\n", DEALS / 1e6);
  FILE *f = fopen(argv[3], "wb");
  u64 seed = 1;
  for (size_t left = (size_t)(atof(argv[4]) * 1e6); left; seed++) {
    std::vector<std::vector<Lesson>> part(CORES);
    onEvery(CORES, [&](int k) { write(part[k], seed * 1000 + k, std::min<size_t>(200000, left / CORES + 1)); });
    for (const auto &v : part) {
      const size_t n = std::min(left, v.size());
      fwrite(v.data(), sizeof(Lesson), n, f);
      left -= n;
    }
  }
  fclose(f);
}
