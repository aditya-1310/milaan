# Build log

Track 02, payment reconciliation. Built on 21 December 2026.

## The problem, and who this is for

A customer pays ₹1,000. Two days later the brand's bank shows one credit of ₹88,988.52 from Razorpay with a reference number and nothing else. Somewhere inside it is that customer's payment, minus a fee, minus GST on the fee, next to refunds and disputes that were quietly deducted. Cash orders come back a week later in a courier's own batches, sometimes ₹100 short. Nobody is lying, but nobody is showing the whole picture either.

So the question "did we get paid?" has no single place to look it up. It takes a chain: **order → payment → payout → bank line**. A break at any link looks the same from the outside, which is why it surfaces at month end, or never.

Milaan is for the one or two finance people at the brand who own that question. Three things about them shaped it:

- They have to **defend the numbers** to a founder or an auditor. So the first screen is a statement that adds up, not a dashboard of tiles, and every exception carries a sentence they can paste into an email.
- They have **an afternoon, not a week**. So the list is in priority order, and each item says what to do next.
- They work with **other people's files**. So it takes files in any order and under any name, and says which line it could not read.

## What November says

| | |
| --- | ---: |
| Orders placed | ₹54,80,521.05 |
| Should reach the bank, after fees, refunds and disputes | ₹53,71,978.16 |
| In the bank, matched to a statement line | ₹50,84,720.13 |
| Courier cash still inside its 10 days | ₹1,85,327.35 |
| Missing | ₹1,01,930.68 |
| **Left unexplained** | **₹0.00** |

53 exceptions of 11 kinds. The largest is one Razorpay payout, `setl_t7rhN3EfRde7`: ₹79,720.43 "sent" on 13 November that never reached the account. Set *As it stood on* to 20 November and it is already at the top of the list, about three weeks before a month-end close would have found it.

## How it works

```
 CSV files ──► recognise by columns ──► parse to paise and IST ──┐
               reject bad rows by line                           │
                                                                 ▼
 Webhooks ───► check signature ──► one fact, once ────────► Postgres (facts)
               on the raw bytes    however often sent            │
                                        │                        ▼
                                        │              reconcile(): pure function
                                        ▼              order → payment → payout → bank
                                  alert outbox                   │
                                        │          ┌─────────────┼──────────────┐
                                        ▼          ▼             ▼              ▼
                                  ntfy.sh push   statement   exceptions    exceptions.csv
                                  to a phone     that ties   + reviews
```

