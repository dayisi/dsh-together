# External tool admission on registry-based hosts

Status: implemented

English | [中文](2026-12-23-external-tool-admission.zh.md)

A DSH 0.3 registry can outlive a Harness selection. A search plugin that hides definitions during `getAll` removes them from the external step. Hiding them during `get` also prevents execution, even when the MCP server lists a static schema.

`togetherHost.isExternalToolTurn(agent)` checks the exact Agent in the live turn map from before capture until accepted requests drain. Search plugins can suspend only their discovery filter for that Agent. Together still captures and executes the same host step. The session-bound MCP server checks the current manifest for the bare session query name at listing and dispatch, and includes availability changes in its notification fingerprint.
