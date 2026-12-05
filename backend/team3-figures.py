#!/usr/bin/env python3
"""Make presentation figures from Team 3 backtest trade dumps.

Inputs are the <backtestId>.trades.json files that runtime/team3Backtest.ts writes
when TEAM3_DUMP is set (see docs/team3/AGENT_GUIDE.md). Nothing here runs a backtest.

  python team3-figures.py \
    --l2-in dump_in/X.trades.json --l2-out dump_out/Y.trades.json \
    --base-in dump_base_in/Z.trades.json --base-out dump_base_out/W.trades.json \
    --out figures/

Writes fig1_equity_curves.png, fig2_summary_table.png, fig3_trade_breakdown.png.
Requires Matplotlib (python -m pip install matplotlib).
"""

import argparse
import json
from itertools import accumulate
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

BLUE, ORANGE = "#257de0", "#f47230"  # categorical slots 1 and 2
INK, MUTED, GRID = "#191919", "#666666", "#e6e6e6"
COST_BPS = 14.2  # modeled round trip: 5 bps slippage + 2 bps half spread per side, plus commission

plt.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 11, "axes.edgecolor": GRID,
    "axes.labelcolor": MUTED, "xtick.color": MUTED, "ytick.color": MUTED,
    "axes.spines.top": False, "axes.spines.right": False, "text.color": INK,
})


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def money(v):
    return f"-${abs(v):,.0f}" if v < 0 else f"${v:,.0f}"


def cumulative(dump):
    return list(accumulate(d["pnl"] for d in dump["daily"]))


def window_label(dump):
    return f"{dump['window']['startDate'][:10]} to {dump['window']['endDate'][:10]}"


def footer(fig, text):
    fig.get_layout_engine().set(rect=(0, 0.05, 1, 0.95))
    fig.text(0.01, 0.005, text, fontsize=8, color=MUTED, ha="left", va="bottom")


def fig_equity(l2_in, l2_out, base_in, base_out, out):
    fig, axes = plt.subplots(1, 2, figsize=(13, 5.2), layout="constrained")
    for ax, l2, base, name in ((axes[0], l2_in, base_in, "In-sample"), (axes[1], l2_out, base_out, "Out-of-sample")):
        for dump, color, style, label in ((base, ORANGE, "--", "Baseline"), (l2, BLUE, "-", "SPY-divergence, 150-bar hold")):
            curve = cumulative(dump)
            ax.plot(range(1, len(curve) + 1), curve, color=color, linestyle=style, linewidth=2, label=label)
            ax.annotate(money(curve[-1]), (len(curve), curve[-1]), xytext=(6, 0), textcoords="offset points",
                        color=INK, fontsize=10, va="center")
        ax.axhline(0, color=MUTED, linewidth=0.8)
        ax.set_title(f"{name}: {window_label(l2)}", loc="left", fontsize=12, color=INK)
        ax.set_xlabel("Trading day")
        ax.set_ylabel("Cumulative net P&L ($)")
        ax.grid(axis="y", color=GRID)
        ax.set_xlim(1, len(cumulative(l2)) + 4)
        ax.legend(frameon=False, loc="lower left")
    fig.suptitle("Net P&L by trading day, Momentum group, after modeled trading costs", x=0.01, ha="left", fontsize=14)
    footer(fig, "Source: SHPE Capital trading platform backtest (team3_reversal). Costs about 14.2 bps per round trip. "
                f"Out-of-sample has only {l2_out['row']['trades']} trades for the strategy.")
    fig.savefig(out, dpi=170)
    plt.close(fig)


def fig_table(l2_in, l2_out, base_in, base_out, out):
    cols = ["Run", "Window", "Trades", "Net bps/trade", "Net P&L", "Win rate", "Profit factor", "Max drawdown"]
    rows = []
    for label, dump in (("Strategy, in-sample", l2_in), ("Strategy, out-of-sample", l2_out),
                        ("Baseline, in-sample", base_in), ("Baseline, out-of-sample", base_out)):
        r = dump["row"]
        rows.append([label, window_label(dump), f"{r['trades']}", f"{r['avgBpsPerTrade']:+.1f}", money(r["netPnl"]),
                     f"{r['winRatePct']:.0f}%", f"{r['profitFactor']:.2f}", money(r["maxDdUsd"])])
    fig, ax = plt.subplots(figsize=(13, 3.6), layout="constrained")
    ax.axis("off")
    table = ax.table(cellText=rows, colLabels=cols, loc="center", cellLoc="center")
    table.auto_set_font_size(False)
    table.set_fontsize(11)
    table.scale(1, 2.0)
    table.auto_set_column_width(list(range(len(cols))))
    for (r, c), cell in table.get_celld().items():
        cell.set_edgecolor(GRID)
        if r == 0:
            cell.set_facecolor("#f2f2f2")
            cell.set_text_props(weight="bold", color=INK)
        if c == 0 and r > 0:
            cell.set_text_props(ha="left", weight="bold")
            cell._loc = "left"
    ax.set_title("Backtest results, Momentum group (NVDA, AMD, MU, TSLA, META; SPY as benchmark)",
                 loc="left", fontsize=13, color=INK)
    ids = ", ".join(f"{n} {d['backtestId'][:8]}" for n, d in
                    (("strategy in", l2_in), ("strategy out", l2_out), ("baseline in", base_in), ("baseline out", base_out)))
    footer(fig, f"Strategy = SPY-divergence entry, 150-bar max hold. Baseline = fade every stretch beyond 2 sigma, 30-bar hold. Backtest ids: {ids}.")
    fig.savefig(out, dpi=170)
    plt.close(fig)


