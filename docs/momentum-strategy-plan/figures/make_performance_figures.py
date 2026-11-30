"""Equity, drawdown and Sharpe figures for BACKTEST-300-RESULTS.md (HPG job 53565083, exploratory)."""
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

here = Path(__file__).parent
out = Path(sys.argv[1]) if len(sys.argv) > 1 else here
W = json.loads((here / "weekly-results-300-symbols.json").read_text())["weeks"]
REP = json.loads((here / "report-300-symbols.json").read_text())["table"]
HOLDOUT = pd.Timestamp("2023-07-03")
COL = {"breakout+ema": "#257de0", "breakout+rvol": "#f47230", "breakout+vwap": "#00b894", "breakout+ema+rvol": "#f2a600"}
LAB = {n: n.replace("breakout+", "breakout + ") for n in COL}
INK, MUTED = "#191919", "#666666"
dates = pd.to_datetime([d for w in W for d in w["sessions"]])


def daily(name, bps):
    return np.concatenate([np.asarray(w["results"][name][bps][0]) for w in W])


def style(ax):
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    for s in ("left", "bottom"):
        ax.spines[s].set_color("#cccccc")
    ax.grid(axis="y", color="#e6e6e6", lw=0.8)
    ax.set_axisbelow(True)
    ax.tick_params(colors=MUTED, labelsize=9)


def note(fig, text):
    fig.text(0.01, 0.01, text, color=MUTED, fontsize=8)


FOOT = ("Exploratory, not RM9 evidence. First 300 tickers alphabetically, raw bars, 4 pre-declared configs, weekly account resets with chained\n"
        "daily returns, survivorship bias present. Dashed line: holdout starts 2023-07-03 and was read once.")

# 1. equity curves at 0 and 2 bps
fig, axes = plt.subplots(1, 2, figsize=(11.5, 4.8), dpi=150)
for ax, bps, title in zip(axes, ("0.0", "2.0"), ("0 bps per trade (theoretical upper bound)", "2 bps per trade")):
    for n, c in COL.items():
        eq = np.cumprod(1 + daily(n, bps))
        ax.plot(dates, eq, color=c, lw=2, label=LAB[n])
    ax.axhline(1, color="#999999", lw=1)
    ax.axvline(HOLDOUT, color=MUTED, lw=1, ls="--")
    ax.set_title(title, color=INK, fontsize=11, loc="left")
    ax.set_ylabel("growth of 1.00", color=MUTED, fontsize=9)
    style(ax)
axes[0].legend(frameon=False, fontsize=9, loc="upper left", labelcolor=INK)
fig.suptitle("Equity curves: the gross edge is real, 2 bps per trade removes it", x=0.01, ha="left", color=INK, fontsize=12, fontweight="bold")
fig.tight_layout(rect=(0, 0.08, 1, 0.94))
note(fig, FOOT)
fig.savefig(out / "equity-curves.png", facecolor="white")

# 2. drawdown at 0 bps
fig, ax = plt.subplots(figsize=(11.5, 4.2), dpi=150)
for n, c in COL.items():
    eq = np.cumprod(1 + daily(n, "0.0"))
    dd = eq / np.maximum.accumulate(eq) - 1
    ax.plot(dates, dd * 100, color=c, lw=1.8, label=LAB[n])
ax.axvline(HOLDOUT, color=MUTED, lw=1, ls="--")
ax.set_ylabel("drawdown from peak (%)", color=MUTED, fontsize=9)
ax.set_title("Drawdown at 0 bps per trade", color=INK, fontsize=11, loc="left")
ax.legend(frameon=False, fontsize=9, loc="lower left", labelcolor=INK, ncol=2)
style(ax)
fig.tight_layout(rect=(0, 0.1, 1, 1))
note(fig, FOOT)
fig.savefig(out / "drawdown.png", facecolor="white")

# 3. Sharpe at 0 bps, dev vs holdout
fig, ax = plt.subplots(figsize=(8.5, 4.4), dpi=150)
x = np.arange(len(COL))
wd = 0.36
for k, (per, shade, lab) in enumerate((("dev", 1.0, "development"), ("holdout", 0.55, "holdout"))):
    vals = [REP[f"{n}|0"][per]["sharpe"] for n in COL]
    bars = ax.bar(x + (k - 0.5) * wd, vals, wd - 0.04, color=[COL[n] for n in COL], alpha=shade,
                  label=lab, hatch=None if per == "dev" else "//", edgecolor="white")
    for b, v in zip(bars, vals):
        ax.text(b.get_x() + b.get_width() / 2, v + 0.05, f"{v:.2f}", ha="center", fontsize=8.5, color=INK)
ax.set_xticks(x)
ax.set_xticklabels([LAB[n] for n in COL], fontsize=9, color=INK)
ax.set_ylabel("annualized Sharpe at 0 bps", color=MUTED, fontsize=9)
ax.set_title("Sharpe ratio, development (solid) vs holdout (hatched)", color=INK, fontsize=11, loc="left")
style(ax)
fig.tight_layout(rect=(0, 0.1, 1, 1))
note(fig, "Exploratory, not RM9 evidence. 0 bps is a theoretical upper bound. 300 symbols, survivorship bias present.")
fig.savefig(out / "sharpe-dev-vs-holdout.png", facecolor="white")
print("ok")
