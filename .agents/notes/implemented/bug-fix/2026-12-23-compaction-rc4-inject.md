# Agent Note: take the compaction engine's service list from the host

Status: implemented

English | [中文](2026-12-23-compaction-rc4-inject.zh.md)

## Problem

On DSH 0.3.0-rc.4, `BasicCompactionEngine` declares `static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']` and registers a projection with `ctx.sessionProjections.register(...)` in its constructor. `NativeHandoffCompaction` still pinned `static override inject = ['tokenMeter']`, and the two isolated scopes in `runtime.ts` injected only `['tokenMeter']` (native handoff) and `['tokenMeter', 'sessions']` (manual notes/minimal). Cordis supplies only the injected services, so both engine constructions failed and `nativeCompaction` / `manualCompaction` stayed `undefined`.

Returning to native DSH after an external Harness turn then threw `native handoff: the tokenMeter service is required` before the request, and `/hcompact notes` / `/hcompact minimal` reported that notes and minimal need the workspace and session store. Together's `/hcompact auto` and `/hcompact summary` paths use DSH's stock engine and were unaffected.

## Decision

Take the service list from the host engine instead of copying one version's list: `NativeHandoffCompaction.inject` spreads `BasicCompactionEngine.inject`, and both `ctx.isolate('compaction')` scopes inject that same list. On rc.4 this is the four services above; on the oldest supported compaction package (0.2.2-rc.5) the host list is `['llm', 'tokenMeter', 'sessions']`, so an older host is not asked for a service it does not provide.

## Consequences

Both Together-owned engines are constructed on rc.4 with the same services the stock engine receives. Returning-native handoff runs its pre-step again, and `/hcompact notes` / `/hcompact minimal` perform real checkpoints. Compression policy and the session format are unchanged.

## Verification

- DSH 0.3.0-rc.4 Desktop, Together v0.1.22 with the four rc.4 services injected (the final spread resolves to the same four names), disposable Session: after an external Claude turn, `/harness dsh` and a normal message returned normally. The Session state written in that pre-step (`lastRunHarness` removed, `handoffRequired` set) marks the returning-native path; without `nativeCompaction` the same path throws the tokenMeter error before any request. The history was below the 8192-token budget, so this call took the no-op path and did not replace history.
- On the DSH route, `/hcompact notes` produced `compaction/start` → `compaction/summary` → checkpoint `user/message` → `compaction/end` and `command/done` "DSH · notes：已压缩 12 条历史。"; `/hcompact minimal` produced the same sequence for one item ("已压缩 1 条历史"). These use `manualCompaction`.
- The rc.4 engine's `static inject` and `sessionProjections.register` call were read from the installed `@deepseek-ai/dsh-compaction-basic/lib/index.js`.
- The existing `tests/native-handoff.spec.ts` did not run here: its fixtures import the concrete `Session` class and the `SessionStore` default from `@deepseek-ai/dsh-session`, which the published rc.4 package no longer exports. That fixture drift is unrelated to this change and was not included in it.
