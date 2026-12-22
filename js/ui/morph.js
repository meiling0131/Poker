// Redrawing a part of the page from an HTML string by changing only what differs (a "morph"), instead of
// replacing all of it with innerHTML. What stays on screen keeps its layout, its focus and scroll position and its
// running animations, and the browser styles, lays out and paints only what changed.
//
// Some elements animate from a start time written into their style as a negative animation delay: a card being
// dealt or turned over, the clock round the player to act, a speech bubble, a bet popping out.
// Each redraw writes a later time for the same animation. Those elements are left as they are while nothing but
// that time has changed, and replaced (so their animation starts afresh) when anything else has.

// A drawing without what changes by itself between redraws: animation times, and seconds left on a countdown.
export const timeless = html =>
  html.replace(/(--d:)\s*-?\d+(?:\.\d+)?ms/g, '$1').replace(/(data-until="\d+">)\d+</g, '$1<');

const ANIMATED = '[data-deal],[data-flip],.ring,.bubble,.pop';
const animated = node => node.nodeType === 1 && node.matches(ANIMATED);
const source = el => timeless(el.outerHTML);

// Elements whose number is counting to a new amount (anim.js): the count owns their text until it is done.
export const COUNTING = new WeakSet();

// Every change redraws its part of the page. Drawing the same thing again is skipped (clocks and animation times moving
// on don't count: they run by themselves); otherwise only what differs is changed. True if anything was.
export function draw(el, html) {
  const key = timeless(html);
  if (el._key === key && el.firstChild === el._first) return false;
  const did = morph(el, html);
  el._key = key;
  el._first = el.firstChild;
  return did;
}

let changed = false;

// Make el's content match html; true if anything changed.
export function morph(el, html) {
  const next = document.createElement('template');
  next.innerHTML = html;
  changed = false;
  patchChildren(el, next.content);
  return changed;
}

function patchChildren(parent, next) {
  let a = parent.firstChild;
  let b = next.firstChild;
  while (b) {
    const nextB = b.nextSibling;
    if (a) {
      const nextA = a.nextSibling;
      patch(a, b);
      a = nextA;
    } else {
      parent.appendChild(adopt(b));
      changed = true;
    }
    b = nextB;
  }
  while (a) {
    const nextA = a.nextSibling;
    parent.removeChild(a);
    changed = true;
    a = nextA;
  }
}

function patch(a, b) {
  const element = a.nodeType === 1;
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName || (element && a.id !== b.id))
    return replace(a, b);
  if (!element) {
    if (a.nodeValue !== b.nodeValue && !COUNTING.has(a.parentNode)) {
      a.nodeValue = b.nodeValue;
      changed = true;
    }
    return;
  }
  if (animated(a) || animated(b)) {
    if (a._src !== source(b)) replace(a, b);
    return;
  }
  patchAttributes(a, b);
  patchChildren(a, b);
}

function replace(a, b) {
  a.parentNode.replaceChild(adopt(b), a);
  changed = true;
}

// A node from the new drawing goes on screen: each animated element in it remembers what it was drawn from.
function adopt(node) {
  if (node.nodeType === 1) {
    if (animated(node)) node._src = source(node);
    for (const el of node.querySelectorAll(ANIMATED)) el._src = source(el);
  }
  return node;
}

function patchAttributes(a, b) {
  for (const { name, value } of b.attributes) {
    const old = a.getAttribute(name);
    if (old === value || (old !== null && timeless(old) === timeless(value))) continue;
    a.setAttribute(name, value);
    changed = true;
    // a form field shows its new value, unless it is being typed in
    if (name === 'value' && 'value' in a && a !== document.activeElement) a.value = value;
    if (name === 'checked') a.checked = true;
  }
  for (const { name } of [...a.attributes]) {
    if (b.hasAttribute(name)) continue;
    a.removeAttribute(name);
    changed = true;
    if (name === 'checked') a.checked = false;
  }
}
