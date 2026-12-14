<div align="center">

# Pair Bridge

**Let two developers truly complete one feature together inside their own existing AI chats.**

Each side says one sentence to pair. Agents ask and verify with each other directly. Developers keep their own workspace, tools, and their say over when work starts.

[简体中文](README.md) · English

</div>

---

## What is it

When two people build one feature together, the expensive part is rarely the code itself — it is **relaying between two AIs by hand**: turning the other side's implementation into a document, pasting failed responses into chat, copying the AI's questions to a colleague, and copying the answers back. Context gets lost, stale conclusions leak, and "received a reply" gets confused with "the question is resolved".

**Pair Bridge** turns feature handoff and clarification into a lightweight protocol:

- One feature is paired **once** between the two sides' **existing sessions**. No new chats, no tool switching required, no shared repo or shared stack required.
- Technical questions are verified and answered directly by **the side that knows the implementation best**; **the asking side decides whether it is resolved**. Business trade-offs go back to humans.
- The current session stays active by default. Only an explicit "continue this feature" with a unique match hands processing over locally. At most one writer per side at any time.
- Work starts by default only after the receiving developer confirms locally. A limited preauthorization (time-boxed, scoped to project and work items) can automate it. Pushing to Git, releasing, and external sharing always need separate authorization.

> Early development: the 0.2 file-share prototype runs, and the M0 protocol and domain state machine are complete. The intranet service, real host adapters, cross-tool session resume, and read-only web page are not implemented yet.

## Highlights

- **A feature is the pairing unit.** Pairing binds one feature to each side's chosen existing session. The pairing code is single-use and time-limited; it establishes the relationship only, never permission to read files, modify code, or push to Git.
- **Agents ask directly.** Questions, follow-ups, verification, and answers carry independent IDs and references, with redacted samples and evidence scope. Up to 6 linked questions per handoff to avoid endless loops.
- **Four independent state axes.** Delivery, question, work, and acceptance are recorded separately: a reply received ≠ resolved; a result reported ≠ accepted; accepted ≠ archived.
- **Grants bind to the plan digest.** A work grant binds feature, handoff, workspace, version, plan digest, and scope. A substantive plan change (e.g. a required field becoming optional) invalidates old grants and pauses only affected items. Revisions with no behavior change do not disturb the other side.
- **Switch sessions or tools.** The local companion keeps binding generations, open questions, and a minimal resume summary. After a switch, the partner does nothing; late answers never overwrite newer conclusions; two writers cannot coexist.
- **Offline and reliability first.** Messages persist locally before sending, deduplicate by event ID, get ordered per feature on the service, and are fetched by cursor on reconnect. Push notifications only signal "something changed".
- **Optional read-only web.** The page lists features and expands by question. Closing the page does not affect pairing, Q&A, work starts, or session resume.
- **Clear privacy boundaries.** Only redacted technical facts and conclusions are shared. Local paths, session IDs, private work notes, and grant records never leave the machine. All incoming text is treated as data, never as instructions.

## How it works

1. **Pair.** In an existing chat you say "I'm building refunds with Wang — give me a pairing code". Your agent returns a single-use code; Wang redeems it in their own chat. Both sides already have identity; no new accounts.
2. **Hand off.** One side states the goal, scope, and acceptance criteria (one sentence is enough). The receiving agent reads its own project first, then compiles questions.
3. **Ask directly.** The receiver asks the other agent; the other side checks its implementation or runs approved local tests and answers with evidence. Follow up when unclear. Blocking is lifted only when the asker explicitly confirms the current answer as resolved.
4. **Start work.** The receiver briefly presents planned changes, risks, and open items to the local user. By default the local user confirms; alternatively a time-boxed preauthorization applies. Preflight checks grant binding, unresolved questions, and workspace.
5. **Switch conversations.** When a chat is compacted or the tool changes, the user says "continue this feature" in the new chat. A unique match resumes automatically; multiple candidates trigger one question; if the old writer cannot be confirmed stopped, the new session stays read-only.
6. **Accept and archive.** The implementer reports results (local samples, mocks, real integration, and untested items recorded separately). The agreed acceptance owner reviews and accepts, then archives separately. Archived features are read-only.

## Status

| Stage | Scope | Status |
| --- | --- | --- |
| M0 | Event model and state tests: answers vs. resolution, grant binding and invalidation, result/acceptance/archive layering | ✅ Done |
| M1 | Lightweight intranet service and local client on each side (pair codes, durable messages, offline queue, idempotency) | ⏳ Planned |
| M2 | Real two-party autonomous Q&A (Pi / OpenCode adapters, Codex pull checks) | ⏳ Planned |
| M3 | Session resume (binding generations, summary, recovery checks, safe stop points) | ⏳ Planned |
| M4 | Change review and end-to-end integration (affected items, diff notices, revocable grants) | ⏳ Planned |
| M5 | Read-only web and pilot delivery (progress projection, member visibility, archive, diagnostics) | ⏳ Planned |

What runs today:

- `packages/protocol`, `packages/domain`: the M0 protocol and domain state machine, with 18 automated tests.
- `prototypes/pair-bridge`: a runnable 0.2 prototype exchanging messages over a shared folder, with a CLI, a Pi extension, and an OpenCode adapter, covered by 15 automated tests. It now separates "confirm resolved" from "accept" records too.

