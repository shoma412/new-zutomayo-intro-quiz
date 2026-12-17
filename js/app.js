import { connect, isOnline } from "./net.js";
import { createPlayer } from "./yt.js";
import { ARTISTS, pickArtist, applyTheme, artistUrl } from "./artists.js";

// どのアーティストのクイズか（?a=ID。js/artists.js）。曲のリストはアーティストごとのファイルから読む
const ARTIST = pickArtist();
applyTheme(ARTIST);
const SONGS = (await import(ARTIST.songs)).default;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
function toast(msg, ms = 2200) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}

// ---------- 画面切り替え ----------
let leaveView = () => {};
// 画面の見た目だけ切り替える（今の画面の後片付け leaveView はしない。部屋の結果発表で、部屋の見張りを続けるのに使う）
function swapView(name) {
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== name));
  $("#go-home").hidden = name === "home";
}
function show(name) {
  leaveView(); leaveView = () => {};
  swapView(name);
  if (name === "home") applyTheme(ARTIST); // 別のアーティストの部屋に入ったあと、元の見た目に戻す
  window.scrollTo(0, 0);
}
function stage(visible, { reveal = false, playing = false, text = "？？？" } = {}) {
  const s = $("#stage");
  s.hidden = !visible;
  s.classList.toggle("reveal", reveal);
  s.classList.toggle("playing", playing);
  $("#cover-text").textContent = text;
}

// ---------- プレイヤー ----------
let yt = null;
const ytReady = createPlayer("yt").then((p) => (yt = p));
let onYtError = () => {};
// 開発者ツールから確認するため
window.zq = { artist: ARTIST, get yt() { return yt; }, get solo() { return solo; }, get det() { return det; }, get songs() { return songs; }, detectOnset: (...a) => detectOnset(...a) };
ytReady.then((p) => p.onError((code) => onYtError(code)));

// ---------- 再生時間（○秒で止める） ----------
const LIMITS = [
  [0, "制限なし（押すまで流れる）"],
  ...[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.5, 2, 3, 5, 10].map((v) => [v, `${v}秒`]),
];
document.querySelectorAll("select.limit").forEach((sel) => {
  sel.innerHTML = LIMITS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  sel.value = String(store.get("zq-limit", 0));
  if (!sel.value) sel.value = "0";
  sel.onchange = () => store.set("zq-limit", +sel.value);
});
// ---------- 点数（ソロもマルチも共通） ----------
// 点数 = 速さの点 × 聴いた長さの倍率 × 回答の制限時間の倍率 × 選択肢の数の倍率
//   速さの点：音が鳴りはじめてから押すまでの秒数（0.01秒単位）。10000点から0.01秒ごとに12点減る（1秒で8800点、3秒で6400点、最低1000点）
//   倍率　　：聴いた音の長さ（再生時間＋もう少し再生・おかわりの分）が短いほど高い。
//             5秒で×1.00、1秒で×1.81、0.3秒で×2.42、0.1秒以下で×2.98（最大×3、最小×0.5）
//             「制限なし」は押すまでに聴いた秒数で決めて、さらに×0.6（わかるまで聴けるぶん控えめ）
//   もう少し再生（ソロ）：聴く長さが1秒増えるうえ、1回ごとにさらに×0.95
//             → 最初から長い再生時間を選んだときより少しだけ低くなる
//   不正解・時間切れ：その倍率での最高点の4割を減点（4択の当てずっぽうは平均すると損になる）
//   選択肢の数の倍率：4択で×1.00、2つ増やすごとに+0.06（6択×1.06、8択×1.12、10択×1.18）。正解したときだけ掛かる
//             （選択肢が多いほど当てずっぽうは当たりにくくなるので、減点はそのままでも損のまま）
//   回答の制限時間の倍率：10秒で×1.00、1秒短くするごとに+0.02（5秒で×1.10、3秒で×1.14、1秒で×1.18）
//             正解したときだけ掛かる。不正解・時間切れの減点は変わらない（短くすると時間切れが増えるぶんの見返り）
//             （最大の×1.18を超えると、0秒で押して当てずっぽうがわずかに得になるので、ここまでにしている）
// 数値は tools/score_sim.py と tools/rank_sim.py（ランキングを何万回も再現）でシミュレーションして決めた
const SCORE = { max: 10000, min: 1000, perSec: 1200, k: 0.35, refSec: 5, multMin: 0.5, multMax: 3, floorSec: 0.1, wrongRate: 0.4, moreSec: 1, moreRate: 0.95, unlimitedRate: 0.6, ansRate: 0.02, nchRate: 0.03 };
// 回答の制限時間（秒）。ソロと部屋づくりの画面で決められる（1〜10秒、ふつうは10秒）
const ANS = { min: 1, max: 10, def: 10 };
const clampAns = (v) => Math.round(Math.min(ANS.max, Math.max(ANS.min, +v || ANS.def)));
const ansMult = (ans) => 1 + SCORE.ansRate * (ANS.max - clampAns(ans));
// 選択肢の数（4〜10）。ソロと部屋づくりの画面で決める（ふつうは4択）
const NCH = { min: 4, max: 10, def: 4 };
const clampNch = (v) => Math.round(Math.min(NCH.max, Math.max(NCH.min, +v || NCH.def)));
const nchMult = (n) => 1 + SCORE.nchRate * (clampNch(n) - NCH.min);
const roundTo = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const speedPoints = (sec) => Math.max(SCORE.min, Math.round(SCORE.max - roundTo(Math.max(0, sec)) * SCORE.perSec));
const heardMult = (sec) => Math.max(SCORE.multMin, Math.min(SCORE.multMax, 1 + SCORE.k * Math.log2(SCORE.refSec / Math.max(SCORE.floorSec, sec))));
// limit: 再生時間（0=制限なし） / sec: 押すまでの秒数 / extra: もう少し再生・おかわりで足された秒数
// more: ソロの「もう少し再生」の回数 / free: 出題者が「続きから」で止めずに流した / ans: 回答の制限時間（秒）
// nch: 選択肢の数
function scoreFor({ ok, limit, sec, extra = 0, more = 0, free = false, ans = ANS.def, nch = NCH.def }) {
  let heard = (limit || 0) + extra;
  if (!limit || free) heard = Math.max(heard, sec);
  // 制限なしは、わかるまで聴けるぶん倍率を控えめに（出題者が「続きから」流したときは回答者のせいではないのでそのまま）
  const base = heardMult(heard) * (limit ? 1 : SCORE.unlimitedRate);
  const mult = roundTo(base * SCORE.moreRate ** more * ansMult(ans) * nchMult(nch));
  const pts = ok ? Math.round(speedPoints(sec) * mult) : -Math.round(SCORE.wrongRate * SCORE.max * base);
  return { pts, mult, heard: roundTo(heard) };
}
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

// クイズ（ひとり・部屋）の再生時間：スライドバーでも、数字の入力でも決められる（0.01秒単位）
// 保存：zq-limit2 = { sec, none }。none（制限なし）のときは 0 として扱う
const LIM = { min: 0.05, max: 60, def: 1 };
const roundSec = (v) => Math.round(v * 100) / 100;
function setupLimit(root) {
  const range = root.querySelector(".lim-range"), input = root.querySelector(".lim-input"), none = root.querySelector(".lim-none");
  const saved = store.get("zq-limit2", { sec: LIM.def, none: false });
  const hint = root.querySelector(".lim-hint");
  // 短いほど点の倍率が高いことを、その場で見せる
  const showHint = () => {
    if (none.checked) { hint.textContent = "点の倍率：押すまでに聴いた秒数で決まり、さらに×0.6（すぐ押すほど高い。安全だけど控えめ）"; return; }
    const m = heardMult(+input.value || LIM.def);
    hint.textContent = `点の倍率 ×${m.toFixed(2)}（短いほど高い／5秒で×1.00）`;
  };
  const show = (sec) => {
    input.value = sec.toFixed(2);
    range.value = String(Math.min(+range.max, Math.max(+range.min, sec)));
    showHint();
  };
  const save = () => { store.set("zq-limit2", { sec: +input.value || LIM.def, none: none.checked }); showHint(); };
  show(saved.sec || LIM.def);
  none.checked = !!saved.none;
  const lock = () => { range.disabled = input.disabled = none.checked; root.classList.toggle("off", none.checked); showHint(); };
  lock();
  range.oninput = () => { show(roundSec(+range.value)); save(); };
  input.oninput = () => { const v = +input.value; if (v >= LIM.min && v <= LIM.max) { range.value = String(Math.min(+range.max, Math.max(+range.min, v))); save(); } };
  input.onchange = () => { show(roundSec(Math.min(LIM.max, Math.max(LIM.min, +input.value || LIM.def)))); save(); };
  none.onchange = () => { lock(); save(); };
  // 別の画面で変えた値に合わせる（ソロと部屋づくりで同じ値を使う）
  root.sync = () => { const s = store.get("zq-limit2", saved); show(s.sec || LIM.def); none.checked = !!s.none; lock(); };
}
const readLimit = (id) => {
  const root = $(id);
  if (root.querySelector(".lim-none").checked) return 0;
  return roundSec(Math.min(LIM.max, Math.max(LIM.min, +root.querySelector(".lim-input").value || LIM.def)));
};
["#solo-limit", "#host-limit"].forEach((id) => setupLimit($(id)));
// 曲の設定の「試し聴き」の長さは、クイズの再生時間とは別に覚えておく
$("#set-len").options[0].text = "止めるまで流す";
$("#set-len").value = String(store.get("zq-preview", 0.5));
if (!$("#set-len").value) $("#set-len").value = "0.5";
$("#set-len").onchange = () => {
  store.set("zq-preview", +$("#set-len").value);
  const small = document.querySelector('#set-list .panel [data-a="preview"] small');
  if (small) small.textContent = `上の「聴く」ボタンの長さ（${lenLabel()}）だけ流します`;
};
// 曲が実際に鳴りはじめた瞬間を見つけて、そこから endSec までの残り時間ぴったりで止める。
// （0.1秒単位の短い再生でもずれにくいように、残り時間はタイマーで計る）
// ・広告が流れているあいだは「再生中」でも本編の位置が進まないので、位置が進みはじめてから数える
// ・タイマーが鳴ったときに本当に終わりまで進んでいるか確かめ、進んでいなければ（広告・読み込み中）待ち直す
// ・止めたあとも次の指示が来るまで見張り、広告明けなどで勝手に流れ出したら止める
let clipTimer = 0, clipTimeout = 0;
function stopAt(startSec, endSec, onEnd, onStart) {
  clearClip();
  let last = null, started = false, ended = false;
  const finish = () => { yt.pause(); if (!ended) { ended = true; onEnd?.(); } };
  const check = () => {
    if (!yt || !yt.playing()) { last = null; return; }
    const t = yt.time();
    const moving = last != null && t !== last;
    last = t;
    if (t >= endSec - 0.02) return finish(); // 終わりを過ぎている（広告明けに流れ出した場合も）
    if (t < startSec - 0.3 || !moving) return; // まだ本編が進んでいない（前の曲の位置・広告中）
    if (!started) { started = true; onStart?.(); }
    if (!clipTimeout) {
      clipTimeout = setTimeout(() => {
        clipTimeout = 0;
        // YouTube は位置の知らせが少し遅れるので、ほぼ終わりなら止める。まだ手前なら待ち直す
        const now = yt.playing() ? yt.time() : 0;
        if (now >= endSec - 0.12 || now >= t + (endSec - t) * 0.6) finish();
      }, Math.max(0, endSec - t) * 1000);
    }
  };
  clipTimer = setInterval(check, 10);
}
const clearClip = () => { clearInterval(clipTimer); clearTimeout(clipTimeout); clipTimeout = 0; };

