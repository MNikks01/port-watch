CREATE TABLE api_keys (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  key_hash    char(64) NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);

-- Each port is two circles around its berths: within berth_km a ship is alongside; within anchorage_km and slow, it waits.
CREATE TABLE ports (
  id            serial PRIMARY KEY,
  code          text NOT NULL UNIQUE,  -- UN/LOCODE
  name          text NOT NULL,
  lat           double precision NOT NULL,
  lon           double precision NOT NULL,
  berth_km      real NOT NULL,
  anchorage_km  real NOT NULL,
  -- A short note for exporters on the latest numbers: written by Claude when a key is set, else by rules.
  outlook       text,
  outlook_by    text CHECK (outlook_by IN ('claude', 'rules')),
  outlook_at    timestamptz
);
-- Approximate centres of the main container and cargo terminals.
INSERT INTO ports (code, name, lat, lon, berth_km, anchorage_km) VALUES
  ('INNSA', 'Nhava Sheva (JNPA)', 18.950, 72.950, 4, 30),
  ('INMUN', 'Mundra', 22.740, 69.700, 5, 30),
  ('INPAV', 'Pipavav', 20.910, 71.510, 3, 25),
  ('INHZA', 'Hazira', 21.090, 72.640, 4, 25),
  ('INMAA', 'Chennai', 13.100, 80.300, 4, 25),
  ('INVTZ', 'Visakhapatnam', 17.690, 83.290, 4, 25),
  ('INCOK', 'Kochi', 9.970, 76.260, 3, 20),
  ('INTUT', 'Tuticorin (V.O. Chidambaranar)', 8.750, 78.200, 3, 20);

-- Raw AIS position reports. One per ship per instant: a feed that sends the same report twice stores it once.
CREATE TABLE positions (
  id           bigserial PRIMARY KEY,
  mmsi         bigint NOT NULL,
  ts           timestamptz NOT NULL,
  lat          double precision NOT NULL,
  lon          double precision NOT NULL,
  sog          real NOT NULL,           -- speed over ground, knots
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mmsi, ts)
);
CREATE INDEX positions_ts_brin ON positions USING brin (ts);

CREATE TABLE vessels (
  mmsi       bigint PRIMARY KEY,
  name       text,
  ship_type  text,
  lat        double precision,
  lon        double precision,
  sog        real,
  seen_at    timestamptz,
  call_id    bigint                     -- the open port call, if any
);

-- A ship's visit to a port: it waits at anchor (arrived_at), comes alongside (berthed_at) and leaves (departed_at).
CREATE TABLE port_calls (
  id           bigserial PRIMARY KEY,
  mmsi         bigint NOT NULL REFERENCES vessels(mmsi),
  port_id      int NOT NULL REFERENCES ports(id),
  status       text NOT NULL CHECK (status IN ('waiting', 'berthed', 'departed')),
  arrived_at   timestamptz NOT NULL,
  berthed_at   timestamptz,
  departed_at  timestamptz
);
CREATE INDEX port_calls_port_idx ON port_calls (port_id, arrived_at);
CREATE INDEX port_calls_open_idx ON port_calls (port_id, arrived_at) WHERE status = 'waiting';
CREATE INDEX port_calls_berthed_idx ON port_calls (port_id, berthed_at) WHERE berthed_at IS NOT NULL;
CREATE INDEX port_calls_mmsi_idx ON port_calls (mmsi, id DESC);
-- One open call per ship.
CREATE UNIQUE INDEX port_calls_one_open ON port_calls (mmsi) WHERE status <> 'departed';

-- The position id up to which port calls are up to date. One row; the worker that holds its lock advances it.
CREATE TABLE ingest_cursor (id int PRIMARY KEY CHECK (id = 1), position_id bigint NOT NULL);
INSERT INTO ingest_cursor VALUES (1, 0);

-- When the next statistics pass is due. A worker claims a pass by moving it forward, so one worker runs each pass.
CREATE TABLE stats_lease (id int PRIMARY KEY CHECK (id = 1), next_at timestamptz NOT NULL);
INSERT INTO stats_lease VALUES (1, now());

-- A port's numbers at one moment: the dashboard reads the latest, the trend reads the series.
CREATE TABLE port_snapshots (
  port_id         int NOT NULL REFERENCES ports(id),
  at              timestamptz NOT NULL,
  waiting         int NOT NULL,
  berthed         int NOT NULL,
  berths_48h      int NOT NULL,
  median_wait_h   real,
  p75_wait_h      real,
  forecast_h      real,
  low_h           real,
  high_h          real,
  level           text NOT NULL CHECK (level IN ('normal', 'busy', 'congested', 'unknown')),
  PRIMARY KEY (port_id, at)
);

CREATE TABLE settings (
  api_key_id      bigint PRIMARY KEY REFERENCES api_keys(id),
  webhook_url     text,
  webhook_secret  text
);

-- What a key wants to hear about: a port whose forecast wait passes a threshold, or one of its ships waiting too long.
CREATE TABLE watches (
  id               bigserial PRIMARY KEY,
  api_key_id       bigint NOT NULL REFERENCES api_keys(id),
  kind             text NOT NULL CHECK (kind IN ('port', 'vessel')),
  port_id          int REFERENCES ports(id),
  mmsi             bigint,
  threshold_hours  real NOT NULL CHECK (threshold_hours > 0),
  label            text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'port') = (port_id IS NOT NULL) AND (kind = 'vessel') = (mmsi IS NOT NULL))
);
CREATE INDEX watches_key_idx ON watches (api_key_id, id DESC);
CREATE UNIQUE INDEX watches_unique ON watches (api_key_id, kind, coalesce(port_id, 0), coalesce(mmsi, 0));

-- An alert is open while its watch's condition holds; it resolves when the condition clears. One open alert per watch.
CREATE TABLE alerts (
  id           bigserial PRIMARY KEY,
  api_key_id   bigint NOT NULL REFERENCES api_keys(id),
  watch_id     bigint NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  port_id      int NOT NULL REFERENCES ports(id),
  mmsi         bigint,
  hours        real NOT NULL,
  message      text NOT NULL,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);
CREATE UNIQUE INDEX alerts_one_open ON alerts (watch_id) WHERE resolved_at IS NULL;
CREATE INDEX alerts_key_idx ON alerts (api_key_id, id DESC);

CREATE TABLE deliveries (
  id          bigserial PRIMARY KEY,
  api_key_id  bigint NOT NULL REFERENCES api_keys(id),
  alert_id    bigint NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  event       text NOT NULL CHECK (event IN ('opened', 'resolved')),
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'skipped')),
  attempts    int NOT NULL DEFAULT 0,
  run_after   timestamptz NOT NULL DEFAULT now(),
  error       text,
  UNIQUE (alert_id, event)
);
CREATE INDEX deliveries_due_idx ON deliveries (run_after) WHERE status IN ('queued', 'sending');

CREATE TABLE idempotency_keys (
  api_key_id    bigint NOT NULL REFERENCES api_keys(id),
  key           text NOT NULL,
  request_hash  char(64) NOT NULL,
  status_code   int,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);
