// What the table's statistics look like for each kind of person after 400 hands with the trained bots: where kindOf
// (js/bots.js) draws its lines.
//   ./people table.bin
#include "tables.h"

int main(int argc, char **argv) {
  if (argc < 2) return fprintf(stderr, "./people table.bin\n"), 1;
  makeRoom();
  load(argv[1]);
  const int PER = 160; // of each kind
  std::vector<float> seen[5][4];
  std::mutex lock;
  std::atomic<int> next{0};
  onEvery(CORES, [&](int) {
    for (int j; (j = next++) < 5 * PER;) {
      const int kind = j % 5;
      Rng r(9000 + j);
      Deal d;
      Table t;
      const Person who = person(kind, r);
      double hands = 0, plays = 0, raises = 0, acts = 0, bets = 0, faced = 0, folds = 0;
      while (hands < 400) {
        seatTable(t, r);
        if (t.n != 7 || !t.script[0]) continue;
        t.who = who, t.seats.kind[0] = kind;
        newDeal(d, r, 7);
        St s;
        start(s, 7, r.below(7), t.stacks);
        Seats x = t.seats;
        do {
          const int i = s.actor;
          if (i) {
            float to[NS], p[NS];
            const int m = choices(s, x, i, to);
            const size_t row = rowAt(s, x, i, d) * NS;
            byShare(SHARE[s.street] + row, m, p);
            play(s, x, i, pick(p, m, r), to);
            continue;
          }
          const St was = s;
          personPlays(s, x, 0, who, d, r);
          if (!was.street) continue;
          acts++, bets += s.raises > was.raises;
          if (was.cur - was.bet[0] > EPS) faced++, folds += !(s.live & 1);
        } while (advance(s));
        hands++, plays += s.vp & 1, raises += x.raised & 1;
      }
      const float all[4] = {(float)(plays / hands), (float)(raises / hands), (float)(bets / std::max(1.0, acts)), (float)(folds / std::max(1.0, faced))};
      std::lock_guard<std::mutex> hold(lock);
      for (int k = 0; k < 4; k++) seen[kind][k].push_back(all[k]);
    }
  });
  const char *KIND[5] = {"regular", "caller", "timid", "wild", "loose"}, *WHAT[4] = {"plays", "raises", "bets", "folds"};
  for (int kind = 0; kind < 5; kind++) {
    printf("%-8s", KIND[kind]);
    for (int k = 0; k < 4; k++) {
      auto &v = seen[kind][k];
      std::sort(v.begin(), v.end());
      printf("  %s %.2f (%.2f to %.2f)", WHAT[k], v[PER / 2], v[PER / 10], v[PER * 9 / 10]);
    }
    printf("\n");
  }
}
