# Engineering Model Watch

Implemented 2026-12-02. Project route: `/projects/:id/watch`.

The project workflow now includes Engineering Watch: an inbox for technical advances,
with qualified alerts scoped to five engineering-model implementation decisions.
A release announcement enters the inbox, never the alert list automatically.

## Behavior and boundaries

- On-demand public GitHub release checks for 1–10 configurable repositories; latest
  30 published releases per repository, including prereleases. Repository names alone
  go to GitHub. No credentials or project content are transmitted.
- Manual entry supports papers, commits, releases, and newly published evidence.
- Qualification requires a dated source, previous capability, demonstrated change,
  primary evidence URL, limitations, implementation implication, and reviewer attestation.
  This is a human evidence gate, not automated scientific verification.
- Canonical source URL + project deduplicates repeated checks. Review and dismissal
  persist. Materially new evidence for the same source can update its review; a new
  primary-source URL can be added separately. Cross-URL semantic duplicates are not detected.
- Failures are visible and partial checks do not update the last complete check time.
- A dedicated local-only Dexie database follows the Research Atlas storage precedent.
  It is not encrypted sync or a server-side research service. The UI labels device-only
  storage and on-demand operation. No background scheduler, push notifications, automatic
  paper discovery, or connection to the existing ChatGPT automation is included.
- No imported historical claims or fabricated demonstration findings are seeded.

## Verification

- Six tests cover source deduplication, project isolation, dismissed-state persistence,
  evidence requirements, unsafe URLs, release discovery, partial-check timestamps,
  and the UI inbox-to-qualified-alert flow.
- Typecheck and production build pass. Existing bundle-size warning remains.
- Full frontend suite: 140 test files, 1,117 tests pass.
- Changed files pass ESLint.

Future work: background scheduling with explicit source subscriptions, paper discovery,
review history/versioning, and encrypted cross-device sync. These are separate extensions;
the initial implementation does not claim continuous monitoring.
