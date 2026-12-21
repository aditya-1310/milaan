# Milaan

**Live app:** https://milaan-xi.vercel.app (sign-in needed, the password is with the reviewers)<br>
**Video:** [4-minute walkthrough](https://milaan-xi.vercel.app/walkthrough.mp4)

Did every rupee reach the bank? Milaan (मिलान, "reconciling") follows each order of an online brand from checkout to the bank statement, and lists what broke on the way.

For the November data pack it finds ₹1,01,930.68 missing, ₹1,85,327.35 still with couriers, and 53 exceptions, with ₹0.00 left unexplained.

![The November statement](docs/statement.png)

[BUILD_LOG.md](BUILD_LOG.md) explains the decisions, the traps in the data and what is still missing.

## What it does

- **Statement**: what should have arrived, what did, what is on its way and what is missing. It adds up to the paisa or it says so.
- **Exceptions**: a prioritised worklist. Each one says what is wrong, how much is at stake, why we think so and what to do next, and keeps a history of who did what.
- **Trace**: paste any order number, payment ID, refund ID, AWB, payout ID or UTR and see each step the money took.
- **Files**: drop a month of CSVs in any order. Files are recognised by their columns, bad rows are reported by line number, and uploading twice changes nothing.
- **Live events**: signed gateway webhooks, counted once however often they are sent. A failed refund or a double charge sends a phone alert through [ntfy](https://ntfy.sh).
- **As it stood on**: pick any past day and see what finance would have known then.

## Run it

Needs Node 22 or later. No Docker or database install: `npm run db` starts a real Postgres from npm.

```bash
npm install
cp .env.example .env.local    # then fill in the secrets
npm run db                    # leave running
npm run dev                   # http://localhost:3000
```

Sign in with `APP_PASSWORD`, open **Files** and drop in everything from `data/2026-11/`.

Replay the month's webhooks:

```bash
python data/2026-11/webhook_emitter.py --events data/2026-11/webhook_events.jsonl \
  --url http://localhost:3000/webhooks/payments --secret "$WEBHOOK_SECRET"
```

Only want the CSV? This needs no database and takes about a second:

```bash
npm run reconcile -- --data data/2026-11 --period 2026-11
```

## Another month

Upload its files, or point `npm run reconcile` at the folder. Nothing in the code knows about November: periods come from the order dates, deadlines from how far each file reaches, and usual fee rates from the settlement files themselves. The agreed settlement and COD terms are two constants in [rules.ts](src/domain/rules.ts).

## Tests

```bash
npm test
npm run typecheck
```

The suite runs against a real Postgres that it starts and throws away. Its main parts:

| File | What it proves |
| --- | --- |
| `november.test.ts` | The engine agrees, row for row, with an answer key derived by a separate Python script (`scripts/derive-expected.py`) |
| `scenarios.test.ts` | Each kind of exception, and each thing that looks like one but is not |
| `synthetic.test.ts` | Randomly generated months with planted faults: every fault is found, nothing else is flagged, totals tie out |
| `webhooks.test.ts`, `emitter.test.ts` | Forged, repeated, concurrent and out-of-order events; then two full replays at once with the pack's own emitter |
| `ledger.test.ts` | Files and webhooks give the same answer in any order |

## API

Everything except the webhook and health endpoints needs the session cookie from `POST /api/session`.

| Method and path | Purpose |
| --- | --- |
| `POST /webhooks/payments` | Gateway events, signed with HMAC-SHA256 of the raw body in `X-Signature` |
| `POST /api/session` `DELETE /api/session` | Sign in with `{"password": "..."}`, sign out |
| `GET /api/imports` `POST /api/imports` | List uploads; upload one CSV as the multipart field `file` |
| `DELETE /api/imports/:id` | Take an upload back |
| `GET /api/periods` | Months that have orders |
| `GET /api/reconciliation?period=2026-11&asOf=2026-11-20` | Totals, exceptions and evidence; `asOf` is optional |
| `GET /api/exceptions.csv?period=2026-11` | The required export |
| `GET /api/trace?period=2026-11&q=PG103813` | One order or payout, step by step |
| `POST /api/reviews` | Record progress on an exception |
| `GET /api/events` `DELETE /api/events` | Webhook activity; forget received webhooks |
| `POST /api/alerts?period=2026-11` | Send the month's summary now |
| `GET /api/cron/daily` | Daily summary and alert retries, called by Vercel Cron |
| `GET /api/health` | Whether the app can reach its database |

## Deploy

Import the repository into Vercel, add a Neon Postgres from the Storage tab (it sets `DATABASE_URL`), and set the other variables from `.env.example`. Each production build applies new migrations first.

## Layout

```
src/domain    The rules. Pure functions, no I/O, whole paise and IST dates
src/server    Database, webhooks, uploads, sessions, alerts
src/app       Pages and HTTP routes
src/ui        Interface components
db/migrations SQL, applied in order
data/2026-11  The November pack, as given
output        The required exceptions.csv
```
