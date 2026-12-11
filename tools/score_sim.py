# 点数のシミュレーション（js/app.js の SCORE と同じ式）。python tools/score_sim.py で表を出す
import math, random, itertools
# ---- 候補パラメータ ----
def make(k, Hr, mmin, mmax, Hfloor, wrong_ratio, more_extra):
    def mult(H):
        H=max(Hfloor,H)
        return max(mmin, min(mmax, 1 + k*math.log2(Hr/H)))
    def speed(t): return max(1000, round(10000 - round(t*100)/100*600))
    def score(L, t, ok, more=0):
        H = (L if L else max(t, Hfloor)) + more*1.0
        m = mult(H) * (more_extra**more)
        if ok: return round(speed(t)*m), m
        return -round(wrong_ratio*10000*mult(H)), m
    return mult, speed, score

P = dict(k=0.35, Hr=5, mmin=0.5, mmax=3.0, Hfloor=0.1, wrong_ratio=0.4, more_extra=0.95)
mult, speed, score = make(**P)

print("== 倍率（聴いた秒数→倍率） ==")
for H in [0.1,0.2,0.3,0.5,0.7,1,1.5,2,3,5,10,30,60]:
    print(f"{H:>5}秒  ×{mult(H):.2f}")

print("\n== 典型的な正解（再生時間L、押すまでt秒） ==")
for L,t in [(0.1,1.2),(0.3,1.5),(0.5,1.8),(1,2.0),(2,2.5),(3,3.0),(5,4.0),(0,1.0),(0,3.0),(0,8.0)]:
    s,m=score(L,t,True); w,_=score(L,t,False)
    print(f"L={L or '制限なし':>5} t={t:>4}  正解 {s:>6} (×{m:.2f})   不正解 {w:>6}")

print("\n== もう少し再生（L=0.3, t=2.5） ==")
for more in range(4):
    s,m=score(0.3,2.5,True,more); print(f"  {more}回: {s:>6} (×{m:.2f})")
print("  比較: 最初から L=1.3 → ", score(1.3,2.5,True)[0], " / L=2.3 →", score(2.3,2.5,True)[0])

# ---- 性質チェック ----
bad=[]
Ls=[0.05,0.1,0.2,0.3,0.5,0.7,1,1.5,2,3,5,10,30,60]
for t in [0.3,1,2,4,8]:
    prev=None
    for L in Ls:
        s,_=score(L,t,True)
        if prev is not None and s>prev: bad.append(("短いほど高くない",L,t))
        prev=s
# もう少し再生は、最初からその長さを選ぶより得にならない
for L in Ls[:8]:
    for more in (1,2,3):
        for t in (1,2,4):
            if score(L,t,True,more)[0] > score(L+more,t,True)[0]: bad.append(("moreが得",L,more,t))
# 当てずっぽう（4択ランダム）は損：期待値<0
for L in Ls+[0]:
    for t in (0.2,0.5,1):
        ev = 0.25*score(L,t,True)[0] + 0.75*score(L,t,False)[0]
        if ev>=0: bad.append(("当てずっぽうが得",L,t,round(ev)))
# 回答の制限時間を最短（3秒、正解だけ×1.175）にして、0秒で押して当てずっぽうでも損になるか
for L in Ls+[0]:
    for t in (0,0.1,0.2,0.5,1):
        ev = 0.25*score(L,t,True)[0]*1.175 + 0.75*score(L,t,False)[0]
        if ev>=0: bad.append(("回答3秒で当てずっぽうが得",L,t,round(ev)))
print("\n性質チェック:", "OK" if not bad else bad[:10])

# ---- モンテカルロ：上手い人の「L選び」戦略 ----
# 正答率モデル：聴いた秒数が短いほど下がる（上手い人 / 普通の人）
def acc(H, skill): return min(0.98, 0.25 + 0.73*(1-math.exp(-H/skill)))
random.seed(1)
print("\n== 戦略ごとの1問あたり期待点（正答率モデル込み） ==")
for name,skill in [("上手い人",0.25),("普通の人",0.8),("初心者",2.0)]:
    row=[]
    for L in [0.1,0.3,0.5,1,2,5]:
        a=acc(L,skill); t=1.0+L*0.5
        ev=a*score(L,t,True)[0]+(1-a)*score(L,t,False)[0]
        row.append(f"L={L}:{round(ev):>6}")
    print(f"{name:　<5}", " ".join(row))