- `src/domain` holds every rule as a pure function: facts in, answer out, no database and no clock. The website, the command line and the tests all call the same `reconcile()`.
- `src/server` stores facts and nothing derived. Exceptions are worked out fresh when the facts change, so a late file or a corrected rule can never leave a stale answer behind. Only human decisions (reviews) are stored next to them.
- Next.js on Vercel for pages and API, Postgres on Neon, [ntfy](https://ntfy.sh) for push alerts.

## Decisions

**The bank line is the only proof of receipt.** Captured is a promise. Settled is a claim. Money counts as received only when a line on the bank statement carries that payout's reference. The statement is built from both ends, orders down and bank up, and prints the gap between them. It has to be zero.

**Three groups, because they need three different actions.** *Missing* should be in our bank: chase it. *Not ours to keep* is in our bank but belongs to a customer: give it back. *Taken back* left our bank: contest it or write it off. Adding a double charge to a lost payout would produce a total that means nothing.

**Late is judged by the evidence, not the calendar.** A cash order is only overdue if the courier's file reaches past its due date and still does not have it. That is what keeps 163 cash orders, ₹1,85,327.35, off the exception list, and it means an incomplete upload cannot cause a flood of false alarms.

**A webhook is identified by what it says, not by its ID.** The usual advice is to store the event ID and skip repeats. The supplied emitter breaks that: its IDs are `evt_{seed}_{index}`, so next month's events would reuse this month's IDs and be thrown away, and a second replay with another seed would count everything twice. The key here is type, gateway, payment, refund and event time. The `X-Event-Id` header is not covered by the signature, so it is ignored.

**Rules in code, not a language model.** Every rule here can be stated exactly, and finance must get the same answer twice. A model would add cost, latency and doubt. The app makes no AI calls.

**Hand-written SQL over an ORM.** The webhook guarantee lives in one statement: record the event, apply it and bump the version, all or nothing, with a unique key deciding races. That is worth being able to read.

**A shared team password over accounts.** Real accounts were the obvious alternative. For a team this size and this timescale they would have cost hours that went into correctness. The cost is real, and listed below.

## The mess in the data

Found by reading the files before writing any rules:

- **The Razorpay export is cut in UTC.** So 22 payments made before 5:30 am on 1 November are missing from it, though Razorpay paid them out, and 9 from early on 1 December are in it. The 22 are recognised in the payouts by amount and date, and confirmed outright once webhooks arrive. The 9 are left to December.
- **Paise in one gateway, rupees in the other**, and four date formats across nine files. Everything becomes whole paise and Indian dates at the door.
- **Four payouts are negative**: on some days refunds outweighed payments, and the bank statement shows them as negative credits. Keeping only the positive ones leaves ₹7,117.46 unexplained.
- **Double charges that were already refunded** (4) are not problems. The 4 that were not refunded are.
- **Free replacements** (60 orders at ₹0) are not unpaid orders.
- **One dispute was won**, so nothing should have been deducted, and nothing was.
- **192 failed payments** are customers who simply tried again and succeeded.

Cases the brief did not mention, handled and tested: the same payment paid out twice, a bank credit larger than the payout or with no known sender, fees above that gateway's usual rate, a refund marked processed that no payout deducted, a deduction for a dispute we won, a courier sending too much, orders paid through both gateways, and order numbers that restart in another month.

### Assumptions

- A payout counts as late after 2 days and courier cash after 10. Both are constants in `rules.ts`.
- Two of the lost disputes are dated 19 and 22 December, after the settlement files end, so nothing has been deducted for them yet. They are listed because the money is going, and the statement only subtracts what has actually been deducted.
- A cash order with no delivery date is chased 30 days after it was placed.
- A cash order that was also paid online, with no cash sent by the courier, is taken as paid online.
- A failed refund's amount is money we still hold for a customer, so it is not counted as missing.
- "Urgent" means a customer is out of pocket, a dispute is still open, or ₹2,000 or more is at stake.

## How it was tested

Tests came first, and the history shows them failing before the code that passes them.

1. **A second opinion.** A separate Python script (`scripts/derive-expected.py`) works out November's exceptions on its own, sharing no code with the engine. The two must agree row for row.
2. **Months that never happened.** Generated months with faults planted at random. Every planted fault must be found, nothing else may be flagged, and the statement must tie out.
3. **The real emitter.** Two full replays at the same time with different seeds. The end state must be 3,619 events and 53 exceptions, whether webhooks come before or after the files.
4. A real Postgres, never a fake one, because the guarantees rest on its constraints.

## Where the AI was used, and where it was wrong

Claude Code wrote most of this code and much of the design, working from the brief. I chose the track, set the rules it worked under (tests first, production quality, an independent review before release) and chose the hosting. The checks above exist because its first answers are not to be trusted, and these are the times they were needed:

- **Its test was wrong and the engine was right.** The two disagreed by ₹7,117.46. The test had skipped the four negative payouts. The tempting fix was to change the engine until the test passed.
- **It made looking back lie.** Setting the date to 20 November showed five "marked refunded, no refund found" exceptions. The store's status column comes from a later export, so it knew about refunds that had not happened yet. Spotted on screen, not by a test. There is a test now.
- **Its out-of-order counter was nonsense.** It reported 1,475 of 1,489 events as out of order, because one early arrival made everything after it look late. It now compares events only within one order: 14 of 3,619.
- **It was tuned to November.** A second review tried to break the rules with about 80 altered months. November still came out right, but a bank writing `neft-utr…` instead of `NEFT/UTR…` made received money look lost, a failed refund made good in two halves was still reported, and the same file in the folder twice broke the totals. All fixed, each with a test. The reviewer was wrong once too: its suggested cut-off for the export gap was the time of a payment that has no order, and using it flagged an honest order. The November test caught that.
- **An alert could vanish.** A review by a second AI session, given only the code, found that a crash between recording a failed refund and queueing its alert would lose the alert for good, since the retry looks like a repeat. The same review found that password guesses sent all at once could slip past a limit of ten, and that removing a file which had been uploaded twice deleted rows the first upload still claimed.

## What is missing or fragile

- **One shared password.** No roles, and the history says what was done but not by whom. First thing to fix.
- **Payments missing from an export are matched by amount and date.** Two customers paying the same amount on the same day could be swapped. The total stays right and webhooks remove the guess, but the names could be wrong.
- **Bank lines are matched on the reference in the narration.** Case, dashes and extra prefixes are fine, but a bank that cuts references short would leave payouts unmatched. They would show up as missing and as unknown credits, loudly rather than silently.
- **New file layouts need code.** A third gateway is about 15 lines in `sources.ts`, but it is still a code change.
- **Alert timing.** On the free plan a scheduled job runs once a day, so an alert that fails to send waits for someone to open the app or for the next morning.
- **ntfy topics are public to anyone who knows the name.** Fine for a long random name and test data. Real use needs a private topic or Slack.
- **It recomputes the whole month.** About a second for 5,000 orders. At 100 times that, it should work by day.

**Next:** accounts, then a ready-to-send claim per courier and gateway (the list, the total and the references), since that is what finance does with this list anyway. Then pulling settlements from the gateways' APIs instead of waiting for exports.

## Running cost

| | Now | In real use |
| --- | --- | --- |
| Vercel | ₹0 (Hobby) | about ₹1,800 a month: Hobby is for non-commercial use, so a business needs Pro ($20) |
| Neon Postgres | ₹0 (free, 0.5 GB) | ₹0 for years. A month of this size takes about 6 MB |
| ntfy | ₹0 | ₹0 if self-hosted, or a small monthly plan for private topics |
| AI | ₹0, the app makes no model calls | ₹0 |