// ---------- 曲リスト（設定はこのブラウザに保存） ----------
// 本来の設定は js/songs-{アーティスト}.js（開発者モードで書き換わる）。
// ブラウザに保存されるのは、そのブラウザの「曲の設定」で手で変えた分だけ（上書き）。
let BASE = SONGS.map((s) => ({ ...s }));
function buildSongs() {
  // 「曲の設定」画面をなくしたので、ブラウザに残っている古い上書きは使わない（全員 songs.js の設定で遊ぶ）
  const saved = [];
  const byId = new Map(saved.map((s) => [s.id, s]));
  const out = BASE.map((b) => {
    const s = { ...b, off: !!b.disabled };
    const o = byId.get(b.id);
    if (o?.mark) { s.start = o.start; s.mark = o.mark; }
    if (o?.offLocal) { s.off = !!o.off; s.offLocal = true; }
    return s;
  });
  for (const o of saved) if (o.custom && !BASE.some((b) => b.id === o.id)) out.push(o);
  return out;
}
let songs = buildSongs();
const saveSongs = () => store.set("zq-songs", songs);
const activeSongs = () => songs.filter((s) => !s.off);
function choicesFor(song, n = NCH.def) {
  const others = shuffle(activeSongs().filter((s) => s.id !== song.id)).slice(0, clampNch(n) - 1).map((s) => s.title);
  const choices = shuffle([song.title, ...others]);
  return { choices, answer: choices.indexOf(song.title) };
}

// ---------- ネットワーク ----------
let net = null;
const getNet = async () => (net ??= await connect());
const me = {
  id: sessionStorage.getItem("zq-pid") || Math.random().toString(36).slice(2, 10),
  name: store.get("zq-name", ""),
};
sessionStorage.setItem("zq-pid", me.id);

// ---------- みんなの曲の設定（Firebase の songs/{動画ID}） ----------
// 開発者モードで決めた開始位置・出す/出さないは Firebase に保存され、開いている全員にすぐ反映される。
// Firebase に無い曲は js/songs-{アーティスト}.js の値のまま。
const SONG_KEYS = ["start", "ok", "disabled"];
function applyShared(shared) {
  if (!shared) return;
  for (const b of BASE) {
    const o = shared[b.id];
    if (!o) continue;
    for (const k of SONG_KEYS) if (o[k] !== undefined) b[k] = o[k];
  }
  songs = buildSongs();
}
getNet().then((n) => n.watch("songs", applyShared)).catch((e) => console.warn("曲の設定を読み込めませんでした", e));
$("#net-mode").textContent = isOnline() ? "オンライン" : "ローカルモード";
if (!isOnline()) {
  $("#home-note").textContent =
    "いまはローカルモードです（Firebase 未設定）。部屋は同じブラウザの別タブからだけ入れます。友達と遊ぶには README の手順で Firebase を設定してください。";
}

// =====================================================
// ソロ
// =====================================================

const solo = {};
const soloBest = () => store.get(`zq-best4${ARTIST.key}`, 0); // 点数のつけ方を変えたので、前の自己ベストとは別に記録

function startSolo() {
  if (activeSongs().length < 4) return toast("曲が4曲以上必要です");
  solo.limit = readLimit("#solo-limit");
  show("solo");
  solo.ans = readAnswerSec("#solo-ans");
  solo.nch = clampNch($("#solo-nch").value);
  solo.total = +$("#solo-total").value; // ランキングの区分（再生できない曲を飛ばして問題数が減っても、選んだ数で記録）
  solo.qs = shuffle(activeSongs()).slice(0, solo.total);
  solo.i = -1; solo.score = 0; solo.log = [];
  leaveView = () => { clearInterval(solo.tick); clearClip(); yt?.stop(); stage(false); onYtError = () => {}; };
  onYtError = () => {
    if (solo.state !== "playing" && solo.state !== "prep") return;
    toast("この曲は再生できませんでした。次へ進みます");
    solo.qs.splice(solo.i, 1); solo.i--; nextSolo();
  };
  nextSolo();
}
async function nextSolo() {
  clearInterval(solo.tick);
  clearClip();
  $("#solo-extra").hidden = true;
  solo.i++;
  if (solo.i >= solo.qs.length) return endSolo();
  const s = solo.qs[solo.i];
  Object.assign(solo, choicesFor(s, solo.nch), { song: s, state: "prep", elapsed: 0, t0: null, more: 0 });
  $("#solo-count").textContent = `第${solo.i + 1}問 / ${solo.qs.length}`;
  $("#solo-score").textContent = `${solo.score} 点`;
  $("#solo-choices").innerHTML = "";
  $("#solo-feedback").textContent = ""; $("#solo-feedback").className = "feedback";
  stopAnswerTimer($("#solo-timer"), true);
  const b = $("#solo-buzz"); b.classList.remove("next");
  // 先に音を消して読み込み、広告があればここで済ませる。本編が流れはじめたのを確かめてから「▶ 再生」を押せるようにする
  solo.state = "prep";
  b.textContent = "⏳ 準備中…"; b.disabled = true;
  stage(true, { text: "準備中" });
  const n = solo.i;
  await (await ytReady).prepare(s.id, s.start);
  if (solo.i !== n || solo.state !== "prep" || $("#solo").hidden) return; // その間に次へ進んだ・やめた
  solo.state = "ready";
  b.textContent = "▶ 再生"; b.disabled = false;
  stage(true);
}
function soloBuzz() {
  const s = solo.song;
  if (solo.state === "ready") {
    solo.state = "playing";
    $("#solo-buzz").textContent = "早押し！";
    soloPlayClip();
    // 制限なしのときは、30秒聴いてもわからなければ強制的に回答へ
    if (!solo.limit) solo.tick = setInterval(() => { if (yt.time() - s.start > 30) soloBuzz(); }, 250);
  } else if (solo.state === "playing") {
    clearInterval(solo.tick);
    clearClip();
    yt.pause();
    $("#solo-extra").hidden = true;
    // 再生時間が決まっているときは「何秒聴いたか」ではなく「押すまでの速さ」で採点
    solo.elapsed = solo.limit
      ? (solo.t0 == null ? 0 : (performance.now() - solo.t0) / 1000)
      : Math.max(0, yt.time() - s.start);
    solo.state = "answering";
    stage(true, { text: `${solo.elapsed.toFixed(2)} 秒` });
    $("#solo-buzz").disabled = true;
    renderChoices($("#solo-choices"), solo.choices, soloAnswer);
    // 選ぶまでの残り時間（マルチと同じ秒数）。0になったら時間切れ
    startAnswerTimer($("#solo-timer"), performance.now() + solo.ans * 1000, () => performance.now(), solo.ans,
      () => { if (!$("#solo").hidden) soloAnswer(-1); });
  } else if (solo.state === "result") {
    nextSolo();
  }
}
// もう少し再生する：今の位置から1秒だけ流す（無音だったとき・聞き逃したとき用）
// 再生時間が「制限なし」のときは、止めずにそのまま流す
const MORE_SEC = 1;
function soloMore() {
  if (solo.state !== "playing") return;
  const s = solo.song;
  // まだ一度も鳴っていない（読み込み直後など）なら開始位置から
  const now = yt.time();
  const from = now >= s.start - 0.3 && now < s.start + 600 ? now : s.start;
  clearClip();
  solo.more++;
  const now2 = scoreFor({ ok: true, limit: solo.limit, sec: 0, extra: solo.more * SCORE.moreSec, more: solo.more, ans: solo.ans, nch: solo.nch });
  $("#solo-more").textContent = `＋ もう少し再生する（いまの倍率 ×${now2.mult.toFixed(2)}）`;
  yt.play(s.id, from);
  stage(true, { playing: true, text: "♪" });
  if (!solo.limit) return;
  stopAt(from, from + MORE_SEC,
    () => stage(true, { text: "わかった？" }),
    () => { solo.t0 ??= performance.now(); });
}
// 曲を頭から流す（再生時間が決まっていればその秒数で止める）
function soloPlayClip() {
  const s = solo.song;
  yt.play(s.id, s.start);
  stage(true, { playing: true, text: "♪" });
  $("#solo-extra").hidden = false;
  $("#solo-replay").hidden = !solo.limit;
  if (!solo.more) $("#solo-more").textContent = "＋ もう少し再生する";
  if (!solo.limit) return;
  stopAt(s.start, s.start + solo.limit,
    () => stage(true, { text: "わかった？" }),
    () => { solo.t0 ??= performance.now(); }); // 最初に鳴った瞬間から計る（聴き直しても計り直さない）
}
function soloAnswer(idx) {
  if (solo.state !== "answering") return;
  solo.state = "result";
  stopAnswerTimer($("#solo-timer"), true); // 答えたら残り時間の表示は消す
  const timeUp = idx < 0;
  const ok = idx === solo.answer;
  const sc = scoreFor({ ok, limit: solo.limit, sec: solo.elapsed, extra: solo.more * SCORE.moreSec, more: solo.more, ans: solo.ans, nch: solo.nch });
  const pts = sc.pts, rate = sc.mult;
  solo.score += pts;
  solo.log.push({ title: solo.song.title, ok, t: solo.elapsed, pts });
  markChoices($("#solo-choices"), idx, solo.answer);
  const fb = $("#solo-feedback");
  fb.className = "feedback " + (ok ? "ok" : "ng");
  const moreNote = solo.more ? `（もう少し再生 ${solo.more}回込み）` : "";
  fb.textContent = ok ? `正解！ ${solo.elapsed.toFixed(2)}秒・×${rate.toFixed(2)}で ${signed(pts)}点${moreNote}` : `${timeUp ? "⏰ 時間切れ…" : "ざんねん…"} ${signed(pts)}点　正解は「${solo.song.title}」`;
  $("#solo-score").textContent = `${solo.score} 点`;
  stage(true, { reveal: true });
  yt.resume();
  const b = $("#solo-buzz");
  b.disabled = false; b.classList.add("next");
  b.textContent = solo.i + 1 >= solo.qs.length ? "結果を見る →" : "次の問題 →";
}
function endSolo() {
  const best = soloBest();
  if (solo.score > best) store.set(`zq-best4${ARTIST.key}`, solo.score);
  show("solo-end");
  const correct = solo.log.filter((l) => l.ok).length;
  $("#solo-result").innerHTML = `${solo.score}<small style="font-size:16px"> 点</small>`;
  $("#solo-log").innerHTML =
    solo.log.map((l) => `<li class="${l.ok ? "" : "ng"}">${esc(l.title)} <small>${l.ok ? `${l.t.toFixed(2)}秒 ${signed(l.pts)}` : `× ${signed(l.pts)}`}</small></li>`).join("") +
    `<p class="note">${correct} / ${solo.log.length} 問正解　${solo.score > best ? "🌙 自己ベスト更新！" : `自己ベスト ${best} 点`}</p>`;
  // ランキング：最後まで遊んだときだけ登録できる
  const full = solo.log.length === solo.qs.length && RANK_COUNTS.includes(solo.total);
  $("#rank-form").hidden = !full;
  $("#rank-form").classList.remove("done");
  $("#rank-form-note").textContent = "ランキングに登録する（ニックネームは12文字まで・自分の最高点だけが残ります）";
  $("#rank-save").disabled = false;
  $("#rank-name").value = me.name || "";
  $("#solo-rank-head").textContent = ""; $("#solo-rank").innerHTML = "";
  if (full) showSoloRanking();
}

