// 部屋の状態をみんなで共有するための通信部分。
// Firebase Realtime Database があればそれを使い、なければ同じブラウザのタブ間で共有する。
import { firebaseConfig } from "./config.js";

const FB = "https://www.gstatic.com/firebasejs/10.12.2/";

export const isOnline = () => !!(firebaseConfig.apiKey && firebaseConfig.databaseURL);

export async function connect() {
  return isOnline() ? firebaseNet() : localNet();
}

// ---------- Firebase ----------
async function firebaseNet() {
  const { initializeApp } = await import(FB + "firebase-app.js");
  const db = await import(FB + "firebase-database.js");
  const app = initializeApp(firebaseConfig);
  const d = db.getDatabase(app);
  let offset = 0;
  db.onValue(db.ref(d, ".info/serverTimeOffset"), (s) => (offset = s.val() || 0));
  const r = (p) => db.ref(d, p);
  return {
    mode: "firebase",
    now: () => Date.now() + offset,
    get: async (p) => (await db.get(r(p))).val(),
    set: (p, v) => db.set(r(p), v),
    update: (p, v) => db.update(r(p), v),
    remove: (p) => db.remove(r(p)),
    watch: (p, cb) => db.onValue(r(p), (s) => cb(s.val())),
    // 早押し：サーバー側で順番が決まるので、同時押しでも1人だけが取れる
    claim: async (p, value) => {
      const res = await db.runTransaction(r(p), (cur) => (cur ? undefined : value));
      return res.committed;
    },
    onLeave: (p) => db.onDisconnect(r(p)).remove(),
  };
}

// ---------- ローカル（同じブラウザのタブ間） ----------
function localNet() {
  const KEY = "zq-local-db";
  const ch = new BroadcastChannel("zq-local");
  const load = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
  };
  const save = (db) => {
    localStorage.setItem(KEY, JSON.stringify(db));
    ch.postMessage("change");
    fire();
  };
  const parts = (p) => p.split("/").filter(Boolean);
  const read = (db, p) => parts(p).reduce((o, k) => (o == null ? undefined : o[k]), db);
  const write = (db, p, v) => {
    const ks = parts(p);
    let o = db;
    ks.slice(0, -1).forEach((k) => (o = o[k] = typeof o[k] === "object" && o[k] ? o[k] : {}));
    if (v === null || v === undefined) delete o[ks.at(-1)];
    else o[ks.at(-1)] = JSON.parse(JSON.stringify(v));
  };
  const watchers = [];
  function fire() {
    const db = load();
    for (const w of watchers) {
      const v = JSON.stringify(read(db, w.p) ?? null);
      if (v !== w.last) { w.last = v; w.cb(JSON.parse(v)); }
    }
  }
  ch.onmessage = fire;
  return {
    mode: "local",
    now: () => Date.now(),
    get: async (p) => read(load(), p) ?? null,
    set: async (p, v) => { const db = load(); write(db, p, v); save(db); },
    update: async (p, v) => {
      const db = load();
      for (const [k, val] of Object.entries(v)) write(db, p + "/" + k, val);
      save(db);
    },
    remove: async (p) => { const db = load(); write(db, p, null); save(db); },
    watch: (p, cb) => {
      const w = { p, cb, last: undefined };
      watchers.push(w);
      setTimeout(fire, 0);
      return () => watchers.splice(watchers.indexOf(w), 1);
    },
    claim: async (p, value) => {
      const db = load();
      if (read(db, p)) return false;
      write(db, p, value); save(db);
      return true;
    },
    onLeave: () => {},
  };
}
