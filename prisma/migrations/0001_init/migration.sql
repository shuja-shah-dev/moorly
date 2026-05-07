-- Raw SQL on purpose: Prisma's schema language cannot express an exclusion constraint.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TYPE booking_status AS ENUM ('held', 'confirmed', 'cancelled', 'completed', 'no_show', 'expired');
CREATE TYPE booking_kind   AS ENUM ('booking', 'block');

CREATE TABLE resource (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           text NOT NULL,
  tz             text NOT NULL,                -- IANA zone, e.g. 'Europe/Berlin'
  buffer_minutes int  NOT NULL DEFAULT 0 CHECK (buffer_minutes >= 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Same trigger for every booking table. Minutes (not a day interval) keep the result
-- independent of the session TimeZone. The trigger also runs on UPDATE, so `blocked` can't be set by hand.
-- ponytail: a resource buffer change does not recompute existing bookings; add that when buffers become editable.
CREATE FUNCTION set_blocked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.blocked := tstzrange(
    NEW.starts_at,
    NEW.ends_at + make_interval(mins => (SELECT buffer_minutes FROM resource WHERE id = NEW.resource_id)),
    '[)');
  RETURN NEW;
END $$;

CREATE TABLE booking (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id     bigint NOT NULL REFERENCES resource(id),
  kind            booking_kind   NOT NULL DEFAULT 'booking',
  status          booking_status NOT NULL DEFAULT 'held',
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  blocked         tstzrange   NOT NULL,
  idempotency_key text UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CONSTRAINT booking_no_overlap EXCLUDE USING gist (resource_id WITH =, blocked WITH &&)
    WHERE (status IN ('held', 'confirmed'))
);
CREATE TRIGGER booking_blocked BEFORE INSERT OR UPDATE ON booking
  FOR EACH ROW EXECUTE FUNCTION set_blocked();

-- Demo tables used by `npm run prove`, kept apart from real bookings.
-- `correct` copies `booking` including the exclusion constraint. `naive` has the same columns and NO constraint.
CREATE TABLE demo_booking_correct (LIKE booking INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES INCLUDING IDENTITY);
CREATE TABLE demo_booking_naive   (LIKE booking INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING IDENTITY);
-- LIKE never copies FKs. Without one, an unknown resource gives `blocked` an unbounded upper end.
ALTER TABLE demo_booking_correct ADD FOREIGN KEY (resource_id) REFERENCES resource(id);
ALTER TABLE demo_booking_naive   ADD FOREIGN KEY (resource_id) REFERENCES resource(id);
CREATE TRIGGER demo_correct_blocked BEFORE INSERT OR UPDATE ON demo_booking_correct
  FOR EACH ROW EXECUTE FUNCTION set_blocked();
CREATE TRIGGER demo_naive_blocked BEFORE INSERT OR UPDATE ON demo_booking_naive
  FOR EACH ROW EXECUTE FUNCTION set_blocked();
