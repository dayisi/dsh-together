<div align="center">

<img src="assets/together-color.svg" width="84" height="84" alt="DSH Together" />

# DSH Together

### **换引擎，不换对话 · 在一个界面里调度所有编程智能体**

把 **DeepSeek Harness、Codex、Claude Code、ZCode、GitHub Copilot、OpenCode、Antigravity、Cursor、Grok CLI、Kimi Code** 聚合到同一条对话里，共享生态、无缝接力、统一审批、组队协作。

<p>
  <strong>简体中文</strong> ·
  <a href="README.en.md">English</a> ·
  <a href="#news">最新动态</a> ·
  <a href="https://shkzhang.github.io/dsh-together/">项目官网</a> ·
  <a href="docs/README.zh.md">完整文档</a> ·
  <a href="https://github.com/shkzhang/dsh-together/issues/new/choose">反馈与求助</a>
</p>

<p>
  <a href="https://www.npmjs.com/package/dsh-harness-together"><img src="https://img.shields.io/npm/v/dsh-harness-together?style=flat-square&color=6366f1&label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/DeepSeek%20Harness-Plugin-6366f1?style=flat-square" alt="DeepSeek Harness 插件" />
  <img src="https://img.shields.io/badge/Native%20Agents-10%20Engines-10b981?style=flat-square" alt="10 大原生智能体引擎" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT 许可" /></a>
</p>

<br />

<img src="assets/working-harnesses.gif" alt="原生引擎专属工作动效轮播展示（跳动、旋转、呼吸）" width="92%" />

<br />
<br />

<img src="assets/demo-handoff.gif" alt="DSH Together 实录演示：在 DeepSeek Harness Desktop 同一条对话中切换引擎接力协作" width="100%" />

</div>

<br />

<a id="news"></a>

## 📢 最新动态

