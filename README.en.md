<div align="center">

<img src="assets/together-color.svg" width="84" height="84" alt="DSH Together" />

# DSH Together

### **Switch agents. Keep the conversation. Orchestrate every coding agent in one place.**

Unite **DeepSeek Harness, Codex, Claude Code, ZCode, GitHub Copilot, OpenCode, Antigravity, Cursor, Grok CLI, and Kimi Code** inside a single conversation — shared ecosystem, seamless handoff, unified approvals, and cross-engine teamwork.

<p>
  <a href="README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="#news">News</a> ·
  <a href="https://shkzhang.github.io/dsh-together/en.html">Website</a> ·
  <a href="docs/README.md">Full Docs</a> ·
  <a href="https://github.com/shkzhang/dsh-together/issues/new/choose">Feedback &amp; help</a>
</p>

<p>
  <a href="https://www.npmjs.com/package/dsh-harness-together"><img src="https://img.shields.io/npm/v/dsh-harness-together?style=flat-square&color=6366f1&label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/DeepSeek%20Harness-Plugin-6366f1?style=flat-square" alt="DeepSeek Harness Plugin" />
  <img src="https://img.shields.io/badge/Native%20Agents-10%20Engines-10b981?style=flat-square" alt="10 Native Agents" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" /></a>
</p>

<br />

<img src="assets/working-harnesses.gif" alt="Live working indicator animations across native harnesses" width="92%" />

<br />
<br />

<img src="assets/demo-handoff.gif" alt="DSH Together live demo — switching engines mid-conversation in DeepSeek Harness Desktop" width="100%" />

</div>

<br />

<a id="news"></a>

## 📢 News

