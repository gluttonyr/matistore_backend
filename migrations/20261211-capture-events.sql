-- Journal of capture outages, manual deposit closings and forced openings (GET /transactions/capture/events).
-- The backend also creates this table by itself at startup (AdminCaptureAvailabilityService); running this is optional. Safe to run twice.
CREATE TABLE IF NOT EXISTS capture_events (
  id serial PRIMARY KEY,
  type varchar(20) NOT NULL,
  started_at timestamp NOT NULL DEFAULT now(),
  ended_at timestamp,
  reason varchar(80),
  device_id varchar(160),
  end_device_id varchar(160),
  last_signal_at timestamp,
  admin_id integer REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_capture_events_started ON capture_events (started_at DESC);
