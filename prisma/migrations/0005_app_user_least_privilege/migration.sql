-- The app role must not be able to create users, change a role, or swap a password hash, even if the app has a bug or an injection.
-- It may only touch the lockout counters. Users are created by `npm run db:setup`, which runs as the owner.
REVOKE INSERT, UPDATE ON app_user FROM moorly_app;
GRANT UPDATE (failed_logins, locked_until) ON app_user TO moorly_app;
