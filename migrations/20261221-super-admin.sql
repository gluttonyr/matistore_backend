-- Super admin (documentation only: the backend creates these tables itself at start).

CREATE TABLE IF NOT EXISTS super_admins (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now()
);

-- Deposit / withdrawal switches per operator (code = operateurs.nom) and bookmaker (code = bookmakers.code).
-- No row = open.
CREATE TABLE IF NOT EXISTS channel_switches (
  kind varchar(12) NOT NULL,            -- OPERATEUR | BOOKMAKER
  code varchar(100) NOT NULL,
  depot boolean NOT NULL DEFAULT true,
  retrait boolean NOT NULL DEFAULT true,
  updated_at timestamp NOT NULL DEFAULT now(),
  updated_by integer REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (kind, code)
);

-- Bookmaker API keys, AES-256-GCM encrypted with the SECRETS_ENCRYPTION_KEY env variable.
CREATE TABLE IF NOT EXISTS bookmaker_secrets (
  bookmaker varchar(20) NOT NULL,
  field varchar(30) NOT NULL,           -- HASH | CASHIER_PASS | CASHDESK_ID | API_BASE_URL
  value_enc text NOT NULL,
  updated_at timestamp NOT NULL DEFAULT now(),
  updated_by integer REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (bookmaker, field)
);

CREATE TABLE IF NOT EXISTS super_admin_audit (
  id serial PRIMARY KEY,
  admin_id integer REFERENCES users(id) ON DELETE SET NULL,
  action varchar(30) NOT NULL,
  target varchar(120),
  details text,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS super_admin_audit_created_idx ON super_admin_audit (created_at DESC);

-- Make an account super admin:
--   INSERT INTO super_admins (user_id) SELECT id FROM users WHERE lower(email) = lower('…') ON CONFLICT DO NOTHING;
-- Remove it:
--   DELETE FROM super_admins WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower('…'));
