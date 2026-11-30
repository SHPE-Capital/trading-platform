"""Figures for RESULTS-SO-FAR.md. Numbers are from the 300-symbol exploratory run (HPG job 53565083)."""
import sys
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

out = Path(sys.argv[1])
COSTS = [0, 2, 5, 10]
COL = {"breakout+ema": "#257de0", "breakout+rvol": "#f47230", "breakout+vwap": "#00b894", "breakout+ema+rvol": "#f2a600"}
MK = {"breakout+ema": "o", "breakout+rvol": "s", "breakout+vwap": "^", "breakout+ema+rvol": "D"}
import json
R = json.loads((Path(__file__).parent / "report-300-symbols.json").read_text())["table"]
def series(period):
    return {n: [round(R[f"{n}|{c:g}"][period]["total_return"] * 100, 1) for c in COSTS] for n in COL}
DEV, HOLD = series("dev"), series("holdout")
INK, MUTED = "#191919", "#666666"

fig, axes = plt.subplots(1, 2, figsize=(11, 4.6), sharey=True, dpi=150)
for ax, (title, data) in zip(axes, (("Development period (2020-09 to 2023-06)", DEV), ("Holdout (2023-07 to 2025-10)", HOLD))):
    ax.axhline(0, color="#999999", lw=1)
    for name, ys in data.items():
        ax.plot(COSTS, ys, color=COL[name], marker=MK[name], lw=2, ms=7, mfc=COL[name], mec="white", mew=1.5, label=name.replace("breakout+", "breakout + "))
    ax.set_title(title, color=INK, fontsize=11, loc="left")
    ax.set_xlabel("round-trip cost assumption (bps per trade)", color=MUTED, fontsize=9)
    ax.set_xticks(COSTS); ax.set_xlim(-0.3, 10.5)
    ax.grid(axis="y", color="#e6e6e6", lw=0.8); ax.set_axisbelow(True)
    for s in ("top", "right"): ax.spines[s].set_visible(False)
    for s in ("left", "bottom"): ax.spines[s].set_color("#cccccc")
    ax.tick_params(colors=MUTED, labelsize=9)
axes[1].legend(frameon=False, fontsize=9, loc="upper right", labelcolor=INK)
axes[0].set_ylabel("total return over the period (%)", color=MUTED, fontsize=9)
fig.suptitle("EXPLORATORY, 300 symbols: a gross edge exists at 0 bps and any cost of 2 bps or more erases it", x=0.01, ha="left",
             color=INK, fontsize=12, fontweight="bold")
fig.text(0.01, 0.01, "Not RM9 evidence. First 300 tickers alphabetically (raw bars), 4 pre-declared configs, weekly account resets with chained daily returns.\n"
         "Survivorship bias present. 0 bps is a theoretical upper bound, not an expectation.", color=MUTED, fontsize=8)
fig.tight_layout(rect=(0, 0.07, 1, 0.94))
fig.savefig(out / "cost-sensitivity.png", facecolor="white")

rows = [
    ("Full-data staging", "DONE", "522 weeks sealed, 25 GB, 23.4 h, 1,000 stocks/week target"),
    ("Archive audit (--deep)", "DONE", "PASS in 11 min; median 855 of 1,000 stocks/week, min 609"),
    ("Demo / pilot", "DONE", "PASS; pilot digest 8e262f9f, verify --deep PASS"),
    ("Full benchmark", "NO FIT", "compile overhead 13.2 h vs 4.8 h allowed; local-archive retry running"),
    ("Full run (48 h cap)", "NOT STARTED", "waits for benchmark and the resume design"),
    ("Exploratory backtest", "RUNNING", "300 symbols done (12 min); all 1,504 still building data"),
]
fig, ax = plt.subplots(figsize=(11, 3.6), dpi=150); ax.axis("off")
colors = {"DONE": "#0a7a1c", "RUNNING": "#1757ac", "NOT STARTED": "#666666", "NO FIT": "#b3261e"}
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
