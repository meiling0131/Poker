// Hands played at random, with everything the training sees at each decision: the fixture of tests/strategy.test.js.
//   ./hands 40 > ../../tests/training-hands.json
#include "tables.h"

template <int N> static void showClasses(size_t row, const int (&sizes)[N]) {
  int c[N];
  for (int k = N - 1; k >= 0; k--) c[k] = row % sizes[k], row /= sizes[k];
  for (int k = 0; k < N; k++) printf("%s%d", k ? "," : "[", c[k]);
  printf("]");
}
int main(int argc, char **argv) {
  const int hands = argc > 1 ? atoi(argv[1]) : 40;
  initCards();
  initPlaces();
  STRENGTH.build();
  Rng r(argc > 2 ? atoi(argv[2]) : 5);
  Deal d;
  for (int g = 0; g < hands; g++) {
    float stacks[7];
    for (float &x : stacks) x = r.f() < .6f ? 100 : 12 + r.below(200);
    newDeal(d, r, 7);
    St s;
    start(s, 7, r.below(7), stacks);
    Seats x = {};
    for (int i = 0; i < 7; i++) x.style[i] = i, x.kind[i] = STYLE[i].kind;
    printf("%s{\"dealer\":%d,\"stacks\":[", g ? ",\n" : "[\n", s.dealer);
    for (int i = 0; i < 7; i++) printf("%s%g", i ? "," : "", stacks[i]);
    printf("],\"cards\":[");
    for (int i = 0; i < 7; i++) printf("%s[%d,%d]", i ? "," : "", d.hole[i][0], d.hole[i][1]);
    printf("],\"board\":[%d,%d,%d,%d,%d],\"acts\":[", d.board[0], d.board[1], d.board[2], d.board[3], d.board[4]);
    bool first = true;
    do {
      const int i = s.actor;
      float to[NS];
      const int m = choices(s, x, i, to);
      const bool facing = s.cur - s.bet[i] > EPS;
      printf("%s[%d,", first ? "" : ",", i);
      first = false;
      if (s.street) showClasses(rowAt(s, x, i, d), POST);
      else showClasses(rowAt(s, x, i, d), PRE);
      to[0] = facing ? s.bet[i] : s.cur;
      if (facing) to[1] = std::min(s.cur, s.bet[i] + s.stack[i]);
      printf(",[");
      for (int a = 0; a < NS; a++) {
        to[a] = roundf(to[a] * 100) / 100; // the game's chips: a hundredth of a big blind
        if (m >> a & 1) printf("%s%g", a ? "," : "", to[a]);
        else printf("%snull", a ? "," : "");
      }
      // anything legal, but few folds and all-ins, so that hands go on
      int a;
      do a = pickAny(m, r);
      while ((a == 0 && facing && r.f() < .75f) || (a == 4 && m != 16 && r.f() < .9f));
      printf("],%d]", a);
      play(s, x, i, a, to);
    } while (advance(s));
    printf("],\"net\":[");
    for (int i = 0; i < 7; i++) printf("%s%.2f", i ? "," : "", payoff(s, d, i));
    printf("]}");
  }
  printf("\n]\n");
}
