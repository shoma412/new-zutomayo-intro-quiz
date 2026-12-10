# ランキングのシミュレーション：ひとりで遊ぶ（10問）を何万回も回して、点数のつけ方を比べる
# 使い方: python tools/rank_sim.py
import math, random, statistics as st

# ---------------- 点数の式（js/app.js の scoreFor と同じ形。パラメータで差し替えられる） ----------------
# いまの app.js の値（perSec=1200, unlMul=0.6）。改善前は perSec=600, unlMul=1.0
BASE = dict(max=10000, min=1000, perSec=1200, k=0.35, refSec=5, multMin=0.5, multMax=3, floorSec=0.1,
            wrongRate=0.4, moreSec=1, moreRate=0.95, unlMul=0.6)
MORE_MAX = 3  # ソロの「もう少し再生」を使う最大回数（0なら使わない）
def make_score(**over):
    S = {**BASE, **over}
    def mult(h): return max(S["multMin"], min(S["multMax"], 1 + S["k"] * math.log2(S["refSec"] / max(S["floorSec"], h))))
    def speed(t): return max(S["min"], round(S["max"] - round(t * 100) / 100 * S["perSec"]))
    def score(ok, L, t, more=0):
        heard = (L or 0) + more * S["moreSec"]
        if not L: heard = max(heard, t)
        w = mult(heard) * (1 if L else S["unlMul"])  # 制限なしは倍率に unlMul を掛ける
        m = w * S["moreRate"] ** more
        return round(speed(t) * m) if ok else -round(S["wrongRate"] * S["max"] * w)
    return score, S

# ---------------- プレイヤーのモデル ----------------
# s   : 曲がわかるまでに必要な音の長さ（秒）の中央値。小さいほど上手い
# f   : 曲を知っている割合（知らない曲は聴いてもわからない）
# 曲ごとにわかるまでの長さ τ = s × 対数正規（ばらつき 0.6）
# 再生時間 L 以内にわかれば、わかった瞬間＋反応時間で押して、97%正解
# わからなければ、聴いた割合に応じて4択を絞れる（25%〜最大65%）。
#   ソロでは「もう少し再生」を最大3回使える（絞れ具合が低いときに使う）
def play_question(rng, s, f, L, score):
    known = rng.random() < f
    tau = s * math.exp(rng.gauss(0, 0.6)) if known else math.inf
    rt = 0.35 + rng.expovariate(1 / 0.25)  # 反応時間
    if not L:  # 制限なし：わかるまで聴いて押す。知らない曲は8秒で諦めて勘
        if tau <= 8:
            t = tau + rt
            return score(rng.random() < 0.97, 0, t)
        return score(rng.random() < 0.25, 0, 8 + rt)
    heard, t, more = L, 0.0, 0
    if tau <= L:
        t = tau + rt
        return score(rng.random() < 0.97, L, t)
    t = L
    while True:
        p = 0.25 + 0.40 * min(1, heard / tau) if known else 0.25
        if p >= 0.55 or more >= MORE_MAX:  # 勘で答える
            t += 1.2 + rt
            return score(rng.random() < p, L, t, more)
        # もう少し再生（押すまで1秒くらい迷う → 1秒聴く）
        more += 1; t += 1.0
        if tau <= heard + 1:
            t += (tau - heard) + rt
            return score(rng.random() < 0.97, L, t, more)
        heard += 1; t += 1.0

def play_game(rng, s, f, L, score, n=10):
    return sum(play_question(rng, s, f, L, score) for _ in range(n))

LS = [0.1, 0.2, 0.3, 0.5, 0.7, 1, 1.5, 2, 3, 5, 0]
TYPES = {"ガチ勢": (0.25, 0.98), "上手い": (0.5, 0.92), "ふつう": (1.0, 0.85), "ライト": (2.0, 0.70), "初心者": (3.5, 0.50)}

def ev_table(score, games=3000, seed=1):
    rng = random.Random(seed); out = {}
    for name, (s, f) in TYPES.items():
        row = {}
        for L in LS:
            xs = [play_game(rng, s, f, L, score) for _ in range(games)]
            row[L] = (st.mean(xs), st.pstdev(xs), max(xs))
        out[name] = row
    return out

