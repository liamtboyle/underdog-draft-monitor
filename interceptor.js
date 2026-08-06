// interceptor.js — runs in the PAGE's MAIN world at document_start.
// Wraps fetch + XHR to observe Underdog draft data and relays it to the content script via
// window.postMessage. Read-only; never modifies requests, never drafts.
//
// SECURITY NOTE — why the auth token never crosses this boundary. postMessage delivers to every
// listener on the page, and this page runs third-party script (analytics, a support widget, its own
// vendored bundles). An earlier version posted the bearer token across so the content script could
// refetch the draft; that handed a live credential to anything bothering to listen. It now stays in
// this closure, and the content script asks THIS file to make the request instead — so the token is
// never serialised into a message at all. Requests are allowlisted to Underdog's own API hosts so
// the proxy can't be turned into a general-purpose authenticated fetch by page script.
(function () {
  const send = (kind, payload, meta) =>
    window.postMessage({ __uddt: true, kind, payload, meta }, "*");

  let AUTH = null;                                    // stays here; never posted
  const ALLOW = /^https:\/\/(api|stats)\.underdogfantasy\.com\//i;

  // The user id, which is not a credential — the content script needs it to find your own entry.
  const jwtSub = (t) => {
    try {
      const raw = String(t).replace(/^Bearer\s+/i, "");
      const p = JSON.parse(atob(raw.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      return p.sub || p.user_id || p.uid || p.id || null;
    } catch (_) { return null; }
  };
  let announced = false;
  function noteAuth(tok) {
    AUTH = tok;
    if (announced) return;
    announced = true;
    send("auth", null, { sub: jwtSub(tok) });          // "you can start fetching", plus who you are
  }

  const classify = (url) => {
    if (!url) return null;
    if (/api\.underdogfantasy\.com\/.*\/drafts\/[0-9a-f-]+(\?|$)/i.test(url)) return "draft";
    if (/stats\.underdogfantasy\.com\/.*\/players(\?|$)/i.test(url)) return "players";
    if (/stats\.underdogfantasy\.com\/.*\/appearances(\?|$)/i.test(url)) return "appearances";
    if (/stats\.underdogfantasy\.com\/.*\/matches(\?|$)/i.test(url)) return "matches";
    return null;
  };

  const grabAuth = (headers) => {
    try {
      if (!headers) return null;
      if (headers instanceof Headers) return headers.get("authorization");
      if (Array.isArray(headers)) {
        const h = headers.find((p) => String(p[0]).toLowerCase() === "authorization");
        return h ? h[1] : null;
      }
      for (const k of Object.keys(headers)) if (k.toLowerCase() === "authorization") return headers[k];
    } catch (_) {}
    return null;
  };

  // ---- fetch ----
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    let url = typeof input === "string" ? input : (input && input.url) || "";
    let auth = grabAuth(init && init.headers) || (input && input.headers && grabAuth(input.headers));
    if (auth && /api\.underdogfantasy\.com/i.test(url)) noteAuth(auth);
    const p = origFetch.apply(this, arguments);
    const kind = classify(url);
    if (kind) {
      p.then((res) => {
        try {
          res.clone().json().then((json) => send(kind, json, { url })).catch(() => {});
        } catch (_) {}
      }).catch(() => {});
    }
    return p;
  };

  // ---- XHR ----
  const X = XMLHttpRequest.prototype;
  const origOpen = X.open, origSetH = X.setRequestHeader, origSend = X.send;
  X.open = function (method, url) { this.__uddt_url = url; return origOpen.apply(this, arguments); };
  X.setRequestHeader = function (k, v) {
    if (String(k).toLowerCase() === "authorization") {
      this.__uddt_auth = v;
      if (/api\.underdogfantasy\.com/i.test(this.__uddt_url || "")) noteAuth(v);
    }
    return origSetH.apply(this, arguments);
  };
  X.send = function () {
    const kind = classify(this.__uddt_url);
    if (kind) {
      this.addEventListener("load", function () {
        try { send(kind, JSON.parse(this.responseText), { url: this.__uddt_url }); } catch (_) {}
      });
    }
    return origSend.apply(this, arguments);
  };

  // ---- WebSocket: DIAGNOSTIC ONLY ----
  // Picks in fast drafts arrive over a push channel this file doesn't wrap, which is why a fast
  // room depends entirely on content.js's poll. Wiring the push path properly needs the transport
  // and the message shape confirmed, not guessed — so for now just identify it: log the socket URL
  // once, then the EVENT NAMES and top-level keys of the first few frames. Deliberately no payload
  // bodies (rosters, user data) in the console. Nothing here changes behaviour; it only reports.
  // The transport is confirmed Pusher (pusher-js 8.3.0), channel `draft-<draftId>`. The first cut
  // of this logged the first 8 frames flat and learned nothing: connect + subscribe + pong + error
  // is already 6 frames, and the socket reconnects often enough to replay that handshake before a
  // pick ever lands. So skip Pusher's own protocol events entirely — they're a known quantity — and
  // spend the budget on application frames only. Also log the payload's top-level keys, since the
  // event name alone doesn't say whether a frame carries the pick or just a nudge to refetch.
  // Still names only, never values: no rosters, no user data in the console.
  const OrigWS = window.WebSocket;
  if (OrigWS) {
    let logged = 0;
    const LOG_MAX = 25;
    const isProtocol = (ev) => /^pusher(_internal)?:/.test(ev || "");
    function shape(data) {
      try {
        if (typeof data !== "string") return typeof data;
        const j = JSON.parse(data);
        const ev = j.event || j.type || null;
        // Pusher double-encodes: the application payload rides as a JSON *string* in j.data.
        let dataKeys = null;
        try {
          const d = typeof j.data === "string" ? JSON.parse(j.data) : j.data;
          if (d && typeof d === "object") dataKeys = Object.keys(d).slice(0, 40);
        } catch (_) { dataKeys = "opaque-string"; }
        return { event: ev, channel: j.channel || null, keys: Object.keys(j), dataKeys };
      } catch (_) { return "non-json:" + String(data).slice(0, 24); }
    }
    window.WebSocket = function (url, protocols) {
      const ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
      try {
        console.log("[UDDT] websocket opened:", String(url).slice(0, 120));
        ws.addEventListener("message", (ev) => {
          const s = shape(ev.data);
          if (!s || typeof s !== "object" || isProtocol(s.event)) return;   // handshake noise
          // A frame on this room's channel means the board moved. Relay the fact, never the body:
          // content.js answers by refetching the draft endpoint, whose shape it already parses.
          // Confirmed live: event `pick_made`, channel `draft-<draftId>`, data carrying `pick`.
          // Matching on the channel rather than the event name means a renamed or additional
          // event still keeps the board current — the refetch is idempotent either way.
          if (/^draft-/.test(s.channel || "")) send("push", null, { event: s.event, channel: s.channel });
          if (logged >= LOG_MAX) return;
          logged++;
          console.log("[UDDT] ws APP frame " + logged + ":", JSON.stringify(s));
        });
      } catch (_) {}
      return ws;
    };
    window.WebSocket.prototype = OrigWS.prototype;
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach((k, i) => { window.WebSocket[k] = i; });
  }

  // ---- authenticated fetch proxy ----
  // The content script sends {__uddt_fetch, id, url}; we make the call with the token that never
  // left this closure and post the JSON back under that id. Only Underdog's own API hosts are
  // reachable, and only GETs — this exists to refetch the draft and the player pool, nothing else.
  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.__uddt_fetch !== true) return;
    const id = m.id;
    if (typeof m.url !== "string" || !ALLOW.test(m.url)) { send("proxy", null, { id, ok: false, why: "blocked" }); return; }
    origFetch(m.url, { headers: AUTH ? { authorization: AUTH } : {}, method: "GET" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => send("proxy", j, { id, ok: j != null }))
      .catch(() => send("proxy", null, { id, ok: false }));
  });

  console.log("[UDDT] interceptor active");
})();