<table>
  <tr>
    <td width="64%" valign="top">
      <details open>
        <summary><strong>2026-12-18 · <a href="https://github.com/shkzhang/dsh-together/releases/tag/v0.1.20"><code>v0.1.20</code></a> · Kimi Code and richer model details</strong></summary>
        <p>Switch to <strong>Kimi Code</strong> without leaving your conversation. The model picker now shows context length, supported input types and available reasoning effort levels.</p>
        <p>After editing an engine path, select <strong>Detect and refresh</strong> to use the new path without restarting.</p>
      </details>
      <hr />
      <details open>
        <summary><strong>2026-12-18 · <a href="https://github.com/shkzhang/dsh-together/releases/tag/v0.1.19"><code>v0.1.19</code></a> · Introducing Intelligent UI and Quick setup</strong></summary>
        <p>Enable <a href="https://www.npmjs.com/package/@harness-together/intelligent-ui"><strong>Intelligent UI</strong></a> under <strong>Settings → Agent Engine → Extensions</strong> to interact with charts right in the conversation. Try asking:</p>
        <blockquote><p>My monthly budget is ¥10,000 and fixed costs take 40%. Show the breakdown in a donut chart. Give me a slider to adjust my savings rate and show how much I have left to spend as I move it.</p></blockquote>
        <p><strong>Quick setup</strong> finds engines you already have and helps you install new ones.</p>
        <p>Thanks to <a href="https://github.com/sudomarcma">@sudomarcma</a> for fixing unnecessary approval prompts for native tools in DSH 0.3 (<a href="https://github.com/shkzhang/dsh-together/pull/5">PR #5</a>).</p>
      </details>
      <hr />
      <details>
        <summary><strong>2026-12-16 · <code>v0.1.18</code></strong> · <strong>New Extensions: Goal Plus &amp; Smart Titles + Rich Extension Overviews</strong></summary>
        <p>Browse illustrated previews in <strong>Extensions</strong> and install the features you want:</p>
        <ul>
          <li><strong>Goal Plus</strong>: Set a goal and completion criteria with <code>/goal-plus</code>. The agent waits for background jobs to finish and can ask a second agent to check the result.</li>
          <li><strong>Smart Titles</strong>: Generate a title, summary and icon for each conversation. Choose from three suggested titles when you rename a thread.</li>
        </ul>
      </details>
      <hr />
      <details>
        <summary><strong>2026-12-15 · <code>v0.1.13</code></strong> · <strong>Extensions Hub &amp; First Extension: Side Chat</strong></summary>
        <p>Open <strong>Side Chat</strong> next to your main conversation to brainstorm or break down tasks. Refer to the main thread without interrupting the work in progress.</p>
      </details>
      <details>
        <summary><strong>2026-12-15 · <code>v0.1.13</code> – <code>v0.1.15</code></strong> · <strong>Built-in Update Check &amp; One-Click Updates</strong></summary>
        <p>Check for new versions and update Together in one click at the top of <strong>Settings → Agent Engine</strong>.</p>
      </details>
      <details>
        <summary><strong>2026-12-11 · <code>v0.1.10</code></strong> · <strong>Favorite Models &amp; Official Agent Teams Integration</strong></summary>
        <p>Pin models from different engines to <strong>Favorites</strong> for quick switching. You can also enable DSH’s <strong>Official Agent Teams</strong> for individual conversations.</p>
      </details>
    </td>
    <td width="36%" valign="top" align="center">
      <img src="assets/news-intelligent-ui-en.png" alt="Intelligent UI budget example: ¥10,000 per month, 40% fixed costs, 35% savings and ¥2,500 left to spend" width="100%" />
      <p align="center"><sub><strong>Intelligent UI · Budget</strong><br />Move the slider in the extension preview to see how savings affect spending.</sub></p>
      <br />
      <img src="assets/news-goal-plus.png" alt="Goal Plus rich-text overview preview inside DSH Together Extensions tab" width="100%" />
      <p align="center"><sub><strong>Goal Plus &amp; Rich Extension Overview</strong><br />Job-aware yielding + cross-Harness independent verifier</sub></p>
      <br />
      <img src="assets/news-side-chat.png" alt="Side Chat extension preview: a companion conversation alongside the main thread" width="100%" />
      <p align="center"><sub><strong>Side Chat Extension Preview</strong><br />Brainstorm, break down tasks, and plan next steps beside your main thread</sub></p>
    </td>
  </tr>
</table>

<br />

## Highlights

**Together Orbit (experimental) · One inbox. Separate tasks.** Orbit is off by default. In your local DSH, go to **Settings → Agent Engine → General**, turn on **Experimental features**, acknowledge the risks, then turn on **Orbit**. Turning either switch off stops scheduling, running work and triggers but keeps your history and settings. Turning experimental features back on does not start Orbit automatically.

Select the tilted ring icon in the left sidebar to open Orbit. Try sending “Check test coverage” followed by “Once that passes review, list the improvements.” Every message has a processing record. The Router can reply directly, combine related instructions or create separate tasks for independent goals. In the **Tasks** tab, group by project or update date, search and filter by status. Select a task to discuss it or a linked session for the full result. [How it works and how to extend it](.agents/notes/implemented/architecture/2026-12-20-pulse-dispatch.md)

The Router uses the Together model picker, including favorites and reasoning effort. Switching models carries over current tasks, recent outcomes, Focus and notes without replacing running threads. Workers handle research, planning and execution. Say “Remember to run tests first in this project” to record a lasting preference.

Try “Set the thread limit to 5” or “Remind me to check blocked tasks at 9 a.m. Shanghai time every Monday.” When asked to apply a proposal, the Router can save routing settings, edit strategies and manage triggers. Select the receipt below the message to inspect the result. Mailboxes still require manual binding.

**Triggers** shows the permanent chat source and recent events. Select **New trigger** to name an email, schedule or automation source and define what happens when it fires. Connect the mailbox first. Mail can only notify you or propose a task for your approval. A processed event means the Router made a decision, not that a task passed review.

In **Routing**, choose the Router model separately from the Worker strategy. New threads default to **Balanced**. The Router matches tasks to duties by description. Add duties, inspect models, reorder or skip routes and set reasoning effort per duty. For example, choose low effort for **Routine work** and high effort for **Software development** on the same model. Only supported levels appear. These settings do not change regular chat preferences.

On first dispatch and after catalog changes, Orbit fills in missing recommendations without delaying the task. **Re-evaluate** opens **Chat** with an editable prompt. Only sending it refreshes automatic priorities and reasoning effort for enabled duties. Manual settings stay intact. Canceling or sending restores your regular chat draft. Settings update only after every batch passes validation. If evaluation stops, Chat shows the reason. Choose **Edit request** to reopen the original prompt, then send it when ready.

Preview the first choice for each duty under **Smart**, **Balanced** or **Efficient**. Create a named copy of Balanced or another strategy, then select **Use strategy** to apply it. You can disable built-in and custom strategies as long as one stays enabled.

**Activity** opens over Chat from the top right. Adjust the thread limit in **Activity → Tasks**. It defaults to twice the number of available harnesses. The Router reviews worker results and can ask a different harness for a second opinion. Dependent tasks proceed only after acceptance.

In **Threads → Chat history**, search by phrase, date, workspace, thread or role. Expand a match for context or follow up in its thread. Search covers only Orbit and its linked sessions. **Activity → Focus** brings together live threads, upcoming triggers, recent outputs and router recommendations. Follow up, pin or hide a thread there, or restore it in **Thread list**.

Orbit follows new messages and remembers your place when you scroll up. Each live progress card scrolls independently and shows up to about four lines. Scroll up to pause following, then scroll to the bottom or select **↓ Latest progress** to resume. Expand for earlier output. After a run, expand the details on its reply to read the saved progress.

If Orbit reports a version mismatch after an update, quit and reopen DSH. Check Threads before selecting **Retry** on a failed message. Refreshing the window alone does not reload the router.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌐 Orchestrate Every Agent, Share the DSH Ecosystem</h3>
      <p>Drive <strong>10 native coding agents</strong> from one DeepSeek Harness Desktop surface. Share DSH plugins, tools, and skills with external agents in one click while keeping each agent's native runtime, subscription, hooks, and MCP intact.</p>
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

## 10 Supported Native Agents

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
    <td align="center" width="96"><img src="assets/icons/kimi.svg" width="40" height="40" alt="Kimi Code" /><br /><sub><strong>Kimi Code</strong></sub></td>
  </tr>
</table>
</div>

---

## Visual Spotlight

### 1. Unified 10-Engine Picker, Side Model Cards & Hover Plan Quotas
Open the picker above the composer (or run `/harness`) to switch across all 10 engines, models, and reasoning effort — hover any model for a **side-by-side Model Information Card** (**Overall / Coding / Agent / Text** capability rankings + relative cost within the active harness), or hover the footer quota rings for multi-window remaining percentages and reset dates.

<p align="center">
  <img src="assets/demo-picker-tour.gif" alt="Live tour across native harnesses and side-by-side model capability/cost cards" width="96%" />
</p>

<table>
  <tr>
    <td width="58%" valign="top">
      <img src="assets/focus-model-picker.png" alt="Spotlight: GPT-6.2-Sol model capability &amp; relative cost card beside the engine picker" width="100%" />
      <p align="center"><strong>10-Engine Picker &amp; Model Info Card</strong><br /><sub>Inspect context window, 4 capability leaderboards, relative cost, and reasoning depth side by side.</sub></p>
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
      <p align="center"><strong>Engine Ordering</strong><br /><sub>Toggle &amp; drag to reorder all 10 engines with one click.</sub></p>
    </td>
    <td width="33%" valign="top">
      <img src="assets/focus-handoff-tools.png" alt="Spotlight: Handoff strategies and DSH tool sharing catalog" width="100%" />
      <p align="center"><strong>Handoff &amp; Tool Sharing</strong><br /><sub>Pick automatic, summary, or notes handoff and share DSH tools in one click.</sub></p>
    </td>
  </tr>
</table>

---

## Quick Start

For full functionality, use [DSH `0.2.2-rc.5` or a compatible version](docs/README.md#install).

### 1. Install the Plugin

**Option A: Install in Desktop (recommended)**

In **DeepSeek Harness Desktop**, open **Plugins → Add plugin**, enter `dsh-harness-together`, install and enable it (restart Desktop if prompted).

**Option B: Install with the DSH CLI**

```sh
dsh plugin add dsh-harness-together
# Or target a specific profile (e.g. web):
dsh plugin --profile web add dsh-harness-together
```

### 2. Connect an engine

Go to **Settings → Agent Engine → General → Setup guide → Quick setup** and choose an engine.

- **Already installed?** Select **Detect and refresh** to use your existing setup.
- **Not installed yet?** Follow the guide to install and configure the engine.

### 3. Switch Mid-Conversation
Start any conversation as usual. Whenever you want another engine, open the model picker (or type `/harness`), pick your target agent & model, and send your next message in the **same thread**.

**Manual compaction.** In an idle conversation, choose `/hcompact` from the slash menu and search for a mode, or submit `/hcompact notes` directly. In DSH, `auto` and `summary` run native summarization immediately. `notes` and `minimal` use notes with excerpts and a minimal handoff respectively, without a summary model. The stock `/compact` command is unchanged.

External engines start a fresh thread **on your next message** without deleting the DSH conversation. `auto` prefers recent notes, `summary` asks the previous thread to summarize, `notes` uses notes and excerpts, and `minimal` carries only essential handoff details. Use `/hcompact status` to check a pending request or `/hcompact cancel` to cancel it. For an active Codex thread, `/codex-compact` or `/hcompact native` requests immediate in-place compaction.

**Engine commands.** Once Claude Code or an ACP thread advertises a command directory, type `/` to complete a name. For example, `/repo:review` appears as `/claude-repo-review`. Select it, fill in the arguments and submit. The menu follows the active thread and omits terminal-only, unadvertised and conflicting names.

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