def best_L(row, key=0): return max(row, key=lambda L: row[L][key])

def spearman(a, b):
    def ranks(x):
        o = sorted(range(len(x)), key=lambda i: x[i]); r = [0] * len(x)
        for k, i in enumerate(o): r[i] = k
        return r
    ra, rb = ranks(a), ranks(b); n = len(a)
    return 1 - 6 * sum((p - q) ** 2 for p, q in zip(ra, rb)) / (n * (n * n - 1))

# ランキングの再現：30人の友達グループ。うまさはバラバラ、遊ぶ回数もバラバラ（1〜40回）
# それぞれ「自分の期待点がいちばん高い再生時間」で遊ぶ（＋2割の人は一発狙いで 0.1秒）
def ranking_trials(score, metric="best", pops=300, people=30, seed=7, evcache=None):
    rng = random.Random(seed)
    rho_skill, rho_tries, gambler_top3, top_gap = [], [], 0, []
    gamblers = 0
    for _ in range(pops):
        skill, tries, results, is_g = [], [], [], []
        for _ in range(people):
            s = math.exp(rng.uniform(math.log(0.25), math.log(3.5)))
            f = rng.uniform(0.5, 0.98)
            n = min(40, 1 + int(rng.expovariate(1 / 7)))
            gamble = rng.random() < 0.2
            L = 0.1 if gamble else pick_L(s, f, score, evcache)
            scores = [play_game(rng, s, f, L, score) for _ in range(n)]
            if metric == "best": r = max(scores)
            elif metric == "top3avg": r = st.mean(sorted(scores)[-3:]) if n >= 3 else -1e9 + max(scores)
            elif metric == "recent5avg": r = st.mean(scores[-5:]) if n >= 5 else -1e9 + st.mean(scores)
            skill.append(true_skill(s, f, score, evcache)); tries.append(n); results.append(r); is_g.append(gamble)
        rho_skill.append(spearman(results, skill)); rho_tries.append(spearman(results, tries))
        order = sorted(range(people), key=lambda i: -results[i])
        gambler_top3 += sum(is_g[i] for i in order[:3]); gamblers += 3
        top_gap.append((results[order[0]] - results[order[1]]) / max(1, abs(results[order[0]])))
    return st.mean(rho_skill), st.mean(rho_tries), gambler_top3 / gamblers, st.median(top_gap)

# うまさ（期待点が最大の再生時間を選んだときの期待点）と最適な再生時間は、毎回計算すると重いのでキャッシュ
def _key(s, f): return (round(math.log(s), 1), round(f, 2))
def pick_L(s, f, score, cache):
    k = _key(s, f)
    if k not in cache:
        rng = random.Random(hash(k) & 0xffff)
        evs = {L: st.mean(play_game(rng, s, f, L, score) for _ in range(150)) for L in LS}
        L = max(evs, key=evs.get); cache[k] = (L, evs[L])
    return cache[k][0]
def true_skill(s, f, score, cache):
    pick_L(s, f, score, cache); return cache[_key(s, f)][1]

if __name__ == "__main__":
    import sys
    score, S = make_score()
    t = ev_table(score)
    print("== 現在の点数：タイプ別・再生時間別の 10問の平均点（ばらつき） ==")
    print("再生時間 " + " ".join(f"{('制限なし' if not L else L):>8}" for L in LS))
    for name, row in t.items():
        print(f"{name:　<4} " + " ".join(f"{round(row[L][0]):>8}" for L in LS), " 最適:", best_L(row))
    print()
    for name, row in t.items():
        print(f"{name:　<4} ばらつき " + " ".join(f"{round(row[L][1]):>8}" for L in LS))
    cache = {}
    for metric in ("best", "top3avg"):
        r = ranking_trials(score, metric, evcache=cache)
        print(f"\n[{metric}] うまさとの順位相関 {r[0]:.2f} / 遊んだ回数との相関 {r[1]:.2f} / 上位3人のうち0.1秒一発狙いの割合 {r[2]:.0%}（全体の2割） / 1位と2位の差 {r[3]:.1%}")