// ---------- ランキング（ひとりで遊ぶの最高点。Firebase の ranking/q{問題数}/{端末ID}） ----------
// 1つの端末につき1件。前より高い点のときだけ上書きする（名前は毎回更新）
const RANK_COUNTS = [5, 10, 15, 20];
const RANK_TOP = 30;
const rankId = store.get("zq-rid", "") || (() => { const id = Math.random().toString(36).slice(2, 12); store.set("zq-rid", id); return id; })();
const fmtLimit = (v) => (v ? `${v}秒` : "制限なし");
async function loadRanking(n) {
  const n2 = await getNet();
  const all = (await n2.get(`ranking/${ARTIST.key}q${n}`)) || {};
  return Object.entries(all).map(([id, r]) => ({ id, ...r })).filter((r) => typeof r.score === "number")
    .sort((a, b) => b.score - a.score || (a.at || 0) - (b.at || 0));
}
function renderRanking(el, list, n) {
  if (!list.length) { el.innerHTML = `<p class="note">まだ記録がありません。${n}問で遊んで最初の1人になろう</p>`; return; }
  const mine = list.findIndex((r) => r.id === rankId);
  const rows = list.slice(0, RANK_TOP).map((r, i) =>
    `<li class="${r.id === rankId ? "me" : ""}"><b>${esc(r.name)}</b>　${r.score}点 <small>${r.correct ?? "?"}/${n}問・${fmtLimit(r.limit)}${r.ans ? `・回答${r.ans}秒` : ""}${r.nch ? `・${r.nch}択` : ""}</small></li>`);
  if (mine >= RANK_TOP) rows.push(`<p class="note">あなたは ${mine + 1}位（${list[mine].score}点）</p>`);
  el.innerHTML = rows.join("");
}
const rankErr = (e) => /permission/i.test(String(e?.message || e)) ? "ランキングがまだ使えません（Firebase のルールに ranking を追加してください）" : "ランキングを読み込めませんでした";
async function showSoloRanking() {
  const n = solo.total;
  $("#solo-rank-head").textContent = `${n}問ランキング`;
  try { renderRanking($("#solo-rank"), await loadRanking(n), n); }
  catch (e) { $("#solo-rank").innerHTML = `<p class="note">${rankErr(e)}</p>`; }
}
$("#rank-form").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("#rank-name").value.trim().slice(0, 12);
  if (!name) { $("#rank-name").focus(); return toast("ニックネームを入れてください"); }
  store.set("zq-name", name); me.name = name;
  const n = solo.total, path = `ranking/${ARTIST.key}q${n}/${rankId}`;
  const btn = $("#rank-save"); btn.disabled = true;
  try {
    const n2 = await getNet();
    const prev = await n2.get(path);
    const entry = { name, score: solo.score, correct: solo.log.filter((l) => l.ok).length, limit: solo.limit, ans: solo.ans, nch: solo.nch, at: n2.now() };
    if (!prev || solo.score > prev.score) await n2.set(path, entry);
    else await n2.update(path, { name });
    $("#rank-form-note").textContent = !prev || solo.score > prev.score ? "✅ 登録しました！" : `✅ 名前を更新しました（前の記録 ${prev.score}点 のほうが高いので、点数はそのまま）`;
    $("#rank-form").classList.add("done");
    showSoloRanking();
  } catch (err) {
    toast(rankErr(err)); btn.disabled = false;
  }
};
let rankN = 10;
function openRanking() {
  show("rank");
  $("#rank-tabs").innerHTML = RANK_COUNTS.map((n) => `<button class="ghost ${n === rankN ? "on" : ""}" data-n="${n}">${n}問</button>`).join("");
  $("#rank-tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { rankN = +b.dataset.n; openRanking(); }));
  $("#rank-list").innerHTML = `<p class="note">読み込み中…</p>`;
  loadRanking(rankN).then((l) => renderRanking($("#rank-list"), l, rankN)).catch((e) => ($("#rank-list").innerHTML = `<p class="note">${rankErr(e)}</p>`));
}
$("#btn-rank").onclick = openRanking;

// ---------- 回答のカウントダウン（全モード共通） ----------
// 早押ししてから選択肢を選ぶまでの残り時間。数字と減っていくバーで見せる。0になったら時間切れ（不正解あつかい）
// end: 締め切りの時刻 / now: その時刻を計る関数（ソロは performance.now、マルチはサーバー時刻）
// sec: 制限時間（秒。バーの長さの基準）
function startAnswerTimer(el, end, now, sec, onEnd) {
  stopAnswerTimer(el);
  el.innerHTML = `<b></b><i><span></span></i>`;
  const num = el.querySelector("b"), bar = el.querySelector("span"), total = sec * 1000;
  const tick = () => {
    const left = Math.max(0, end - now());
    num.textContent = Math.ceil(left / 1000);
    bar.style.width = `${(left / total) * 100}%`;
    el.classList.toggle("hurry", left <= 3000);
    if (left <= 0) { stopAnswerTimer(el); onEnd?.(); }
  };
  tick();
  el._iv = setInterval(tick, 100);
}
function stopAnswerTimer(el, clear = false) {
  clearInterval(el._iv); el._iv = 0;
  if (clear) { el.innerHTML = ""; el.classList.remove("hurry"); }
}

function renderChoices(el, choices, onPick) {
  el.innerHTML = "";
  el.classList.toggle("many", choices.length > 4); // 選択肢が多いときは2列で小さめに
  choices.forEach((c, i) => {
    const b = document.createElement("button");
    b.textContent = c;
    b.onclick = () => onPick(i);
    el.appendChild(b);
  });
}
function markChoices(el, picked, answer) {
  [...el.children].forEach((b, i) => {
    b.disabled = true;
    b.classList.remove("picked");
    if (i === answer) b.classList.add("ok");
    else if (i === picked) b.classList.add("ng");
  });
}

// =====================================================
// マルチ：共通（再生の同期）
// =====================================================
// 部屋の状態 rooms/{code}:
//   audio: "host" | "all"     total: 問題数     phase: "lobby" | "q" | "end"
//   round: 何回目の対戦か（「同じメンバーでもう一度」で増える。無ければ1回目）
//   players/{pid}: { name, score, on }
//   q: { n, id, start, title, choices, answer, status, buzzer, buzzedAt, pick, locked, result,
//        pb: { token, state: "play"|"pause", from, at, until, reveal } }
//   pb.until: この再生位置で止める（null なら止めない）。再生時間・おかわりで使う
//   status: "prep" | "playing" | "buzzed" | "done"
//   prep: 問題の前の準備。各端末が音を消して読み込み（広告もここで済ませる）、players/{pid}/ready = n を書く。
//         全員そろったら（または PREP_MAX ミリ秒たったら）出題者が "playing" にして、全員同時に流す
const sync = { token: null, state: null, timer: 0 };
function applyPlayback(room, shouldPlay) {
  const q = room?.q;
  if (!q?.pb || !shouldPlay) return;
  // 誰かが押したら、出題者の指示を待たずにすぐ止める
  if (q.buzzer && q.status === "playing") { clearTimeout(sync.timer); clearClip(); yt?.pause(); return; }
  const { pb } = q;
  if (pb.token === sync.token && pb.state === sync.state) return;
  sync.token = pb.token; sync.state = pb.state;
  clearTimeout(sync.timer);
  clearClip();
  if (pb.state === "pause") return yt.pause();
  const go = () => {
    yt.play(q.id, pb.from + Math.max(0, (net.now() - pb.at) / 1000));
    // 止める位置が決まっていればそこで止める（答え合わせ中は止めない）
    if (pb.until != null && !pb.reveal) stopAt(pb.from, pb.until);
  };
  const delay = pb.at - net.now();
  if (delay > 30) { yt.cue(q.id, pb.from); sync.timer = setTimeout(go, delay); } else go();
}
function renderPlayers(el, room, { meId } = {}) {
  const ps = Object.entries(room?.players || {}).sort((a, b) => (b[1].score || 0) - (a[1].score || 0));
  const q = room?.q;
  el.innerHTML = ps.length
    ? ps.map(([id, p]) => {
        const cls = [q?.buzzer === id && q.status === "buzzed" ? "buzzer" : "", q?.locked?.[id] ? "locked" : "", p.on ? "" : "off", id === meId ? "me" : ""].join(" ");
        const mark = q?.buzzer === id && q.status === "buzzed" ? " 🔔" : q?.locked?.[id] ? " ✕"
          : q?.status === "prep" && room.audio === "all" && p.on && p.ready !== q.n ? " ⏳" : "";
        return `<li class="${cls}"><span>${esc(p.name)}${mark}</span><b>${p.score || 0}</b></li>`;
      }).join("")
    : `<li><span class="note">まだ誰もいません</span></li>`;
}
// 結果発表。部屋の見張りは続けるので、出題者が「もう一度」を押すとそのまま次の対戦に戻れる
// role: "host"（出題者）| "player"（回答者）
function showFinal(room, role) {
  if ($("#final").hidden) { swapView("final"); window.scrollTo(0, 0); }
  stage(false);
  $("#final-again").hidden = role !== "host";
  $("#final-wait").hidden = role !== "player";
  const ps = Object.values(room.players || {}).sort((a, b) => (b.score || 0) - (a.score || 0));
  $("#final-list").innerHTML = ps.map((p) => `<li>${esc(p.name)}　<b>${p.score || 0}</b> 点</li>`).join("") || "<li>参加者なし</li>";
}
const nameOf = (room, id) => room?.players?.[id]?.name || "だれか";

// =====================================================
// 出題者
// =====================================================
const host = {};
function setupAnswerSec(root) {
  const range = root.querySelector(".ans-range"), input = root.querySelector(".ans-input");
  const hint = root.querySelector(".ans-hint");
  // 短いほど正解したときの倍率が高いことを、その場で見せる
  const showHint = (v) => { hint.textContent = `点の倍率 ×${ansMult(v).toFixed(2)}（短いほど高い／10秒で×1.00。時間切れの減点は同じ）`; };
  const show = (v) => { input.value = v; range.value = String(Math.min(+range.max, Math.max(+range.min, v))); showHint(v); };
  root.sync = () => show(clampAns(store.get("zq-answer", ANS.def)));
  root.sync();
  range.oninput = () => { show(+range.value); store.set("zq-answer", +range.value); };
  input.oninput = () => { const v = +input.value; if (v >= ANS.min && v <= ANS.max) { range.value = String(Math.min(+range.max, Math.max(+range.min, v))); showHint(v); store.set("zq-answer", Math.round(v)); } };
  input.onchange = () => { const v = clampAns(input.value); show(v); store.set("zq-answer", v); };
}
["#solo-ans", "#host-ans"].forEach((id) => setupAnswerSec($(id)));
const readAnswerSec = (id) => clampAns($(id).querySelector(".ans-input").value);
// 部屋の制限時間（古い部屋には無いので10秒）
const roomAns = (room) => room?.answerSec || ANS.def;
const PREP_MAX = 12000; // 準備が終わらない人がいても、この時間で始める
// 準備が終わっていない回答者（全員の端末で鳴らすときだけ待つ。出題者自身は host.readyN で見る）
const prepWaiting = (room) => room.audio !== "all" ? [] :
  Object.entries(room.players || {}).filter(([id, p]) => p.on && id !== me.id && p.ready !== room.q.n);
function hostStartQ(n) {
  const q = host.room?.q;
  if (!q || q.n !== n || q.status !== "prep" || host.startedN === n) return;
  host.startedN = n;
  clearTimeout(host.prepTimer);
  const at = net.now() + (host.audio === "all" ? 700 : 200);
  net.update(host.path + "/q", {
    status: "playing", playAt: at,
    pb: { token: ++host.token, state: "play", from: q.start, at, until: host.limit ? q.start + host.limit : null },
  });
}

async function createRoom() {
  if (activeSongs().length < 4) return toast("曲が4曲以上必要です");
  const btn = $("#host-create"); btn.disabled = true;
  try {
    await getNet();
    await ytReady;
    yt.unlock(SONGS[0]?.id); // このタップの中で一度鳴らしておく（スマホ対策）
    const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code;
    do code = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join("");
    while (await net.get(`rooms/${code}/phase`));
    host.code = code;
    host.path = `rooms/${code}`;
    host.audio = "host"; // 広告で端末ごとにずれるので、鳴らすのは出題者の端末だけにした
    host.limit = readLimit("#host-limit");
    host.join = $("#host-join").checked;
    host.auto = $("#host-auto").checked;
    host.qs = shuffle(activeSongs()).slice(0, +$("#host-total").value);
    host.nch = clampNch($("#host-nch").value);
    host.i = -1;
    host.token = 0;
    host.autoKey = null;
    const room = { createdAt: net.now(), artist: ARTIST.id, audio: host.audio, limit: host.limit, answerSec: readAnswerSec("#host-ans"), nch: host.nch, total: host.qs.length, phase: "lobby" };
    if (host.join) {
      // 出題者も回答者の1人として参加する
      me.name = $("#host-name").value.trim() || "出題者";
      store.set("zq-name", me.name);
      room.players = { [me.id]: { name: me.name, score: 0, on: true } };
    }
    await net.set(host.path, room);
    if (host.join) net.onLeave(`${host.path}/players/${me.id}/on`);
    openHost();
  } catch (e) {
    console.error(e);
    toast("部屋を作れませんでした。Firebase の設定を確認してください", 4000);
  } finally { btn.disabled = false; }
}
function openHost() {
  show("host");
  const url = artistUrl(ARTIST, { room: host.code });
  $("#host-code").textContent = host.code;
  if (window.qrcode) {
    const qr = qrcode(0, "M"); qr.addData(url); qr.make();
    $("#host-qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }
  $("#host-copy").onclick = () => navigator.clipboard?.writeText(url).then(() => toast("コピーしました"), () => prompt("このリンクを送ってください", url));
  stage(true, { text: "待機中" });
  sync.token = null;
  // 自分も参加するときは早押しボタンを出し、「答えを見る」は隠す
  $("#host-me").hidden = !host.join;
  $("#host-answer-wrap").hidden = host.join;
  $("#host-more").textContent = `＋ おかわり ${moreSec()}秒`;
  $("#host-pbnote").textContent = host.limit
    ? `問題は開始位置から${host.limit}秒だけ流れます。おかわりで止まった所から${moreSec()}秒、続きからは止めずに流します`
    : "問題は止めるまで流れます。⏸ で止めて ▶ で続きから、おかわりで1秒ずつ流せます";
  const unwatch = net.watch(host.path, onHostRoom);
  onYtError = (code) => toast(`この曲は再生できませんでした（${code}）。パスしてください`, 4000);
  leaveView = () => {
    unwatch?.(); stopAnswerTimer($("#host-timer"), true); stopAnswerTimer($("#hm-timer"), true); clearTimeout(host.answerTimer); clearTimeout(host.autoTimer); clearTimeout(host.prepTimer); clearInterval(host.countdown);
    clearTimeout(sync.timer); clearClip(); yt?.stop(); stage(false); onYtError = () => {};
  };
}
function onHostRoom(room) {
  if (!room) return;
  host.room = room;
  const q = room.q;
  if (q?.status === "prep") {
    // 自分の端末の準備（1問につき1回）
    if (host.prepN !== q.n) {
      host.prepN = q.n;
      sync.token = null; clearTimeout(sync.timer); clearClip();
      yt.prepare(q.id, q.start).then(() => {
        host.readyN = q.n;
        if (host.join) net.update(host.path, { [`players/${me.id}/ready`]: q.n });
        if (host.room) onHostRoom(host.room);
      });
      clearTimeout(host.prepTimer);
      host.prepTimer = setTimeout(() => hostStartQ(q.n), PREP_MAX);
    }
    if (host.readyN === q.n && !prepWaiting(room).length) hostStartQ(q.n);
  }
  applyPlayback(room, true);
  renderPlayers($("#host-players"), room);

  // 早押しされた → 止めて回答待ち
  if (q?.status === "playing" && q.buzzer) {
    const pos = yt.time();
    net.update(host.path + "/q", {
      status: "buzzed", buzzedAt: net.now(), pick: null,
      pb: { token: ++host.token, state: "pause", from: pos, at: net.now() },
    });
    clearTimeout(host.answerTimer);
    host.answerTimer = setTimeout(() => judge(-1), (roomAns(host.room) + 1) * 1000);
  }
  // 回答が届いた → 判定
  if (q?.status === "buzzed" && q.pick != null) judge(q.pick);

  // 上の update の通知が先に届いていることがあるので、最新の状態で描く
  renderHost(host.room);
}
async function judge(pick) {
  const room = host.room, q = room?.q;
  if (!q || q.status !== "buzzed") return;
  // 同じ回答を二重に判定しない
  const key = `${q.n}-${q.buzzedAt}`;
  if (host.judged === key) return;
  host.judged = key;
  clearTimeout(host.answerTimer);
  const pid = q.buzzer;
  const pos = q.pb.from;
  const cur = room.players?.[pid]?.score || 0;
  // 曲が流れはじめてから押すまでの秒数（押した人の端末の時刻があればそれを使う）
  const sec = Math.max(0, ((q.buzzT || q.buzzedAt) - (q.playAt || q.buzzedAt)) / 1000);
  const ok = pick === q.answer;
  const sc = scoreFor({ ok, limit: room.limit, sec, extra: q.extra || 0, free: !!q.free, ans: roomAns(room), nch: room.nch || NCH.def });
  await net.update(host.path, { [`players/${pid}/score`]: cur + sc.pts });
  if (ok) return finishQ({ pid, ok: true, pick, pts: sc.pts, mult: sc.mult, sec: roundTo(sec).toFixed(2) });
  const locked = { ...(q.locked || {}), [pid]: true };
  const remaining = Object.entries(room.players || {}).filter(([id, p]) => p.on && !locked[id]);
  if (!remaining.length) return finishQ({ pid, ok: false, pick, pts: sc.pts }, locked);
  // 不正解：その人はこの問題では押せなくなり、曲を再開
  // （再生時間が決まっているときは、もう一度頭から○秒流す）
  const at = net.now() + 900;
  await net.update(host.path + "/q", {
    status: "playing", buzzer: null, buzzedAt: null, buzzT: null, pick: null, locked, playAt: at,
    result: { pid, ok: false, pick, pts: sc.pts },
    pb: room.limit
      ? { token: ++host.token, state: "play", from: q.start, at, until: q.start + room.limit }
      : { token: ++host.token, state: "play", from: pos, at, until: null },
  });
}
function finishQ(result, locked) {
  // 出題者の端末は常に再生しているので、今の位置から続けてMVを見せる
  const upd = {
    status: "done", result, pick: result?.pick ?? null,
    pb: { token: ++host.token, state: "play", from: yt.time(), at: net.now() + 300, reveal: true },
  };
  if (locked) upd.locked = locked;
  return net.update(host.path + "/q", upd);
}
function hostNext() {
  clearTimeout(host.autoTimer); clearInterval(host.countdown); // 自動で進む前に手で押したとき二重に進まないように
  host.i++;
  if (host.i >= host.qs.length) return hostFinish();
  const s = host.qs[host.i];
  const { choices, answer } = choicesFor(s, host.nch);
  clearTimeout(host.prepTimer);
  // まず全員の端末で準備（広告などを済ませる）→ そろったら hostStartQ で一斉に流す
  net.update(host.path, {
    phase: "q",
    q: {
      n: host.i + 1, id: s.id, start: s.start, title: s.title, choices, answer,
      status: "prep", buzzer: null, locked: null, result: null, pick: null,
    },
  });
}
// ---- 再生の操作（出題者） ----
// 頭から：決めた再生時間だけ（答え合わせ後は最後まで）
function hostReplay() {
  const q = host.room?.q;
  if (!q || q.status === "buzzed") return;
  const done = q.status === "done";
  hostSetPb({ state: "play", from: q.start, until: !done && host.limit ? q.start + host.limit : null, reveal: done });
}
// 止める
function hostPause() {
  const q = host.room?.q;
  if (!q || q.status === "buzzed") return;
  hostSetPb({ state: "pause", from: yt.time(), reveal: q.status === "done" });
}
// 続きから（止めずに流す）
function hostResume() {
  const q = host.room?.q;
  if (!q || q.status === "buzzed") return;
  // 問題中に止めずに流したら、押すまでに聴いた秒数で倍率を決める
  if (q.status === "playing") net.update(host.path + "/q", { free: true });
  hostSetPb({ state: "play", from: yt.time(), until: null, reveal: q.status === "done" });
}
// おかわり：今止まっている位置から、もう1回ぶん（再生時間の秒数）だけ流す
const moreSec = () => host.limit || 1;
function hostMore() {
  const q = host.room?.q;
  if (!q || q.status !== "playing") return;
  const from = yt.time();
  // おかわりで聴いた分は、倍率を決める「聴いた長さ」に足す
  net.update(host.path + "/q", { extra: roundTo((q.extra || 0) + moreSec()) });
  hostSetPb({ state: "play", from, until: from + moreSec() });
}
function hostSetPb(pb) {
  net.update(host.path + "/q", {
    pb: { token: ++host.token, at: net.now() + (host.audio === "all" ? 600 : 150), until: null, reveal: false, ...pb },
  });
}
function hostPass() {
  const q = host.room?.q;
  if (!q || q.status === "done") return;
  clearTimeout(host.answerTimer);
  finishQ(null);
}
function hostFinish() {
  clearTimeout(host.answerTimer);
  yt.stop();
  net.update(host.path, { phase: "end" });
}
// 同じメンバーでもう一度：同じ部屋・同じ設定のまま、点数を0に戻して待機に戻す。
// 曲は前の回に出なかったものを先に選ぶ（足りなければ前の回の曲も使う）
async function hostAgain() {
  const room = host.room;
  if (!room || room.phase !== "end") return;
  const btn = $("#final-again"); btn.disabled = true;
  try {
    const prev = new Set(host.qs.map((s) => s.id));
    const songs = activeSongs();
    host.qs = [...shuffle(songs.filter((s) => !prev.has(s.id))), ...shuffle(songs.filter((s) => prev.has(s.id)))].slice(0, host.qs.length);
    // 問題番号ごとに覚えていたことを忘れる（次の回も第1問から数え直すので）
    host.i = -1;
    host.autoKey = host.prepN = host.readyN = host.startedN = host.judged = null;
    clearTimeout(host.answerTimer); clearTimeout(host.autoTimer); clearTimeout(host.prepTimer); clearInterval(host.countdown);
    const upd = { phase: "lobby", q: null, total: host.qs.length, round: (room.round || 1) + 1 };
    for (const id of Object.keys(room.players || {})) { upd[`players/${id}/score`] = 0; upd[`players/${id}/ready`] = null; }
    await net.update(host.path, upd);
  } catch (e) {
    console.error(e);
    toast("もう一度を始められませんでした。通信状況を確認してください", 4000);
  } finally { btn.disabled = false; }
}
function renderHost(room) {
  const q = room.q;
  if (room.phase === "end") return showFinal(room, "host");
  if ($("#host").hidden) { swapView("host"); window.scrollTo(0, 0); } // 結果発表から「もう一度」で戻ってきた
  const st = $("#host-status");
  const next = $("#host-next");
  const last = host.i + 1 >= host.qs.length;
  if (room.phase === "lobby" || !q) {
    st.textContent = `参加を待っています（${Object.keys(room.players || {}).length}人）`;
    next.textContent = "最初の問題を流す";
    next.disabled = false;
    $("#host-answer").textContent = "";
  } else {
    $("#host-answer").textContent = q.title;
    const head = `第${q.n}問 / ${room.total}　`;
    if (q.status === "prep") {
      const all = Object.entries(room.players || {}).filter(([id, p]) => p.on && id !== me.id);
      const ready = room.audio === "all" ? `（準備できた人 ${all.length - prepWaiting(room).length}/${all.length}）` : "";
      st.textContent = head + `⏳ 準備中…${ready}`;
    } else if (q.status === "playing") {
      const lim = room.limit ? `（${room.limit}秒）` : "";
      st.textContent = head + (q.result && !q.result.ok ? `${nameOf(room, q.result.pid)}さん不正解（${signed(q.result.pts ?? 0)}点）… 再開${lim}` : `♪ 早押し受付中${lim}`);
    } else if (q.status === "buzzed") {
      st.textContent = head + `🔔 ${nameOf(room, q.buzzer)}さんが回答中…`;
    } else if (q.status === "done") {
      st.textContent = head + (q.result?.ok ? `⭕ ${nameOf(room, q.result.pid)}さん正解！ ${q.result.sec ?? "?"}秒・×${q.result.mult ?? "?"}で ${signed(q.result.pts)}点「${q.title}」` : `答えは「${q.title}」`);
    }
    next.textContent = last ? "結果発表へ" : "次の問題を流す";
    next.disabled = q.status !== "done";
  }
  stage(true, { reveal: !!q?.pb?.reveal, playing: q?.status === "playing", text: q?.status === "buzzed" ? "🔔" : q?.status === "prep" ? "準備中" : q ? "♪" : "待機中" });
  // 回答の残り時間（自分も回答者として参加しているときは、下の自分の欄に出るので出さない）
  if (q?.status === "buzzed" && !host.join) startAnswerTimer($("#host-timer"), (q.buzzedAt || net.now()) + roomAns(room) * 1000, () => net.now(), roomAns(room));
  else stopAnswerTimer($("#host-timer"), true);
  const noPb = !q || q.status === "buzzed" || q.status === "prep";
  ["#host-replay", "#host-pause", "#host-resume"].forEach((id) => ($(id).disabled = noPb));
  $("#host-more").disabled = !q || q.status !== "playing";
  $("#host-pass").disabled = !q || q.status === "done";
  if (host.join) renderAnswer(room, HM_UI, host, host.path);

  // 自動で次の問題へ（答え合わせから5秒後。問題ごとに1回だけ）
  if (host.auto && q?.status === "done" && host.autoKey !== q.n) {
    host.autoKey = q.n;
    clearTimeout(host.autoTimer); clearInterval(host.countdown);
    const at = Date.now() + 5000;
    const base = st.textContent;
    const tick = () => { st.textContent = `${base}　→ ${Math.max(0, Math.ceil((at - Date.now()) / 1000))}秒後に${last ? "結果発表" : "次の問題"}`; };
    tick(); host.countdown = setInterval(tick, 250);
    host.autoTimer = setTimeout(() => { clearInterval(host.countdown); hostNext(); }, 5000);
  }
}

// =====================================================
// 回答者
// =====================================================
const pl = {};
async function joinRoom() {
  const code = $("#join-code").value.trim().toUpperCase();
  const name = $("#join-name").value.trim();
  const err = $("#join-error");
  if (!/^[A-Z0-9]{4}$/.test(code)) return (err.textContent = "部屋コードは4文字です");
  if (!name) return (err.textContent = "名前を入れてください");
  err.textContent = "";
  $("#join-go").disabled = true;
  try {
    await getNet();
    await ytReady;
    yt.unlock(SONGS[0]?.id);
    const room = await net.get(`rooms/${code}`);
    if (!room) { err.textContent = "その部屋は見つかりません"; return; }
    // 部屋のアーティストの見た目にする（回答者の端末では曲を流さないので、見た目だけでよい）
    applyTheme(ARTISTS[room.artist] || ARTISTS.zutomayo);
    me.name = name; store.set("zq-name", name);
    pl.path = `rooms/${code}`;
    const prev = room.players?.[me.id];
    await net.update(pl.path, { [`players/${me.id}`]: { name, score: prev?.score || 0, on: true } });
    net.onLeave(`${pl.path}/players/${me.id}/on`);
    openPlayer(room);
  } catch (e) {
    console.error(e);
    err.textContent = "参加できませんでした。通信状況を確認してください";
  } finally { $("#join-go").disabled = false; }
}
function openPlayer(room) {
  show("player");
  pl.audio = room.audio;
  pl.lastPicked = null;
  pl.round = room.round || 1;
  $("#pl-me").textContent = me.name;
  $("#pl-sound").hidden = pl.audio !== "all";
  sync.token = null;
  const unwatch = net.watch(pl.path, onPlayerRoom);
  leaveView = () => {
    unwatch?.(); stopAnswerTimer($("#pl-timer"), true); clearInterval(pl.countdown); clearTimeout(sync.timer); yt?.stop(); stage(false);
    net.update(pl.path, { [`players/${me.id}/on`]: false });
  };
}
function onPlayerRoom(room) {
  pl.room = room; // 早押しのときに、サーバーに聞き直さずに使う
  if (!room) { toast("部屋がなくなりました"); return show("home"); }
  if (room.phase === "end") return showFinal(room, "player");
  // 出題者が「もう一度」を押した：結果発表から自分の画面に戻り、問題番号ごとに覚えていたことを忘れる
  if ((room.round || 1) !== pl.round) { pl.round = room.round || 1; pl.prepN = null; }
  if ($("#player").hidden) { swapView("player"); window.scrollTo(0, 0); }
  const q = room.q;
  // 全員の端末で鳴らすときは、問題の前に自分の端末で準備して「準備OK」を知らせる
  if (room.audio === "all" && q?.status === "prep" && pl.prepN !== q.n) {
    pl.prepN = q.n;
    sync.token = null; clearTimeout(sync.timer); clearClip();
    yt.prepare(q.id, q.start).then(() => net.update(pl.path, { [`players/${me.id}/ready`]: q.n }));
  }
  applyPlayback(room, room.audio === "all");
  renderPlayers($("#pl-players"), room, { meId: me.id });
  $("#pl-q").textContent = q ? `第${q.n}問 / ${room.total}` : "";
  // 出題者の端末だけで鳴らすときは、回答者の画面に動画は出さない
  stage(room.audio === "all", { reveal: !!q?.pb?.reveal, playing: q?.status === "playing", text: q?.status === "buzzed" ? "🔔" : q?.status === "prep" ? "準備中" : "♪" });
  renderAnswer(room, PL_UI, pl, pl.path);
}
const PL_UI = { st: "#pl-status", buzz: "#pl-buzz", timer: "#pl-timer", ch: "#pl-choices" };
const HM_UI = { st: "#hm-status", buzz: "#hm-buzz", timer: "#hm-timer", ch: "#hm-choices" };
// 早押しボタン・選択肢・制限時間の表示（回答者と、参加している出題者で共通）
function renderAnswer(room, ui, stt, path) {
  const q = room.q;
  const st = $(ui.st), buzz = $(ui.buzz), ch = $(ui.ch), timer = $(ui.timer);
  const locked = !!q?.locked?.[me.id];
  stopAnswerTimer(timer, true);
  if (!q) {
    st.textContent = "出題者が始めるのを待っています…";
    buzz.disabled = true; ch.innerHTML = "";
  } else if (q.status === "prep") {
    st.textContent = "⏳ 準備中… まもなく流れます";
    buzz.disabled = true; ch.innerHTML = "";
  } else if (q.status === "playing") {
    st.textContent = locked ? (q.result?.pid === me.id ? `✕ 不正解… ${signed(q.result.pts ?? 0)}点　この問題はもう押せません` : "この問題はもう押せません") : q.result && !q.result.ok ? `${nameOf(room, q.result.pid)}さん不正解！ チャンス` : "わかったら早押し！";
    buzz.disabled = locked || !!q.buzzer;
    ch.innerHTML = "";
  } else if (q.status === "buzzed") {
    buzz.disabled = true;
    if (q.buzzer === me.id) {
      st.textContent = "あなたの番！ 曲名は？";
      const key = `${q.n}-${q.buzzedAt}`;
      if (stt.choicesKey !== key) {
        stt.choicesKey = key;
        renderChoices(ch, q.choices, (i) => {
          [...ch.children].forEach((b) => (b.disabled = true));
          ch.children[i].classList.add("picked"); // 判定が来るまでの仮の印
          net.update(path + "/q", { pick: i });
        });
      }
    } else {
      st.textContent = `🔔 ${nameOf(room, q.buzzer)}さんが回答中…`;
      ch.innerHTML = "";
    }
    // 残り時間（全員に見せる。0になったら出題者の端末が時間切れとして判定する）
    startAnswerTimer(timer, (q.buzzedAt || net.now()) + roomAns(room) * 1000, () => net.now(), roomAns(room));
  } else if (q.status === "done") {
    buzz.disabled = true;
    const r = q.result;
    st.textContent = r?.ok
      ? (r.pid === me.id ? `⭕ 正解！ ${r.sec ?? "?"}秒・×${r.mult ?? "?"}で ${signed(r.pts)}点「${q.title}」` : `${nameOf(room, r.pid)}さん正解！（${signed(r.pts)}点）「${q.title}」`)
      : (r?.pid === me.id ? `✕ 不正解… ${signed(r.pts ?? 0)}点　答えは「${q.title}」` : `答えは「${q.title}」`);
    if (r?.pid === me.id && ch.children.length) markChoices(ch, r.pick, q.answer);
    else ch.innerHTML = "";
  }
}
// 押せるかどうかは手元に届いている最新の部屋の状態で決める（サーバーに聞き直すと、そのぶん曲が止まるのが遅れる）。
// 本当に一番乗りかはサーバーの claim で決まるので、ここで多少古くても問題ない
async function buzzIn(path, btn, room) {
  const t = net.now(); // 押した瞬間（点数の計算に使う）
  const q = room?.q;
  if (!q || q.status !== "playing" || q.buzzer || q.locked?.[me.id]) return;
  btn.disabled = true;
  // 曲が鳴っているのが自分の端末（出題者が回答者として参加しているとき）なら、通信を待たずにその場で止める
  if (path === host.path) { clearTimeout(sync.timer); clearClip(); yt?.pause(); }
  const ok = await net.claim(`${path}/q/buzzer`, me.id);
  if (ok) net.update(path + "/q", { buzzT: t });
  else toast("おしい！ 先を越されました");
}
const playerBuzz = () => buzzIn(pl.path, $("#pl-buzz"), pl.room);
const hostBuzz = () => buzzIn(host.path, $("#hm-buzz"), host.room);

// =====================================================
// 曲の設定
// =====================================================
const r2 = (v) => Math.max(0, Math.round(v * 100) / 100);
const BADGE = { auto: "自動", manual: "手動", miss: "検出できず" };

const fmt = (v) => (+v).toFixed(2);
// 印：このブラウザで変えた分（自動／手動／検出できず）＞ songs.js で確認済み（設定済み）＞ 未調整
const badgeText = (s) => BADGE[s.mark] || (s.ok ? "設定済み" : "未調整");
const badgeClass = (s) => s.mark || (s.ok ? "done" : "");
const REACTION = 0.2; // 「流しながら決める」で押すのが遅れるぶん、少し前にずらす
const set = { nowId: null, listenId: null };
const liOf = (s) => document.querySelector(`#set-list li[data-id="${CSS.escape(s.id)}"]`);
const lenLabel = () => (+$("#set-len").value ? `${$("#set-len").value}秒` : "止めるまで");

function openSettings() {
  show("settings");
  stage(true, { reveal: true });
  set.listenId = null;
  renderSettings();
  // 曲が流れているあいだだけ「♪ 曲名 ○秒のところ」を出す
  const timer = setInterval(() => {
    if (!yt) return;
    const playing = yt.playing();
    $("#set-now").hidden = !playing;
    if (playing) {
      $("#set-time").textContent = fmt(yt.time());
      $("#set-now-title").textContent = songs.find((x) => x.id === set.nowId)?.title || "";
    }
  }, 50);
  onYtError = (code) => toast(`この曲は埋め込み再生できません（${code}）。チェックを外してください`, 4000);
  leaveView = () => {
    clearInterval(timer); clearClip(); det.cancel = true; stopCapture();
    yt?.stop(); stage(false); onYtError = () => {};
  };
}
function playFrom(s, from) { set.nowId = s.id; yt.play(s.id, from); }
// 開始位置から「聴く」の長さだけ流す（止めるまでなら流しっぱなし）
function previewSong(s) {
  if (!yt) return;
  stopListening();
  const len = +$("#set-len").value;
  playFrom(s, s.start);
  if (len) stopAt(s.start, s.start + len); else clearClip();
}
function setStart(s, v, mark) {
  s.start = r2(v);
  s.mark = mark;
  saveSongs();
  const li = liOf(s);
  if (!li) return;
  li.querySelector(".sec b").textContent = fmt(s.start);
  const b = li.querySelector(".badge");
  b.className = "badge " + badgeClass(s); b.textContent = badgeText(s);
  const num = li.querySelector(".panel input[type=number]");
  if (num) num.value = fmt(s.start);
}
function renderSettings() {
  const list = $("#set-list");
  list.innerHTML = "";
  for (const s of songs) {
    const li = document.createElement("li");
    li.dataset.id = s.id;
    li.classList.toggle("off", !!s.off);
    li.innerHTML = `
      <div class="row">
        <input type="checkbox" ${s.off ? "" : "checked"} title="クイズに出す">
        <span class="t">${esc(s.title)}</span>
        <span class="badge ${badgeClass(s)}">${badgeText(s)}</span>
        <span class="sec"><small>開始</small> <b>${fmt(s.start)}</b>秒</span>
        <button class="ghost play" title="開始位置から聴く">▶</button>
      </div>`;
    li.querySelector(".row").onclick = (e) => {
      if (e.target.matches("input[type=checkbox]")) {
        s.off = !e.target.checked; s.offLocal = true; li.classList.toggle("off", s.off); saveSongs();
      } else if (e.target.closest(".play")) {
        if (!det.running) previewSong(s);
      } else togglePanel(li, s);
    };
    list.appendChild(li);
  }
}
// 曲をタップすると、その曲の調整パネルを開く（同時に開くのは1曲だけ）
function togglePanel(li, s) {
  const wasOpen = li.classList.contains("open");
  stopListening();
  document.querySelectorAll("#set-list li.open").forEach((x) => { x.classList.remove("open"); x.querySelector(".panel")?.remove(); });
  if (wasOpen) return;
  li.classList.add("open");
  li.appendChild(buildPanel(s));
}
function buildPanel(s) {
  const p = document.createElement("div");
  p.className = "panel";
  p.innerHTML = `
    <div>
      <div class="lbl">開始位置（クイズではここから流れます）</div>
      <div class="startline"><input type="number" min="0" step="0.01" value="${fmt(s.start)}"> 秒</div>
    </div>
    <div>
      <div class="lbl">開始位置をずらす（押すとすぐ聴けます）</div>
      <div class="nudge">
        <button class="ghost" data-d="-0.1">◀ 0.1秒早く</button>
        <button class="ghost" data-d="-0.05">◀ 0.05秒早く</button>
        <button class="ghost" data-d="0.05">0.05秒遅く ▶</button>
        <button class="ghost" data-d="0.1">0.1秒遅く ▶</button>
      </div>
    </div>
    <div class="actions">
      <button class="ghost" data-a="preview">▶ 開始位置から聴く<small>上の「聴く」ボタンの長さ（${lenLabel()}）だけ流します</small></button>
      <button class="ghost" data-a="listen">🎧 流しながら決める<small>曲が流れるので、イントロが始まった瞬間にもう一度押してください</small></button>
      <button class="ghost" data-a="find">🔍 この先で次に鳴る音を探す<small>今の開始位置より後ろで、音が鳴り始める位置を自動で探します（MVの頭のセリフを飛ばしたいとき）</small></button>
    </div>`;
  p.querySelector("input[type=number]").onchange = (e) => { setStart(s, +e.target.value || 0, "manual"); previewSong(s); };
  p.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b || det.running) return;
    if (b.dataset.d) { setStart(s, s.start + +b.dataset.d, "manual"); previewSong(s); }
    else if (b.dataset.a === "preview") previewSong(s);
    else if (b.dataset.a === "listen") {
      if (set.listenId === s.id) {
        // 押した位置を開始位置にして、すぐ聴かせる
        const t = yt.time() - REACTION;
        stopListening(); yt.pause();
        setStart(s, t, "manual");
        toast(`開始位置を ${fmt(s.start)} 秒にしました（押すのが遅れるぶん${REACTION}秒前にしています）`, 3500);
        previewSong(s);
      } else startListening(s, b);
    } else if (b.dataset.a === "find") detectSongs([s], { fromCurrent: true });
  };
  return p;
}
function startListening(s, btn) {
  clearClip();
  set.listenId = s.id;
  playFrom(s, Math.max(0, s.start - 3)); // 今の開始位置の少し前から流す
  btn.classList.add("rec");
  btn.innerHTML = "⏹ 今の位置を開始にする<small>イントロが始まった瞬間に押してください</small>";
}
function stopListening() {
  if (!set.listenId) return;
  set.listenId = null;
  const btn = document.querySelector('#set-list .panel [data-a="listen"]');
  if (btn) {
    btn.classList.remove("rec");
    btn.innerHTML = "🎧 流しながら決める<small>曲が流れるので、イントロが始まった瞬間にもう一度押してください</small>";
  }
}

// =====================================================
// 音の出だしの自動検出
// =====================================================
// YouTube の音はページから直接は取れないので、ブラウザの「タブの共有（音声つき）」で
// このタブの音を受け取り、音量が上がった瞬間の再生位置を記録する。
const det = { stream: null, ctx: null, an: null, buf: null, latency: 0, running: false, cancel: false };
const SOUND = 0.01;   // これより大きい振幅を「音が鳴った」とみなす（約 -40dB）
const PREROLL = 0.02; // 出だしが欠けないよう、検出位置より少しだけ前から始める
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function level() {
  det.an.getFloatTimeDomainData(det.buf);
  let m = 0;
  for (const v of det.buf) { const a = Math.abs(v); if (a > m) m = a; }
  return m;
}
async function waitSilence(ms, timeout) {
  const end = performance.now() + timeout;
  let quietSince = performance.now();
  while (performance.now() < end) {
    if (level() > SOUND) quietSince = performance.now();
    else if (performance.now() - quietSince >= ms) return true;
    await sleep(5);
  }
  return false;
}
async function waitSound(timeout) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    if (level() > SOUND) return performance.now();
    await sleep(2);
  }
  return null;
}
function stopCapture() {
  det.stream?.getTracks().forEach((t) => t.stop());
  det.ctx?.close();
  det.stream = det.ctx = det.an = null;
}
async function ensureCapture() {
  if (det.stream?.getAudioTracks()[0]?.readyState === "live") return true;
  if (!navigator.mediaDevices?.getDisplayMedia) {
    toast("このブラウザでは使えません。PCのChromeかEdgeで開いてください", 4500);
    return false;
  }
  let st;
  try {
    st = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: true, selfBrowserSurface: "include", systemAudio: "exclude",
    });
  } catch {
    toast("共有がキャンセルされました");
    return false;
  }
  if (!st.getAudioTracks().length) {
    st.getTracks().forEach((t) => t.stop());
    toast("音声が共有されていません。「このタブ」を選んで「タブの音声も共有する」をオンにしてください", 5000);
    return false;
  }
  st.getVideoTracks().forEach((t) => t.stop()); // 映像は使わない
  det.stream = st;
  det.ctx = new AudioContext();
  await det.ctx.resume();
  det.an = det.ctx.createAnalyser();
  det.an.fftSize = 256; // 約5ミリ秒ぶん
  det.buf = new Float32Array(det.an.fftSize);
  det.ctx.createMediaStreamSource(st).connect(det.an);
  st.getAudioTracks()[0].onended = () => { det.cancel = true; stopCapture(); };
  await calibrate();
  return true;
}
// 「ピッ」を鳴らして、音が出てから共有で届くまでの遅れを測る
async function calibrate() {
  yt?.pause();
  await waitSilence(200, 2000);
  const osc = det.ctx.createOscillator();
  const g = det.ctx.createGain();
  g.gain.value = 0.2; osc.frequency.value = 880;
  osc.connect(g).connect(det.ctx.destination);
  const t0 = performance.now();
  osc.start(); osc.stop(det.ctx.currentTime + 0.12);
  const t1 = await waitSound(1500);
  det.latency = t1 ? Math.min(0.4, Math.max(0, (t1 - t0) / 1000)) : 0.08;
  await sleep(250);
}
// 1曲ぶん：from 秒から流して、最初に音が鳴った再生位置を返す（見つからなければ null）
async function detectOnset(s, from) {
  yt.pause();
  await waitSilence(250, 3000);
  const samples = []; // [時刻(ms), 再生位置, 再生中か]
  set.nowId = s.id;
  yt.play(s.id, from);
  const t0 = performance.now();
  let hit = null;
  while (!det.cancel && performance.now() - t0 < 25000) {
    const now = performance.now();
    const t = yt.time();
    const ok = yt.playing() && t >= from - 0.3 && t < from + 25;
    samples.push([now, t, ok]);
    if (hit == null && level() > SOUND) hit = now - det.latency * 1000;
    if (hit != null) {
      // 鳴った瞬間の再生位置を、その前後で「再生中」だった時点から逆算する
      const refs = samples.filter((x) => x[2]);
      if (refs.length >= 3 || (refs.length && now - hit > 600)) {
        const ref = refs.reduce((a, b) => (Math.abs(b[0] - hit) < Math.abs(a[0] - hit) ? b : a));
        yt.pause();
        return Math.max(from, ref[1] + (hit - ref[0]) / 1000);
      }
      if (now - hit > 2000) break;
    }
    await sleep(3);
  }
  yt.pause();
  return null;
}
async function detectSongs(list, { fromCurrent = false } = {}) {
  if (det.running) return;
  if (!list.length) return toast("対象の曲がありません");
  if (!(await ensureCapture())) return;
  det.running = true; det.cancel = false;
  $("#det-cancel").hidden = false; $("#det-all").disabled = true;
  const st = $("#det-status");
  let found = 0, miss = 0;
  for (let i = 0; i < list.length && !det.cancel; i++) {
    const s = list[i];
    const li = document.querySelector(`#set-list li[data-id="${CSS.escape(s.id)}"]`);
    li?.classList.add("busy");
    li?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    st.textContent = `検出中 ${i + 1} / ${list.length}「${s.title}」`;
    // 🔍のときは今の開始位置の少し先から探す（今鳴っている音の続きを拾わないように）
    const from = fromCurrent ? s.start + (s.start > 0 ? 0.3 : 0) : 0;
    const t = await detectOnset(s, from);
    li?.classList.remove("busy");
    if (det.cancel) break;
    if (t == null) { miss++; if (!fromCurrent) setStart(s, s.start, "miss"); }
    else { found++; setStart(s, t - PREROLL, "auto"); }
  }
  yt.pause();
  det.running = false;
  $("#det-cancel").hidden = true; $("#det-all").disabled = false;
  st.textContent = det.cancel
    ? `中止しました（${found}曲 検出）`
    : `完了：${found}曲 検出${miss ? `、${miss}曲 見つからず` : ""}。「▶ 試聴」で確認して、ずれていたら±で直してください`;
  if (list.length === 1 && found) previewSong(list[0]);
}
function addSong() {
  const url = $("#add-url").value.trim();
  const title = $("#add-title").value.trim();
  const m = url.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/) || url.match(/^([\w-]{11})$/);
  if (!m) return toast("YouTubeのURLが読み取れません");
  if (!title) return toast("曲名を入れてください");
  if (songs.some((s) => s.id === m[1])) return toast("その動画はもう入っています");
  songs.push({ title, id: m[1], start: 0, custom: true });
  saveSongs(); renderSettings();
  $("#add-url").value = ""; $("#add-title").value = "";
  toast("追加しました");
}
function exportSongs() {
  const body = songs.map((s) => `  { title: ${JSON.stringify(s.title)}, id: ${JSON.stringify(s.id)}, start: ${fmt(s.start)}${s.ok || s.mark ? ", ok: true" : ""}${s.off ? ", disabled: true" : ""} },`).join("\n");
  const text = `export default [\n${body}\n];\n`;
  navigator.clipboard?.writeText(text).then(
    () => toast(`コピーしました。js/${ARTIST.songs.slice(2)} の中身と置き換えてください`, 3500),
    () => prompt("コピーしてください", text),
  );
}

