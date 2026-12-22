// A WebSocket the tests hold the other end of: js/net.js opens it, the test plays the server.
export const sockets = [];
globalThis.WebSocket = class {
  constructor(url) {
    this.url = String(url);
    this.sent = [];
    this.readyState = 0;
    sockets.push(this);
  }
  close() {
    this.readyState = 3;
    if (this.onclose) this.onclose();
  }
  send(text) {
    this.sent.push(text === 'ping' ? text : JSON.parse(text));
  }
  // the line is up: your seat, then the table
  up(doc = null, S = {}) {
    this.readyState = 1;
    this.onopen();
    this.hear({ t: 'seat', doc });
    this.hear({ t: 'table', rev: 1, S: { hand: 1, turn: 4, seats: [], ...S } });
  }
  hear(m) {
    if (this.onmessage) this.onmessage({ data: typeof m === 'string' ? m : JSON.stringify(m) });
  }
};
