---
name: Storage migration checks
description: Why this pharmacy needs behavioral comparisons as well as record-level verification during storage changes
---

Treat a database-engine change as an accounting-behavior change, not just a successful copy of records.

**Why:** During the SQLite-to-PostgreSQL transition, every copied value matched, but SQL dialect differences still changed prorated legacy refunds and cash-shift balances until the same business scenarios were exercised on both engines. A healthy database and matching counts alone did not catch these errors.

**How to apply:** Pair record-level validation with the same sale, return, cash closing, insurance, permission, and reporting scenarios on both engines. Keep test fixtures separate from the imported pharmacy records, and verify the published environment independently from the workspace.

Do not assume a failed publish left the production schema unchanged or transferred development rows.

**Why:** A cutover created the PostgreSQL schema before promotion failed, while its tables remained empty and the previous SQLite deployment continued serving. The startup guard correctly refused the empty replacement.

**How to apply:** Check production table existence and record counts separately, preserve the empty-production guard, and confirm the Publish data-copy setting rather than retrying schema-only publishing.

Validate startup performance using pharmacy-sized data, not only small correctness fixtures.

**Why:** The old offline preload looked functional in small tests but repeated per-item detail queries across the full stock list, delaying unrelated requests on the synchronous server. This affected both the old SQLite deployment and the PostgreSQL replacement.

**How to apply:** Include background synchronization in startup measurements, check how query counts grow with stock size, and verify that optional preloads do not precede the visible page's required data.
