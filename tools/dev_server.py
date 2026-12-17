"""開発用サーバー（手元専用）

クイズのファイルを配信しつつ、開発者モードからの保存リクエストを受けて
js/songs-{アーティスト}.js を書き換える。GitHub Pages では使わない。

  python tools/dev_server.py        → http://localhost:8765
"""
import json
import os
import re
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# アーティストごとの曲のリスト（js/artists.js と合わせる）
ARTISTS = {
    "zutomayo": ("songs-zutomayo.js", "ずっと真夜中でいいのに。 ZUTOMAYO"),
    "mga": ("songs-mga.js", "Mrs. GREEN APPLE」の動画と、公式の音源「Mrs. GREEN APPLE - Topic」、「UNIVERSAL MUSIC JAPAN"),
}
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765

HEADER = """// 出題する曲のリスト（すべて公式チャンネル「{channel}」の動画）
// id       : YouTube の動画ID（https://www.youtube.com/watch?v=●●● の ●●● の部分）
// start    : 再生を始める秒数（音が鳴り始める位置）
// ok       : 開発者モードで確認済み
// disabled : クイズに出さない
//
// このファイルは開発者モード（tools/dev_server.py で開いたときのトップ画面）から自動で書き換わります。
export default [
"""


def js_str(s):
    return json.dumps(s, ensure_ascii=False)


def render(songs, channel):
    lines = []
    for s in songs:
        parts = [f"title: {js_str(s['title'])}", f"id: {js_str(s['id'])}", f"start: {round(float(s.get('start', 0)), 2)}"]
        if s.get("ok"):
            parts.append("ok: true")
        if s.get("disabled"):
            parts.append("disabled: true")
        lines.append("  { " + ", ".join(parts) + " },")
    return HEADER.replace("{channel}", channel) + "\n".join(lines) + "\n];\n"


def validate(data):
    if not isinstance(data, list) or not data:
        raise ValueError("曲のリストが空です")
    for s in data:
        if not isinstance(s, dict):
            raise ValueError("形式が違います")
        if not isinstance(s.get("title"), str) or not s["title"].strip():
            raise ValueError("曲名がありません")
        if not isinstance(s.get("id"), str) or not re.fullmatch(r"[\w-]{11}", s["id"]):
            raise ValueError(f"動画IDが不正です: {s.get('id')}")
        start = float(s.get("start", 0))
        if not (0 <= start < 3600):
            raise ValueError(f"開始秒数が不正です: {start}")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        # 編集した songs.js がすぐ反映されるよう、キャッシュさせない
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/ping":
            return self._json(200, {"ok": True})
        return super().do_GET()

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != "/api/songs":
            return self._json(404, {"error": "not found"})
        artist = parse_qs(url.query).get("a", ["zutomayo"])[0]
        if artist not in ARTISTS:
            return self._json(400, {"error": f"知らないアーティストです: {artist}"})
        fname, channel = ARTISTS[artist]
        songs_path = os.path.join(ROOT, "js", fname)
        # 手元のページからの保存だけ受け付ける
        origin = self.headers.get("Origin", "")
        if origin and not re.match(r"^http://(localhost|127\.0\.0\.1)(:\d+)?$", origin):
            return self._json(403, {"error": "forbidden"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            data = json.loads(self.rfile.read(n).decode("utf-8"))
            validate(data)
            text = render(data, channel)
            tmp = songs_path + ".tmp"
            with open(tmp, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            os.replace(tmp, songs_path)
        except Exception as e:  # noqa: BLE001
            return self._json(400, {"error": str(e)})
        return self._json(200, {"ok": True, "count": len(data)})


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"開発用サーバー: http://localhost:{PORT}  （止めるには Ctrl+C）")
    srv.serve_forever()
