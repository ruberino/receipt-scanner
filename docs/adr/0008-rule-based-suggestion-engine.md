# ADR-0008: Rule-based deterministic suggestion engine, no LLM

- Status: Accepted
- Date: 2026-09-05

## Context

The shopping list suggestion must answer "what will we probably need this week?" from purchase history.
The household shops about once a week, so intervals cluster around multiples of seven days.
Explainability matters: a suggestion should say why it is there, and a user should be able to predict what removing or suppressing a product does.
An LLM could produce plausible lists but not stable, testable, explainable ones.

## Decision

- `computeSuggestions(histories, today)` in `src/server/domain/suggestions.ts` is a pure function with no I/O.
- Per product: require purchases in at least two distinct ISO weeks; skip if bought within the last three days; compute the median gap between purchase weeks, in days, so it is never below 7; skip stale products (`daysSinceLast > max(60, 3 × medianGap)`).
- Suggest when the product is due (`medianGap − daysSinceLast <= 3`) or frequent (bought in at least 6 of the last 12 ISO weeks).
- Rank by `daysSinceLast / medianGap` descending, then by name.
- Each suggestion carries a Norwegian reason string and a quantity hint from the median quantity.
- Products with `suppressed = 1` are never suggested; user corrections and merges change history and therefore suggestions automatically.
- Thresholds (3 days, 60 days, factor 3, 6 of 12 weeks) are constants at the top of the module and are covered by tests; changing them is a code change with a test update, not a config flag.
- The exact algorithm and a worked example are in `architecture.md` section 8; that section is normative.

## Consequences

- Suggestions are reproducible and unit tested against fixtures.
- Every suggestion is explainable in one line, which makes the list trustworthy.
- New products need purchases in two different weeks before they are suggested; the user adds them manually until then.
- Seasonal or event-driven purchases are not modelled; the user edits the list.
- No LLM cost or latency when opening the shopping list.

## Alternatives considered

- Asking the LLM for a list from the purchase history: not deterministic, hard to test, unexplained changes week to week.
- Simple "everything bought last week": misses biweekly and monthly items and repeats one-off purchases.
- Statistical models (Poisson or survival analysis): more accurate in theory, but the data is tens of purchases per product and the gain is not worth the opacity.

## Amendment, 2026-09-07 (T36): the list is a week's shopping

Ruben's decision: the shopping list should suggest food for at least the coming seven days, not just what is needed right this moment.
Three constants and one formula change; the engine stays pure and deterministic.

- "Bought this trip" shrinks from three days to one (`RECENT_PURCHASE_DAYS = 1`): a product bought yesterday is still excluded, but one bought two days ago is now a candidate.
- The due rule becomes a seven-day horizon (`HORIZON_DAYS = 7`, replacing `DUE_SOON_DAYS = 3`): a product is due when it will run out strictly before a trip seven days out (`medianGap − daysSinceLast < 7`), not only within three days of running out.
- The quantity hint is the median of each purchase week's total, not of individual purchases: two purchases in the same week (buying milk twice on a big shopping week) count as one week's worth, so the list sizes for a week, not a single trip.

Architecture.md section 8 and its worked example are updated accordingly and stay normative.

## Amendment, 2026-09-07 (T34): a list is a snapshot, refresh is the explicit bridge

The engine itself stays pure and live: `computeSuggestions` always answers against the current purchase history and today's date.
A shopping list is not live — it is a snapshot of what the engine proposed at the moment `POST /api/shopping-lists` created it, and the household edits that snapshot (checking items off, adding, removing) over the days it stays open.

`POST /api/shopping-lists/:id/refresh` is the explicit, user-triggered bridge between the two: it re-runs the engine and adds whatever it proposes today that is not already on the list (checked or not) and not dismissed, leaving every existing item untouched.
`shopping_list_dismissals` remembers a product removed from a specific list, so a refresh never re-adds what the user just took off; the same product is suggested again on the next list, since dismissals are per-list, not global.

## Amendment, 2027-01-01 (T50): the list is the basic shopping list

With a year of receipts the engine proposed more than a hundred products for one week, and products bought twice ever ranked above the weekly staples, because `daysSinceLast / medianGap` rewards being overdue, not being habitual.
Ruben's decision: the list is the household's basic shopping list.

- Eligibility: bought in at least `clamp(ceil(historyWeeks / 6), 2, 6)` distinct ISO weeks within the last 26 weeks. `historyWeeks` comes from the histories passed in, so the function stays pure and a new household still gets suggestions. This replaces "two distinct weeks ever".
- Lapsed: skipped when `daysSinceLast > max(21, 2.5 × medianGap)`, replacing `max(60, 3 × medianGap)`.
- Ranking: distinct purchase weeks in the last 26 weeks, descending, then name. `score` is that count.
- At most 40 suggestions.
- Quantity: only the most recently used unit counts, and histories keep one entry per date and unit, so kg and stk are never summed.
- The due rule, the frequency rule and the bought-today-or-yesterday rule are unchanged.

