-- A resource takes bookings from the public only when an admin turns this on.
ALTER TABLE resource ADD COLUMN public_booking boolean NOT NULL DEFAULT false;

ALTER TABLE booking ADD COLUMN service_id bigint REFERENCES service(id);
-- Guest bookings: the guest holds a random token; only its SHA-256 is stored. Name and email are AES-256-GCM encrypted by the app
-- (format v1:keyid:iv:tag:ciphertext, with the booking id and field name bound in as authenticated data).
ALTER TABLE booking ADD COLUMN guest_token_hash text UNIQUE;
ALTER TABLE booking ADD COLUMN guest_name_enc  text;
ALTER TABLE booking ADD COLUMN guest_email_enc text;
