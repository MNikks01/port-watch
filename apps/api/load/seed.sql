-- Load-test data, on top of the demo traffic (node demo/simulate.mjs, then node dist/backfill.js 168), on a scratch database.
-- One key, pw_load_test_key, with 1,000 ship watches and 20,000 resolved alerts; 1,000,000 old positions already processed.
INSERT INTO api_keys (name, key_hash) VALUES ('load', encode(sha256('pw_load_test_key'::bytea), 'hex'));
INSERT INTO watches (api_key_id, kind, mmsi, threshold_hours, label)
SELECT k.id, 'vessel', 150000000 + g, 24, 'load ' || g FROM api_keys k, generate_series(1, 1000) g WHERE k.name = 'load';
INSERT INTO alerts (api_key_id, watch_id, port_id, mmsi, hours, message, opened_at, resolved_at)
SELECT w.api_key_id, w.id, 1 + g % 8, w.mmsi, 24 + g % 30, 'load test alert ' || g, now() - make_interval(hours => g), now() - make_interval(hours => g) + interval '6 hours'
FROM generate_series(1, 20000) g JOIN watches w ON w.mmsi = 150000000 + 1 + g % 1000;
INSERT INTO positions (mmsi, ts, lat, lon, sog)
SELECT 160000000 + g % 5000, now() - interval '13 days' + make_interval(secs => g), 15 + (g % 1000) / 100.0, 60 + (g % 700) / 100.0, 12
FROM generate_series(1, 1000000) g;
UPDATE ingest_cursor SET position_id = (SELECT max(id) FROM positions);
ANALYZE;
