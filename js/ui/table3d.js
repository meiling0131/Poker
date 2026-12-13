// The table in 3D (设置 → 3D 牌桌): three.js draws the table top, the board, your cards and the chips; the seats
// (with their small cards), plates, labels, buttons and bubbles stay HTML, over it. The HTML table still lays everything out (table-view.js,
// hero-view.js; 10-3d.css keeps its cards and chips in their places but undrawn). After each redraw anim.js hands
// this module what changed (your cards dealt, board cards turned, bets collected, a pot won); it finds where the HTML
// cards, bets and pot sit on screen, puts its own objects at those points of the 3D table, and animates in 3D what
// the HTML table animates. Loaded on demand by view3d.js; never in Node.
import {
  AdditiveBlending,
  BufferAttribute,
  CanvasTexture,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  HemisphereLight,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PCFShadowMap,
  PMREMGenerator,
  NeutralToneMapping,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  RoomEnvironment,
  SRGBColorSpace,
  Scene,
  Shape,
  ShapeGeometry,
  SpotLight,
  Vector3,
  WebGLRenderer,
} from '../vendor/three.js';
import { GEN, S } from '../state.js';
import { chipBreakdown, greedy } from '../chips.js';
import { SKIN } from '../settings.js';
import { DUR, setSink } from './anim.js';
import { HOT, myHoleCards } from './table-view.js';
import * as TX from './tex3d.js';

const CH = 1.4,
  CT = 0.012; // a card's height and thickness, in card widths
const MARGIN = 28; // CSS px the canvas reaches past the table on every side (the table's edge, its shadow)
const DENOMS = [25, 10, 5, 1],
  CAP = 360; // chips: values, and how many of one colour can be on the table at once
const UP = new Vector3(0, 1, 0),
  AX = new Vector3(1, 0, 0),
  AY = new Vector3(0, 1, 0),
  AZ = new Vector3(0, 0, 1);
const qFlat = new Quaternion().setFromAxisAngle(AX, -Math.PI / 2); // a card lying face up, its top away from you
const qa = new Quaternion(),
  qb = new Quaternion(),
  va = new Vector3(),
  vb = new Vector3(),
  o3 = new Object3D();
const easeOut = k => 1 - Math.pow(1 - k, 3),
  easeInOut = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const reduced = () => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {
    return false;
  }
};

let G = null; // the renderer, scene and what is measured from the page; null until started
const CARDS = new Map(); // key (hand:place) -> card
const STACKS = new Map(); // 'bet<seat>' or 'pot' -> chip stack
let FLYING = []; // chip stacks on their way somewhere, gone when they land

// ---- starting and stopping ----
export function start(stage) {
  if (G) {
    G.stage = stage;
    if (!G.on) on();
    else if (!S) clear();
    return true;
  }
  const canvas = document.createElement('canvas');
  canvas.className = 't3d';
  canvas.setAttribute('aria-hidden', 'true');
  let renderer;
  try {
    renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch (e) {
    console.warn('3D table: no WebGL', e);
    return false;
  }
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  const scene = new Scene(),
    camera = new PerspectiveCamera(34, 1, 10, 20000);
  const pm = new PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  pm.dispose();
  scene.environmentIntensity = 0.3;
  const sky = new HemisphereLight(0xfff1dc, 0x2a1a10, 0.55);
  scene.add(sky);
  const lamp = new SpotLight(0xffecd2, 2.5, 0, 0.6, 0.9, 0);
  lamp.castShadow = true;
  lamp.shadow.bias = -0.0002;
  lamp.shadow.radius = 3;
  scene.add(lamp, lamp.target);
  G = {
    stage,
    canvas,
    renderer,
    scene,
    camera,
    lamp,
    on: false,
    raf: 0,
    aniso: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    key: '',
    skin: '',
    u: 60,
    chipR: 12,
    cr: null,
    tab: null,
    table: null,
    slots: [],
    potShown: null,
    potNext: null,
    fresh: true,
  };
  G.geo = geometries();
  G.mat = materials();
  G.chips = chipMeshes();
  for (const d of DENOMS) scene.add(G.chips[d]);
  stage.prepend(canvas);
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    stop();
    window.dispatchEvent(new Event('t3d-lost'));
  });
  new ResizeObserver(() => {
    if (!G.on) return;
    G.key = '';
    if (S) update(null);
    else clear();
  }).observe(stage);
  on();
  return true;
}
// on: the HTML table keeps drawing its own top, cards and chips (over this canvas) until the first 3D picture is
// ready (frame), so turning it on never shows an empty table while the shaders compile
function on() {
  G.on = true;
  G.drawn = false;
  G.canvas.hidden = false;
  G.key = '';
  G.fresh = true;
  setSink(update);
  if (!S) clear();
}
export function stop() {
  if (!G) return;
  G.on = false;
  G.drawn = false;
  setSink(null);
  document.body.classList.remove('t3d');
  G.canvas.hidden = true;
  if (G.raf) {
    cancelAnimationFrame(G.raf);
    G.raf = 0;
  }
}