<table>
  <tr>
    <td width="64%" valign="top">
      <details open>
        <summary><strong>2026-12-18 · <a href="https://github.com/shkzhang/dsh-together/releases/tag/v0.1.20"><code>v0.1.20</code></a> · 接入 Kimi Code，模型信息更丰富</strong></summary>
        <p>现在可以在同一条对话里切换到 <strong>Kimi Code</strong> 继续工作。选模型时，还能查看上下文长度、支持的输入类型和可选的思考强度。</p>
        <p>手动修改引擎路径后，点击「检测并刷新」即可使用新路径，无需重启。</p>
      </details>
      <hr />
      <details open>
        <summary><strong>2026-12-18 · <a href="https://github.com/shkzhang/dsh-together/releases/tag/v0.1.19"><code>v0.1.19</code></a> · 新增「智能界面」与「快速接入」</strong></summary>
        <p>在<strong>设置 → 智能体引擎 → 扩展功能</strong>中启用<a href="https://www.npmjs.com/package/@harness-together/intelligent-ui"><strong>智能界面</strong></a>，就能直接在回答里操作图表。试试这样问：</p>
        <blockquote><p>每月预算 1 万元，固定开支占 40%。请用环形图展示预算分配，给我一个滑块调整储蓄比例，实时显示还剩多少钱可以自由支配。</p></blockquote>
        <p><strong>快速接入</strong>可以检测已安装的引擎，也能帮你安装新引擎。</p>
        <p>感谢 <a href="https://github.com/sudomarcma">@sudomarcma</a> 修复 DSH 0.3 原生工具触发额外审批的问题（<a href="https://github.com/shkzhang/dsh-together/pull/5">PR #5</a>）。</p>
      </details>
      <hr />
      <details>
        <summary><strong>2026-12-16 · <code>v0.1.18</code></strong> · <strong>扩展功能上新「增强目标」与「智能标题」+ 富文本配图介绍</strong></summary>
        <p>在<strong>扩展功能</strong>中浏览图文介绍，按需安装：</p>
        <ul>
          <li><strong>增强目标</strong>：用 <code>/goal-plus</code> 设定目标和验收条件。助手会等待后台任务完成，还能请另一位助手独立验收。</li>
          <li><strong>智能标题</strong>：自动为对话生成标题、摘要和图标，重命名时还能从三个候选标题中挑选。</li>
        </ul>
      </details>
      <hr />
      <details>
        <summary><strong>2026-12-15 · <code>v0.1.13</code></strong> · <strong>扩展功能上线，首发「侧边对话」插件</strong></summary>
        <p>在主对话右侧打开<strong>侧边对话</strong>，随时参考主对话的进展，讨论想法、拆解任务，不打断正在进行的工作。</p>
      </details>
      <details>
        <summary><strong>2026-12-15 · <code>v0.1.13</code> – <code>v0.1.15</code></strong> · <strong>新增插件内自动检查与一键更新</strong></summary>
        <p>在<strong>设置 → 智能体引擎</strong>顶部即可检查新版本，一键更新 Together。</p>
      </details>
      <details>
        <summary><strong>2026-12-11 · <code>v0.1.10</code></strong> · <strong>新增模型收藏夹 &amp; 接入 DSH 官方智能体团队协作</strong></summary>
        <p>把常用模型加入<strong>收藏夹</strong>，跨引擎一键切换。也可以按对话启用 DSH 的<strong>官方智能体团队协作</strong>。</p>
      </details>
    </td>
    <td width="36%" valign="top" align="center">
      <img src="assets/news-intelligent-ui-zh.png" alt="智能界面预算分配示例：月预算 1 万元，固定开支 40%，储蓄 35%，可自由支配 2500 元" width="100%" />
      <p align="center"><sub><strong>智能界面 · 预算分配</strong><br />在扩展示例中拖动滑块，查看可支配金额如何变化</sub></p>
      <br />
      <img src="assets/news-goal-plus.png" alt="增强目标（Goal Plus）扩展富文本图文介绍预览：后台任务自动让位与独立停止条件验收助手" width="100%" />
      <p align="center"><sub><strong>「增强目标」与扩展图文介绍预览</strong><br />后台任务让位 + 跨 Harness 独立验收助手</sub></p>
      <br />
      <img src="assets/news-side-chat.png" alt="侧边对话（Side Chat）扩展界面预览：在主对话旁伴随式讨论想法与拆解计划" width="100%" />
      <p align="center"><sub><strong>「侧边对话」扩展预览</strong><br />伴随主对话随时讨论想法、拆解问题与规划下一步</sub></p>
    </td>
  </tr>
</table>

<br />

## 核心特色

**Together Orbit · 调度台（实验）｜事情一起说，进度分开看。** 默认关闭。在本机 DSH 的「设置 → 智能体引擎 → 常规」开启「实验性功能」，阅读并确认风险，再单独开启「Orbit」。关闭任一开关都会停止调度、运行中的工作和触发器，保留历史与配置。重新开启总开关不会自动启动 Orbit。

点击左侧的斜环图标，打开「Orbit · 调度台」。试着连发「检查测试覆盖」和「等检查通过，再整理改进清单」。每条消息都有处理记录。Router 可直接回复、合并补充要求，或把不同目标拆成多个任务。在顶部「任务」按项目或更新时间查看进度、搜索任务、筛选状态。点任务继续讨论，点关联会话查看完整结果。[工作方式与扩展接口](.agents/notes/implemented/architecture/2026-12-20-pulse-dispatch.zh.md)

调度器沿用 Together 的模型菜单，可收藏模型、调节思考强度。切换后会带上当前任务、近期结果、关注和笔记，不影响已派出的线程。需要调研、规划或执行的请求交给工作线程；长期偏好可以说「记住，以后这个项目先跑测试」。

你也可以说「把并发上限改成 5」或「每周一上海时间 9 点提醒我查看阻塞任务」。要求应用讨论好的方案时，Router 可保存路由设置、编辑策略和管理触发器。点击消息下的保存记录查看结果。邮箱仍需手动绑定。

