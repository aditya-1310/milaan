-- Money is integer paise. Dates are IST calendar days. Each fact keeps the upload that last wrote it.

-- facts holds the rows as read, so removing an upload can restore what earlier ones said about the same rows.
create table imports (
  id          bigint generated always as identity primary key,
  source      text not null,
  filename    text not null,
  sha256      text not null,
  rows        integer not null,
  rejected    jsonb not null default '[]',
  first_day   date,
  last_day    date,
  facts       jsonb not null,
  imported_at timestamptz not null default now()
);

-- Order numbers can restart, so an order is identified within its month.
create table orders (
  period             text not null,
  order_id           text not null,
  placed_at          timestamptz not null,
  total              bigint not null,
  method             text not null,
  gateway            text not null,
  financial_status   text not null,
  fulfillment_status text not null,
  delivery_status    text not null,
  delivered_on       date,
  tags               text not null,
  import_id          bigint not null references imports,
  primary key (period, order_id)
);
create index on orders (placed_at);

-- Written by both gateway exports and webhooks. fee and tax stay null until an export supplies them.
create table payments (
  gateway    text not null,
  payment_id text not null,
  order_id   text not null,
  amount     bigint not null,
  status     text not null check (status in ('captured', 'failed')),
  method     text not null default '',
  fee        bigint,
  tax        bigint,
  paid_at    timestamptz not null,
  in_webhook boolean not null default false,
  import_id  bigint references imports,
  primary key (gateway, payment_id)
);
create index on payments (paid_at);
create index on payments (order_id);

create table refunds (
  gateway    text not null,
  refund_id  text not null,
  order_id   text not null,
  payment_id text not null,
  amount     bigint not null,
  status     text not null check (status in ('processed', 'failed')),
  created_at timestamptz not null,
  status_at  timestamptz not null,
  in_webhook boolean not null default false,
  import_id  bigint references imports,
  primary key (gateway, refund_id)
);
create index on refunds (created_at);

create table chargebacks (
  gateway    text not null,
  dispute_id text not null,
  payment_id text not null,
  amount     bigint not null,
  reason     text not null,
  status     text not null check (status in ('open', 'won', 'lost')),
  opened_on  date not null,
  import_id  bigint not null references imports,
  primary key (gateway, dispute_id)
);

-- `copy` numbers identical rows inside one file, so a real double entry survives and a re-upload does not add one.
create table settlement_lines (
  gateway       text not null,
  settlement_id text not null,
  type          text not null check (type in ('payment', 'refund', 'adjustment')),
  entity_id     text not null,
  copy          integer not null,
  amount        bigint not null,
  fee           bigint not null,
  tax           bigint not null,
  settled_on    date not null,
  utr           text not null,
  import_id     bigint not null references imports,
  primary key (gateway, settlement_id, type, entity_id, copy)
);
create index on settlement_lines (settled_on);

create table cod_remittances (
  courier     text not null,
  awb         text not null,
  ref         text not null,
  copy        integer not null,
  order_id    text not null,
  collected   bigint not null,
  remitted    bigint not null,
  remitted_on date not null,
  import_id   bigint not null references imports,
  primary key (courier, awb, ref, copy)
);
create index on cod_remittances (remitted_on);

create table bank_lines (
  date      date not null,
  narration text not null,
  amount    bigint not null,
  balance   bigint not null,
  copy      integer not null,
  ref       text not null,
  import_id bigint not null references imports,
  primary key (date, narration, amount, balance, copy)
);

-- fact_key, not event_id, decides what is a repeat. Gateways reissue facts under new event IDs,
-- and the emitter reuses the same event IDs for a different month.
create table webhook_events (
  seq              bigint generated always as identity primary key,
  fact_key         text not null unique,
  event_id         text not null,
  type             text not null,
  gateway          text not null,
  payment_id       text not null,
  refund_id        text,
  order_id         text not null,
  amount           bigint not null,
  occurred_at      timestamptz not null,
  first_received_at timestamptz not null default now(),
  last_received_at  timestamptz not null default now(),
  deliveries       integer not null default 1
);

-- Counted per day rather than logged one by one, so a flood of forgeries cannot fill the database.
create table webhook_rejections (
  day       date not null default (now() at time zone 'Asia/Kolkata')::date,
  reason    text not null,
  count     integer not null default 1,
  last_seen timestamptz not null default now(),
  primary key (day, reason)
);

create table exception_reviews (
  id            bigint generated always as identity primary key,
  exception_key text not null,
  status        text not null check (status in ('open', 'working', 'resolved')),
  note          text not null default '',
  reviewed_at   timestamptz not null default now()
);
create index on exception_reviews (exception_key, id);

-- Outbox: an alert is saved with the change that caused it, then sent, and retried until it lands.
create table alerts (
  id              bigint generated always as identity primary key,
  dedupe_key      text not null unique,
  title           text not null,
  body            text not null,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz,
  attempts        integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error      text
);
create index on alerts (next_attempt_at) where sent_at is null;

create table login_failures (
  id        bigint generated always as identity primary key,
  address   text not null,
  failed_at timestamptz not null default now()
);
create index on login_failures (address, failed_at);

-- Bumped after every change to the facts; a cached reconciliation is reused only while it stands still.
create sequence ledger_version;
