# Running on Replit

- Keep Node.js and the existing application structure. Replit runtime now uses PostgreSQL through `pg` and `DATABASE_URL`; SQLite remains only for legacy imports, schema fixtures, and isolated tests.
- Runtime: Node.js 22.5 or newer (configured module: Node.js 22).
- Press Run to start the `Start application` workflow: `PORT=5000 REQUIRE_SETUP=1 npm start`.
- The HTTP server listens on `0.0.0.0:5000` for the Replit preview.
- On a fresh database, create the first administrator through the Arabic setup screen. No default account or password is provided.
- Optional secrets: `SETUP_CODE` protects first-admin registration; `APP_PASSWORD` adds an outer browser password; `GEMINI_API_KEY` enables Gemini AI features. Do not put credentials in source files.
- Never delete, overwrite, or seed existing pharmacy data without the user's request. Local SQLite files and uploaded database files must remain excluded from Git and publishing.
- Normal Replit startup requires `DATABASE_URL`, fails explicitly on connection/schema errors, and never falls back to SQLite. It does not execute production DDL or import records at startup.
- Prepare development PostgreSQL schema with `npm run db:prepare:dev`. Production schema changes go through Replit's Publish flow only. Never add production migration scripts or deploy/startup DDL.
- A one-time SQLite transfer uses `npm run db:import:dev -- <backup.db>` against an empty development PostgreSQL database. It preserves IDs, copies in foreign-key order, checks counts before commit, and refuses nonempty targets.
- `node --disable-warning=ExperimentalWarning scripts/check-postgres-data.js <backup.db>` compares every imported value without displaying records or credentials.
- Replit Publish must include the verified development data during this SQLite-to-PostgreSQL cutover. Schema-only publishing leaves production empty; startup refuses an empty user table. Keep the original SQLite backup until live data is verified, and account for any writes after its export.
- Tests: `OPEN_SETUP=1 node --disable-warning=ExperimentalWarning --test --test-force-exit test/*.test.js` uses isolated SQLite fixtures. `npm run test:postgres` runs the same suite using connection-local PostgreSQL TEMP tables, never persistent fixture schemas or real pharmacy records. The test-only overrides must never be added to the running workflow.
- PostgreSQL keeps the synchronous transaction API using a socket worker and bound SQL translation. Keep transactions synchronous; never hold one across `await`. `BEGIN IMMEDIATE` also obtains a transaction-scoped advisory lock to retain SQLite's serialized write behavior across processes.
- PostgreSQL backup/recovery is managed under Replit Database → Production → Settings (PITR/scheduled backups); do not build in-app PostgreSQL dump jobs. The old SQLite download is available only for SQLite instances.
- Run starts local code only; it must not fetch and hard-reset to GitHub.

- New table `parties` (account definitions, migration `016-parties.sql`): after pulling, run `npm run db:prepare:dev` once to create it in development PostgreSQL, then Publish so the schema reaches production. Until it exists the «تعريف الحسابات» screen shows a clear message and everything else keeps working. No existing table was altered.
- New read-only screens (profit and loss, chart series, cash summary, quick search, item movements) use only existing tables and SQL that passes `translateSql`; aliases are lowercase and no SQLite-only functions are used.
- Non-admin users without the `all_shifts` permission see only current-shift sales (since the last `shift_closes` row) and cannot open reports, dashboard or accounting.

- Mirror mode: with Secrets `APP_ROLE=mirror` and `SYNC_KEY`, this Replit app is a read-mostly follow-up copy. The pharmacy PC (local SQLite) is the single source of truth and pushes rows through `/api/sync/push` (key-protected; upserts by primary key with the PC's ids, deletes, and a `reset` that empties synced tables before a full reload). Do not write to synced tables from the mirror, and do not import or seed data here: it will be overwritten. Accountant entries (cash vouchers, journal, openings, cheques) are stored as `inbox:<id>` rows in `settings` and executed on the PC. No schema change was needed for sync.
