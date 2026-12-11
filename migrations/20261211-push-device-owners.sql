-- History of which accounts used which phone (push token), for the referral tournament's anti fake-account rule.
-- The backend also creates this table by itself at startup (PushDeviceService.onModuleInit); running this is optional. Safe to run twice.
BEGIN;
CREATE TABLE IF NOT EXISTS push_device_owners (
  token text NOT NULL,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen timestamp NOT NULL DEFAULT now(),
  last_seen timestamp NOT NULL DEFAULT now(),
  PRIMARY KEY (token, user_id)
);
CREATE INDEX IF NOT EXISTS idx_push_device_owners_user ON push_device_owners (user_id);
INSERT INTO push_device_owners (token, user_id, first_seen, last_seen)
SELECT token, user_id, created_at, updated_at FROM push_devices
ON CONFLICT DO NOTHING;
COMMIT;
