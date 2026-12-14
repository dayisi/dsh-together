<div align="center">

<img src="assets/together-color.svg" width="84" height="84" alt="DSH Together" />

# DSH Together

### **Switch agents. Keep the conversation. Orchestrate every coding agent in one place.**

Unite **DeepSeek Harness, Codex, Claude Code, ZCode, GitHub Copilot, OpenCode, Antigravity, Cursor, and Grok CLI** inside a single conversation — shared ecosystem, seamless handoff, unified approvals, and cross-engine teamwork.

<p>
  <a href="README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="https://shkzhang.github.io/dsh-together/en.html">Website</a> ·
  <a href="docs/README.md">Full Docs</a>
</p>

<p>
  <a href="https://www.npmjs.com/package/dsh-harness-together"><img src="https://img.shields.io/npm/v/dsh-harness-together?style=flat-square&color=6366f1&label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/DeepSeek%20Harness-Plugin-6366f1?style=flat-square" alt="DeepSeek Harness Plugin" />
  <img src="https://img.shields.io/badge/Native%20Agents-9%20Engines-10b981?style=flat-square" alt="9 Native Agents" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" /></a>
</p>

<br />

<img src="assets/working-harnesses.gif" alt="Live working indicator animations across all 9 native harnesses" width="92%" />

<br />
<br />

<img src="assets/demo-handoff.gif" alt="DSH Together live demo — switching engines mid-conversation in DeepSeek Harness Desktop" width="100%" />

</div>

## Local single-package automatic compaction variant

This fork's local variant puts the Together Host and automatic compaction backend in one `dsh-harness-together` installation directory, exposing the backend at `dsh-harness-together/compaction-ownership`. No separate `@local/dsh-compaction-ownership` installation is required. Complete source, official snapshots and offline checks live in [`local-compaction/`](local-compaction/README.md). The root build and bundle declarations remain the generic Together source entry points; **only the following local build output contains the combined variant**.

Run from this repository root:

```sh
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' local-compaction/scripts/build.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' --expose-internals local-compaction/scripts/check.mjs '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh' '.'
```

The stage directory `local-compaction/artifacts/together/` is for inspection and packaging only; `link:` and bare-directory installation are unsupported. `file:` directory installation is unverified and not recommended. In a future authorized deployment window, install one Together package through the official `plugin_manager` or Plugins entry using only `file:<absolute-path>/together-automatic-compaction.tgz`. The archive is `local-compaction/artifacts/together-automatic-compaction.tgz`, and the complete checksum inventory is `local-compaction/artifacts/build-manifest.json`. The build reuses the existing local esbuild and installed Together baseline, preserving Client, MCP, permissions and unrelated bytes. Five full preset overrides replace only their isolated backend; the Host provides no global compaction service.

This offline delivery targets this machine's DSH **0.3.0-rc.2** and official application path. The verifier moves with the package; official modules still use absolute URLs to the same application instance. Version or hash drift refuses loading; an application upgrade or move requires rebuilding, acceptance and review. The Host also retains the existing absolute local paths for the third-party Claude SDK, MCP SDK and vscode-jsonrpc. Stage and relocation tests reuse the unchanged old profile/node_modules, so they do not establish the dependency layout after replacement installation. The tgz is expected to preserve these three paths only while the current profile version conflicts and hoist layout remain unchanged; real installation and later hoist changes are unverified. Before loading after deployment, check that all three third-party paths in `build-manifest.json` dependencies exist and resolve; abort activation and roll back if any check fails. No installation, activation or HMR occurred. Live models, rendered UI, generic build, full typecheck and Vitest are unverified. Any old standalone backend layer must be removed in a future authorized deployment window; running tasks and historical two-package artifacts remain untouched.



<br />

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌐 Orchestrate Every Agent, Share the DSH Ecosystem</h3>
      <p>Drive <strong>9 native coding agents</strong> from one DeepSeek Harness Desktop surface. Share DSH plugins, tools, and skills with external agents in one click while keeping each agent's native runtime, subscription, hooks, and MCP intact.</p>
    </td>
    <td width="50%" valign="top">
      <h3>🔗 Seamless Multi-Agent Handoff</h3>
      <p>Switch engines mid-thread — <strong>plan with DeepSeek → code &amp; test with Codex → review with Claude Code</strong>. Automatic handoff briefs and shared notes carry context cleanly, with per-reply engine &amp; model badges.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🛡️ Unified Permissions &amp; AI Auto Approval</h3>
      <p>One safety policy governs every agent: risky operations surface in a single approval flow, while routine edits, builds, and tests are reviewed and auto-approved by an AI reviewer.</p>
    </td>
    <td width="50%" valign="top">
      <h3>👥 Cross-Harness Agent Teamwork</h3>
      <p>Configure reusable specialist roles across different engines (such as a Codex reviewer, Claude architect, or DeepSeek fast researcher) so your lead agent can delegate across harnesses.</p>
    </td>
  </tr>