「触发器」显示常驻的用户消息入口和最近事件。点「新建触发器」，为邮箱、定时任务或自动化脚本命名，并指定触发后要做的事。邮箱需要先绑定；邮件只能通知你或提出待确认的任务。事件显示「已处理」表示 Router 已作决定，任务通过验收才算完成。

在「路由」分别设置 Router 调度模型和 Worker 分派策略。新线程默认用「均衡」。Router 按任务描述匹配职责。你可以添加职责、查看模型资料，给每项职责单独排序、跳过某个组合或调整模型的思考强度。例如，同一个模型在「轻量事务」用低档，在「软件开发」用高档。可选档位以模型支持的为准，不改变普通对话的偏好。

首次派单或可用模型清单变化时，Orbit 自动补评缺少的设置，不耽误当前任务。点击「重新评估」只会切换到「对话」并填入可编辑的提示词。发送后才更新已启用职责的自动排序和思考强度，保留手动设置。取消或发送后会恢复原来的普通对话草稿。评估分批进行，全部通过后才更新设置。若未完成，可在对话中查看原因，点击「重新编辑」取回原请求，确认后再发送。

切换「智能 / 均衡 / 高效」可预览每项职责的首选。点「新建自定义」复制均衡或其他策略，确认后点「设为当前」。内置和自定义策略都能停用，至少保留一套。

对话页右上角的「活动」浮在消息上方。「活动 → 任务」可调整并发上限，默认为可用 Harness 数的两倍。线程返回结果后，Router 先验收，必要时请另一个 Harness 复核。前置任务通过验收，后续任务才会继续。

在「线程 → 聊天记录」按关键词、日期、工作区、线程或角色查找消息，展开上下文或回到原线程追问。搜索只覆盖 Orbit 和它关联的会话。「活动 → 关注」汇总运行中的线程、临近触发器、最新产出和 Router 推荐。你可以在这里追问、固定或隐藏线程，在「线程列表」恢复显示。

Orbit 默认跟随最新消息，上翻后会记住阅读位置。执行中的进度卡最多显示约四行，单独滚动。上翻时新输出不会打断阅读，滚到底部或点「↓ 最新进度」恢复跟随。展开可加载更早的进度，执行结束后从对应回复的折叠区回看。

更新后若提示界面与后台版本不一致，请完全退出并重新打开 DSH。仅刷新窗口不会更新后台。先在「线程」确认任务是否已启动，再对失败消息点「重新调度」。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌐 一处调度所有智能体，共享 DSH 生态</h3>
      <p>在熟悉的 DeepSeek Harness 桌面端统一驾驭 <strong>10 大原生编程智能体</strong>。一键把 DSH 的插件、工具与技能共享给外部引擎，同时 100% 保留各家原生运行时、账号订阅、Hooks 与 MCP。</p>
    </td>
    <td width="50%" valign="top">
      <h3>🔗 多智能体无缝接力，上下文不断线</h3>
      <p>同一条对话随时换引擎——<strong>DeepSeek 定方案 → Codex 改代码跑测试 → Claude Code 做审查</strong>。智能交接摘要与跨引擎共享笔记自动接棒，每条回复独立保留引擎与模型徽标。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🛡️ 统一权限边界与 AI 自动审批</h3>
      <p>一套安全策略管住全部引擎：高风险操作集中审批把关，常规读写、构建与测试由 AI 审查员自动放行，彻底告别不同终端里反复弹出的确认框。</p>
    </td>
    <td width="50%" valign="top">
      <h3>👥 跨引擎智能体团队协作</h3>
      <p>把不同引擎的最强模型配置成可复用职务（如 Codex 代码审稿、Claude 架构设计、DeepSeek 极速检索），主代理可跨 Harness 委派任务、多引擎协同推进。</p>
    </td>
  </tr>
</table>

<br />

## 支持的 10 大原生引擎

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

## 界面亮点聚焦

### 1. 10 引擎统一选择器、侧边模型信息卡与悬停套餐额度
点开输入框右下角的统一选择器（或输入 `/harness`），即可在一处切换 10 大引擎、模型与思考深度；悬停任意模型自动弹出**侧边模型信息卡**（支持**综合 / 编程 / Agent / 文本**四类榜单排名与当前引擎内相对成本对比），移至底部额度环还能查看多窗口剩余百分比与精确重置日期。