def fig_breakdown(l2_in, l2_out, out):
    trips_in, trips_out = l2_in["roundTrips"], l2_out["roundTrips"]
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 5.2), layout="constrained", gridspec_kw={"width_ratios": [1, 1.5]})

    # Left: average gross bps by exit reason, in-sample.
    reasons = {}
    for t in trips_in:
        reasons.setdefault(t["reason"], []).append(t["pnlBpsGross"])
    order = [r for r in ("target", "time", "close", "stop") if r in reasons]
    names = {"target": "Back at VWAP", "time": "150-bar time stop", "close": "Session close", "stop": "Stop"}
    avgs = [sum(reasons[r]) / len(reasons[r]) for r in order]
    bars = ax1.bar([names[r] for r in order], avgs, color=BLUE, width=0.55)
    for bar, r, v in zip(bars, order, avgs):
        ax1.annotate(f"{v:+.0f} bps\n{len(reasons[r])} trades", (bar.get_x() + bar.get_width() / 2, v),
                     xytext=(0, 6 if v >= 0 else -30), textcoords="offset points", ha="center", fontsize=10, color=INK)
    ax1.axhline(0, color=MUTED, linewidth=0.8)
    ax1.axhline(COST_BPS, color=ORANGE, linestyle="--", linewidth=1.5)
    ax1.text(0.99, COST_BPS + 1.5, "modeled round-trip cost (14.2 bps)", transform=ax1.get_yaxis_transform(),
             ha="right", va="bottom", fontsize=9, color=INK, bbox=dict(facecolor="white", edgecolor="none", pad=1.5))
    ax1.set_ylabel("Average gross bps per trade (before costs)")
    ax1.set_title("In-sample: how trades ended", loc="left", fontsize=12, color=INK)
    ax1.set_ylim(min(avgs) - 18, max(avgs) + 22)
    ax1.set_axisbelow(True)
    ax1.grid(axis="y", color=GRID)

    # Right: every trade's gross bps, in order, in-sample then out-of-sample.
    vals = [t["pnlBpsGross"] for t in trips_in] + [t["pnlBpsGross"] for t in trips_out]
    xs = list(range(1, len(vals) + 1))
    ax2.scatter(xs, vals, s=46, color=BLUE, edgecolor="white", linewidth=1, zorder=3)
    split = len(trips_in) + 0.5
    ax2.axvline(split, color=MUTED, linewidth=0.8, linestyle=":")
    ax2.axhline(0, color=MUTED, linewidth=0.8)
    ax2.axhline(COST_BPS, color=ORANGE, linestyle="--", linewidth=1.5)
    ax2.text(0.01, COST_BPS - 3, "modeled round-trip cost (14.2 bps)", transform=ax2.get_yaxis_transform(),
             ha="left", va="top", fontsize=9, color=INK, bbox=dict(facecolor="white", edgecolor="none", pad=1.5), zorder=4)
    top = max(vals)
    ax2.annotate("in-sample", (split - 0.4, top), ha="right", fontsize=10, color=MUTED, va="top")
    ax2.annotate("out-of-sample", (split + 0.4, top), ha="left", fontsize=10, color=MUTED, va="top")
    ax2.set_xlabel("Trade number")
    ax2.set_ylabel("Gross bps (before costs)")
    ax2.set_title("Every trade: a trade pays only if it clears the cost line", loc="left", fontsize=12, color=INK)
    ax2.set_axisbelow(True)
    ax2.grid(axis="y", color=GRID)
    fig.suptitle("Where the strategy's edge comes from", x=0.01, ha="left", fontsize=14)
    footer(fig, f"Source: SHPE Capital trading platform backtest. {len(trips_in)} in-sample and {len(trips_out)} out-of-sample trades; "
                "the small out-of-sample count means it cannot confirm the edge.")
    fig.savefig(out, dpi=170)
    plt.close(fig)


def main():
    p = argparse.ArgumentParser(description="Make Team 3 presentation figures from trade dumps.")
    for name in ("l2-in", "l2-out", "base-in", "base-out"):
        p.add_argument(f"--{name}", type=Path, required=True, help=f"{name} .trades.json dump")
    p.add_argument("--out", type=Path, required=True, help="output directory")
    a = p.parse_args()
    l2_in, l2_out, base_in, base_out = (load(x) for x in (a.l2_in, a.l2_out, a.base_in, a.base_out))
    a.out.mkdir(parents=True, exist_ok=True)
    fig_equity(l2_in, l2_out, base_in, base_out, a.out / "fig1_equity_curves.png")
    fig_table(l2_in, l2_out, base_in, base_out, a.out / "fig2_summary_table.png")
    fig_breakdown(l2_in, l2_out, a.out / "fig3_trade_breakdown.png")
    print(f"Wrote 3 figures to {a.out}")


if __name__ == "__main__":
    main()
