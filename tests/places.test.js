// Where everyone sits and where their bets lie (js/ui/table-view.js): nobody's bet is on top of somebody else's.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../tools/headless.js';

const { seatPlaces } = await import('../js/ui/table-view.js');

// a place in per cent of the table → pixels, on a small phone and in a window
const at = (css, x, y, w, h) => [
  (parseFloat(css.split(x + ':')[1]) * w) / 100,
  (parseFloat(css.split(y + ':')[1]) * h) / 100,
];
const SCREENS = [
  ['phone', '--x', '--y', 360, 480, 44, 20],
  ['window', '--wx', '--wy', 1024, 540, 80, 30],
];

for (const seated of [true, false])
  test(`bets lie clear of each other at a table you ${seated ? 'sit at' : 'watch'}`, () => {
    for (const [name, x, y, w, h, wide, high] of SCREENS)
      for (let n = 2; n <= 10; n++) {
        const places = seatPlaces(n, seated);
        assert.equal(places.length, seated ? n - 1 : n);
        places.forEach((a, i) =>
          places.slice(i + 1).forEach((b, k) => {
            const [ax, ay] = at(a.spot, x, y, w, h),
              [bx, by] = at(b.spot, x, y, w, h);
            assert.ok(
              Math.abs(ax - bx) >= wide || Math.abs(ay - by) >= high,
              `${name}, ${n} players: the bets of ${i} and ${i + 1 + k} are ${Math.round(Math.abs(ax - bx))}×${Math.round(Math.abs(ay - by))} apart`,
            );
          }),
        );
      }
  });