<p align="center">
  <img src="assets/demo-picker-tour.gif" alt="原生引擎与侧边模型能力/相对成本信息卡巡礼演示" width="96%" />
</p>

<table>
  <tr>
    <td width="58%" valign="top">
      <img src="assets/focus-model-picker.png" alt="聚焦展示：GPT-6.2-Sol 侧边模型信息卡与 引擎统一选择器" width="100%" />
      <p align="center"><strong>10 引擎选择器与侧边模型信息卡</strong><br /><sub>同屏查看上下文窗口、四维能力榜单排名、相对成本与思考深度。</sub></p>
    </td>
    <td width="42%" valign="top">
      <img src="assets/focus-picker-quota.png" alt="聚焦展示：底部套餐额度环与悬停多窗口重置时间浮层" width="100%" />
      <p align="center"><strong>实时套餐额度与悬停重置明细</strong><br /><sub>悬停查看 5h / 7d 多池剩余额度进度条与精确重置日期。</sub></p>
    </td>
  </tr>
</table>

### 2. 同一条对话里的多引擎接力
Codex 完成源码修改并跑通 `npm test`，紧接着切回 DSH 在原对话无缝承接上下文、总结改动并更新文档——改动卡片、工具轨迹与各引擎徽标清晰留在同一时间线。

<p align="center">
  <img src="assets/focus-handoff-relay.png" alt="聚焦展示：Codex 改动文件卡片与 DSH 无缝接力总结" width="80%" />
</p>

### 3. AI 自动审批：风险评估透明、常规操作秒放行
内置 AI 审批审查员结合上下文判断工具调用影响：低风险命令自动批准并写明判断理由，高风险操作集中拦截提示。

<p align="center">
  <img src="assets/focus-auto-approve.png" alt="聚焦展示：AI 自动审批风险评估与批准理由" width="86%" />
</p>

### 4. 跨引擎智能体团队编排 & 外部子代理树兼容映射
既可以把 Claude Code、DSH、Codex 配置成可复用的跨引擎团队职务按需委派，也能自动将外部 Harness 原生派生的子代理与后台监控任务直接映射进 DSH 的任务管理树与后台任务栏。

<table>
  <tr>
    <td width="54%" valign="top">
      <img src="assets/focus-team-members.png" alt="聚焦展示：跨引擎智能体团队成员配置" width="100%" />
      <p align="center"><strong>跨引擎预设团队成员</strong><br /><sub>自由组合 Claude Code、DSH、Codex 专家职务、权限与并发上限。</sub></p>
    </td>
    <td width="46%" valign="top">
      <img src="assets/focus-subagent-tree.png" alt="聚焦展示：各 Harness 的原生子代理兼容映射显示为 DSH 任务管理树与后台任务" width="100%" />
      <p align="center"><strong>外部子代理映射为 DSH 任务树</strong><br /><sub>实时可视化追踪外部引擎子代理调用拓扑与后台任务耗时。</sub></p>
    </td>
  </tr>
</table>

### 5. 原生外观动效、引擎排序与 DSH 工具共享

<table>
  <tr>
    <td width="34%" valign="top">
      <img src="assets/focus-appearance.png" alt="聚焦展示：额度样式、选择器布局与工作中 Logo 动效定制" width="100%" />
      <p align="center"><strong>外观、图表与工作动效</strong><br /><sub>自定义额度环/进度条、模型卡样式与跳动/旋转/呼吸动效。</sub></p>
    </td>
    <td width="33%" valign="top">
      <img src="assets/focus-settings-engines.png" alt="聚焦展示：引擎启停与拖拽排序设置" width="100%" />
      <p align="center"><strong>引擎管理与拖拽排序</strong><br /><sub>一键启停 10 大引擎，拖拽调整展示顺序。</sub></p>
    </td>
    <td width="33%" valign="top">
      <img src="assets/focus-handoff-tools.png" alt="聚焦展示：交接策略与 DSH 工具共享目录" width="100%" />
      <p align="center"><strong>交接策略与工具共享</strong><br /><sub>支持自动/摘要/共享笔记交接，按需向外部引擎开放 DSH 工具。</sub></p>
    </td>
  </tr>
