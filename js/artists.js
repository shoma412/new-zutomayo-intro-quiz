// アーティストごとの設定。URL の ?a=ID で切り替える（?a= がなければずとまよ。前からのリンクや QR コードはずとまよのまま）
//   name   : 正式な名前（見出しとタブのタイトル）
//   short  : 短い名前（左上の表示・切り替えボタン）
//   songs  : 曲のリストのファイル（開発者モードで書き換わる）
//   key    : 保存場所の区別。ずとまよは前からのデータをそのまま使うため空
//            （Firebase のランキングは ranking/{key}q10、自己ベストは zq-best4{key}）
//   theme  : 見た目（style.css の body.theme-○○）
export const ARTISTS = {
  zutomayo: { id: "zutomayo", name: "ずっと真夜中でいいのに。", short: "ずとまよ", songs: "./songs-zutomayo.js", key: "", theme: "zutomayo" },
  mga: { id: "mga", name: "Mrs. GREEN APPLE", short: "ミセス", songs: "./songs-mga.js", key: "mga-", theme: "mga" },
};
export const DEFAULT_ARTIST = "zutomayo";

export function pickArtist() {
  const q = new URLSearchParams(location.search).get("a");
  return ARTISTS[q] || ARTISTS[DEFAULT_ARTIST];
}

// 見た目だけ切り替える（タイトル・見出し・左上・色と背景）
export function applyTheme(a) {
  document.title = `${a.name}${/[A-Za-z]$/.test(a.name) ? " " : ""}イントロクイズ`; // 英語の名前のあとは1文字あける
  document.querySelector(".brand").innerHTML = `${a.short}<b>イントロ</b>`;
  const band = document.querySelector("#home h1 .band");
  if (band) band.textContent = a.name;
  document.body.classList.forEach((c) => c.startsWith("theme-") && document.body.classList.remove(c));
  document.body.classList.add(`theme-${a.theme}`);
}

// アーティストを指定したURL（部屋の参加リンクなど）。ずとまよは前と同じURLのまま
export function artistUrl(a, params = {}) {
  const u = new URLSearchParams();
  if (a.id !== DEFAULT_ARTIST) u.set("a", a.id);
  for (const [k, v] of Object.entries(params)) u.set(k, v);
  const s = u.toString();
  return `${location.origin}${location.pathname}${s ? `?${s}` : ""}`;
}
