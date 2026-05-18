-- Held bookings expire. Without this a hold would block its slot forever.
ALTER TABLE booking ADD COLUMN hold_expires_at timestamptz;
ALTER TABLE booking ADD CONSTRAINT booking_hold_has_expiry CHECK (status <> 'held' OR hold_expires_at IS NOT NULL);

CREATE TABLE service (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id      bigint NOT NULL REFERENCES resource(id),
  name             text NOT NULL,
  duration_minutes int NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 1440),
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- Weekly opening hours as wall-clock times in the resource's own timezone (ISO weekday: 1 = Monday ... 7 = Sunday).
-- They are turned into instants at query time, so DST is handled by the timezone database, never pre-computed.
CREATE TABLE availability_rule (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id bigint NOT NULL REFERENCES resource(id),
  weekday     smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_local time NOT NULL,
  end_local   time NOT NULL,
  CHECK (end_local > start_local)
);
CREATE INDEX availability_rule_resource ON availability_rule (resource_id, weekday);

-- If a date has any exception row, those rows replace the weekly rules for that date.
-- NULL times mean closed all day.
CREATE TABLE availability_exception (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id bigint NOT NULL REFERENCES resource(id),
  day         date NOT NULL,
  start_local time,
  end_local   time,
  CHECK ((start_local IS NULL) = (end_local IS NULL)),
  CHECK (end_local > start_local)
);
CREATE INDEX availability_exception_resource ON availability_exception (resource_id, day);

GRANT SELECT, INSERT, UPDATE, DELETE ON service, availability_rule, availability_exception TO moorly_app;