</table>

<br />

## 9 Supported Native Agents

<div align="center">
<table>
  <tr>
    <td align="center" width="96"><img src="assets/icons/dsh.svg" width="40" height="40" alt="DSH" /><br /><sub><strong>DSH</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/codex.svg" width="40" height="40" alt="Codex" /><br /><sub><strong>Codex</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/claude-color.svg" width="40" height="40" alt="Claude Code" /><br /><sub><strong>Claude</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/zcode.svg" width="40" height="40" alt="ZCode" /><br /><sub><strong>ZCode</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/copilot.svg" width="40" height="40" alt="GitHub Copilot" /><br /><sub><strong>Copilot</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/opencode.svg" width="40" height="40" alt="OpenCode" /><br /><sub><strong>OpenCode</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/antigravity.svg" width="40" height="40" alt="Antigravity" /><br /><sub><strong>Antigravity</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/cursor.svg" width="40" height="40" alt="Cursor" /><br /><sub><strong>Cursor</strong></sub></td>
    <td align="center" width="96"><img src="assets/icons/grok.svg" width="40" height="40" alt="Grok CLI" /><br /><sub><strong>Grok CLI</strong></sub></td>
  </tr>
</table>
</div>

---

## Visual Spotlight

### 1. Unified 9-Engine Picker, Side Model Cards & Hover Plan Quotas
Open the picker above the composer (or run `/harness`) to switch across all 9 engines, models, and reasoning effort — hover any model for a **side-by-side Model Information Card** (**Overall / Coding / Agent / Text** capability rankings + relative cost within the active harness), or hover the footer quota rings for multi-window remaining percentages and reset dates.

<p align="center">
  <img src="assets/demo-picker-tour.gif" alt="Live tour across all 9 native harnesses and side-by-side model capability/cost cards" width="96%" />
</p>

<table>
  <tr>
    <td width="58%" valign="top">
      <img src="assets/focus-model-picker.png" alt="Spotlight: GPT-6.2-Sol model capability &amp; relative cost card beside the 9-engine picker" width="100%" />
      <p align="center"><strong>9-Engine Picker &amp; Model Info Card</strong><br /><sub>Inspect context window, 4 capability leaderboards, relative cost, and reasoning depth side by side.</sub></p>
    </td>
    <td width="42%" valign="top">
      <img src="assets/focus-picker-quota.png" alt="Spotlight: Picker footer quota rings with hover multi-window reset popover" width="100%" />
      <p align="center"><strong>Live Plan Quotas &amp; Hover Breakdown</strong><br /><sub>Hover to inspect 5h / 7d multi-pool remaining balances and exact reset dates.</sub></p>
    </td>
  </tr>
</table>

### 2. True Multi-Agent Relay in One Thread
Codex edits source files and passes `npm test`; DSH picks up the exact same thread to summarize changes and update docs — diff cards, tool traces, and engine badges all stay on one clean timeline.

<p align="center">
  <img src="assets/focus-handoff-relay.png" alt="Spotlight: Codex diff card and DSH handoff summary in one thread" width="80%" />
</p>

### 3. AI Auto Approval with Transparent Risk Reasoning
An AI reviewer evaluates tool calls in context — automatically approving low-risk commands with clear reasoning while keeping risky operations safely gated.

<p align="center">
  <img src="assets/focus-auto-approve.png" alt="Spotlight: AI auto-approval risk assessment and reasoning card" width="86%" />
</p>

### 4. Cross-Harness Team Roles & External Subagent Tree Projection
Configure reusable specialist roles across Claude Code, DSH, and Codex — while native subagents and background monitor jobs spawned by external harnesses automatically map into DSH's Task Management Tree and Background Jobs bar.

