"""Figures for RESULTS-SO-FAR.md. Numbers are from the 30-symbol smoke run (HPG job 53564338)."""
import sys
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

out = Path(sys.argv[1])
COSTS = [0, 2, 5, 10]
COL = {"breakout+ema": "#257de0", "breakout+rvol": "#f47230", "breakout+vwap": "#00b894", "breakout+ema+rvol": "#f2a600"}
MK = {"breakout+ema": "o", "breakout+rvol": "s", "breakout+vwap": "^", "breakout+ema+rvol": "D"}
DEV = {"breakout+ema": [5.2, -10.2, -29.3, -52.4], "breakout+rvol": [-0.2, -9.8, -22.5, -39.8],
       "breakout+vwap": [1.3, -11.6, -27.9, -48.8], "breakout+ema+rvol": [0.3, -8.5, -20.4, -36.8]}
HOLD = {"breakout+ema": [9.8, -6.2, -25.9, -50.0], "breakout+rvol": [5.1, -5.1, -18.5, -36.8],
        "breakout+vwap": [9.3, -4.3, -21.7, -43.9], "breakout+ema+rvol": [4.3, -4.9, -17.1, -34.1]}
INK, MUTED = "#191919", "#666666"

fig, axes = plt.subplots(1, 2, figsize=(11, 4.6), sharey=True, dpi=150)
for ax, (title, data) in zip(axes, (("Development period (2020-09 to 2023-06)", DEV), ("Holdout (2023-07 to 2025-10)", HOLD))):
    ax.axhline(0, color="#999999", lw=1)
    for name, ys in data.items():
        ax.plot(COSTS, ys, color=COL[name], marker=MK[name], lw=2, ms=7, mfc=COL[name], mec="white", mew=1.5)
        dy = {"breakout+ema": 0, "breakout+rvol": -2.5, "breakout+vwap": 2.5, "breakout+ema+rvol": 0}[name]
        ax.annotate(name.replace("breakout+", ""), (10, ys[-1]), xytext=(8, dy), textcoords="offset points",
                    color=INK, fontsize=9, va="center")
    ax.set_title(title, color=INK, fontsize=11, loc="left")
    ax.set_xlabel("round-trip cost assumption (bps per trade)", color=MUTED, fontsize=9)
    ax.set_xticks(COSTS); ax.set_xlim(-0.3, 12.5)
    ax.grid(axis="y", color="#e6e6e6", lw=0.8); ax.set_axisbelow(True)
    for s in ("top", "right"): ax.spines[s].set_visible(False)
    for s in ("left", "bottom"): ax.spines[s].set_color("#cccccc")
    ax.tick_params(colors=MUTED, labelsize=9)
axes[0].set_ylabel("total return over the period (%)", color=MUTED, fontsize=9)
fig.suptitle("EXPLORATORY: 30-symbol smoke test. Gross edge is near zero and costs erase it", x=0.01, ha="left",
             color=INK, fontsize=12, fontweight="bold")
fig.text(0.01, 0.01, "Not RM9 evidence. 30 raw-bar symbols, 4 pre-declared configs, weekly account resets with chained daily returns, "
         "survivorship bias present. 0 bps is a theoretical upper bound.", color=MUTED, fontsize=8)
fig.tight_layout(rect=(0, 0.04, 1, 0.94))
fig.savefig(out / "cost-sensitivity.png", facecolor="white")

rows = [
    ("Full-data staging", "DONE", "522 weeks sealed, 25 GB, 23.4 h, 1,000 stocks/week target"),
    ("Archive audit (--deep)", "DONE", "PASS in 11 min; median 855 of 1,000 stocks/week, min 609"),
    ("Demo / pilot", "DONE", "PASS; pilot digest 8e262f9f, verify --deep PASS"),
    ("Full benchmark", "RUNNING", "past the master check after a fix; no timing yet"),
    ("Full run (48 h cap)", "NOT STARTED", "waits for benchmark and the resume design"),
    ("Exploratory backtest", "RUNNING", "30-symbol pass on real data; 300 and 1,504 symbols in progress"),
]
fig, ax = plt.subplots(figsize=(11, 3.6), dpi=150); ax.axis("off")
colors = {"DONE": "#0a7a1c", "RUNNING": "#1757ac", "NOT STARTED": "#666666"}
ax.text(0, 1.0, "Momentum strategy: where things stand (2026-11-30)", fontsize=12, fontweight="bold", color=INK, va="top")
for i, (a, b, c) in enumerate(rows):
    y = 0.84 - i * 0.145
    ax.text(0.00, y, a, fontsize=10, color=INK, va="center")
    ax.text(0.27, y, b, fontsize=10, color=colors[b], fontweight="bold", va="center")
    ax.text(0.42, y, c, fontsize=9.5, color=MUTED, va="center")
    ax.plot([0, 1], [y - 0.07, y - 0.07], color="#e6e6e6", lw=0.8, transform=ax.transData)
ax.set_xlim(0, 1); ax.set_ylim(0, 1)
fig.savefig(out / "status.png", facecolor="white", bbox_inches="tight")
print("ok")
