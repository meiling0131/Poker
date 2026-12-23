// Shared runtime state. Other modules read these live bindings and write through the setX() functions below.

// ---- session ----
// M.mode: null (menu) | 'bots' | 'online'
export const M = {
  room: null,
  creating: false,
  nick: '',
  face: '', // the face you chose (js/ui/faces.js), '' until you do
  mode: null,
  db: null,
  uid: null,
  me: null,
  host: false,
  online: false,
  server: false,
  ready: false,
  booted: false,
  player: null,
  solo: false,
  closing: false,
  lost: false, // the server could not be reached: your name and balance are not known
  offline: false, // the line to the table has been down for a moment
  leaving: false, // getting up: waiting for the chips to be back in the balance
  loading: '', // what is being fetched before the game can start: 'practice' or 'hu'
  taking: false, // chips coming home from a table left open
  home: null, // the same after sitting down in a friends room: done when they are, or could not be had
};
export let SESSION = 0; // bumped on every mode switch; async work from an older session drops its result
export let GEN = 0; // bumped when the table restarts; timers from an older generation do nothing
export let UNSUBS = []; // Firestore listeners to detach on the next mode switch

// ---- the table ----
export let S = null; // table state; in online mode this is the shared room doc

// ---- host only ----
export let H = []; // hole cards per seat
export let DECK = []; // the rest of the deck
export let SEATDOCS = {}; // uid → that player's seat doc
export let TT = null; // current action timer

// ---- my seat in an online room ----
export let MYHOLE = { hand: -1, c: null }; // my decrypted hole cards
export let MYDOC = null; // my own seat doc
export let SUBMITTED = -1; // turn number of the action I sent and the host has not applied yet
export let tableRef = null,
  myRef = null;

// ---- local UI ----
// lobby: rooms from the server (好友), the room row opened to join, the room being created (waiting for its password)
export const LOBBY = { rooms: null, open: null, confirm: null };
export let FLASH = ''; // a line said once: over the action row at the table, under the button in the lobby
export let PUSH = {}; // chips pushed into the bet zone, by denomination
export let PUSH_TURN = -1; // the turn PUSH belongs to
export let VOTED = null; // my answer to a question (run it twice, straddle), until the host records it
export let SPEED = 650; // bots mode pace (ms): 较慢 1100, 中等 650, 较快 250

// The UI registers its renderers here, so game code can redraw without importing the UI.
export const view = { render() {}, renderHero() {}, openFriends() {}, askName() {} };

export function setDECK(v) {
  DECK = v;
}
export function setFLASH(v) {
  FLASH = v;
}
export function setGEN(v) {
  GEN = v;
}
export function setH(v) {
  H = v;
}
export function setMYDOC(v) {
  MYDOC = v;
}
export function setMYHOLE(v) {
  MYHOLE = v;
}
export function setPUSH(v) {
  PUSH = v;
}
export function setPUSH_TURN(v) {
  PUSH_TURN = v;
}
export function setS(v) {
  S = v;
}
export function setSEATDOCS(v) {
  SEATDOCS = v;
}
export function setSESSION(v) {
  SESSION = v;
}
export function setSPEED(v) {
  SPEED = v;
}
export function setSUBMITTED(v) {
  SUBMITTED = v;
}
export function setTT(v) {
  TT = v;
}
export function setUNSUBS(v) {
  UNSUBS = v;
}
export function setVOTED(v) {
  VOTED = v;
}
export function setmyRef(v) {
  myRef = v;
}
export function settableRef(v) {
  tableRef = v;
}
