/**
 * Bilingual rich-text documentation catalog for Harness Together's curated extensions.
 * Each document combines hero metadata, showcase illustrations, structured feature cards,
 * workflow steps, command/config tables, and callout tips.
 */
import { extensionIllustrations, type ExtensionIllustration, type IntroLocale } from './extension-illustrations.ts'
import type { Extension } from './extension-manager.ts'

export type RichBlock =
  | { readonly kind: 'heading'; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'highlights'; readonly items: readonly { readonly title: string; readonly description: string }[] }
  | { readonly kind: 'steps'; readonly items: readonly { readonly title: string; readonly detail: string }[] }
  | { readonly kind: 'table'; readonly headers: readonly [string, string]; readonly rows: readonly (readonly [string, string])[] }
  | { readonly kind: 'callout'; readonly tone: 'info' | 'tip'; readonly title: string; readonly text: string }

export interface ExtensionIntroDoc {
  readonly name: Extension
  readonly tagline: string
  readonly summary: string
  readonly badges: readonly string[]
  readonly gallery: readonly ExtensionIllustration[]
  readonly blocks: readonly RichBlock[]
}

const DOCS: Record<IntroLocale, Record<Extension, Omit<ExtensionIntroDoc, 'name' | 'gallery'>>> = {
  zh: {
    'dsh-orbit': {
      tagline: '多 Agent 调度台，统一分派、验收并追踪跨工作区并行任务',
      summary: '在左侧栏提供独立的 **Orbit 调度台**。你可以一次性交代多项任务，由调度器（Router）按职责与路由策略自动挑选最合适的 Harness 与模型并行执行、独立验收，并支持定时任务、自动化条件和只读邮箱触发器。',
      badges: ['多 Agent 并行调度', '策略与职责路由', '定时 / 条件 / 邮箱触发器', '独立运行或联动 Together'],
      blocks: [
        { kind: 'heading', text: '核心特性' },
        {
          kind: 'highlights',
          items: [
            {
              title: '任务拆解、并行派工与独立验收',
              description: '调度器按任务依赖管理并发线程，自动跟进执行进度，并在执行完成后独立复核验收，必要时挂起等你确认。',
            },
            {
              title: '多策略职责路由与思考强度',
              description: '内置智能、均衡、高效三套策略并支持自定义策略；按职责维护模型优先级，自动结合模型资料与额度状态选路。',
            },
            {
              title: '定时、自动化条件与只读邮箱触发器',
              description: '支持 Cron 定时提醒、无 Shell 的任务/线程状态条件触发，以及不读正文的只读 IMAP/OAuth 邮件提醒。',
            },
            {
              title: '共享笔记记忆与跨会话检索',
              description: '支持「记住…」自动沉淀全局或工作区偏好，并提供 Orbit 专属聊天记录与任务看板检索。',
            },
          ],
        },
        { kind: 'heading', text: '典型使用流程' },
        {
          kind: 'steps',
          items: [
            {
              title: '从左侧栏进入 Orbit 调度台',
              detail: '安装并启用 `@harness-together/orbit` 后，点击左侧导航中的 **Orbit** 入口即可打开调度台。',
            },
            {
              title: '自然交代任务或 @ 指定目标',
              detail: '直接描述需求，或输入 `@` 精准指定 Harness、模型组合、活动线程或工作区，多个任务将自动并行推进。',
            },
            {
              title: '随时调整路由策略与触发器',
              detail: '在「路由」和「触发器」页签中管理各职责的模型优先级，或配置工作日晨报、挂起提醒与只读邮件规则。',
            },
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: '与 Harness Together 自动升级联动',
          text: 'Orbit 支持仅用 DSH 原生模型独立运行；检测到 **Harness Together** 处于启用状态时，会自动通过 `togetherHost` / `togetherClient` 接口无缝接入所有外部 Harness、模型资料与套餐额度。',
        },
      ],
    },
    'dsh-intelligent-ui': {
      tagline: '在回答中直接查看图表、操作交互控件',
      summary: '渲染模型写出的图形和交互界面。阅读内联图形不需要配置额外模型。',
      badges: ['SVG', 'OpenUI', 'HTML'],
      blocks: [{ kind: 'steps', items: [
        { title: '让第三方 Harness 主动画图', detail: '启用智能界面后，Together 自动共享绘图提示词、语法检查、预览和作品保存工具。模型可按需读取 `intelligent-ui` 技能。' },
        { title: '给已有回答补图', detail: '自动生成界面默认关闭。开启后选择生成模型、展示方式和默认显示内容。' },
      ] }],
    },
    'dsh-side-chat': {
      tagline: '主对话专注推进，右侧栏随时深挖细节与审阅方案',
      summary: '在 DSH 官方右侧栏中挂载与主会话关联的**独立对话线程**。你可以边跑长任务边在侧栏追问原理、复核改动或拆解思路，并通过 `main_session_records` 工具按需查阅主对话记录，无需把冗长上下文全量复制过去。',
      badges: ['官方右侧栏风格', 'AI 进度摘要', '按需检索主对话', '原生支持多 Harness'],
      blocks: [
        { kind: 'heading', text: '核心特性' },
        {
          kind: 'highlights',
          items: [
            {
              title: '原生会话体验',
              description: '基于标准 DSH 会话实现，天然兼容 **Harness Together**、模型切换、附件与各类输入框插件，并针对窄侧栏优化排版。',
            },
            {
              title: 'AI 欢迎简报与追问建议',
              description: '打开侧边对话时自动提炼主会话进展，生成**进度摘要**与可点击的圆角追问芯片，省去手打背景的麻烦。',
            },
            {
              title: '按需懒加载主对话记录',
              description: '提供 `main_session_records`（`overview` / `list` / `search` / `read`），只在需要时精准拉取主会话片段，节省上下文预算。',
            },
            {
              title: '多条侧边历史与零耦合联动',
              description: '同一主对话支持多条侧边线程快速切换；与 Together 通过 `sideChatContext` 实时联动，也可脱离 Together 独立运行。',
            },
          ],
        },
        { kind: 'heading', text: '典型使用流程' },
        {
          kind: 'steps',
          items: [
            {
              title: '从右侧栏一键展开',
              detail: '点击 DSH 右侧导航中的**侧边对话**图标即可打开，自动关联当前活动的主会话。',
            },
            {
              title: '直接点选建议或自由追问',
              detail: '可点击 AI 生成的追问建议卡片，或直接输入问题（如代码解释、风险排查、方案对比）。',
            },
            {
              title: '按需回溯主会话细节',
              detail: '助手遇到需要核实的上下文时，会自动调用 `main_session_records` 定位并读取对应轮次，不会误改主工作流。',
            },
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: '配置与权限提示',
          text: '可在「扩展功能 → 侧边对话 → 设置」中自定义 AI 摘要模型与上下文预算。默认侧边对话侧重解释、核查与方案讨论，不会主动发起大规模修改。',
        },
      ],
    },
    'dsh-smart-titles': {
      tagline: '一次轻量请求，同时搞定会话标题、搜索摘要与单色图标',
      summary: '接管 DSH 会话标题生成流程，在**单次辅助模型调用**中同步生成精炼标题、面向检索的会话摘要以及可选的 `24×24` 单色 SVG 侧边栏图标，并无缝覆盖外置 Harness（Codex / Claude Code / ZCode）会话。',
      badges: ['一次请求三合一', '可选单色 SVG 图标', '重命名三视角建议', '支持外置 Harness'],
      blocks: [
        { kind: 'heading', text: '核心特性' },
        {
          kind: 'highlights',
          items: [
            {
              title: '标题 + 摘要 + 图标一步到位',
              description: '一次请求返回 `title`、`description` 与可选单色 `<svg>`，所有图标经过严格安全清洗并自动适配明暗主题（`currentColor`）。',
            },
            {
              title: '可开关图标并自动精简提示词',
              description: '默认启用图标；关闭「添加会话图标」后，插件会自动切换为无图标精简提示词并即时隐藏侧栏图标，保留本地缓存。',
            },
            {
              title: '重命名弹窗多视角候选',
              description: '打开会话重命名弹窗时，自动从**主题范围 / 核心焦点 / 结论要点**生成 3 个候选标题与共享图标，支持一键应用或重新生成。',
            },
            {
              title: '全自动兼容外置引擎',
              description: '外置 Harness 会话不会触发 DSH 原生主请求时，插件自动监听投影输出补全标题；卸载后自动恢复 DSH 原生标题服务。',
            },
          ],
        },
        { kind: 'heading', text: '常用设置项速览' },
        {
          kind: 'table',
          headers: ['设置项', '说明'],
          rows: [
            ['触发时机（`cadence`）', '支持 `首条消息生成`（默认）或 `每次对话更新`，修改后即时生效无需重启。'],
            ['生成模型', '默认自动优先挑选 `deepseek-*-flash` 等轻量模型，也可指定任意已配置的 DSH 模型。'],
            ['生成图标（`includeIcon`）', '默认开启；关闭后侧栏仅保留简洁标题与悬浮描述，同时减少输出 Token 消耗。'],
            ['自定义偏好提示词', '追加在只读内置规则之后，可指定语言风格、前缀格式或专业术语习惯。'],
          ],
        },
        {
          kind: 'callout',
          tone: 'info',
          title: '纯外置 Harness 用户提醒',
          text: '标题生成使用 DSH 自身辅助 LLM 接口；若平时仅使用 Codex / Claude Code，请确保已在「设置 → 模型」中登录 DeepSeek 或配置至少一个可用模型。',
        },
      ],
    },
    'dsh-goal-plus': {
      tagline: '后台任务自动让位 + 独立验收助手，让长周期自主任务更稳可控',
      summary: '在原生 `/goal` 之外提供独立的**增强目标模式**（`/goal-plus` 或 `/增强目标`）。当会话存在运行中的后台任务时自动挂起等待且默认**不消耗轮次**；更支持配置**停止条件与独立隐藏验收助手**（可选 DSH 原生或 Together 外部 Harness 模型），真正做到「验收通过再收尾」。',
      badges: ['后台任务自动让位', '独立停止条件验收', '跨 Harness 验收模型', '兼容 0.2.2 – 0.3.0'],
      blocks: [
        { kind: 'heading', text: '核心特性' },
        {
          kind: 'highlights',
          items: [
            {
              title: '后台任务智能让位',
              description: '回合结束时若检测到同会话存在运行/停止中的后台任务，自动挂起且**不消耗轮次**；任务结算时优先让原生通知唤醒，绝不重复催促。',
            },
            {
              title: '独立停止条件验收助手',
              description: '设置停止条件后，在主代理提交完成（或每轮结束）时自动拉起**隐藏验收子代理**独立核查，未通过则携带具体原因唤醒主会话修复。',
            },
            {
              title: '支持 DSH 与 Together 跨模型验收',
              description: '可在目标控制栏直接挑选任意 DSH 原生模型或 **Together 外部 Harness**（如 Codex、Claude Code、ZCode）担任验收裁判，并可切换思考强度。',
            },
            {
              title: '可视化 Dock 控制栏与验收历史',
              description: '输入框上方独立目标栏支持多行编辑、暂停/恢复/清除、立即验收、保留验收上下文，并可一键打开隐藏验收对话查看全过程。',
            },
          ],
        },
        { kind: 'heading', text: '常用命令速查' },
        {
          kind: 'table',
          headers: ['命令', '作用'],
          rows: [
            ['`/goal-plus <目标>` / `/增强目标 <目标>`', '启动新增强目标（支持同时附带参考文件）。'],
            ['`/goal-plus condition <停止条件>`', '设置独立验收助手的停止条件；传入 `clear` 可关闭验收。'],
            ['`/goal-plus verify`', '手动立即触发一次停止条件验收。'],
            ['`/goal-plus pause` / `resume` / `clear`', '暂停续跑（保留后台任务）、恢复续跑或清除当前目标。'],
            ['`/goal-plus rounds <n>`', '调整最大自动续跑轮次上限（默认 `256`）。'],
            ['`/goal-plus wait on|off` / `job-rounds on|off`', '控制是否等待后台任务、以及后台任务回合是否计入轮次上限（默认不计入）。'],
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: '与原生 `/goal` 的关系 & 外置引擎自动注入',
          text: '增强目标采用独立快照存储，不修改原生目标数据，也不与原生 `/goal` 冲突。同一会话建议只启用一种自动目标；若启动了原生目标，增强目标会自动退让并保留你的目标文本。启用增强目标后，其工具会自动注册到 Together 的「始终可用工具」列表，外置 Harness 与隐藏验收助手均可直接调用，无需手动勾选。',
        },
      ],
    },
    'dsh-style-plus': {
      tagline: '为 DSH 与 Together 打造的全局材质、精选色卡、星轨动态画布与模块化起始页',
      summary: '全方位升级 DeepSeek Harness 界面美学与桌面操作体验：提供**悬浮层级 / 经典平铺**双窗口架构、**经典实底 / 磨砂玻璃 / 液态玻璃**三种全局材质、7 套精选色卡（含 **Together 专属星轨主题**）、Bento 模块化起始页看板、左下角事件提醒器以及输入框互动伙伴（小鸽子 / 小鲸鱼 Deepy）。',
      badges: ['磨砂 / 液态玻璃材质', 'Together 星轨联动', 'Bento 模块化起始页', '事件提醒与桌面伙伴'],
      blocks: [
        { kind: 'heading', text: '核心特性' },
        {
          kind: 'highlights',
          items: [
            {
              title: '三档全局材质与悬浮层级布局',
              description: '一键切换实底、磨砂玻璃与液态玻璃，统一覆盖对话区、侧栏、输入框与弹窗；悬浮层级布局分离左侧图标导航轨与圆角阅读舞台，支持长对话 O(1) GPU 合成不掉帧。',
            },
            {
              title: 'Together 专属配色与多引擎实时光晕',
              description: '检测到 **Harness Together** 时自动激活 Together 靛紫星轨主题与动态星座画布，起始页徽标与环境光晕随当前切换的引擎（DSH / Codex / Claude 等）实时变换。',
            },
            {
              title: 'Bento 模块化起始页与全局全文搜索',
              description: '起始页集成 30 天 Token 热力图、本币/美元费用折算、多引擎模型占比与近期对话卡片；增强搜索面板支持中文句内聊天正文检索。',
            },
            {
              title: '左侧轨事件提醒器与桌面互动伙伴',
              description: '左下角铃铛徽标集中汇总后台未读完成对话与待确认交互（自动过滤内部子代理噪音），并向第三方插件开放提醒 API；输入框伙伴随思考、工具执行与音乐歌词实时互动。',
            },
          ],
        },
        { kind: 'heading', text: '常用设置分区' },
        {
          kind: 'table',
          headers: ['设置页签', '可定制内容'],
          rows: [
            ['`主题 (Theme)`', '界面架构布局（悬浮层级 / 经典平铺）、7 套精选色卡与自定义四色、全局材质（实底 / 磨砂 / 液态）、动态背景与桌面伙伴。'],
            ['`起始页 (Home)`', 'Bento 看板模板、用量热力图币种与自定义单价、近期工作快捷 `@` 引用。'],
            ['`侧栏与主窗口`', '四种侧栏顶栏布局、右侧栏记忆宽度、最近会话保活、过程组单列折叠卡片与顶部标签条自动显隐。'],
            ['`动效与通用`', '等待行极光流彩、平滑滚动跟随、工作区状态点与隐藏、复制完整 Markdown 对话及窗口位置记忆。'],
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: '原位设置与无侵入回退',
          text: '安装并启用 `@harness-together/style-plus` 后，可直接在「扩展功能 → 外观风格 → 设置」中原位实时预览并调整所有选项；配色与字体均可独立切回「跟随宿主」，停用插件后不留任何配置污染。',
        },
      ],
    },
  },
  en: {
    'dsh-orbit': {
      tagline: 'Multi-agent dispatch console to route, verify, and track parallel work across workspaces',
      summary: 'Adds a dedicated **Orbit** dispatch panel in the left sidebar. Hand off multiple tasks in one place while the Router matches duties to models, runs worker threads in parallel, independently verifies outputs, and reacts to schedules, condition rules, or read-only mail triggers.',
      badges: ['Multi-Agent Dispatch', 'Duty & Strategy Routing', 'Cron / Rule / Mail Triggers', 'Standalone or Together'],
      blocks: [
        { kind: 'heading', text: 'Key capabilities' },
        {
          kind: 'highlights',
          items: [
            {
              title: 'Parallel dispatch & independent review',
              description: 'Tracks prerequisites and concurrency slots across workspaces, streams live progress, and reviews worker results before marking tasks done.',
            },
            {
              title: 'Duty-based routing strategies',
              description: 'Ships Smart, Balanced, and Efficient strategies plus custom strategies, ranking Harness/model combinations with model catalog and quota context.',
            },
            {
              title: 'Cron, condition, and read-only mail triggers',
              description: 'Run recurring schedules, shell-free state-condition alerts, or header-only IMAP/OAuth mail triggers that never auto-dispatch from untrusted mail.',
            },
            {
              title: 'Shared notes & scoped history search',
              description: 'Say “remember…” to keep global or workspace preferences, and search Orbit chats and linked worker sessions from one timeline.',
            },
          ],
        },
        { kind: 'heading', text: 'Typical workflow' },
        {
          kind: 'steps',
          items: [
            {
              title: 'Open Orbit from the left sidebar',
              detail: 'Enable `@harness-together/orbit` and click the **Orbit** icon in DSH’s left rail to enter the dispatch workspace.',
            },
            {
              title: 'Describe goals or @-target a harness',
              detail: 'Send plain instructions or type `@` to target a specific Harness, model combo, active thread, or workspace.',
            },
            {
              title: 'Tune routing & triggers anytime',
              detail: 'Customize per-duty model priority lists in the Routing view or add recurring schedules, alerts, and mail watchers.',
            },
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: 'Automatic multi-Harness upgrade with Together',
          text: 'Orbit runs standalone with native DSH models and automatically upgrades via `togetherHost` / `togetherClient` when **Harness Together** is enabled, unlocking external Harnesses, model insights, and quota-aware routing.',
        },
      ],
    },
    'dsh-intelligent-ui': {
      tagline: 'Read charts and use controls inside answers',
      summary: 'Render diagrams and interactive tools written by the model. Inline rendering requires no extra model.',
      badges: ['SVG', 'OpenUI', 'HTML'],
      blocks: [{ kind: 'steps', items: [
        { title: 'Guide external Harnesses', detail: 'Enabling Intelligent UI shares drawing instructions and available validation, preview and artifact tools through Together. Models can load the `intelligent-ui` skill on demand.' },
        { title: 'Supplement answers', detail: 'Automatic generation is off by default. Enable it to choose a model, presentation and initial view.' },
      ] }],
    },
    'dsh-side-chat': {
      tagline: 'Keep the main thread focused while exploring details in the right sidebar',
      summary: 'Mounts an **independent conversation thread** linked to your active session inside DSH’s official right sidebar. Ask follow-ups, review changes, or brainstorm in parallel while `main_session_records` pulls exact main-session excerpts on demand without bloating context.',
      badges: ['Official Sidebar UI', 'AI Progress Briefing', 'Lazy Record Retrieval', 'Multi-Harness Ready'],
      blocks: [
        { kind: 'heading', text: 'Key capabilities' },
        {
          kind: 'highlights',
          items: [
            {
              title: 'Native DSH session experience',
              description: 'Backed by standard DSH sessions so **Harness Together**, model switching, attachments, and composer plugins work out of the box.',
            },
            {
              title: 'AI briefings & follow-up chips',
              description: 'Automatically distills main-session progress into a concise **welcome briefing** plus clickable rounded follow-up suggestions.',
            },
            {
              title: 'On-demand main session lookup',
              description: 'Exposes `main_session_records` (`overview` / `list` / `search` / `read`) to fetch only the turns needed instead of dumping full history.',
            },
            {
              title: 'Thread switcher & zero-coupling sync',
              description: 'Switch between multiple side threads per main session; integrates with Together via `sideChatContext` v1 and also runs standalone.',
            },
          ],
        },
        { kind: 'heading', text: 'Typical workflow' },
        {
          kind: 'steps',
          items: [
            {
              title: 'Open from the right sidebar',
              detail: 'Click the **Side Chat** icon in DSH’s right rail to open a linked thread for the active conversation.',
            },
            {
              title: 'Pick a suggestion or ask freely',
              detail: 'Click an AI-generated follow-up chip or type any question to review code, inspect trade-offs, or clarify concepts.',
            },
            {
              title: 'Inspect main history on demand',
              detail: 'When extra context is needed, the assistant queries `main_session_records` cleanly without interrupting the main run.',
            },
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: 'Configuration & scope',
          text: 'Customize the briefing model and context budget under Extensions → Side Chat → Settings. Side Chat defaults to explanation and review rather than unsolicited bulk edits.',
        },
      ],
    },
    'dsh-smart-titles': {
      tagline: 'One lightweight request for titles, searchable summaries, and monochrome icons',
      summary: 'Replaces the default session-title generator to produce a concise title, searchable description, and optional `24×24` monochrome SVG sidebar icon in a **single auxiliary LLM call**, including sessions routed to external Harnesses.',
      badges: ['3-in-1 Single Request', 'Optional SVG Icons', '3-Angle Rename Dialog', 'External Harness Aware'],
      blocks: [
        { kind: 'heading', text: 'Key capabilities' },
        {
          kind: 'highlights',
          items: [
            {
              title: 'Title, description & icon together',
              description: 'One request yields `title`, `description`, and a sanitized monochrome `<svg>` that adapts automatically to light and dark themes (`currentColor`).',
            },
            {
              title: 'Toggleable icons with lean prompts',
              description: 'Icons are enabled by default; turning them off automatically trims SVG instructions from the built-in prompt and hides sidebar icons immediately.',
            },
            {
              title: 'Multi-angle rename suggestions',
              description: 'Opening the rename dialog offers 3 distinct candidates (**topic / focus / takeaway**) with shared SVG previews and one-click regeneration.',
            },
            {
              title: 'Seamless external Harness coverage',
              description: 'Detects projected assistant output from Codex, Claude Code, or ZCode sessions automatically; disabling restores DSH’s built-in title provider.',
            },
          ],
        },
        { kind: 'heading', text: 'Key settings' },
        {
          kind: 'table',
          headers: ['Setting', 'Behavior'],
          rows: [
            ['Cadence (`cadence`)', 'Choose `first-prompt` (default) or `all-prompts`; changes apply immediately with no restart.'],
            ['Model selection', 'Auto-prefers lightweight `deepseek-*-flash` models or uses any configured DSH provider/model.'],
            ['Session icons (`includeIcon`)', 'Enabled by default; disabling keeps clean titles and hover descriptions while saving output tokens.'],
            ['Custom prompt preferences', 'Appended after the built-in rules to customize style, language, or domain conventions.'],
          ],
        },
        {
          kind: 'callout',
          tone: 'info',
          title: 'Note for external-Harness-only setups',
          text: 'Title generation uses DSH’s auxiliary LLM service. If you only run external Harnesses, configure at least one DSH native model under Settings → Models.',
        },
      ],
    },
    'dsh-goal-plus': {
      tagline: 'Yields to background jobs and verifies stop conditions with an independent agent',
      summary: 'Adds an independent **Goal Plus** autonomous mode (`/goal-plus` or `/增强目标`) alongside native `/goal`. Running background jobs automatically hold continuation without spending rounds, and an optional **hidden verifier subagent** (using DSH native or Together Harness models) checks your stop condition before closing.',
      badges: ['Job-Aware Yielding', 'Stop-Condition Verifier', 'Cross-Harness Judges', 'DSH 0.2.2 – 0.3.0'],
      blocks: [
        { kind: 'heading', text: 'Key capabilities' },
        {
          kind: 'highlights',
          items: [
            {
              title: 'Background-job aware scheduling',
              description: 'Holds automatically while same-session jobs are running without consuming rounds, and always yields priority to native job-settlement notices.',
            },
            {
              title: 'Independent stop-condition verifier',
              description: 'When a stop condition is configured, spawns a **hidden verifier subagent** on completion (or every round) that either passes or wakes the main session with concrete feedback.',
            },
            {
              title: 'DSH & Together verifier models',
              description: 'Pick any DSH native provider model or **Harness Together** engine (Codex, Claude Code, ZCode, etc.) plus reasoning effort directly in the dock.',
            },
            {
              title: 'Dedicated composer dock & history',
              description: 'Multi-line objective/condition editor, pause/resume/clear controls, manual verify trigger, optional persistent verifier context, and clickable verifier session logs.',
            },
          ],
        },
        { kind: 'heading', text: 'Command cheatsheet' },
        {
          kind: 'table',
          headers: ['Command', 'Action'],
          rows: [
            ['`/goal-plus <objective>`', 'Start or replace a Goal Plus objective (supports attachments).'],
            ['`/goal-plus condition <prompt>`', 'Set an independent stop-condition prompt (`clear` disables verification).'],
            ['`/goal-plus verify`', 'Trigger one stop-condition verification pass immediately.'],
            ['`/goal-plus pause` / `resume` / `clear`', 'Pause (leaving jobs running), resume, or clear the objective.'],
            ['`/goal-plus rounds <n>`', 'Adjust maximum automatic rounds (default `256`).'],
            ['`/goal-plus wait on|off` / `job-rounds on|off`', 'Toggle waiting for jobs and whether job-triggered turns count toward rounds (off by default).'],
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: 'Coexistence with native `/goal` & automatic tool injection',
          text: 'Goal Plus stores snapshots separately and never alters native `/goal` state. Use one active goal mode per session; arming native `/goal` safely disarms Goal Plus while preserving your draft. Once enabled, Goal Plus automatically registers its tools into Together’s always-available bridge so external Harnesses and verifiers can invoke them immediately.',
        },
      ],
    },
    'dsh-style-plus': {
      tagline: 'Frosted & liquid glass materials, curated palettes, dynamic Together constellations, and modular Bento home',
      summary: 'Refines the visual architecture and desktop ergonomics of DeepSeek Harness: **Layered / Classic** window frames, **Solid / Frosted glass / Liquid glass** global materials, 7 curated colour cards (including the **Together constellation suite**), a modular Bento start-page dashboard, left-rail event reminders, and interactive composer mascots (**Little Dove** & **Deepy**).',
      badges: ['Frosted & Liquid Glass', 'Together Constellation Sync', 'Bento Start Dashboard', 'Rail Reminders & Mascots'],
      blocks: [
        { kind: 'heading', text: 'Key capabilities' },
        {
          kind: 'highlights',
          items: [
            {
              title: 'Global glass materials & layered frame',
              description: 'Switch between Solid, Frosted glass, and Liquid glass across conversations, sidebars, composer, and menus with O(1) viewport backdrop compositing for smooth long-thread scrolling.',
            },
            {
              title: 'Automatic Together visual suite',
              description: 'Detects **Harness Together** automatically to activate the indigo-violet Together palette, orbital constellation canvas, and live hero marks/ambient tints synced with your active engine.',
            },
            {
              title: 'Bento dashboard & full-text chat search',
              description: 'Start page cards surface 30-day token heatmaps, CNY/USD cost estimates, cross-harness model shares, and one-click `@` session references, alongside substring message-content search.',
            },
            {
              title: 'Left-rail reminders & live companions',
              description: 'A compact bell badge above the account icon aggregates unread completed chats and pending interactions (filtering out internal subagents), paired with reactive composer mascots.',
            },
          ],
        },
        { kind: 'heading', text: 'Settings overview' },
        {
          kind: 'table',
          headers: ['Tab', 'What you can customize'],
          rows: [
            ['`Theme`', 'Window layout (Layered / Classic), 7 colour cards + custom 4-seed palette, global material (Solid / Frosted / Liquid), dynamic scenes, and mascot choice.'],
            ['`Home`', 'Bento dashboard templates, billing currency & custom rate rows, and recent-work quick references.'],
            ['`Sidebar & Window`', '4 sidebar header layouts, remembered right-sidebar width, recent-session retention, single-column process folding, and auto-hiding view tabs.'],
            ['`Motion & General`', 'Running-line aurora/relay animations, smooth scroll follow, workspace status dots, full-thread Markdown copy, and window bounds memory.'],
          ],
        },
        {
          kind: 'callout',
          tone: 'tip',
          title: 'Inline configuration & clean host fallback',
          text: 'Once `@harness-together/style-plus` is enabled, open **Extensions → Style Plus → Settings** to preview every visual option live. Colours and typography can follow the host independently at any time.',
        },
      ],
    },
  },
}

/** Return the localized rich-text documentation and illustrations for one curated extension. */
export function getExtensionIntro(name: Extension, locale: IntroLocale): ExtensionIntroDoc {
  const base = DOCS[locale][name]
  return {
    name,
    ...base,
    gallery: extensionIllustrations(name, locale),
  }
}
