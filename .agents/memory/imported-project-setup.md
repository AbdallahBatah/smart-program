---
name: Imported project setup
description: Reasons for local-only startup and Replit test isolation
---

Run should start the local checkout, not automatically reset it to the remote repository.

**Why:** The imported Run command fetched GitHub and hard-reset local code, which could erase work on every start. Removing that behavior was communicated during setup.

**How to apply:** Keep Git synchronization separate from application startup.

Use open-setup overrides only for isolated tests, never the running preview.

**Why:** The imported tests assume open local setup, but Replit's environment activates the first-administrator gate. The initial test run stalled, and a force-exit run exposed fixture failures; a test-process-only open-setup override allowed the complete suite to pass. The live app must retain the administrator gate.

**How to apply:** Follow the test command documented in replit.md without copying its environment override into a run workflow.
