// Cards, hand values, and how strong every hand is on every board. A card is suit * 13 + rank (0 a deuce .. 12 an ace),
// as in js/cards.js.
#pragma once
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>
typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;

static inline int rk(int c) { return c % 13; }
static inline int st(int c) { return c / 13; }
static inline int hib(u32 m) { return 31 - __builtin_clz(m); } // the highest rank of a set of ranks

// ---- hand values ----
static u8 COUNT[8192], STRAIGHT[8192]; // of a set of ranks: how many; the top of its best straight + 1, 0 none
static u32 HIGH[8192];                 // and its five highest, packed
static inline void initCards() {
  for (int m = 0; m < 8192; m++) {
    COUNT[m] = __builtin_popcount(m);
    const int w = m << 1 | m >> 12; // the ace counts below the two as well
    for (int top = 4; top <= 13; top++)
      if ((w >> (top - 4) & 31) == 31) STRAIGHT[m] = top;
    int k = 0;
    for (int r = 12; r >= 0 && k < 5; r--)
      if (m >> r & 1) HIGH[m] = HIGH[m] << 4 | (r + 1), k++;
    HIGH[m] <<= 4 * (5 - k);
  }
}
struct Masks { // the ranks of each suit
  u16 s[4];
};
static inline void addCard(Masks &m, int c) { m.s[st(c)] |= 1 << rk(c); }
// the best five of up to seven cards: higher is better, equal hands are equal
static inline u32 evalM(const Masks &m) {
  const u32 a = m.s[0], b = m.s[1], c = m.s[2], d = m.s[3], all = a | b | c | d;
  for (u32 x : {a, b, c, d})
    if (COUNT[x] >= 5) return STRAIGHT[x] ? 8u << 20 | STRAIGHT[x] : 5u << 20 | HIGH[x];
  const u32 two = (a & b) | (a & c) | (a & d) | (b & c) | (b & d) | (c & d);
  if (!two) return STRAIGHT[all] ? 4u << 20 | STRAIGHT[all] : HIGH[all];
  const u32 three = (a & b & c) | (a & b & d) | (a & c & d) | (b & c & d), four = a & b & c & d;
  auto without = [](u32 x, int r) { return x & ~(1u << r); };
  if (four) {
    const int q = hib(four);
    return 7u << 20 | (q + 1) << 4 | (hib(without(all, q)) + 1);
  }
  const int top = hib(three ? three : two);
  const u32 more = without(two, top);
  if (three && more) return 6u << 20 | (top + 1) << 4 | (hib(more) + 1);
  if (STRAIGHT[all]) return 4u << 20 | STRAIGHT[all];
  u32 rest = without(all, top);
  if (!three && more) {
    const int next = hib(more);
    return 2u << 20 | (top + 1) << 8 | (next + 1) << 4 | (hib(without(rest, next)) + 1);
  }
  u32 v = top + 1; // three of a kind or a pair, and its best kickers
  for (int k = three ? 2 : 3; k; k--) {
    const int h = hib(rest);
    v = v << 4 | (h + 1);
    rest = without(rest, h);
  }
  return (three ? 3u : 1u) << 20 | v;
}