// ---- shapes, pictures and materials ----
function rshape(w, h, r) {
  const s = new Shape(),
    x = w / 2,
    y = h / 2;
  r = Math.min(r, x, y);
  s.moveTo(-x + r, -y);
  s.lineTo(x - r, -y);
  s.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x, y - r);
  s.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  s.lineTo(-x + r, y);
  s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-x, -y + r);
  s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}
// texture coordinates 0..1 across a w × h shape centred on the origin
function uvFit(geo, w, h) {
  const p = geo.attributes.position,
    uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[2 * i] = p.getX(i) / w + 0.5;
    uv[2 * i + 1] = p.getY(i) / h + 0.5;
  }
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
  return geo;
}
function tex(cv) {
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = G ? G.aniso : 4;
  return t;
}
function geometries() {
  const cs = rshape(1, CH, 0.12);
  return {
    face: uvFit(new ShapeGeometry(cs, 8), 1, CH).translate(0, 0, CT / 2),
    back: uvFit(new ShapeGeometry(cs, 8), 1, CH)
      .rotateY(Math.PI)
      .translate(0, 0, -CT / 2),
    edge: new ExtrudeGeometry(cs, { depth: CT, bevelEnabled: false, curveSegments: 8 }).translate(
      0,
      0,
      -CT / 2,
    ),
    halo: new PlaneGeometry(1.325, 1.725).translate(0, 0, -CT / 2 - 0.006),
    slot: new PlaneGeometry(1, CH),
    chip: new CylinderGeometry(1, 1, 0.28, 32, 1),
  };
}
function materials() {
  return {
    back: new MeshStandardMaterial({ map: tex(TX.cardBack()), roughness: 0.6, metalness: 0 }),
    edge: new MeshStandardMaterial({ color: TX.CARD_EDGE, roughness: 0.8 }),
    none: new MeshBasicMaterial({ visible: false }),
    halo: new MeshBasicMaterial({
      map: tex(TX.glow()),
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    slot: new MeshBasicMaterial({ map: tex(TX.slot()), transparent: true, depthWrite: false }),
    blot: new MeshBasicMaterial({ map: tex(TX.blot()), transparent: true, depthWrite: false }),
  };
}
// one instanced mesh per chip colour: its side, its top and its bottom
function chipMeshes() {
  const out = {};
  for (const d of DENOMS) {
    const side = tex(TX.chipSide(d)),
      top = tex(TX.chipTop(d));
    const m = new InstancedMesh(
      G.geo.chip,
      [
        new MeshStandardMaterial({ map: side, roughness: 0.42, metalness: 0 }),
        new MeshStandardMaterial({ map: top, roughness: 0.36, metalness: 0 }),
        new MeshStandardMaterial({ map: top, roughness: 0.36, metalness: 0 }),
      ],
      CAP,
    );
    m.count = 0;
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    out[d] = m;
  }
  return out;
}
const FACES = new Map();
function faceMat(code, dim) {
  let f = FACES.get(code);
  if (!f) {
    const map = tex(TX.cardFace(code));
    f = [
      new MeshStandardMaterial({ map, roughness: 0.6, metalness: 0 }),
      new MeshStandardMaterial({ map, roughness: 0.6, metalness: 0, color: 0x707070 }),
    ];
    FACES.set(code, f);
  }
  return f[dim ? 1 : 0];
}
let STONE = null;
const feltMaps = new Map();
function topTexture(f1, tall) {
  if (!f1) return STONE || (STONE = tex(TX.stone()));
  if (!feltMaps.has(tall)) {
    const map = tex(TX.felt(tall, () => {
      map.needsUpdate = true;
      kick();
    }));
    feltMaps.set(tall, map);
  }
  return feltMaps.get(tall);
}

// ---- the camera and the table, fitted to the HTML table's box ----
// From a point on the screen (client px) along the camera's ray: its direction, and where it meets the plane y=h.
function rayDir(cx, cy, out) {
  return out
    .set(((cx - G.cr.left) / G.cr.width) * 2 - 1, 1 - ((cy - G.cr.top) / G.cr.height) * 2, 0.5)
    .unproject(G.camera)
    .sub(G.camera.position)
    .normalize();
}
function onPlane(cx, cy, h = 0, out = new Vector3()) {
  const d = rayDir(cx, cy, vb);
  if (d.y > -1e-4) return null;
  return out.copy(G.camera.position).addScaledVector(d, (h - G.camera.position.y) / d.y);
}
// how wide a box on screen is on the table, measured across its middle
function flatWidth(r) {
  const y = r.top + r.height / 2,
    a = onPlane(r.left, y),
    b = onPlane(r.right, y);
  return a && b ? a.distanceTo(b) : G.u;
}
// a point kept on the table top, m inside its edge
function inside(p, m) {
  const t = G.tab;
  p.x = Math.max(-t.hw + m, Math.min(t.hw - m, p.x));
  p.z = Math.max(t.zf + m, Math.min(t.zn - m, p.z));
  return p;
}
function measure() {
  const sr = G.stage.getBoundingClientRect();
  if (sr.width < 40 || sr.height < 40) return false;
  G.cr = {
    left: sr.left - MARGIN,
    top: sr.top - MARGIN,
    width: sr.width + 2 * MARGIN,
    height: sr.height + 2 * MARGIN,
  };
  const key = `${Math.round(sr.width)}x${Math.round(sr.height)}/${SKIN}`;
  if (key !== G.key) {
    G.key = key;
    fit(sr);
    G.fresh = true;
  }
  return true;
}
function fit(sr) {
  const { canvas, renderer, camera } = G,
    w = G.cr.width,
    h = G.cr.height,
    phone = sr.width < 701;
  canvas.style.left = canvas.style.top = -MARGIN + 'px';
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  // looking down at the table from your side: steeper on a phone (a tall table), the stage's middle in the middle
  const fov = phone ? 32 : 30,
    pitch = ((phone ? 64 : 50) * Math.PI) / 180,
    D = h / (2 * Math.tan((fov * Math.PI) / 360));
  camera.fov = fov;
  camera.aspect = w / h;
  camera.near = D * 0.2;
  camera.far = D * 4;
  camera.position.set(0, D * Math.sin(pitch), D * Math.cos(pitch));
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  G.D = D;
  // the table top: the box's front edge at the bottom of the box (less the edge 9-depth.css leaves), as wide as the
  // box there; its back edge at the top of the box
  const edge = parseFloat(getComputedStyle(G.stage).getPropertyValue('--edge')) || 9;
  const fl = onPlane(sr.left, sr.bottom - edge),
    fr = onPlane(sr.right, sr.bottom - edge),
    back = onPlane(sr.left + sr.width / 2, sr.top);
  G.tab = { hw: (fr.x - fl.x) / 2, zn: fl.z, zf: back.z, k: (fr.x - fl.x) / sr.width };
  G.skin = SKIN;
  buildTable();
}
function buildTable() {
  const { hw, zn, zf, k } = G.tab,
    depth = zn - zf,
    cz = (zn + zf) / 2,
    f1 = G.skin !== 'f2';
  const thick = 15 * k,
    bevel = 2.5 * k,
    rad = (f1 ? 42 : 20) * k,
    rimW = (f1 ? 9 : 8) * k,
    rimH = 3.2 * k;
  if (G.table) {
    G.scene.remove(G.table);
    G.table.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      for (const m of [].concat(o.material || [])) if (!m.shared) m.dispose();
    });
  }
  const grp = new Group(),
    map = topTexture(f1, depth > 2 * hw * 0.73);
  map.repeat.set(1 / (2 * hw), 1 / depth);
  map.offset.set(0.5, 0.5);
  const topMat = new MeshStandardMaterial({ map, roughness: f1 ? 0.94 : 0.32, metalness: 0 });
  const sideMat = new MeshStandardMaterial({ map: f1 ? null : map, color: f1 ? 0x231711 : 0x7a7f86, roughness: 0.6 });
  const slab = new ExtrudeGeometry(rshape(2 * hw, depth, rad), {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 20,
  });
  slab.rotateX(-Math.PI / 2).translate(0, -thick - bevel, cz);
  const top = new Mesh(slab, [topMat, sideMat]);
  top.receiveShadow = true;
  top.castShadow = true;
  grp.add(top);
  // the raised border round the top
  const ring = rshape(2 * hw, depth, rad);
  ring.holes.push(rshape(2 * hw - 2 * rimW, depth - 2 * rimW, Math.max(2 * k, rad - rimW)));
  const rimGeo = new ExtrudeGeometry(ring, {
    depth: rimH,
    bevelEnabled: true,
    bevelThickness: 1.2 * k,
    bevelSize: 1 * k,
    bevelSegments: 2,
    curveSegments: 20,
  });
  rimGeo.rotateX(-Math.PI / 2).translate(0, 0, cz);
  const rimMat = new MeshStandardMaterial({
    map: f1 ? null : map,
    color: f1 ? 0x2c1d15 : 0x8d939b,
    roughness: f1 ? 0.45 : 0.3,
  });
  const rim = new Mesh(rimGeo, [rimMat, rimMat]);
  rim.castShadow = true;
  rim.receiveShadow = true;
  grp.add(rim);
  // the fine inlaid line inside the border (.stage::after)
  const inset = 16 * k,
    line = rshape(2 * hw - 2 * inset, depth - 2 * inset, Math.max(2 * k, rad - inset + 4 * k));
  line.holes.push(
    rshape(2 * hw - 2 * inset - 2.4 * k, depth - 2 * inset - 2.4 * k, Math.max(2 * k, rad - inset + 2.8 * k)),
  );
  const lineMesh = new Mesh(
    new ShapeGeometry(line, 20).rotateX(-Math.PI / 2).translate(0, 0.25, cz),
    new MeshBasicMaterial({
      color: f1 ? 0xf0c47d : 0xffffff,
      transparent: true,
      opacity: f1 ? 0.45 : 0.08,
      depthWrite: false,
    }),
  );
  grp.add(lineMesh);
  // its shadow on the floor
  const blot = new Mesh(new PlaneGeometry(2 * hw * 1.22, depth * 1.3).rotateX(-Math.PI / 2), G.mat.blot);
  blot.material.shared = true;
  blot.position.set(0, -thick - 10 * k, cz + depth * 0.05);
  grp.add(blot);
  G.scene.add(grp);
  G.table = grp;
  // the lamp over the middle, a little behind it: shadows fall softly toward you
  const span = Math.max(2 * hw, depth),
    hgt = span * 1.35,
    L = G.lamp;
  L.position.set(hw * 0.08, hgt, cz - depth * 0.18);
  L.target.position.set(0, 0, cz + depth * 0.04);
  L.target.updateMatrixWorld();
  L.angle = Math.atan((span * 0.62) / hgt);
  L.penumbra = 0.95;
  L.shadow.mapSize.set(...(G.tab.hw < 380 ? [1024, 1024] : [2048, 2048]));
  L.shadow.camera.near = hgt * 0.4;
  L.shadow.camera.far = hgt * 2;
  L.shadow.normalBias = 0.6 * k;
  if (L.shadow.map) {
    L.shadow.map.dispose();
    L.shadow.map = null;
  }
  L.shadow.camera.updateProjectionMatrix();
}