// =====================================================
// 開発者モード（手元専用：開始位置を決めて js/songs-{アーティスト}.js に直接保存する）
// =====================================================
const dev = { i: 0, api: false, saveTimer: 0, listening: false };
// 開くにはパスワードが必要（ページのソースにはハッシュ値だけ置く）
// ※ ブラウザ側だけのカギなので「友達がうっかり触らない」程度の守り
const DEV_HASH = "02378d091ab302b4b1a43575cf5682d8109cd4566a0a8d257be41d2375ebd35b";
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
$("#btn-dev").onclick = () => {
  if (sessionStorage.getItem("zq-dev") === "1") return openDev();
  $("#dev-lock").hidden = false;
  $("#dev-pass").focus();
};
$("#dev-lock").onsubmit = async (e) => {
  e.preventDefault();
  const pass = $("#dev-pass");
  if ((await sha256(pass.value)) !== DEV_HASH) { toast("パスワードが違います"); pass.select(); return; }
  sessionStorage.setItem("zq-dev", "1"); // このタブを閉じるまでは聞かない
  pass.value = "";
  $("#dev-lock").hidden = true;
  openDev();
};
// 「聴く長さ」はクイズの再生時間とは別に覚えておく
$("#dev-len").innerHTML =
  [0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.5, 2, 3].map((v) => `<option value="${v}">${v}秒</option>`).join("") +
  `<option value="0">止めるまで</option>`;
