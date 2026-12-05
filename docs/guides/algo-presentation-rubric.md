# Algo Final Presentation Rubric

Used by judges for the Algo groups' final presentations (100 points). Source of truth for the live scoring is the Algo Rubric tab of the SHPE Capital Judges Scorecard Google Sheet; this file is a copy for reference.

## How judges use it

Judges don't need to be algorithm experts. They judge whether the group proves its algorithm works, reads its results honestly and explains it clearly. For each category, pick one of four ratings. If a category is only partly met, choose the **lower** rating. Choose **Missing** only if the topic wasn't covered at all.

| Rating | Share of the category's points |
|---|---|
| Strong | 100% |
| Good | 85% |
| Okay | 70% |
| Weak | 50% |
| Missing | 0% |

## Points

| Part | Category | Points |
|---|---|---|
| 1. Deck | Deck structure & completeness | 5 |
| 1. Deck | Slide design & visuals | 7 |
| 2. Algorithm | Idea, thesis & innovation | 11 |
| 2. Algorithm | Research & backtesting method | 13 |
| 2. Algorithm | Results & interpretation | 18 |
| 2. Algorithm | Robustness & risk | 10 |
| 2. Algorithm | Future outlook & next steps | 10 |
| 3. Delivery | Time limits | 6 |
| 3. Delivery | Q&A: does every member know the algorithm? | 12 |
| 3. Delivery | Delivery & professionalism | 8 |
| | **Total** | **100** |

## Part 1: Look at the deck

### Deck structure & completeness (5)
- **Strong:** Every required section is included and clearly separated, each with its own titled slide or slides: Thesis, Backtesting method, Performance, Robustness and risks, Future Outlook. The order builds a story and the length fits the content.
- **Good:** Every required section is included and titled. One section is merged into another or the order is slightly off, but the story is still easy to follow.
- **Okay:** All sections are present, but two are merged or out of order, or a section is spread over slides without a clear title, so the judge has to hunt for it.
- **Weak:** A required section is missing, OR the sections are not separated at all, OR it is not a PowerPoint file.

### Slide design & visuals (7)
- **Strong:** Same look on every slide. Short text, big enough to read from the back of the room. Results are shown in charts with titles, labeled axes and units, each making one clear point. Any code or formula on a slide is short and explained. No typos.
- **Good:** Consistent look. One slide is crowded, or one chart is missing a label or unit. Any code is short. One typo at most.
- **Okay:** Mostly consistent. Two slides are crowded, charts are missing labels or hard to read in places, or a code snippet is shown without explanation. Two typos.
- **Weak:** Look changes from slide to slide, OR slides are full of code or text, OR charts are unlabeled or hard to read, OR 3+ typos.

## Part 2: Listen to the algorithm

### Idea, thesis & innovation (11)
- **Strong:** States the strategy in one plain sentence (for example, "buy when price rises above its 50-day average, sell when it drops below"). Explains why the edge should exist. Walks through the inputs, the rules and when it buys, sells or holds, using a diagram or one example trade. Says what is new or different about the approach. Every member understands it.
- **Good:** The strategy and the theory are clear and the buy and sell logic is explained, with one gap: a step such as exits or trade size is unclear, or what is new about it is not stated.
- **Okay:** The strategy is clear, but the theory for why it works is thin, OR the algorithm steps are only partly explained, OR a technical term is left unexplained.
- **Weak:** The strategy is vague (for example, "use AI to beat the market"), OR the algorithm is treated as a black box, OR the group cannot explain why it should work.

### Research & backtesting method (13)
- **Strong:** The idea is backed by research (a paper, prior data or a clear market reason) with sources. Explains how the backtest was run: data source, assets, time period, starting cash, trading costs and slippage, and how trades were simulated. Shows how future information was kept out of the test. Mentions a version they tried and how they improved it. Results can be reproduced from their code and data.
- **Good:** Cites some research or evidence for the idea. The backtest method is clear (data, assets, period, costs), with one piece missing, such as slippage, how future information was kept out, or an earlier version.
- **Okay:** Names the data and time period, but the method is only partly explained (for example, no trading costs), OR research is mentioned without sources.
- **Weak:** No evidence behind the idea, OR no clear backtest method, OR no data source or time period given, OR results cannot be reproduced.