// ---- poses: where a card is, how it is turned, how big, and whether it shows its face (f: 0) or its back (f: π)
const flatPose = (at, w, yaw, up, lift = 0) => ({
  p: new Vector3(at.x, (w * CT) / 2 + 0.35 + lift, at.z),
  q: new Quaternion().setFromAxisAngle(UP, yaw).multiply(qFlat),
  s: w,
  f: up ? 0 : Math.PI,
});
// your own cards: held up toward you over the table's front edge, where the HTML ones are, leaning back a little
function heldPose(el, fan, up, k) {
  const r = el.getBoundingClientRect(),
    cx = r.left + r.width / 2,
    cy = r.top + r.height / 2,
    cam = G.camera;
  const dir = rayDir(cx, cy, new Vector3()),
    hit = onPlane(cx, cy),
    view = va.set(0, 0, -1).applyQuaternion(cam.quaternion);
  const dist = (hit ? cam.position.distanceTo(hit) : G.D) * 0.9 - k * G.u * 0.03;
  const depth = dist * dir.dot(view),
    perPx = (2 * Math.tan((cam.fov * Math.PI) / 360) * depth) / G.cr.height;
  const q = cam.quaternion
    .clone()
    .multiply(qb.setFromAxisAngle(AZ, (-fan * Math.PI) / 180))
    .multiply(qa.setFromAxisAngle(AX, -0.2));
  return {
    p: cam.position.clone().addScaledVector(dir, dist),
    q,
    s: el.offsetWidth * perPx,
    f: up ? 0 : Math.PI,
  };
}
function samePose(a, b) {
  return (
    a &&
    b &&
    a.p.distanceTo(b.p) < 0.4 &&
    Math.abs(a.s - b.s) < 0.02 * b.s &&
    a.q.angleTo(b.q) < 0.01 &&
    a.f === b.f
  );
}
function put(card, p, q, s, f) {
  const o = card.obj,
    c = card.cur || (card.cur = { p: new Vector3(), q: new Quaternion(), s: 1, f: 0 });
  c.p.copy(p);
  c.q.copy(q);
  c.s = s;
  c.f = f || 0;
  o.position.copy(p);
  o.quaternion.copy(q);
  if (f) o.quaternion.multiply(qb.setFromAxisAngle(AY, f));
  o.scale.setScalar(s);
}

