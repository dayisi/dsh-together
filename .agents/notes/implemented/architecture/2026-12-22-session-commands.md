# Agent Note: Session commands and manual compaction

Status: Implemented

English | [中文](2026-12-22-session-commands.zh.md)

## Command ownership

Together registers `/hcompact` through the host command service and decorates it with the standard client picker. Hosts without the picker still accept typed arguments. The selected Harness is checked again when the user picks a mode. Manual DSH summaries use the host compactor; deterministic checkpoints use a separate engine with the session store and token meter. Both use idle maintenance, log the command id on the checkpoint and flush before reporting success.

External rotation is a one-shot sidecar setting. A switch to another engine cancels it. Background continuations and edits do not consume it. The original binding remains available for summarization and retry until the target accepts the new prompt or completes the turn. Claude background work blocks rotation. Codex in-place compaction instead requires the resumed thread id, a completed compaction item and a successful end for the same turn.

## Native directories

Claude SDK initialization, command updates and ACP `available_commands_update` supply thread-local descriptors. The host normalizes at most 128 entries, drops known terminal-only commands and conflicting aliases, and keeps descriptors out of model handoffs. A scoped command layer is removed on route change, rotation or disposal. A saved directory belongs only to the thread that advertised it. An explicit empty list revokes all commands.

In an idle conversation without a directory, opening a leading `/` menu requests a [preview](../../../../src/command-directory.ts). Claude uses a nonpersistent SDK control channel. ACP opens `session/new` in the session workspace with no MCP servers, no prompt and no access to an existing thread. The plugin matches early or delayed updates by session ID and waits up to `commandDiscoveryTimeoutMs` (1500 ms by default) after the creation response, subject to the startup timeout. It deletes or closes only the new probe session when supported and terminates the probe process.

Concurrent requests for a session share a probe. Previews stay in memory without changing the conversation binding. Switching engines or detecting an account or CLI change clears affected previews and discards late results. Selecting an advertised command fills the draft. On submission, the host checks the source, binding or preview ID and name. The adapter checks the actual session directory and refuses revoked commands. If the first message is a command, the original slash line and arguments go first. Pending handoff context waits for the next ordinary message. Free-form argument hints are not enumerated choices.

## Slash menu in a regular conversation

The [menu adapter](../../../../src/client/SlashMenu.ts) registers a skill source with `inputTriggers.registerSource` and subscribes to the session’s `controller.menu` through `sessionOf`. It sections only the host command and skill rows for `/`, preserving source, selection and pick handlers. The menu always keeps the **DSH** section at the top, followed by **Harness** and **Skills**. An empty query orders external aliases in engine order after the common controls; typing a query keeps the host’s search ranking.

`commands/change` starts a background reload that still serves the previous directory. The adapter coalesces refresh notifications. After adding registrations, it keeps its source pending until `commands.list` returns and refreshes the open menu so a fast prefix does not close a temporarily empty picker. Without `refreshOpenMenu`, changes appear on the next open. Without the input trigger service, typed registered commands still work.

The host command registration has no grouping field. The adapter sets `section` on menu candidates. The DSH `MenuView` renders nonempty **DSH**, **Harness** and **Skills** sections without DOM injection or a jump bar, omitting duplicate section titles across adjacent skill sources. The host owns keyboard navigation, scrolling, filtering and submission.

Local DSH skills remain available on every engine. Whenever Claude, ACP or Codex advertises a skill with the same normalized name as a DSH skill, the adapter filters out the duplicate harness entry and keeps the DSH skill while preserving engine-specific skills. Codex calls `skills/list` for the retained session workspace under the active account, returning only names and descriptions and dropping disabled entries and names with conflicting paths. Searches reuse the request until the menu closes. Switching accounts or engines discards old results. A pick inserts `$name ` only. New turns, mid-turn steering and requests forwarded to the thread owner resolve the skill path against the current server directory, never a client path. Older servers that cannot resolve the skill still receive the text.
