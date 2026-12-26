-- Reward wheel. Needed only when the backend runs with NODE_ENV=production (no TypeORM synchronize).

CREATE TABLE IF NOT EXISTS wheel_settings (
  id integer PRIMARY KEY,
  active boolean NOT NULL DEFAULT false,
  vip_active boolean NOT NULL DEFAULT true,
  vip_threshold integer NOT NULL DEFAULT 50000,
  vip_period_days integer NOT NULL DEFAULT 30,
  min_deposit integer NOT NULL DEFAULT 1000,
  vip_min_deposit integer NOT NULL DEFAULT 10000,
  daily_budget integer NOT NULL DEFAULT 20000,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wheel_spins (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day varchar(10) NOT NULL,
  tier varchar(6) NOT NULL,              -- NORMAL | VIP
  amount integer NOT NULL,               -- 0 = no prize
  deposit_id uuid NOT NULL UNIQUE,
  bookmaker varchar(20) NOT NULL,
  account varchar(100),
  played_at timestamp NOT NULL,
  rewarded boolean NOT NULL DEFAULT false,
  rewarded_at timestamp,
  rewarded_by_id integer,
  CONSTRAINT uq_wheel_spins_user_day UNIQUE (user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_wheel_spins_day ON wheel_spins (day);
