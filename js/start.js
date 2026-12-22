// Opening the page. It always opens in the lobby: a table left open when the page was closed is offered there
// (js/modes.js tableLeft), never entered by itself. Only an invite link goes straight into its room, and only once:
// ?room= leaves the address at once, so opening the page again finds the lobby.
import { enterOnline } from './modes.js';
import { localIdentity, serverDb, serverUrl } from './net.js';
import { normRoom } from './online.js';
import { dayIsOver, displayName, fetchBotNames, fetchPlayer, forgetIdentity } from './player.js';
import { PRESET } from './settings.js';
import { M, view } from './state.js';
import { store } from './util.js';

export async function boot() {
  M.nick = (store.get('poker.nick') || '').slice(0, 16);
  M.face = store.get('poker.face') || '';
  const invited = takeInvite();
  // a browser that last played an older version: its regular table was the one of the blinds last chosen
  if (store.get('poker.table') === null) store.set('poker.table', String(PRESET));
  // online play goes through the Verve server; without one, only practice is offered
  const srv = serverUrl();
  if (srv) {
    const id = localIdentity();
    M.server = true;
    M.db = serverDb(srv, id);
    M.uid = id.uid;
  }
  view.render(); // the lobby shows at once; the name and balance follow
  const bots = srv ? fetchBotNames().catch(() => {}) : null;
  if (M.uid) {
    try {
      const got = await fetchPlayer(M.uid, store.get('poker.token'));
      M.player = got.player;
      M.closing = got.closing;
    } catch (e) {
      M.lost = true;
    }
    if (dayIsOver(M.player, M.closing)) {
      forgetIdentity();
      location.reload();
      return;
    }
  }
  await bots;
  if (M.player) {
    M.nick = displayName(M.player.name).slice(0, 16);
    store.set('poker.nick', M.nick);
  }
  M.booted = true;
  if (M.mode) return;
  if (invited && M.db) {
    if (M.player) return enterOnline(invited, false);
    // no name yet: ask for one first; saving it goes on into the room
    M.prefill = invited;
    if (!M.lost) view.askName();
  }
  view.render();
}
function takeInvite() {
  const room = normRoom(new URLSearchParams(location.search).get('room'));
  if (room) history.replaceState(null, '', location.pathname);
  return room;
}