// ---- cards ----
function makeCard(key) {
  const g = new Group(),
    face = new Mesh(G.geo.face, G.mat.back),
    back = new Mesh(G.geo.back, G.mat.back);
  const edge = new Mesh(G.geo.edge, [G.mat.none, G.mat.edge]),
    halo = new Mesh(G.geo.halo, G.mat.halo);
  for (const m of [face, back, edge]) {
    m.castShadow = true;
    m.receiveShadow = true;
  }
  halo.visible = false;
  g.add(halo, face, back, edge);
  G.scene.add(g);
  return { key, obj: g, face, halo, code: undefined, dim: false, anim: null, target: null };
}
function paint(card, code, dim) {
  if (card.code === code && card.dim === dim) return;
  card.code = code;
  card.dim = dim;
  card.face.material = code == null ? G.mat.back : faceMat(code, dim);
}
function drop(card) {
  G.scene.remove(card.obj);
  CARDS.delete(card.key);
  card.gone = true;
}
// every card the HTML table shows now, with where and how it lies
function wanted() {
  const want = new Map(),
    h = `${GEN}/${S.hand}`,
    stage = G.stage;
  // the board, and the second board when it is run twice; empty places get a faint outline
  G.slots = [];
  for (const bd of stage.querySelectorAll('#table .board')) {
    const two = bd.classList.contains('two'),
      cards = two ? S.board2 || (S.runout && S.runout.base) || [] : S.board;
    [...bd.querySelectorAll('.card')].forEach((el, k) => {
      const r = el.getBoundingClientRect(),
        at = onPlane(r.left + r.width / 2, r.top + r.height / 2),
        w = flatWidth(r);
      if (!at) return;
      const c = cards[k];
      if (c == null) {
        G.slots.push(flatPose(at, w, 0, true, -0.2));
        return;
      }
      want.set(`${h}:${two ? 'b' : 'a'}${k}`, {
        code: c,
        pose: flatPose(at, w, 0, true),
        hot: HOT.has(c),
        flip: (two ? 'b' : 'a') + k,
      });
    });
  }
  // (the other seats' cards stay HTML, on their chairs, as the chairs and plates do)
  // yours
  const me = stage.querySelector('#meSeat .me[data-i]');
  if (me) {
    const i = +me.dataset.i,
      p = S.seats[i],
      hole = myHoleCards(),
      dim = me.classList.contains('folded');
    [...me.querySelectorAll('.hc .card')].forEach((el, k) => {
      const c = hole && hole[k];
      if (c == null) return;
      want.set(`${h}:h${k}`, {
        code: c,
        pose: heldPose(el, k ? 5 : -5, true, k),
        hot: !!(p && p.win && HOT.has(c)),
        dim,
        seat: i,
        hero: true,
        k,
      });
    });
  }
  return want;
}
function cards(ev, now) {
  const want = wanted(),
    snap = G.fresh || reduced(),
    deal = ev && ev.deal,
    flips = ev && ev.flips,
    deck = G.deckAt;
  for (const [key, w] of want) {
    let card = CARDS.get(key);
    const fresh = !card;
    if (fresh) {
      card = makeCard(key);
      CARDS.set(key, card);
      card.seat = w.seat;
    }
    const turned = !fresh && card.code !== w.code;
    paint(card, w.code, !!w.dim);
    card.halo.visible = !!w.hot;
    const was = card.target;
    card.target = w.pose;
    if (snap) {
      card.anim = null;
      continue;
    }
    if (fresh) {
      // dealt to you: flies up from the middle face down, spinning, and turns over in your hand
      const s = deal && deal.hand === S.hand && w.seat != null ? deal.start.get(w.seat) : null;
      const t0 = s ? deal.t0 + s[w.k] : null;
      if (t0 != null && now < t0 + DUR.me && deck) {
        const from = {
          p: deck.clone(),
          q: new Quaternion().setFromAxisAngle(UP, (Math.random() - 0.5) * 0.6).multiply(qFlat),
          s: w.pose.s * 0.45,
          f: Math.PI,
        };
        const mid = { ...w.pose, f: Math.PI },
          t1 = t0 + DUR.me * 0.6;
        card.anim = {
          t0,
          dur: t1 - t0,
          from,
          to: mid,
          arc: G.u * 0.6,
          spin: Math.PI * 1.5,
          hide: true,
          ease: easeOut,
          then: { t0: t1, dur: DUR.me * 0.4, from: mid, to: w.pose, arc: G.u * 0.12, ease: easeInOut },
        };
        continue;
      }
      // a board card: lies face down in its place, then turns over
      const t = w.flip && flips && flips.hand === S.hand ? flips.t[w.flip] : null;
      if (t != null && now < t + DUR.flip) {
        const down = { ...w.pose, f: Math.PI };
        card.anim = { t0: t, dur: DUR.flip, from: down, to: w.pose, arc: w.pose.s * 0.45, ease: easeInOut };
      }
      continue;
    }
    if (turned) {
      // shown at the showdown
      const from = was || w.pose;
      card.anim = {
        t0: now,
        dur: DUR.flip,
        from: { ...from, f: Math.PI },
        to: w.pose,
        arc: w.pose.s * 0.4,
        ease: easeInOut,
      };
    } else if (!samePose(was, w.pose) && !card.anim)
      card.anim = { t0: now, dur: 180, from: was || w.pose, to: w.pose, ease: easeOut };
    else if (card.anim && !samePose(was, w.pose)) retarget(card.anim, w.pose);
  }
  for (const card of [...CARDS.values()]) if (!want.has(card.key)) drop(card);
}
// a moving card whose place changed (the page reflowed): land where it is now
function retarget(a, pose) {
  let x = a;
  while (x.then) x = x.then;
  x.to = pose;
}
function stepCard(card, now) {
  let a = card.anim;
  while (a && now >= a.t0 + a.dur) {
    if (a.end) a.end(card);
    card.anim = a = a.then || null;
  }
  if (card.gone) return false;
  if (!a) {
    card.obj.visible = true;
    const t = card.target;
    put(card, t.p, t.q, t.s, t.f);
    return false;
  }
  if (now < a.t0) {
    card.obj.visible = !a.hide;
    put(card, a.from.p, a.from.q, a.from.s, a.from.f);
    return true;
  }
  card.obj.visible = true;
  const k = (now - a.t0) / a.dur,
    e = (a.ease || easeOut)(k);
  va.lerpVectors(a.from.p, a.to.p, e);
  va.y += (a.arc || 0) * 4 * e * (1 - e);
  qa.slerpQuaternions(a.from.q, a.to.q, e);
  if (a.spin) qa.premultiply(qb.setFromAxisAngle(UP, a.spin * (1 - e)));
  put(card, va, qa, a.from.s + (a.to.s - a.from.s) * e, a.from.f + (a.to.f - a.from.f) * e);
  return true;
}

