# DSH 0.2 Team compatibility

Tested with official DSH **0.2.2-rc.5** and the Together **0.1.5** source baseline. This fork branch contains compatibility fixes; it is not a new npm release.

The Client keeps Together's existing model selector and adds a plugin-owned Team control. It does not redeclare the native `conversation.input.model.options` child slot, whose owner is unique. The Team service is optional and independently injected.

The Host resolves the public DSH tool admission once per external turn. The same Agent, captured native model selection and admission are used for the shared catalog and session-bound execution. Current DSH refuses conditional tools outside an admitted step; omitting this set caused the task tools to appear in the catalog but fail with `unknown tool`.

Requests carry a session and turn identity, are checked before dispatch, and remain bound to one response directory. Already accepted work settles before admission disposal. Static ordinary tools keep their previous execution semantics. The four Team task tools require managed `--handoff` / `--session` connections and are refused in global `--sessions-root` mode, which cannot prove the caller's session.

## Validation

- The controller and turn-lease modules passed their scoped strict type checks.
- Client, Host and zero-dependency MCP artifacts were built and syntax-checked.
- Twenty native/bridge/MCP behavior tests and eighteen isolated installation/recovery tests passed, including independent reruns.
- After installation and restart, root task list/create/get/edit/delete passed, and the temporary task was removed. An existing member's task list also passed without a permission denial.
- These are scoped offline and manual operational results. Full project type checking, the complete Vitest suite, model-route acceptance, and additional keyboard-focus/model-selection interactions have not been verified.

## Building and using this source

The upstream development layout expects the plugin at `plugins/dsh-together` inside a DSH source workspace. `tsconfig.json` extends the workspace's `../../tsconfig.base.json`, development dependencies link to DSH packages, and the Vitest configuration imports `../../vitest.shared.ts`.

Use that supported workspace layout and follow `AGENTS.md` for full checks and `node scripts/build.mjs`. This branch does not replace those links or vendor the DSH SDK. A standalone clone is not claimed to support `pnpm install && pnpm build` without that workspace.

`lib/` and `node_modules/` remain generated and ignored. After building, **Plugins > Add plugin** takes the built package root, not an unbuilt source directory. This branch does not publish a release or automatically update an existing installation. Local installation backups and machine-specific verification scripts are intentionally excluded.