<table>
  <tr>
    <td width="54%" valign="top">
      <img src="assets/focus-team-members.png" alt="Spotlight: Cross-harness team member configuration" width="100%" />
      <p align="center"><strong>Cross-Harness Team Roles</strong><br /><sub>Combine Claude Code, DSH, and Codex specialists with custom permissions &amp; concurrency.</sub></p>
    </td>
    <td width="46%" valign="top">
      <img src="assets/focus-subagent-tree.png" alt="Spotlight: External harness subagents mapped into DSH Task Management Tree and Background Jobs" width="100%" />
      <p align="center"><strong>External Subagents Mapped to DSH Tree</strong><br /><sub>Track external harness subagent topology and background runtimes right inside DSH.</sub></p>
    </td>
  </tr>
</table>

### 5. Native Appearance, Engine Ordering & DSH Tool Sharing

<table>
  <tr>
    <td width="34%" valign="top">
      <img src="assets/focus-appearance.png" alt="Spotlight: Quota styles, picker layouts, and working logo animations" width="100%" />
      <p align="center"><strong>Look, Charts &amp; Motion</strong><br /><sub>Customize quota rings/bars, model card charts, and Bounce/Spin/Breathe animations.</sub></p>
    </td>
    <td width="33%" valign="top">
      <img src="assets/focus-settings-engines.png" alt="Spotlight: Engine management and drag-to-reorder settings" width="100%" />
      <p align="center"><strong>Engine Ordering</strong><br /><sub>Toggle &amp; drag to reorder all 9 engines with one click.</sub></p>
    </td>
    <td width="33%" valign="top">
      <img src="assets/focus-handoff-tools.png" alt="Spotlight: Handoff strategies and DSH tool sharing catalog" width="100%" />
      <p align="center"><strong>Handoff &amp; Tool Sharing</strong><br /><sub>Pick automatic, summary, or notes handoff and share DSH tools in one click.</sub></p>
    </td>
  </tr>
</table>

---

## Quick Start

### 1. Install the Plugin

**Option A: Install via DSH CLI (Recommended)**

```sh
dsh plugin add dsh-harness-together
# Or target a specific profile (e.g. web):
dsh plugin --profile web add dsh-harness-together
```

**Option B: Install in Desktop UI**

In **DeepSeek Harness Desktop**, open **Plugins → Add plugin**, enter `dsh-harness-together`, install and enable it (restart Desktop if prompted).

### 2. Connect Your Agents (Pick One Path)

- **✅ Already using Codex, Claude Code, Cursor, OpenCode, Copilot, Antigravity, Grok, or ZCode?**
  Just make sure the corresponding **CLI** is installed and signed in (even if you normally use an IDE like Cursor or Antigravity, install its official CLI; only ZCode uses its desktop app directly). DSH Together automatically discovers it and reuses your existing login and settings.
- **🚀 Haven't set up third-party harnesses yet?**
  Follow each agent's official quickstart, or use **[CC-Switch](https://github.com/farion1231/cc-switch)** ([ccswitch.io](https://ccswitch.io)) — the open-source desktop configurator for Claude Code, Codex, OpenCode, DeepSeek Harness, and more — to configure API providers, MCP, Skills, and Prompts in one click without hand-editing config files.

### 3. Switch Mid-Conversation
Start any conversation as usual. Whenever you want another engine, open the model picker (or type `/harness`), pick your target agent & model, and send your next message in the **same thread**.

---

## Integration & Responsibility Notice

DSH Together is an independent open-source integration plugin that connects to third-party coding agents through their official CLI, SDK, App Server, or supported ACP interfaces rather than reimplementing them.

This project focuses on cross-harness conversation switching, context sharing, event projection, and a unified DSH interface. Core capabilities — including model calls, authentication, tool execution, and permission enforcement — remain provided and governed by each native harness, preserving its original execution model and user experience wherever possible.

Each third-party service remains subject to its own Terms of Service, acceptable-use policies, subscription plans, and rate or quota limits. Users are responsible for complying with those terms and for their own usage.

DSH Together is an independent community project and is not affiliated with, endorsed by, or officially partnered with any third-party harness or service provider. All product names, logos, and trademarks belong to their respective owners.

---

## Support This Project

<div align="center">
  <a href="https://github.com/shkzhang/dsh-together">
    <img src="assets/star-cta.gif" alt="If DSH Together helps your workflow, give us a Star on GitHub!" width="86%" />
  </a>
</div>

---

## Resources

- 📖 **[Full Usage & Technical Reference](docs/README.md)** — Handoff modes, shared notes, cross-harness team members, AI auto approval, and architecture details
- 🇨🇳 **[简体中文 README](README.md)** · **[完整中文参考](docs/README.zh.md)**
- 📄 Released under the **[MIT License](LICENSE)**