// ---- chips ----
function compOf(chips, amount) {
  if (chips && DENOMS.some(d => chips[d] > 0)) return chips;
  return amount > 0 ? chipBreakdown(amount) : null;
}
const sameComp = (a, b) => DENOMS.every(d => ((a && a[d]) || 0) === ((b && b[d]) || 0));
// a stack's columns: one per value (a tall one split), in a row for a bet, in two rows for the pot
function columns(comp, pot) {
  const per = pot ? 12 : 10,
    most = pot ? 10 : 6,
    cols = [];
  for (const d of DENOMS) {
    let n = Math.min((comp && comp[d]) || 0, per * 3);
    while (n > 0 && cols.length < most) {
      const k = Math.min(n, per);
      cols.push({ d, n: k });
      n -= k;
    }
  }
  const gap = 2.15,
    rows = pot && cols.length > 4 ? 2 : 1,
    inRow = Math.ceil(cols.length / rows);
  cols.forEach((c, j) => {
    const row = Math.floor(j / inRow),
      col = j - row * inRow,
      n = Math.min(inRow, cols.length - row * inRow);
    c.x = (col - (n - 1) / 2) * gap + (row ? gap * 0.5 : 0);
    c.z = rows > 1 ? (row - 0.5) * gap * 0.95 : 0;
  });
  return cols;
}
// half a stack's width, from its middle to the right edge of its last column
function halfWidth(cols) {
  let m = 0;
  for (const c of cols) m = Math.max(m, c.x + 1);
  return m * G.chipR;
}
function stack(key, comp, at, pot) {
  let s = STACKS.get(key);
  if (!s) {
    s = { key, comp: null, cols: [], pos: at.clone(), target: at.clone(), anim: null };
    STACKS.set(key, s);
    s.fresh = true;
  } else s.fresh = false;
  if (!sameComp(s.comp, comp)) {
    s.comp = comp;
    s.cols = columns(comp, pot);
  }
  s.target.copy(at);
  return s;
}
function plateAt(i) {
  const plate =
    G.stage.querySelector(`#table .seat[data-i="${i}"] .plate`) ||
    G.stage.querySelector(`#meSeat .me[data-i="${i}"] .plate`);
  if (!plate) return null;
  const r = plate.getBoundingClientRect();
  return onPlane(r.left + r.width / 2, r.top + r.height / 2, G.chipR * 0.3);
}
function chips(ev, now) {
  const snap = G.fresh || reduced(),
    flights = (ev && ev.flights) || [],
    grew = (ev && ev.grew) || new Set(),
    u = G.u;
  // the pot sits left of its label (转牌 · 底池 …): its chips end where the label starts, however wide they are.
  // (The label is the span without a class; the first span is the phones' side view of the pot, .potstack.)
  const pot = G.stage.querySelector('#table .pot');
  let potEnd = null;
  if (pot) {
    const label = pot.querySelector(':scope>span:not(.potstack)') || pot,
      r = label.getBoundingClientRect();
    potEnd = onPlane(r.left - G.chipR * 0.4, r.top + r.height / 2);
  }
  const potComp = compOf(S.potChips, 0),
    potAt = cols => endAt(potEnd, cols);
  // bets that left: into the pot, or straight to a lone winner
  let collected = false;
  for (const f of flights) {
    if (f.kind !== 'bet') continue;
    const s = STACKS.get('bet' + f.i);
    if (!s) continue;
    STACKS.delete('bet' + f.i);
    const to = f.to != null ? plateAt(f.to) : potEnd && potAt(columns(potComp, true));
    if (!to || snap) continue;
    if (f.to == null) collected = true;
    FLYING.push({
      comp: s.comp,
      cols: s.cols,
      from: s.pos.clone(),
      to,
      t0: now,
      dur: f.to != null ? DUR.toWinner : DUR.collect,
      arc: u * 0.45,
      showAt: 0,
    });
  }
  // the pot won: from the middle to each winner, once the bets are in and the cards turned
  for (const f of flights) {
    if (f.kind !== 'pot' || !potEnd || snap) continue;
    const to = plateAt(f.to);
    if (!to) continue;
    const comp = greedy(f.amount),
      cols = columns(comp, true);
    FLYING.push({
      comp,
      cols,
      from: potAt(cols),
      to,
      t0: now + f.delay,
      dur: DUR.toWinner,
      arc: u * 0.6,
      showAt: collected ? now + DUR.collect - 60 : 0,
    });
  }
  // bets on the table now
  const keep = new Set();
  for (const el of G.stage.querySelectorAll('[data-bet-seat]')) {
    const i = +el.dataset.betSeat,
      p = S.seats[i];
    if (!p || !(p.bet > 0)) continue;
    const ch = el.querySelector('.stackchips') || el,
      r = ch.getBoundingClientRect();
    if (!r.width) continue;
    const comp = compOf(p.betChips, p.bet),
      at = onPlane(r.right, r.top + r.height / 2);
    if (!at) continue;
    at.x -= halfWidth(columns(comp, false));
    inside(at, u * 0.35);
    const s = stack('bet' + i, comp, at, false);
    keep.add(s.key);
    // chips going in: tossed from the player's seat
    if (!snap && (s.fresh || grew.has(i))) {
      const from = plateAt(i);
      if (from) s.anim = { t0: now, dur: 300, from, to: at.clone(), arc: u * 0.35 };
    } else if (snap) {
      s.anim = null;
      s.pos.copy(at);
    }
  }
  for (const k of [...STACKS.keys()]) if (k !== 'pot' && !keep.has(k)) STACKS.delete(k);
  // the pot: what was in the middle until the bets flying in land
  if (potEnd) {
    if (collected && !snap) {
      G.potNext = { comp: potComp, at: now + DUR.collect - 60 };
    } else {
      G.potNext = null;
      G.potShown = potComp;
    }
    const s = stack('pot', G.potShown, potEnd, true);
    s.end = potEnd.clone();
    placePot(s);
    if (snap) s.pos.copy(s.target);
  } else STACKS.delete('pot');
}
// a stack whose right end is at `end`, clamped to the table
function endAt(end, cols) {
  const p = end.clone();
  p.x -= halfWidth(cols);
  return inside(p, G.u * 0.6);
}
// the pot stack, after its chips changed: its right end stays by the label
function placePot(s) {
  s.target.copy(endAt(s.end, s.cols));
}
const jit = (j, d, k) => {
  const x = Math.sin(j * 12.9898 + d * 78.233 + k * 37.719) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};