// ---- how strong every hand is on every board ----
// Boards that differ only by their suits are one: `order` says where each suit goes.
static inline u64 canonical(const Masks &m, u8 order[4]) {
  int by[4] = {0, 1, 2, 3};
  std::stable_sort(by, by + 4, [&](int x, int y) { return m.s[x] > m.s[y]; });
  u64 key = 0;
  for (int i = 0; i < 4; i++) order[by[i]] = i, key = key << 13 | m.s[by[i]];
  return key;
}
struct BoardMap { // canonical board -> its number
  std::vector<u64> key;
  std::vector<int> number;
  u32 mask = 0;
  int n = 0;
  void init(int bits) {
    key.assign(1u << bits, ~0ull);
    number.assign(1u << bits, -1);
    mask = (1u << bits) - 1;
  }
  u32 slot(u64 k) const {
    u32 i = (u32)(k * 0x9E3779B97F4A7C15ull >> 32) & mask;
    while (key[i] != k && key[i] != ~0ull) i = (i + 1) & mask;
    return i;
  }
  int find(u64 k) const { return number[slot(k)]; }
  bool add(u64 k) {
    const u32 i = slot(k);
    if (key[i] == k) return false;
    key[i] = k, number[i] = n++;
    return true;
  }
};
static inline int pairOf(int a, int b) { return a < b ? b * (b - 1) / 2 + a : a * (a - 1) / 2 + b; }
struct Strength {
  static const int NH = 1326; // hands
  BoardMap map[6];            // by the number of cards on the board
  std::vector<std::vector<int>> boards[6];
  std::vector<u16> now[6], later[6]; // the share of other hands it beats as it stands (a tie is half), and the same on
                                     // the river on average; 0 .. 65535
  struct View {
    const u16 *now, *later;
    u8 order[4];
  };
  View view(const int *board, int k) const {
    Masks m = {{0, 0, 0, 0}};
    for (int i = 0; i < k; i++) addCard(m, board[i]);
    View v;
    const size_t at = (size_t)map[k].find(canonical(m, v.order)) * NH;
    v.now = &now[k][at];
    v.later = k == 5 ? v.now : &later[k][at];
    return v;
  }
  static inline int at(const View &v, int a, int b) {
    return pairOf(v.order[st(a)] * 13 + rk(a), v.order[st(b)] * 13 + rk(b));
  }
  void build() {
    for (int k = 3; k <= 5; k++) list(k);
    for (int k = 3; k <= 5; k++) fillNow(k);
    fillTurn();
    fillFlop();
  }

private:
  template <class F> static void onAll(int n, F f) { // f(0) .. f(n-1), on all cores
    std::atomic<int> next{0};
    std::vector<std::thread> threads;
    for (unsigned t = 0; t < std::thread::hardware_concurrency(); t++)
      threads.emplace_back([&] {
        for (int a; (a = next.fetch_add(16)) < n;)
          for (int i = a; i < std::min(n, a + 16); i++) f(i);
      });
    for (auto &t : threads) t.join();
  }
  void list(int k) {
    map[k].init(k == 3 ? 13 : k == 4 ? 16 : 19);
    std::vector<int> c(k);
    for (int i = 0; i < k; i++) c[i] = i;
    for (int i = 0; i >= 0;) {
      Masks m = {{0, 0, 0, 0}};
      u8 order[4];
      for (int x : c) addCard(m, x);
      if (map[k].add(canonical(m, order))) {
        std::vector<int> b;
        for (int x : c) b.push_back(order[st(x)] * 13 + rk(x));
        std::sort(b.begin(), b.end());
        boards[k].push_back(b);
      }
      for (i = k - 1; i >= 0 && c[i] == 52 - k + i;) i--; // the next k cards
      if (i < 0) break;
      c[i]++;
      for (int j = i + 1; j < k; j++) c[j] = c[j - 1] + 1;
    }
  }
  static std::vector<int> restOf(const std::vector<int> &board) {
    std::vector<int> rest;
    for (int c = 0; c < 52; c++)
      if (std::find(board.begin(), board.end(), c) == board.end()) rest.push_back(c);
    return rest;
  }
  void fillNow(int k) { // exact: the other hands are those the cards one holds leave possible
    now[k].assign((size_t)map[k].n * NH, 0);
    onAll(map[k].n, [&](int id) {
      struct Hand {
        u32 value;
        int a, b;
      };
      std::vector<Hand> hands;
      Masks m = {{0, 0, 0, 0}};
      for (int x : boards[k][id]) addCard(m, x);
      const std::vector<int> rest = restOf(boards[k][id]);
      for (int b : rest)
        for (int a : rest) {
          if (a >= b) break;
          Masks q = m;
          addCard(q, a);
          addCard(q, b);
          hands.push_back({evalM(q), a, b});
        }
      std::sort(hands.begin(), hands.end(), [](const Hand &x, const Hand &y) { return x.value < y.value; });
      const double others = (50 - k) * (49 - k) / 2.0;
      int beaten[52] = {0}; // hands beaten so far that hold each card
      for (size_t i = 0, j; i < hands.size(); i = j) {
        int equal[52] = {0};
        for (j = i; j < hands.size() && hands[j].value == hands[i].value; j++) equal[hands[j].a]++, equal[hands[j].b]++;
        for (size_t q = i; q < j; q++) {
          const int a = hands[q].a, b = hands[q].b;
          const double won = (double)i - beaten[a] - beaten[b], tied = (double)(j - i) - equal[a] - equal[b] + 1;
          now[k][(size_t)id * NH + pairOf(a, b)] = (u16)lround((won + tied / 2) / others * 65535);
        }
        for (int c = 0; c < 52; c++) beaten[c] += equal[c];
      }
    });
  }
  // adds what every hand is worth on the river of one run-out
  void addRiver(const int *board, const std::vector<int> &rest, std::vector<double> &sum, std::vector<int> &n) const {
    const View v = view(board, 5);
    for (int b : rest)
      for (int a : rest) {
        if (a >= b) break;
        if (a == board[3] || a == board[4] || b == board[3] || b == board[4]) continue;
        sum[pairOf(a, b)] += v.now[at(v, a, b)];
        n[pairOf(a, b)]++;
      }
  }
  template <class F> void fillLater(int k, F runs) {
    later[k].assign((size_t)map[k].n * NH, 0);
    onAll(map[k].n, [&](int id) {
      const std::vector<int> &b = boards[k][id], rest = restOf(b);
      std::vector<double> sum(NH, 0);
      std::vector<int> n(NH, 0);
      runs(b, rest, sum, n);
      for (int h = 0; h < NH; h++)
        if (n[h]) later[k][(size_t)id * NH + h] = (u16)lround(sum[h] / n[h]);
    });
  }
  void fillTurn() { // every river
    fillLater(4, [&](const std::vector<int> &b, const std::vector<int> &rest, auto &sum, auto &n) {
      for (int c : rest) {
        const int board[5] = {b[0], b[1], b[2], c, b[3]};
        addRiver(board, rest, sum, n);
      }
    });
  }
  void fillFlop() { // 98 run-outs, as the game does it: each other card with the ones 7 and 23 places on
    fillLater(3, [&](const std::vector<int> &b, const std::vector<int> &rest, auto &sum, auto &n) {
      for (int step : {7, 23})
        for (int i = 0; i < 49; i++) {
          const int board[5] = {b[0], b[1], b[2], rest[i], rest[(i + step) % 49]};
          addRiver(board, rest, sum, n);
        }
    });
  }
};