### Results & interpretation (18)
- **Strong:** Proves the algorithm works with numbers. Compares with a benchmark such as buying and holding the S&P 500. Reports 4+ results including risk-adjusted ones (for example total return, Sharpe ratio, max drawdown, win rate, turnover). Separates in-sample from out-of-sample results. Explains why it worked or failed and what the numbers do not prove.
- **Good:** Compares with a benchmark and reports 3+ results, at least one risk-adjusted. Explains what the numbers mean for an investor and separates test periods, but the reasons for good or bad results are brief.
- **Okay:** Shows results against a benchmark with about 2 numbers, mostly return, explained only briefly. Does not separate in-sample from out-of-sample results.
- **Weak:** No results, OR results with no benchmark, OR a single number, OR says it "works" with no evidence, OR misreads a number (for example, calls a bigger drawdown safer).

### Robustness & risk (10)
- **Strong:** Shows the result holds up: tested different parameters, time periods or market conditions, and included trading costs. Names how the strategy loses money (for example a crash, a flat market or fitting too closely to past data) and how bad the worst case was.
- **Good:** Tests at least two of: parameters, time periods, market conditions, costs. Names two specific risks, with limited detail on how large they could be.
- **Okay:** One robustness check or one named risk, stated briefly or generically (for example, "the market could go down").
- **Weak:** No robustness checks and no risks named, OR claims it cannot lose, OR presents one lucky period as proof.

### Future outlook & next steps (10)
- **Strong:** Shows paper trading results (the algorithm trading live with practice money) or a clear paper trading plan, and compares them with the backtest. Gives a realistic view of expected returns. States the main limitations honestly. Lists 2+ next steps in priority order, with a reason for the order.
- **Good:** Shows paper trading results or a clear plan, with expected returns and 2+ limitations or next steps, but little comparison with the backtest or no priority order.
- **Okay:** Mentions paper trading and expected returns, plus at least one limitation or next step, but briefly.
- **Weak:** No paper trading or returns outlook, OR claims it cannot lose, OR no limitations or next steps, OR only a long wish list.

## Part 3: Watch the delivery

### Time limits (6)
- **Strong:** Talk runs 7:00-8:00 and ends with the Future Outlook, not rushed. All 3 questions get answered. Every section gets fair time.
- **Good:** Talk runs 1 minute over or under time, OR one section is slightly rushed. All 3 questions are answered and the group finishes cleanly.
- **Okay:** Talk runs 2 minutes over or under time, OR two sections are rushed, OR not every question gets answered.
- **Weak:** Talk is under 5:00 or over 10:00, OR the group was cut off before the Future Outlook.

### Q&A: does every member know the algorithm? (12)
- **Strong:** Answers all 3 questions correctly without notes, with specifics (numbers, data sources, reasons). At least two members answer. Says "I don't know, here is how we would test it" when stuck.
- **Good:** Answers all 3 questions correctly with some specifics. At least two members answer. Glances at notes once.
- **Okay:** Answers 2 of the 3 questions well, or all 3 with little detail. Occasionally glances at slides or notes.
- **Weak:** Answers 1 or none of the 3 questions well, OR reads answers off the slides, OR one person answers everything, OR cannot explain their own results.

### Delivery & professionalism (8)
- **Strong:** Everyone in business attire. Clear, loud enough for the back of the room, steady pace, good eye contact. Explains technical ideas in plain words. Speaking time shared fairly with smooth handoffs.
- **Good:** Everyone in business attire. Clear and steady, with one or two small lapses such as a stretch of reading or one awkward handoff.
- **Okay:** Everyone in professional attire. Reads parts of the talk, leaves some jargon unexplained, or speaking time is uneven.
- **Weak:** Someone is not in professional attire, OR they read much of the talk, OR heavy jargon nobody explains, OR one person dominates.
