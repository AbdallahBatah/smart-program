---
name: Safe connection recovery
description: Accounting safety constraints when recovering from a PostgreSQL disconnect
---

Recover connectivity for later operations, but never automatically replay a failed write or continue a transaction on a replacement connection.

**Why:** A transport failure can happen after PostgreSQL committed but before the application received confirmation. Retrying can duplicate pharmacy sales or payments; continuing a lost transaction on a new connection can accidentally execute the remaining statements in autocommit.

**How to apply:** Report the interrupted operation as failed, require rollback of a lost transaction before allowing further work, and test disconnections during both idle reads and transaction completion. Connection-local temporary test fixtures must fail on disconnect rather than reconnect to persistent tables.
