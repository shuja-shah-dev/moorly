-- The availability query's row estimates are high, so Postgres decides to JIT-compile it. That cost about 380 ms of a 570 ms run
-- on the 100k-booking benchmark. Short OLTP queries never benefit from JIT, so it is off for the app role.
ALTER ROLE moorly_app SET jit = off;