$("#dev-len").value = String(store.get("zq-dev-len", 0.5));
if (!$("#dev-len").value) $("#dev-len").value = "0.5";
$("#dev-len").onchange = () => store.set("zq-dev-len", +$("#dev-len").value);

const devSong = () => BASE[dev.i];
async function openDev() {
  dev.api = await fetch("/api/ping", { cache: "no-store" }).then((r) => r.ok).catch(() => false);
  show("dev");
  stage(true, { reveal: true });
  $("#dev-jump").innerHTML = BASE.map((s, i) => `<option value="${i}">${i + 1}. ${esc(s.title)}</option>`).join("");
  const todo = BASE.findIndex((s) => !s.ok);
  dev.i = todo < 0 ? 0 : todo;
  $("#dev-save").textContent = isOnline()
    ? "変更はすぐ保存され、みんなの画面に反映されます"
    : "⚠ Firebase 未設定なので、このブラウザの中だけに保存されます";
  renderDev(true);
  const timer = setInterval(() => {
    if (yt) $("#dev-now").textContent = yt.playing() ? `♪ ${fmt(yt.time())} 秒のところ` : "";
  }, 50);
  window.addEventListener("keydown", devKeys);
  onYtError = (code) => toast(`この曲は埋め込み再生できません（${code}）。「クイズに出す」を外してください`, 4000);
  leaveView = () => {
    clearInterval(timer); clearClip(); devStopListen();
    window.removeEventListener("keydown", devKeys);
    yt?.stop(); stage(false); onYtError = () => {};
    songs = buildSongs(); // 決めた値をクイズにも反映
  };
}
function renderDev(cue) {
  const s = devSong();
  $("#dev-title").textContent = s.title;
  $("#dev-start").textContent = fmt(s.start);
  $("#dev-use").checked = !s.disabled;
  $("#dev-jump").value = String(dev.i);
  $("#dev-progress").textContent = `確認済み ${BASE.filter((x) => x.ok).length} / ${BASE.length}`;
  $("#dev-status").textContent = s.ok ? "✓ 確認済み" : "未確認";
  $("#dev-status").className = "badge " + (s.ok ? "done" : "");
  $("#dev-prev").disabled = dev.i === 0;
  if (cue) { devStopListen(); clearClip(); set.nowId = s.id; yt?.cue(s.id, s.start); }
}
function devPlay() {
  if (!yt) return;
  const s = devSong();
  devStopListen();
  const len = +$("#dev-len").value;
  set.nowId = s.id;
  yt.play(s.id, s.start);
  if (len) stopAt(s.start, s.start + len); else clearClip();
}
function devChanged() { renderDev(false); devSave(); }
function devNudge(d) { const s = devSong(); s.start = r2(s.start + d); devChanged(); devPlay(); }
function devListen() {
  const s = devSong();
  if (dev.listening) {
    const t = yt.time() - REACTION;
    devStopListen(); yt.pause();
    s.start = r2(t); devChanged();
    toast(`開始位置を ${fmt(s.start)} 秒にしました（押すのが遅れるぶん${REACTION}秒前）`, 3000);
    devPlay();
    return;
  }
  clearClip();
  dev.listening = true;
  set.nowId = s.id;
  yt.play(s.id, Math.max(0, s.start - 3)); // 今の開始位置の少し前から流す
  $("#dev-listen").classList.add("rec");
  $("#dev-listen").innerHTML = "⏹ 今の位置を開始にする <kbd>Enter</kbd>";
}
function devStopListen() {
  dev.listening = false;
  $("#dev-listen").classList.remove("rec");
  $("#dev-listen").innerHTML = "🎧 流しながら決める <kbd>Enter</kbd>";
}
async function devFind() {
  if (det.running) return;
  const s = devSong();
  devStopListen();
  if (!(await ensureCapture())) return;
  det.running = true; det.cancel = false;
  $("#dev-now").textContent = "🔍 探しています…";
  const t = await detectOnset(s, s.start + (s.start > 0 ? 0.3 : 0));
  det.running = false;
  if (t == null) return toast("この先で音が見つかりませんでした");
  s.start = r2(t - PREROLL); devChanged(); devPlay();
}
// 未確認（OK していない）曲をまとめて自動検出して、開始位置を入れる。
// OK の印は付けないので、あとで1曲ずつ聴いて確かめて OK する
async function devFindAll() {
  if (det.running) return;
  const list = BASE.filter((s) => !s.ok && !s.disabled);
  if (!list.length) return toast("未確認の曲はありません");
  devStopListen();
  if (!(await ensureCapture())) return;
  det.running = true; det.cancel = false;
  const btn = $("#dev-find-all");
  btn.firstChild.textContent = "■ 中止する";
  const miss = [];
  let found = 0, k = 0;
  for (; k < list.length && !det.cancel; k++) {
    const s = list[k];
    dev.i = BASE.indexOf(s); renderDev(false);
    $("#dev-now").textContent = `🔍 ${k + 1} / ${list.length} 曲目を探しています…`;
    const t = await detectOnset(s, 0);
    if (det.cancel) break;
    if (t == null) miss.push(s.title);
    else { s.start = r2(t - PREROLL); found++; renderDev(false); }
    if (found && found % 5 === 0) devSave(); // 途中で止まっても、それまでの分は残す
  }
  yt.pause();
  devSave();
  det.running = false;
  btn.firstChild.textContent = "🔍 未確認の曲をまとめて自動で探す";
  $("#dev-now").textContent = `${det.cancel ? "中止しました。" : "完了："}${found}曲 見つかりました${miss.length ? `、${miss.length}曲 見つからず（${miss.join("・")}）` : ""}`;
}
function devGo(i) {
  dev.i = Math.max(0, Math.min(BASE.length - 1, i));
  renderDev(true);
}
function devOk() {
  // OK＝確認して使える曲、なのでクイズにも出す
  devSong().ok = true;
  devSong().disabled = false;
  devSave();
  if (dev.i < BASE.length - 1) { devGo(dev.i + 1); devPlay(); }
  else { renderDev(false); toast(`全${BASE.length}曲おわりました。お疲れさまでした！`, 4000); }
}
function devToggleUse() { const s = devSong(); s.disabled = !s.disabled; devChanged(); }
// 少し待ってからまとめて songs.js に書き込む
function devSave() {
  clearTimeout(dev.saveTimer);
  $("#dev-save").textContent = "保存中…";
  dev.saveTimer = setTimeout(async () => {
    const done = [], fail = [];
    // みんなに反映（Firebase）
    try {
      const n = await getNet();
      const shared = Object.fromEntries(BASE.map((s) => [s.id, { start: s.start, ok: !!s.ok, disabled: !!s.disabled }]));
      await n.update("songs", shared); // 曲ごとに上書き（ほかのアーティストの曲の設定は残す）
      done.push(n.mode === "firebase" ? "みんなに反映" : "このブラウザに保存（ローカルモード）");
    } catch (e) {
      console.error(e);
      fail.push(/permission/i.test(e.message) ? "みんなへの反映（Firebase のルールに songs がありません）" : `みんなへの反映（${e.message}）`);
    }
    // 手元の開発用サーバーで開いているときは、js/songs-{アーティスト}.js にも書いておく（初期値・控え）
    if (dev.api) {
      try {
        const body = BASE.map((s) => ({ title: s.title, id: s.id, start: s.start, ok: !!s.ok, disabled: !!s.disabled }));
        const r = await fetch(`/api/songs?a=${ARTIST.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || r.status);
        done.push(`js/${ARTIST.songs.slice(2)} に保存`);
      } catch (e) {
        fail.push(`js/${ARTIST.songs.slice(2)} への保存（${e.message}）`);
      }
    }
    const time = new Date().toLocaleTimeString();
    $("#dev-save").textContent = [done.length ? `✓ ${done.join("・")}しました（${time}）` : "", fail.length ? `⚠ できなかった：${fail.join("・")}` : ""].filter(Boolean).join("　");
  }, 300);
}
function devKeys(e) {
  if (e.target.matches("input[type=number], input[type=text], select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 0.01 : 0.05;
  if (e.target.closest?.("button")) e.target.blur();
  switch (e.key) {
    case " ": devPlay(); break;
    case "ArrowLeft": devNudge(-step); break;
    case "ArrowRight": devNudge(step); break;
    case ",": devNudge(-0.5); break;
    case ".": devNudge(0.5); break;
    case "Enter": devListen(); break;
    case "ArrowDown": devOk(); break;
    case "ArrowUp": devGo(dev.i - 1); break;
    case "f": case "F": devFind(); break;
    case "x": case "X": devToggleUse(); break;
    default: return;
  }
  e.preventDefault(); // ボタンにフォーカスがあっても二重に動かないように
}

// =====================================================
// ボタンの割り当て
// =====================================================

$("#dev-play").onclick = devPlay;
$("#dev-listen").onclick = devListen;
$("#dev-find").onclick = devFind;
$("#dev-find-all").onclick = () => (det.running ? (det.cancel = true) : devFindAll());
$("#dev-ok").onclick = devOk;
$("#dev-prev").onclick = () => devGo(dev.i - 1);
$("#dev-jump").onchange = (e) => devGo(+e.target.value);
$("#dev-use").onchange = devToggleUse;
document.querySelector(".devnudge").onclick = (e) => {
  const b = e.target.closest("button[data-d]");
  if (b) devNudge(+b.dataset.d);
};
$("#go-home").onclick = () => show("home");
$("#btn-solo").onclick = () => { $("#solo-limit").sync(); $("#solo-ans").sync(); syncNch(); show("solo-setup"); };
$("#solo-start").onclick = startSolo;
$("#solo-buzz").onclick = soloBuzz;
$("#solo-replay").onclick = () => { if (solo.state === "playing") soloPlayClip(); };
$("#solo-more").onclick = soloMore;
$("#solo-again").onclick = startSolo;
$("#btn-host").onclick = () => { $("#host-limit").sync(); $("#host-ans").sync(); syncNch(); show("host-setup"); };
$("#host-create").onclick = createRoom;
$("#final-again").onclick = hostAgain;
$("#host-next").onclick = hostNext;
$("#host-replay").onclick = hostReplay;
$("#host-pause").onclick = hostPause;
$("#host-resume").onclick = hostResume;
$("#host-more").onclick = hostMore;
$("#hm-buzz").onclick = hostBuzz;
$("#host-join").onchange = () => { $("#host-name-wrap").hidden = !$("#host-join").checked; };
$("#host-name").value = me.name;
$("#host-pass").onclick = hostPass;
$("#host-finish").onclick = () => { if (confirm("ここで終了して結果発表しますか？")) hostFinish(); };
$("#btn-join").onclick = () => show("join");
$("#join-go").onclick = joinRoom;
$("#join-name").value = me.name;
$("#pl-buzz").onclick = playerBuzz;
$("#pl-sound").onclick = () => yt?.resume();
// 「曲の設定」画面はトップから外した（曲は開発者モードで決める）
$("#set-stop").onclick = () => { stopListening(); clearClip(); yt?.pause(); };
$("#det-all").onclick = () => detectSongs(songs.filter((s) => !s.off && (!$("#det-only-new").checked || !s.mark || s.mark === "miss")));
$("#det-cancel").onclick = () => { det.cancel = true; };
$("#add-go").onclick = addSong;
$("#set-export").onclick = exportSongs;
$("#set-reset").onclick = () => {
  if (!confirm("開始秒数や追加した曲をすべて初期値に戻しますか？")) return;
  try { localStorage.removeItem("zq-songs"); } catch {}
  songs = buildSongs(); renderSettings();
};
// スペースキーでも早押しできる（PC向け）
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || e.target.matches("input, select, textarea")) return;
  if (!$("#solo").hidden) { e.preventDefault(); if (!$("#solo-buzz").disabled) soloBuzz(); }
  if (!$("#player").hidden) { e.preventDefault(); if (!$("#pl-buzz").disabled) playerBuzz(); }
  if (!$("#host").hidden && host.join) { e.preventDefault(); if (!$("#hm-buzz").disabled) hostBuzz(); }
});

// PC：右の操作パネルが画面より高いときは、動画を上に寄せてスクロールについてくるようにする（CSS の main.tall）
const tallCheck = () => {
  const v = [...document.querySelectorAll(".view")].find((x) => !x.hidden);
  document.querySelector("main").classList.toggle("tall", !!v && v.offsetHeight > innerHeight - 120);
};
new ResizeObserver(tallCheck).observe(document.querySelector("main"));
addEventListener("resize", tallCheck);

// 選択肢は数字キーでも選べる（PC）。1〜9、10番目は 0
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  const d = /^(?:Digit|Numpad)([0-9])$/.exec(e.code)?.[1];
  if (!d) return;
  const n = d === "0" ? 10 : +d;
  const view = [...document.querySelectorAll(".view")].find((v) => !v.hidden);
  const btn = view?.querySelectorAll(".choices button")[n - 1];
  if (btn && !btn.disabled && btn.offsetParent) { e.preventDefault(); btn.click(); }
});

// 問題数は、選択肢を並べたボタン（セグメント）で選ぶ。中身は元の select のまま
function segmentize(sel, unit = "") {
  const seg = document.createElement("div");
  seg.className = "seg"; seg.setAttribute("role", "radiogroup");
  const draw = () => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v === sel.value)));
  [...sel.options].forEach((o) => {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "radio"); b.dataset.v = o.value;
    b.innerHTML = `${esc(o.text)}<small>${unit}</small>`;
    b.onclick = () => { sel.value = o.value; sel.dispatchEvent(new Event("change")); draw(); };
    seg.appendChild(b);
  });
  sel.classList.add("seg-src"); sel.after(seg); draw();
  sel.addEventListener("change", draw);
}
segmentize($("#solo-total"), "問");
segmentize($("#host-total"), "問");
// 選択肢の数：ソロと部屋づくりで同じ値を使う（zq-nch に保存）。多いほど正解したときの倍率が少し上がる
function syncNch() {
  const n = String(clampNch(store.get("zq-nch", NCH.def)));
  ["#solo-nch", "#host-nch"].forEach((id) => {
    const sel = $(id);
    if (sel.value !== n) { sel.value = n; sel.dispatchEvent(new Event("change")); }
    sel.closest(".field").querySelector(".nch-hint").textContent = `点の倍率 ×${nchMult(n).toFixed(2)}（多いほど高い／4択で×1.00）`;
  });
}
["#solo-nch", "#host-nch"].forEach((id) => {
  segmentize($(id), "択");
  $(id).addEventListener("change", () => { const v = clampNch($(id).value); if (v !== clampNch(store.get("zq-nch", NCH.def))) { store.set("zq-nch", v); syncNch(); } });
});
syncNch();

// トップのアーティスト切り替え（押すとそのアーティストのURLで開き直す）
$("#artist-switch").innerHTML = Object.values(ARTISTS).map((a) =>
  `<a href="${esc(artistUrl(a))}" class="${a.id === ARTIST.id ? "on" : ""}" ${a.id === ARTIST.id ? 'aria-current="page"' : ""}>${esc(a.short)}</a>`).join("");

// ?room=ABCD で開いたら参加画面へ
const qRoom = new URLSearchParams(location.search).get("room");
if (qRoom) { $("#join-code").value = qRoom.toUpperCase(); show("join"); }
else show("home");