</table>

---

## 极简上手

完整功能需要 [DSH `0.2.2-rc.5` 或兼容版本](docs/README.zh.md#install)。

### 第一步：安装插件

**方式一：桌面端安装（推荐）**

打开 **DeepSeek Harness Desktop → 插件 → 添加插件**，输入包名 `dsh-harness-together` 安装并启用（如提示重启，重新打开 Desktop 即可）。

**方式二：命令行安装**

```sh
dsh plugin add dsh-harness-together
# 如需指定 Profile（例如 web）：
dsh plugin --profile web add dsh-harness-together
```

### 第二步：接入一个引擎

打开 **设置 → 智能体引擎 → 常规 → 使用向导 → 快速接入**，选择想用的引擎。

- **已经安装？** 点击 **检测并刷新**，沿用现有配置。
- **还没安装？** 按向导提示完成安装和配置。

### 第三步：在对话中随时切换
像平时一样发起对话，想换引擎时点开右下角模型选择器（或输入 `/harness`），选好目标引擎与模型，在**同一条对话**里发送下一条消息即可接力。

**手动压缩。** 在空闲的会话里输入 `/hcompact`，从指令菜单选择后搜索「笔记」或 `notes`，也可以直接发送 `/hcompact notes`。DSH 的 `auto` 和 `summary` 立即使用原生摘要，`notes` 和 `minimal` 分别使用笔记与摘录、精简交接，不调用摘要模型。官方 `/compact` 保持不变。

外部引擎会在**下一条用户消息**开启新线程，保留 DSH 对话记录。`auto` 优先使用近期笔记，`summary` 请原线程总结，`notes` 使用笔记与摘录，`minimal` 只带必要的交接信息。用 `/hcompact status` 查看安排，`/hcompact cancel` 取消。已连接的 Codex 还支持 `/codex-compact` 或 `/hcompact native`，立即压缩原线程。

**引擎指令。** Claude Code 或支持命令发现的 ACP 线程上报目录后，在输入框键入 `/` 即可按名称补全。比如 `/repo:review` 会显示为 `/claude-repo-review`，选中后按提示填写参数并发送。菜单只显示当前线程的指令；终端专用、未上报或名称冲突的指令不显示。

---

## 集成方式与责任说明

DSH Together 是一个独立的开源 Harness 集成插件，通过第三方 Harness 提供的 CLI、SDK、App Server 或受支持的 ACP 等接口接入其原生运行时，而非重新实现第三方 Harness。

本项目主要负责跨 Harness 会话切换、上下文共享、事件适配及 DSH 统一交互界面。模型调用、身份验证、工具执行及权限审批等核心能力仍由对应的原生 Harness 提供和管理，并尽可能保留其原有执行机制与使用体验。

各第三方服务仍受其自身的服务条款、使用政策、订阅计划及额度限制约束。用户应遵守相关规定，并对自身使用行为负责。

本项目为独立社区项目，与所涉及的第三方 Harness 及服务提供商不存在官方隶属、合作或背书关系。相关产品名称及商标归其各自权利人所有。

---

## 支持与反馈

<div align="center">
  <a href="https://github.com/shkzhang/dsh-together">
    <img src="assets/star-cta.gif" alt="喜欢 DSH Together？点个 Star 支持一下！" width="86%" />
  </a>
</div>

---

## 更多资源

- 📖 **[完整使用与技术参考](docs/README.zh.md)** — 交接策略、共享笔记、跨引擎团队角色、AI 自动审批与架构说明
- 🌍 **[English README](README.en.md)** · **[Full English Reference](docs/README.md)**
- 📄 基于 **[MIT License](LICENSE)** 开源
