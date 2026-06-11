ALTER TABLE app_user ADD COLUMN disabled_at timestamptz;

-- A second audit chain for events that belong to no resource (user changes, sign-ins): resource_id NULL, seq unique among those rows.
ALTER TABLE audit_log ALTER COLUMN resource_id DROP NOT NULL;
CREATE UNIQUE INDEX audit_log_system_seq ON audit_log (seq) WHERE resource_id IS NULL;

-- The app role may create users and change exactly these columns. It still cannot rewrite an email, remove a user, or touch created_at.
GRANT INSERT (email, password_hash, role) ON app_user TO moorly_app;
GRANT UPDATE (role, password_hash, disabled_at) ON app_user TO moorly_app;

-- Database-level invariant: the last active admin cannot be demoted, disabled or removed, whatever the application does.
CREATE FUNCTION keep_one_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.role = 'admin' AND OLD.disabled_at IS NULL
     AND (TG_OP = 'DELETE' OR NEW.role <> 'admin' OR NEW.disabled_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM app_user WHERE role = 'admin' AND disabled_at IS NULL AND id <> OLD.id) THEN
    RAISE EXCEPTION 'at least one active admin must remain' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_keep_admin BEFORE UPDATE OR DELETE ON app_user FOR EACH ROW EXECUTE FUNCTION keep_one_admin();
