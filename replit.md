# Running on Replit

- Keep the existing Node.js and SQLite stack; no external packages are required.
- Runtime: Node.js 22.5 or newer (configured module: Node.js 22).
- Press Run to start the `Start application` workflow: `PORT=5000 REQUIRE_SETUP=1 npm start`.
- The HTTP server listens on `0.0.0.0:5000` for the Replit preview.
- On a fresh database, create the first administrator through the Arabic setup screen. No default account or password is provided.
- Optional secrets: `SETUP_CODE` protects first-admin registration; `APP_PASSWORD` adds an outer browser password; `GEMINI_API_KEY` enables Gemini AI features. Do not put credentials in source files.
- SQLite data lives in `data/pharmacy.db`, is created at startup, and is excluded from Git. Do not delete it or seed/import data without the user's request.
- Tests use isolated databases. In Replit, run `OPEN_SETUP=1 node --disable-warning=ExperimentalWarning --test --test-force-exit test/*.test.js` (66 tests). The test-only environment override prevents Replit's first-admin lock from breaking fixtures; never add `OPEN_SETUP=1` to the app workflow. The force-exit option avoids the existing suite's lingering handles. Plain `npm test` remains available but does not account for those Replit-specific conditions.
- Run starts local code only; it must not fetch and hard-reset to GitHub.
- This setup is for the workspace preview. Do not publish for real pharmacy use without addressing durable database storage first. Keep backups from the app's settings page in a secure place.
