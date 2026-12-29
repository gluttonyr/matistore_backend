-- Privileged accounts are managed directly in SQL; no mobile/admin grant UI is added.
CREATE TABLE IF NOT EXISTS wheel_privileged_users (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wheel_prize_claims (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount > 0),
  bookmaker varchar(20) NOT NULL,
  account varchar(100) NOT NULL,
  phone varchar(30),
  status varchar(12) NOT NULL DEFAULT 'PROCESSING'
    CHECK (status IN ('PROCESSING', 'PAID', 'REVIEW', 'CANCELED')),
  created_at timestamp NOT NULL DEFAULT now(),
  paid_at timestamp
);
CREATE INDEX IF NOT EXISTS idx_wheel_prize_claims_user_created
  ON wheel_prize_claims (user_id, created_at DESC);

ALTER TABLE wheel_spins
  DROP CONSTRAINT IF EXISTS uq_wheel_spins_user_day;
ALTER TABLE wheel_spins
  ADD COLUMN IF NOT EXISTS spin_number smallint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_privileged boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS claim_id integer REFERENCES wheel_prize_claims(id) ON DELETE SET NULL;
ALTER TABLE wheel_spins
  ALTER COLUMN deposit_id DROP NOT NULL,
  ALTER COLUMN bookmaker DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_wheel_spins_user_day_number
  ON wheel_spins (user_id, day, spin_number);

-- The wheel runs until an admin switches it off: no period, no minimum deposit.
ALTER TABLE wheel_settings
  ADD COLUMN IF NOT EXISTS active_since timestamp,
  DROP COLUMN IF EXISTS vip_period_days,
  DROP COLUMN IF EXISTS min_deposit,
  DROP COLUMN IF EXISTS vip_min_deposit;

-- For a database where an earlier version of this file was already run.
ALTER TABLE wheel_prize_claims ADD COLUMN IF NOT EXISTS phone varchar(30);
ALTER TABLE wheel_prize_claims DROP CONSTRAINT IF EXISTS wheel_prize_claims_status_check;
ALTER TABLE wheel_prize_claims ADD CONSTRAINT wheel_prize_claims_status_check
  CHECK (status IN ('PROCESSING', 'PAID', 'REVIEW', 'CANCELED'));
