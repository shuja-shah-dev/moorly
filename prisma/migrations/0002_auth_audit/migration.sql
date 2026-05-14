CREATE TYPE user_role AS ENUM ('admin', 'staff', 'viewer');

CREATE TABLE app_user (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,                       -- argon2id
  role          user_role NOT NULL,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE session (
  token_hash text PRIMARY KEY,                       -- sha256 of the token; the token itself is never stored
  user_id    bigint NOT NULL REFERENCES app_user(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One hash chain per resource (seq 1, 2, 3...), written under the same advisory lock as the booking.
CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id bigint NOT NULL REFERENCES resource(id),
  seq         int    NOT NULL,
  actor_id    bigint REFERENCES app_user(id),
  action      text   NOT NULL,
  entity      text   NOT NULL,
  entity_id   bigint,
  payload     jsonb  NOT NULL DEFAULT '{}',          -- no personal data
  prev_hash   text   NOT NULL,
  hash        text   NOT NULL,                       -- HMAC-SHA256, key held by the app, not the database
  created_at  timestamptz NOT NULL,
  UNIQUE (resource_id, seq)
);

-- Least privilege. The app role has no password here: ops sets it (ALTER ROLE moorly_app LOGIN PASSWORD '...').
-- It can read and insert audit rows but never UPDATE or DELETE them, and it cannot DELETE bookings.
-- Roles belong to the cluster, not the database, so this must survive a second database on the same server.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moorly_app') THEN CREATE ROLE moorly_app NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO moorly_app;
GRANT SELECT, INSERT, UPDATE ON resource, booking, app_user, demo_booking_correct, demo_booking_naive TO moorly_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON session TO moorly_app;
GRANT SELECT, INSERT ON audit_log TO moorly_app;
