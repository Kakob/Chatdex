# Manual understanding and connected app overrides

Status: Completed — implemented and verified December 1, 2026.
Primary capability: [App overrides](../../capabilities/app-overrides/SPEC.md)
Related capabilities: [Understanding Workspace](../../capabilities/understanding-workspace/PRD.md),
[Change Workspace](../../capabilities/change-workspace/SPEC.md),
[Repository Integration](../../capabilities/repository-integration/SPEC.md).

## Problem and agreed scope

The user requested an app override capability, then confirmed both meanings:
manual overrides of Chatdex's generated understanding/decisions and overriding
connected app behavior/settings. Authorization recorded December 1, 2026.

Implement a visible, reversible manual assertion with retained baseline/history,
plus an origin-bound runtime bridge for apps that explicitly expose controls.
Preserve evidence provenance, review gates, encryption, and source read-only
boundaries. No LLM calls or provider credentials are required.

## Delivered behavior

- Current Understanding and decision history offer set/edit/clear override with
  a required reason, baseline retention, and append-only history.
- Active overrides prevent proposal/ordinary-edit paths from replacing the
  user's wording or lifecycle. Clearing restores the retained baseline.
- Views, agent context, and exports identify manual claims independently of
  baseline source evidence and code traces.
- A project Overrides tab links active manual overrides and controls a
  connected app's registered settings/behaviors after an acknowledged handshake.
- A standalone SDK validates origin/window/session/request identity and typed
  capability values. Mutations are serialized and duplicate requests are not
  applied twice. Unknown outcomes are reported as unconfirmed.
- Presets, JSON export, and acknowledged history reuse encrypted metadata sync.
  Runtime connection state is ephemeral and presets never autoapply.
- A synthetic demo app lets the user exercise headline, focus-mode, and theme
  changes and reset without first integrating a separate app.

## Acceptance criteria

- [x] Manual set/update/reset preserves original wording and appends history.
- [x] AI proposals cannot silently replace an active override.
- [x] Manual choices remain labeled user-authored in views and exports.
- [x] Connected controls only apply exposed, validated values and await acknowledgement.
- [x] Timeouts/disconnects do not fabricate success or reset.
- [x] Presets are distinct from live runtime state and remain project-scoped.
- [x] Full frontend tests, typecheck/build, and relevant lint pass.
- [x] Browser verification of both paths, including popup app apply/reset and narrow viewport.

## Outcome

Verification:

- Full frontend suite: 1,178 tests in 144 files passed. Final project-scope and
  manual-details refinements passed their 14-test regression run; the final
  controller-page, export, understanding-page and challenge run passed 18 tests.
- `npm run typecheck`, production `npm run build`, changed-file ESLint, and
  `git diff --check` passed. Vite emitted its bundle-size advisory, with no build
  errors.
- A real Chromium run exercised manual set, saved baseline, blocked AI proposal,
  clear restoring a pending original, popup handshake, preset without mutation,
  headline/focus-mode changes in the app UI, resets, four acknowledged history
  entries, disconnect without closing the app, and persisted presets after
  reload without a fabricated live connection. No browser page errors occurred.
- Visual inspection and interaction at 1440px and 390px confirmed usable controls
  and no horizontal page overflow. Existing navigation was closed for the mobile
  interaction pass.
- Independent code review checked runtime request/origin validation, scope
  guards, uncertain outcomes, and provenance propagation. Review fixes include
  read-only cross-project history navigation and correct manual details in
  challenge packets.

Delivery: source is prepared on `feature/app-overrides` for review.
Existing apps require bridge integration; this change does not install it in
Floviate or other repositories. No production deployment or repository merge is
part of the implementation verification.