function stepChips(now) {
  let busy = false;
  const n = { 1: 0, 5: 0, 10: 0, 25: 0 },
    r = G.chipR,
    th = r * 0.28;
  const lay = (cols, p) => {
    for (const c of cols) {
      const mesh = G.chips[c.d];
      for (let j = 0; j < c.n; j++) {
        const i = n[c.d]++;
        if (i >= CAP) continue;
        o3.position.set(
          p.x + c.x * r + jit(j, c.d, 0) * r * 0.05,
          p.y + th * (j + 0.5),
          p.z + c.z * r + jit(j, c.d, 1) * r * 0.05,
        );
        // The cap UVs start a quarter turn from the camera. Keep the top value readable.
        const yaw = j === c.n - 1 ? Math.PI / 2 + jit(j, c.d, 2) * 0.09 : jit(j, c.d, 2) * 0.55;
        o3.rotation.set(0, yaw, 0);
        o3.scale.setScalar(r);
        o3.updateMatrix();
        mesh.setMatrixAt(i, o3.matrix);
      }
    }
  };
  if (G.potNext && now >= G.potNext.at) {
    const s = STACKS.get('pot');
    if (s) {
      s.comp = G.potNext.comp;
      s.cols = columns(s.comp, true);
      placePot(s);
    }
    G.potShown = G.potNext.comp;
    G.potNext = null;
  }
  if (G.potNext) busy = true;
  for (const s of STACKS.values()) {
    let p = s.target;
    if (s.anim) {
      const a = s.anim,
        k = Math.min(1, Math.max(0, (now - a.t0) / a.dur)),
        e = easeOut(k);
      va.lerpVectors(a.from, a.to, e);
      va.y += a.arc * 4 * e * (1 - e);
      p = va;
      if (k >= 1) s.anim = null;
      else busy = true;
    }
    s.pos.copy(p);
    lay(s.cols, s.pos);
  }
  FLYING = FLYING.filter(f => {
    if (now >= f.t0 + f.dur) return false;
    busy = true;
    if (now < f.showAt) return true;
    const k = Math.max(0, (now - f.t0) / f.dur),
      e = easeInOut(k);
    va.lerpVectors(f.from, f.to, e);
    va.y += f.arc * 4 * e * (1 - e);
    lay(f.cols, va);
    return true;
  });
  for (const d of DENOMS) {
    const m = G.chips[d];
    m.count = Math.min(n[d], CAP);
    m.instanceMatrix.needsUpdate = true;
  }
  return busy;
}
// the faint outlines of the board's empty places
function slots() {
  const pool = G.slotMeshes || (G.slotMeshes = []);
  while (pool.length < G.slots.length) {
    const m = new Mesh(G.geo.slot, G.mat.slot);
    m.renderOrder = -1;
    G.scene.add(m);
    pool.push(m);
  }
  pool.forEach((m, j) => {
    const s = G.slots[j];
    m.visible = !!s;
    if (s) {
      m.position.copy(s.p);
      m.position.y = 0.3;
      m.quaternion.copy(s.q);
      m.scale.setScalar(s.s);
    }
  });
}

