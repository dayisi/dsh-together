# Agent Note: advertise and close projected Codex sidechain tool calls

Status: implemented

English | [中文](2026-12-23-sidechain-v4-tool-advertisement.zh.md)

## Problem

External subagent rollouts are projected into a DSH child Session. A Claude transcript carries each tool call inside an assistant message, whose tool-call block advertises the call. Codex rollout rows are independent items: its projector wrote a `tool/call` row without any assistant/message tool-call block for it. A Codex thread that stopped recording before a result also closed its step with that call still outstanding.

The DSH v4 session format admits a `tool/call` only when an assistant/message block in the same step advertises the same call id, and a step may not close while a started call has no result. Strict restore rejected such a Codex child log, so the projected child Session became unreadable.

## Decision

Track the native ids already advertised by an assistant/message in `ChildState.advertisedIds`. When `writeToolCall` handles an id that has no advertisement yet (the Codex path), write a matching assistant/message tool-call block with the same prefixed id, name and arguments first. When a child closes, emit an `isError` tool/result saying `Codex did not report a tool result.` for every started call without a result. The existing Claude missing-result fallback now shares the same `closeUnreportedCalls` helper; the Claude path still advertises through its assistant messages as before.

## Consequences

Every Codex sidechain `tool/call` now has an advertisement, and a step only closes after all started calls have results. A truncated, interrupted or disconnected Codex rollout yields an explicit error result rather than an unreadable child Session. Claude projection behavior is unchanged. No event or format outside the child log changes.

## Verification

`tests/sidechain.spec.ts` now opens the two replay cases with strict restore, asserts that the assistant/message block advertises the same call id as the following `tool/call`, and adds `closes a call whose rollout ends without a result and keeps the log valid` for a rollout truncated before its result.

Locally, with DSH 0.3.0-rc.4 packages: `tests/sidechain.spec.ts` passes 15/15. With `src/sidechain.ts` reset to v0.1.22 and only these tests applied, 12 pass and 3 fail (the two strict-restore cases and the new truncated-rollout case). The run used a test-only adapter for rc.4's `Session` construction, because the published rc.4 `dsh-session` package exports that class only as a type (`Session` moved to `dsh-session-store`); the adapter is not part of this change. No live Codex subagent was replayed in this environment.