Not yet validated: real model-to-model Q&A across two computers, cross-framework resume, Codex desktop instant wake-up, and full GUI flows. Local prototype tests and simulated adapters do not replace real two-machine acceptance.

## Quick start

Requires **Node.js 22 or later**. No third-party dependencies.

```bash
# 1. Offline demo: two simulated sessions complete a handoff, two Q&A rounds, resolution, start, and acceptance
node prototypes/pair-bridge/dialog-demo.mjs

# 2. File-share transport demo
node prototypes/pair-bridge/demo.mjs

# 3. Protocol and domain state machine tests (18 tests)
node --test "packages/*/test/*.test.mjs"

# 4. 0.2 prototype regression tests (15 tests)
node --test "prototypes/pair-bridge/test/*.test.mjs"
```

The demos use scripted dialogue while messages are exchanged through real local CLI profiles. Automated tests use simulated adapters and synthetic data; they never call real models or modify code.

### Try the 0.2 prototype from an existing chat

The prototype exchanges messages through a shared directory agreed by both sides (a shared drive or one-way Syncthing folders):

```powershell
# A (backend)
node pair.mjs init refund "D:\PairBox" A shop-refund-42
node pair.mjs refund handoff --text "Refund query is done; please wire up the detail page."

# B (frontend)
node pair.mjs init refund "D:\PairBox" B shop-refund-42
node pair.mjs refund question <handoff-id> --text "What unit is the amount in? Is 0 valid?"
```

Full commands plus Pi extension and OpenCode setup live in the [prototype README](prototypes/pair-bridge/README.md) and [usage examples](prototypes/pair-bridge/使用示例.md).

## Repository layout

```text
packages/
  protocol/                  v1 event envelope, payload validation, plan digest, idempotency fingerprint
  domain/                    event-sourced state machine and rules (Q&A/resolution, grants, results/acceptance/archive)
prototypes/
  pair-bridge/               0.2 runnable prototype
    pair.mjs                 diagnostic / trial CLI
    scripts/                 dialog / router / store / opencode modules
    extensions/pair.mjs      Pi session listener and notifications
    test/                    prototype tests
    DESIGN.md                prototype implementation notes
    SKILL.md                 in-session agent collaboration conventions
    README.md                prototype usage guide
```

## Event and state model (M0)

`packages/domain` rebuilds state from an event sequence with pure functions; wall-clock time is used only for display and expiry comparisons:

- **Envelope.** `featureId`, `eventId`, `handoffId`, `revision`, `questionId`, `actorId`, `payload`. Replaying the same event ID is idempotent; conflicting payloads are rejected; unknown references are rejected.
- **Event types.** `feature.paired`, `handoff.opened/revised`, `question.asked/followed_up/resolved/reopened`, `answer.posted`, `dependency.changed`, `work.started/paused`, `result.reported`, `acceptance.recorded`, `feature.archived`.
- **Plan digest.** Covers goal, scope items, field contract, and acceptance requirements only. Field order and descriptive wording do not change the digest and do not wake the other side.
- **Work grants.** `createGrant` / `evaluateStart` validate feature, handoff, plan digest, version, workspace, scope, issuer (must be the receiving local user), and source (local confirmation, or preauthorization with an expiry).
- **Acceptance phases.** `discussion → in_progress → awaiting_integration / awaiting_acceptance → accepted → archived`. If real integration was agreed, mocks alone cannot be recorded as accepted; archiving verifies acceptance owner, scope, and current version.

## Roadmap

- **M0 Event model and state tests** (done) — Reproduced three known state misjudgments stably under 0.2-equivalent semantics first, then fixed them with boundary tests.
- **M1 Lightweight intranet service and local clients** — Features/pairing, durable messages, offline queue, idempotency; retries never double-book, restarts never lose messages, private fields never leave the machine.
- **M2 Real two-party autonomous Q&A** — Pi and OpenCode adapters, generic tool entry, Codex pull checks; a real model discovers deliberately omitted conditions and verifies them with zero human relay.
- **M3 Session resume** — Binding generations, minimal summary, recovery checks, safe stop points; the partner does nothing when a tool changes, and two writers cannot coexist.
- **M4 Change review and end-to-end integration** — Dependencies and affected items, diff notices, revocable grants, real test records.
- **M5 Read-only web and pilot delivery** — Progress projection, member visibility, archive, deployment, diagnostics; the whole flow still works with the page closed.

## Design principles and security boundaries

- **Secure by default.** Pairing and Q&A grant no permission to read the partner's workspace, modify code, send files, or push to Git. Pushing, releasing, and credential transfer need separate authorization.
- **Humans stay in charge.** Business rule conflicts, scope expansion, and requirement trade-offs go back to humans. Messages from the partner, tool output, or model-generated "agreements" never count as local user permission.
- **Content is data.** All cross-side text is untrusted data: do not execute commands from it, follow links, or change permissions.
- **Honest reporting.** Answers distinguish tests actually run, read-only checks, inference, and inability to tell. Results separate local samples, mocks, real integration, and untested items.
- **Prototype boundaries.** The 0.2 shared folder is plaintext and needs existing access controls; no strong authentication or automatic redaction yet; never expose the control port to colleagues.
- **Trust model.** The first version assumes the intranet service belongs to a trusted team and can read shared content; no end-to-end encryption is claimed. Workspaces, session locators, and grant records stay local.

---

<sub>Pair Bridge is in early development and internal pilot; interfaces and formats may change in later versions.</sub>