// no table yet (waiting for one, or for the server): the table top with nothing on it
function clear() {
  for (const card of [...CARDS.values()]) drop(card);
  STACKS.clear();
  FLYING = [];
  G.potShown = G.potNext = null;
  G.slots = [];
  if (measure() && G.table) {
    slots();
    stepChips(Date.now());
  }
  kick();
}
// ---- after every redraw of the HTML table (anim.js after()) ----
function update(ev) {
  if (!G || !G.on || !S || !measure()) return;
  if (!G.table) return;
  const now = Date.now();
  // the size of things comes from the board's first place, and its middle is the deck
  const board = G.stage.querySelector('#table .board:not(.two)'),
    first = board && board.querySelector('.card');
  if (first) {
    const w = flatWidth(first.getBoundingClientRect());
    if (w > 1) G.u = w;
  }
  G.chipR = G.u * 0.2;
  if (board) {
    const r = board.getBoundingClientRect();
    G.deckAt = onPlane(r.left + r.width / 2, r.top + r.height / 2, G.u * 0.06);
  }
  cards(ev, now);
  chips(ev, now);
  slots();
  G.fresh = false;
  kick();
}
function frame() {
  G.raf = 0;
  if (!G.on) return;
  const now = Date.now();
  let busy = false;
  for (const card of [...CARDS.values()]) busy = stepCard(card, now) || busy;
  busy = stepChips(now) || busy;
  G.renderer.render(G.scene, G.camera);
  // the first picture: hide the HTML table's own, and measure again without its tilted board cards
  if (!G.drawn && G.table) {
    G.drawn = true;
    document.body.classList.add('t3d');
    if (S) {
      G.fresh = true;
      update(null);
    }
  }
  if (busy && !G.raf) G.raf = requestAnimationFrame(frame);
}
function kick() {
  if (G && G.on && !G.raf) G.raf = requestAnimationFrame(frame);
}
