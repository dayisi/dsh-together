# Agent Note: Session commands and manual compaction

Status: Implemented

English | [中文](2026-12-22-session-commands.zh.md)

## Command ownership

Together registers `/hcompact` through the host command service and decorates it with the standard client picker. Hosts without the picker still accept typed arguments. The selected Harness is checked again when the user picks a mode. Manual DSH summaries use the host compactor; deterministic checkpoints use a separate engine with the session store and token meter. Both use idle maintenance, log the command id on the checkpoint and flush before reporting success.

External rotation is a one-shot sidecar setting. A switch to another engine cancels it. Background continuations and edits do not consume it. The original binding remains available for summarization and retry until the target accepts the new prompt or completes the turn. Claude background work blocks rotation. Codex in-place compaction instead requires the resumed thread id, a completed compaction item and a successful end for the same turn.

## Native directories

Claude SDK initialization, command updates and ACP `available_commands_update` supply thread-local descriptors. The host normalizes at most 128 entries, drops terminal-only and ambiguous aliases, and keeps descriptors out of model handoffs. A scoped command layer is removed on route change, rotation or disposal. A saved directory belongs to one native thread, not to every conversation with that engine.

Selecting an advertised command fills the composer. Submitting queues a tagged follow-up; the host validates the binding and name again before sending the original slash line through the provider. Free-form argument hints are not enumerated choices. Together neither runs a shell to discover commands nor invents a menu for products that expose none.
