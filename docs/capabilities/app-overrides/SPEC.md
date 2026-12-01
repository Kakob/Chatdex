# App overrides

Status: Implemented. See [delivery and verification](../../changes/app-overrides/PLAN.md).

## Purpose

A project owner can make a deliberate manual choice take precedence over a
generated understanding record, and can change the settings or behavior a
cooperating app explicitly exposes. Both paths preserve the distinction between
the user's choice, source evidence, and an observed runtime result.

## 1. Understanding overrides

From Current Understanding, open a record's history and choose **Set manual
override**. Supply a statement, optional details, a lifecycle status, and a reason.
The record becomes `edited`; its original wording, status, and review state are
retained in `manualOverride.baseline`. The original origin and evidence remain
source history. The replacement is visibly labeled a user-authored assertion.

The normal title/body/status fields hold the effective manual version so existing
views, agent context, and Prepare Change use the owner's choice. An active
override blocks ordinary edits and proposal application that would replace its
wording, review state, or lifecycle status. AI proposals can still be recorded as
pending. Informational evidence events may still be added without replacing the
manual choice. Clearing restores the saved baseline; later proposals remain for
explicit review.

Setting, revising, and clearing an override append accepted user-origin events
with before/after snapshots and the reason. Updating an override keeps its first
baseline. Helpers use transactions and optionally check the record revision the
editor loaded. A stale editor must reload instead of overwriting a newer change.
An overridden record cannot be replaced through duplicate-ID creation.

History and overrides remain available for resolved/superseded records through
the all-records list. `/projects/:id/understanding?override=:objectId` opens the
record only after validating its project. Intents keep their existing dedicated
review workflow.

Current Understanding, decisions, landscape views, living-document exports,
chat context, and prepared-change exports distinguish manual assertions from
baseline evidence. Code evidence that supported the baseline does not establish
that a replacement statement is true or implemented.

## 2. Connected app controls

`/projects/:id/overrides` opens a cooperating app in a new tab/window and performs
a handshake. The app must install [the runtime bridge](../../../src/lib/appOverrides/runtime.ts)
and allow the exact Chatdex origin. Chatdex can edit only capabilities registered
by that app, with keys, labels, value types, and handlers. A capability is either
a `setting` or a `behavior`; both are declarative values, not executable code.

The standalone bridge consists of `runtime.ts` and `protocol.ts`; it has no React,
database, or provider dependencies. The host supplies:

- A stable app ID and display name.
- Exact allowed controller origins (HTTPS, or HTTP on loopback in development).
- A unique capability key and a `boolean`, `number`, `string`, or `json` type.
- `getValue()`, `apply(value)`, and `reset()` functions, plus optional validation.

`getValue()` must read current app state. The app's handler decides how to update
that state and whether to persist it. `reset()` restores the app's own default;
Chatdex does not assume that closing a connection or reloading an arbitrary app
reverts persisted settings. Host mutation handlers should reject before mutation
when a request is invalid. Once a handler begins, failure is treated as an
unconfirmed outcome because a partial change may already have occurred.

### Example integration

Copy `runtime.ts` and `protocol.ts` into the app, then install the bridge once:

```ts
import { installAppOverrideBridge } from './chatdex-overrides/runtime';

const stop = installAppOverrideBridge({
  appId: 'my-app',
  appName: 'My app',
  allowedControllerOrigins: ['https://chatdex.example'],
  capabilities: [{
    key: 'focusMode',
    label: 'Focus mode',
    kind: 'behavior',
    type: 'boolean',
    getValue: () => settings.focusMode,
    apply: value => setFocusMode(value as boolean),
    reset: () => setFocusMode(false),
  }],
});
// Call stop() when the host unmounts.
```

Replace the example origin and handlers with the app's own. For React, ensure
getters observe current state (a store or ref), not the render captured at mount.
The included [demo](../../../src/pages/AppOverrideDemoPage.tsx) shows this pattern.

### Connection and acknowledgement rules

The controller opens the popup synchronously within a user click. It checks the
exact origin, popup window, session ID, request ID, app identity, and response
shape. The runtime checks the opener window and exact allowed origin. Session
IDs and request IDs are generated using `crypto.randomUUID()`. Requests are
serialized; duplicate mutation requests do not apply twice. Retired sessions
cannot issue new requests.

Each apply/reset is shown as pending until its matching response arrives. A
timeout, lost connection, or a handler failure after mutation starts is
**unconfirmed**, never recorded as a successful change. The user must inspect
the app and reconnect. Disconnect stops control without closing the app or
resetting its values. A heartbeat detects closed or unresponsive apps; Refresh
values explicitly updates the visible snapshot.

JSON must be finite, bounded, plain data. Unsafe prototype keys, cycles,
non-finite numbers, unregistered controls, and values with the wrong type are
rejected. No code evaluation, credentials, browser permissions, authorization
rules, or third-party access controls are changed by this feature.

## 3. Presets and history

Save preset stores a value and reason for an app/capability; it makes no runtime
request. Matching presets fill the editor when reconnecting, but never apply
automatically. A changed capability type/kind cannot silently coerce an old
preset. JSON export contains versioned preset intent, not claimed live state.

App profiles, presets, and the latest 200 acknowledged actions per project live
in the existing `appOverrides.<projectId>` metadata record. Metadata payloads
follow the existing ciphertext-only sync path. Read-modify-write is transactional
within a browser; cross-device synchronization retains the existing last-write-
wins behavior. Connection objects, session identifiers, and live status are not
persisted or synced. The metadata key exposes only the same opaque project ID
already used by project records.

History's `before` is the last observed value before sending a command; `after`
is the value returned in the matching acknowledgement. Host-side concurrent
changes may occur between those observations. History makes no stronger claim.
Acknowledgement is not a claim that an app change is deployed or committed.
The UI shows the most recent 20 entries; storage retains the latest 200.

## 4. Boundaries

- This capability changes cooperative runtime values, not repository files.
  Repository Integration and Change Workspace retain their read-only source
  boundaries. Installing the bridge in another repository is a separate code
  change.
- Existing apps need the bridge installed; supplying an arbitrary URL cannot
  grant Chatdex control. Popup blocking and opener-isolating browser policies
  can prevent a connection.
- Understanding overrides preserve the existing sync envelope. They do not add
  cross-device conflict resolution; a stale client participating in existing
  last-write-wins sync can still produce a conflicting record. All clients should
  run the override-aware version before sharing edits.
- The exposed controls of the demo at `/override-demo` change only synthetic,
  in-memory settings, which reset when reloaded. The route shares Chatdex's
  origin; it is not a separate storage or security boundary.
