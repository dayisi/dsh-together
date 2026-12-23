/**
 * Theme-adaptive vector showcase illustrations for curated Harness Together extensions.
 * Uses DSH semantic CSS custom properties with balanced light/dark contrast so diagrams
 * stay crisp across light/dark themes, high-DPI screens, and offline Electron/Web builds.
 */
import type { Extension } from './extension-manager.ts'

import { intelligentUiExamples } from './IntelligentUiExample.tsx'

export type IntroLocale = 'zh' | 'en'

export type ExtensionIllustration = ReturnType<typeof intelligentUiExamples>[number] | {
  readonly id: string
  readonly label: string
  readonly caption: string
  readonly svg: string
}

const SURFACE_OUTER = 'var(--dsw-alias-markdown-code-block, var(--dsw-alias-interactive-bg-hover))'
const SURFACE_CARD = 'var(--dsw-alias-bg-base)'
const SURFACE_SUB = 'var(--dsw-alias-interactive-bg-hover)'
const BORDER_1 = 'var(--dsw-alias-border-l1, var(--dsw-alias-border-l2))'
const BORDER_2 = 'var(--dsw-alias-border-l2)'
const TEXT_1 = 'var(--dsw-alias-label-primary)'
const TEXT_2 = 'var(--dsw-alias-label-secondary)'
const TEXT_3 = 'var(--dsw-alias-label-tertiary)'

function sideChatWorkspaceSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const mainTitle = isZh ? '主对话 · 正在执行重构任务' : 'Main Session · Refactoring'
  const sideTitle = isZh ? '侧边对话 · Side Chat' : 'Side Chat · Sidebar'
  const briefTitle = isZh ? 'AI 进度简报' : 'AI Progress Briefing'
  const briefLine1 = isZh ? '已完成 3/4 个核心模块迁移，' : 'Migrated 3/4 core modules;'
  const briefLine2 = isZh ? '当前正在验证路由鉴权兼容。' : 'verifying route auth compat.'
  const chip1 = isZh ? '解释下 0.3.0 路由鉴权变化？' : 'Explain 0.3.0 route auth?'
  const chip2 = isZh ? '帮我检查边界条件遗漏' : 'Check missed edge cases'
  const toolBadge = isZh ? '按需检索主对话记录' : 'On-demand main records'
  const mainMsg = isZh ? '正在运行多版本兼容测试…' : 'Running cross-version matrix…'
  const inputPlaceholder = isZh ? '在侧栏继续追问，不打断主对话…' : 'Ask follow-ups cleanly…'

  return `<svg viewBox="0 0 640 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${sideTitle}">
  <defs>
    <linearGradient id="sc-accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#4F6BFF"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="632" height="292" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <rect x="16" y="16" width="332" height="268" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}" stroke-width="1"/>
  <circle cx="32" cy="34" r="4" fill="#EF4444" opacity="0.75"/>
  <circle cx="46" cy="34" r="4" fill="#F59E0B" opacity="0.75"/>
  <circle cx="60" cy="34" r="4" fill="#10B981" opacity="0.75"/>
  <text x="76" y="38" fill="${TEXT_2}" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif">${mainTitle}</text>
  <rect x="30" y="56" width="248" height="36" rx="10" fill="${SURFACE_SUB}"/>
  <rect x="44" y="68" width="164" height="6" rx="3" fill="${TEXT_3}" opacity="0.5"/>
  <rect x="44" y="79" width="112" height="5" rx="2.5" fill="${TEXT_3}" opacity="0.32"/>
  <rect x="74" y="106" width="260" height="58" rx="10" fill="rgba(79, 107, 255, 0.1)" stroke="rgba(79, 107, 255, 0.35)" stroke-width="1"/>
  <rect x="88" y="120" width="196" height="6" rx="3" fill="${TEXT_1}" opacity="0.72"/>
  <rect x="88" y="133" width="222" height="5" rx="2.5" fill="${TEXT_2}" opacity="0.55"/>
  <rect x="88" y="145" width="140" height="5" rx="2.5" fill="${TEXT_2}" opacity="0.38"/>
  <rect x="30" y="178" width="304" height="34" rx="9" fill="${SURFACE_SUB}" stroke="${BORDER_1}" stroke-width="1"/>
  <circle cx="48" cy="195" r="5" fill="#0EA5E9"/>
  <text x="62" y="199" fill="${TEXT_2}" font-size="11" font-family="system-ui, sans-serif">${mainMsg}</text>
  <rect x="30" y="232" width="304" height="36" rx="10" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <rect x="44" y="247" width="142" height="6" rx="3" fill="${TEXT_3}" opacity="0.4"/>

  <rect x="360" y="16" width="264" height="268" rx="12" fill="${SURFACE_CARD}" stroke="url(#sc-accent)" stroke-width="1.4"/>
  <rect x="372" y="26" width="24" height="24" rx="7" fill="url(#sc-accent)"/>
  <path d="M379 34h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-3l-3 2.5V43h-4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2Z" stroke="#FFFFFF" stroke-width="1.4" fill="none"/>
  <text x="404" y="42" fill="${TEXT_1}" font-size="12" font-weight="600" font-family="system-ui, sans-serif">${sideTitle}</text>

  <rect x="372" y="60" width="240" height="72" rx="10" fill="rgba(14, 165, 233, 0.1)" stroke="rgba(14, 165, 233, 0.35)" stroke-width="1"/>
  <text x="384" y="79" fill="#0284C7" font-size="11" font-weight="700" font-family="system-ui, sans-serif">${briefTitle}</text>
  <text x="384" y="98" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">${briefLine1}</text>
  <text x="384" y="115" fill="${TEXT_2}" font-size="10.5" font-family="system-ui, sans-serif">${briefLine2}</text>

  <rect x="372" y="142" width="240" height="28" rx="14" fill="${SURFACE_SUB}" stroke="${BORDER_2}" stroke-width="1"/>
  <text x="386" y="160" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">✦  ${chip1}</text>
  <rect x="372" y="176" width="196" height="28" rx="14" fill="${SURFACE_SUB}" stroke="${BORDER_2}" stroke-width="1"/>
  <text x="386" y="194" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">✦  ${chip2}</text>

  <rect x="372" y="212" width="154" height="20" rx="10" fill="rgba(79, 107, 255, 0.14)"/>
  <text x="382" y="225.5" fill="#4F6BFF" font-size="10" font-weight="600" font-family="system-ui, sans-serif">● ${toolBadge}</text>

  <rect x="372" y="240" width="240" height="32" rx="10" fill="${SURFACE_SUB}" stroke="${BORDER_2}"/>
  <text x="384" y="260" fill="${TEXT_3}" font-size="10.5" font-family="system-ui, sans-serif">${inputPlaceholder}</text>
</svg>`
}

function sideChatLazyRecordsSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const title = isZh ? '按需懒加载主对话记录（不塞爆上下文）' : 'On-Demand Main Session Retrieval (Lean Context)'
  const leftLabel = isZh ? '侧边对话助手' : 'Side Chat Agent'
  const leftSub = 'DSH / Codex / Claude'
  const midLabel = 'main_session_records'
  const rightLabel = isZh ? '主对话完整日志' : 'Main Session Log'
  const rightSub = isZh ? '按需读取，零冗余拷贝' : 'Read on demand, zero dump'
  const steps = isZh
    ? ['1. overview 概览', '2. list / search 定位', '3. read 精确读取']
    : ['1. overview digest', '2. list / search locate', '3. read exact turns']

  return `<svg viewBox="0 0 640 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}">
  <rect x="4" y="4" width="632" height="252" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <text x="28" y="36" fill="${TEXT_1}" font-size="13" font-weight="600" font-family="system-ui, sans-serif">${title}</text>

  <rect x="28" y="72" width="150" height="118" rx="12" fill="${SURFACE_CARD}" stroke="#4F6BFF" stroke-width="1.3"/>
  <text x="103" y="114" text-anchor="middle" fill="${TEXT_1}" font-size="12.5" font-weight="600" font-family="system-ui, sans-serif">${leftLabel}</text>
  <text x="103" y="138" text-anchor="middle" fill="${TEXT_3}" font-size="10.5" font-family="system-ui, sans-serif">${leftSub}</text>
  <rect x="48" y="154" width="110" height="20" rx="10" fill="rgba(79,107,255,0.14)"/>
  <text x="103" y="167.5" text-anchor="middle" fill="#4F6BFF" font-size="10" font-weight="600" font-family="system-ui, sans-serif">sideChatContext v1</text>

  <path d="M184 131h42" stroke="#4F6BFF" stroke-width="2" stroke-dasharray="4 3"/>
  <polygon points="228,131 220,126 220,136" fill="#4F6BFF"/>

  <rect x="234" y="60" width="176" height="148" rx="12" fill="rgba(14, 165, 233, 0.08)" stroke="#0EA5E9" stroke-width="1.3"/>
  <text x="322" y="84" text-anchor="middle" fill="#0284C7" font-size="11.5" font-weight="700" font-family="ui-monospace, monospace">${midLabel}</text>
  <rect x="248" y="96" width="148" height="26" rx="7" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="322" y="113" text-anchor="middle" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">${steps[0]}</text>
  <rect x="248" y="130" width="148" height="26" rx="7" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="322" y="147" text-anchor="middle" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">${steps[1]}</text>
  <rect x="248" y="164" width="148" height="26" rx="7" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="322" y="181" text-anchor="middle" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">${steps[2]}</text>

  <path d="M416 131h42" stroke="#0EA5E9" stroke-width="2" stroke-dasharray="4 3"/>
  <polygon points="460,131 452,126 452,136" fill="#0EA5E9"/>

  <rect x="466" y="72" width="146" height="118" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_2}" stroke-width="1.3"/>
  <text x="539" y="114" text-anchor="middle" fill="${TEXT_1}" font-size="12.5" font-weight="600" font-family="system-ui, sans-serif">${rightLabel}</text>
  <text x="539" y="138" text-anchor="middle" fill="${TEXT_3}" font-size="10.5" font-family="system-ui, sans-serif">${rightSub}</text>
  <rect x="488" y="154" width="102" height="6" rx="3" fill="${TEXT_3}" opacity="0.45"/>
  <rect x="488" y="166" width="76" height="6" rx="3" fill="${TEXT_3}" opacity="0.3"/>

  <text x="320" y="236" text-anchor="middle" fill="${TEXT_3}" font-size="11" font-family="system-ui, sans-serif">${isZh ? '仅在需要核对细节时检索主对话，保持侧栏轻量高效' : 'Fetches main-session excerpts only when needed, keeping side chats fast'}</text>
</svg>`
}

function smartTitlesSidebarSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const header = isZh ? '一次请求生成：标题 + 搜索描述 + 单色 SVG 图标' : 'One Request: Title + Search Description + Monochrome SVG Icon'
  const row1 = isZh ? '修复 DSH 0.3.0 路由鉴权兼容' : 'Fix DSH 0.3.0 Route Auth Compat'
  const row2 = isZh ? '多版本 Windows 兼容矩阵实测' : 'Cross-OS Windows Matrix Testing'
  const row3 = isZh ? '优化目标模式验收子代理流程' : 'Goal Verifier Subagent Pipeline'
  const tipTitle = isZh ? '悬浮摘要（可搜索）' : 'Hover Description (Searchable)'
  const tipLine1 = isZh ? '适配 DSH 0.3.0 鉴权与接口变化，' : 'Adapts DSH 0.3.0 peer auth and'
  const tipLine2 = isZh ? '并补齐双平台回归兼容测试。' : 'listBundles options with tests.'
  const jsonBadge = isZh ? '单次轻量模型调用' : 'Single lightweight LLM call'

  return `<svg viewBox="0 0 640 290" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${header}">
  <rect x="4" y="4" width="632" height="282" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <text x="24" y="34" fill="${TEXT_1}" font-size="12.5" font-weight="600" font-family="system-ui, sans-serif">${header}</text>

  <rect x="24" y="52" width="286" height="214" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}" stroke-width="1"/>
  <text x="40" y="75" fill="${TEXT_3}" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">${isZh ? '会话列表' : 'SESSIONS'}</text>

  <rect x="34" y="88" width="266" height="44" rx="9" fill="rgba(79, 107, 255, 0.12)" stroke="rgba(79, 107, 255, 0.45)" stroke-width="1"/>
  <g transform="translate(46 101)" stroke="#4F6BFF" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <path d="M9 1.5L15 4v4.5c0 3.7-2.6 6.6-6 7.5-3.4-.9-6-3.8-6-7.5V4l6-2.5Z"/>
    <path d="M6.5 9l1.8 1.8L12 7"/>
  </g>
  <text x="72" y="114" fill="${TEXT_1}" font-size="12" font-weight="600" font-family="system-ui, sans-serif">${row1}</text>

  <rect x="34" y="142" width="266" height="44" rx="9" fill="${SURFACE_SUB}"/>
  <g transform="translate(46 155)" stroke="${TEXT_2}" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <rect x="2" y="3" width="14" height="10" rx="2"/>
    <path d="M5 16h8M9 13v3"/>
  </g>
  <text x="72" y="168" fill="${TEXT_2}" font-size="12" font-family="system-ui, sans-serif">${row2}</text>

  <rect x="34" y="196" width="266" height="44" rx="9" fill="${SURFACE_SUB}"/>
  <g transform="translate(46 209)" stroke="${TEXT_2}" stroke-width="1.5" fill="none" stroke-linecap="round">
    <circle cx="9" cy="9" r="6"/>
    <circle cx="9" cy="9" r="2"/>
  </g>
  <text x="72" y="222" fill="${TEXT_2}" font-size="12" font-family="system-ui, sans-serif">${row3}</text>

  <path d="M300 110h34" stroke="#4F6BFF" stroke-width="1.8" stroke-dasharray="4 3"/>
  <polygon points="336,110 328,105 328,115" fill="#4F6BFF"/>

  <rect x="342" y="64" width="274" height="114" rx="12" fill="${SURFACE_CARD}" stroke="rgba(79,107,255,0.45)" stroke-width="1.2"/>
  <rect x="356" y="78" width="128" height="20" rx="10" fill="rgba(79,107,255,0.14)"/>
  <text x="366" y="91.5" fill="#4F6BFF" font-size="10" font-weight="600" font-family="system-ui, sans-serif">${tipTitle}</text>
  <text x="356" y="120" fill="${TEXT_1}" font-size="11.5" font-family="system-ui, sans-serif">${tipLine1}</text>
  <text x="356" y="140" fill="${TEXT_2}" font-size="11.5" font-family="system-ui, sans-serif">${tipLine2}</text>
  <text x="356" y="164" fill="${TEXT_3}" font-size="10" font-family="ui-monospace, monospace">SVG: 24×24 · currentColor · sanitized</text>

  <rect x="342" y="194" width="274" height="72" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="356" y="216" fill="#059669" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">✦ ${jsonBadge}</text>
  <text x="356" y="236" fill="${TEXT_2}" font-size="10.5" font-family="ui-monospace, monospace">{"title": "...", "description": "...",</text>
  <text x="356" y="252" fill="${TEXT_2}" font-size="10.5" font-family="ui-monospace, monospace"> "icon": "&lt;svg viewBox='0 0 24 24'&gt;..."}</text>
</svg>`
}

function smartTitlesRenameSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const heading = isZh ? '重命名弹窗：三视角候选标题 + 一键换一批' : 'Rename Dialog: 3 Perspectives + Instant Regenerate'
  const c1 = isZh ? '主题视角：多版本插件兼容矩阵测试' : 'Topic: Cross-Version Plugin Matrix'
  const c2 = isZh ? '焦点视角：修复 0.3.0 路由与安装回滚' : 'Focus: 0.3.0 Route & Rollback Fix'
  const c3 = isZh ? '结论视角：双平台多版本全链路通过' : 'Takeaway: Dual-OS Matrix Verified'
  const regen = isZh ? '重新生成' : 'Regenerate'
  const confirm = isZh ? '应用标题与图标' : 'Apply Title & Icon'

  return `<svg viewBox="0 0 640 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${heading}">
  <rect x="4" y="4" width="632" height="252" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <rect x="112" y="20" width="416" height="220" rx="14" fill="${SURFACE_CARD}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <text x="134" y="48" fill="${TEXT_1}" font-size="13" font-weight="600" font-family="system-ui, sans-serif">${heading}</text>

  <rect x="134" y="64" width="372" height="34" rx="8" fill="rgba(79,107,255,0.12)" stroke="#4F6BFF" stroke-width="1.2"/>
  <circle cx="152" cy="81" r="5" fill="#4F6BFF"/>
  <text x="166" y="85" fill="${TEXT_1}" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif">${c1}</text>

  <rect x="134" y="106" width="372" height="34" rx="8" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <circle cx="152" cy="123" r="4.5" stroke="${TEXT_3}" stroke-width="1.4" fill="none"/>
  <text x="166" y="127" fill="${TEXT_2}" font-size="11.5" font-family="system-ui, sans-serif">${c2}</text>

  <rect x="134" y="148" width="372" height="34" rx="8" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <circle cx="152" cy="165" r="4.5" stroke="${TEXT_3}" stroke-width="1.4" fill="none"/>
  <text x="166" y="169" fill="${TEXT_2}" font-size="11.5" font-family="system-ui, sans-serif">${c3}</text>

  <rect x="284" y="196" width="88" height="28" rx="7" fill="${SURFACE_SUB}" stroke="${BORDER_2}"/>
  <text x="328" y="214" text-anchor="middle" fill="${TEXT_2}" font-size="11" font-family="system-ui, sans-serif">${regen}</text>
  <rect x="382" y="196" width="124" height="28" rx="7" fill="#4F6BFF"/>
  <text x="444" y="214" text-anchor="middle" fill="#FFFFFF" font-size="11" font-weight="600" font-family="system-ui, sans-serif">${confirm}</text>
</svg>`
}

function goalPlusDockSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const badge = isZh ? '进行中的增强目标 · 轮次 3/256' : 'Active Goal Plus · Round 3/256'
  const statusPill = isZh ? '等待后台任务' : 'Waiting for jobs'
  const condTitle = isZh ? '停止条件（独立验收助手）' : 'Stop Condition (Verifier)'
  const condText = isZh
    ? '所有单测与多版本构建通过，UI 无报错且样式对齐。'
    : 'All unit tests & multi-version builds pass with clean UI.'
  const modelLabel = isZh ? '验收模型：DSH 原生 / Codex / Claude Code' : 'Verifier: DSH Native / Codex / Claude Code'
  const triggerLabel = isZh ? '触发：提交完成时验收（推荐）' : 'Trigger: On complete'
  const jobOption = isZh ? '✓ 等待后台任务且不计入轮次上限' : '✓ Wait for jobs without consuming rounds'
  const cmdHint = isZh ? '/增强目标 或 /goal-plus 启动，独立于原生 /goal' : 'Start with /goal-plus or /增强目标, separate from /goal'

  return `<svg viewBox="0 0 640 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${badge}">
  <defs>
    <linearGradient id="gp-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#4F6BFF"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="632" height="292" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>

  <rect x="28" y="22" width="584" height="202" rx="14" fill="${SURFACE_CARD}" stroke="url(#gp-grad)" stroke-width="1.4"/>
  <g transform="translate(44 36)">
    <path d="M9.5 3.5A6.5 6.5 0 1 0 16 10" stroke="#4F6BFF" stroke-width="1.7" fill="none" stroke-linecap="round"/>
    <circle cx="9.5" cy="10" r="3.2" stroke="#0EA5E9" stroke-width="1.6" fill="none"/>
    <circle cx="9.5" cy="10" r="1.2" fill="#0EA5E9"/>
    <path d="M15.5 2V6M13.5 4H17.5" stroke="#F97316" stroke-width="1.7" stroke-linecap="round"/>
  </g>
  <text x="72" y="50" fill="${TEXT_1}" font-size="13" font-weight="600" font-family="system-ui, sans-serif">${badge}</text>
  <rect x="484" y="34" width="112" height="22" rx="11" fill="rgba(14, 165, 233, 0.14)" stroke="rgba(14, 165, 233, 0.4)"/>
  <text x="540" y="49" text-anchor="middle" fill="#0284C7" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">● ${statusPill}</text>

  <rect x="44" y="70" width="552" height="62" rx="10" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <text x="58" y="90" fill="#4F6BFF" font-size="11" font-weight="600" font-family="system-ui, sans-serif">🛡 ${condTitle}</text>
  <text x="58" y="114" fill="${TEXT_1}" font-size="11.5" font-family="system-ui, sans-serif">${condText}</text>

  <rect x="44" y="142" width="332" height="30" rx="8" fill="rgba(79,107,255,0.1)" stroke="rgba(79,107,255,0.35)"/>
  <text x="56" y="161" fill="${TEXT_1}" font-size="10.5" font-family="system-ui, sans-serif">${modelLabel}</text>

  <rect x="386" y="142" width="210" height="30" rx="8" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <text x="398" y="161" fill="${TEXT_2}" font-size="10.5" font-family="system-ui, sans-serif">${triggerLabel}</text>

  <text x="48" y="204" fill="#059669" font-size="11" font-weight="600" font-family="system-ui, sans-serif">${jobOption}</text>

  <rect x="28" y="236" width="584" height="42" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="48" y="261" fill="${TEXT_3}" font-size="11.5" font-family="system-ui, sans-serif">${cmdHint}</text>
</svg>`
}

function goalPlusLoopSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const title = isZh ? '后台任务让位 + 独立验收闭环' : 'Background-Job Yield + Independent Verifier Loop'
  const n1 = isZh ? '主会话执行目标' : 'Main Session Works'
  const n2 = isZh ? '后台任务运行中？' : 'Jobs Running?'
  const n2Sub = isZh ? '挂起让位 · 不耗轮次' : 'Hold · 0 rounds used'
  const n3 = isZh ? '隐藏验收子代理' : 'Hidden Verifier'
  const n3Sub = isZh ? 'DSH / Together 模型' : 'DSH / Together Model'
  const pass = isZh ? '验收通过 → 收尾完成' : 'Passed → Closing Reply'
  const reject = isZh ? '未通过 → 带反馈自动唤醒主会话修复' : 'Rejected → Auto-wake Main Session with Fix Feedback'

  return `<svg viewBox="0 0 640 272" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}">
  <rect x="4" y="4" width="632" height="264" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <text x="26" y="34" fill="${TEXT_1}" font-size="12.5" font-weight="600" font-family="system-ui, sans-serif">${title}</text>

  <rect x="26" y="60" width="144" height="72" rx="11" fill="${SURFACE_CARD}" stroke="#4F6BFF" stroke-width="1.3"/>
  <text x="98" y="92" text-anchor="middle" fill="${TEXT_1}" font-size="12" font-weight="600" font-family="system-ui, sans-serif">${n1}</text>
  <text x="98" y="113" text-anchor="middle" fill="#4F6BFF" font-size="10" font-family="ui-monospace, monospace">update_goal_plus</text>

  <path d="M174 96h36" stroke="#4F6BFF" stroke-width="2"/>
  <polygon points="212,96 204,91 204,101" fill="#4F6BFF"/>

  <rect x="216" y="60" width="154" height="72" rx="11" fill="rgba(14, 165, 233, 0.1)" stroke="#0EA5E9" stroke-width="1.3"/>
  <text x="293" y="90" text-anchor="middle" fill="${TEXT_1}" font-size="12" font-weight="600" font-family="system-ui, sans-serif">${n2}</text>
  <text x="293" y="113" text-anchor="middle" fill="#0284C7" font-size="10.5" font-family="system-ui, sans-serif">${n2Sub}</text>

  <path d="M374 96h36" stroke="#0EA5E9" stroke-width="2"/>
  <polygon points="412,96 404,91 404,101" fill="#0EA5E9"/>

  <rect x="416" y="60" width="196" height="72" rx="11" fill="rgba(249, 115, 22, 0.1)" stroke="#F97316" stroke-width="1.3"/>
  <text x="514" y="90" text-anchor="middle" fill="${TEXT_1}" font-size="12" font-weight="600" font-family="system-ui, sans-serif">🛡 ${n3}</text>
  <text x="514" y="113" text-anchor="middle" fill="#EA580C" font-size="10.5" font-family="system-ui, sans-serif">${n3Sub}</text>

  <rect x="416" y="156" width="196" height="34" rx="9" fill="rgba(16, 185, 129, 0.12)" stroke="#10B981" stroke-width="1.2"/>
  <text x="514" y="177" text-anchor="middle" fill="#059669" font-size="11" font-weight="600" font-family="system-ui, sans-serif">✓ ${pass}</text>
  <path d="M514 134v20" stroke="#10B981" stroke-width="1.8"/>

  <path d="M416 112 C 390 198, 122 198, 98 136" stroke="#E11D48" stroke-width="1.8" stroke-dasharray="5 4" fill="none"/>
  <polygon points="98,134 93,142 103,142" fill="#E11D48"/>
  <rect x="132" y="216" width="376" height="30" rx="15" fill="rgba(225, 29, 72, 0.1)" stroke="rgba(225, 29, 72, 0.35)"/>
  <text x="320" y="235" text-anchor="middle" fill="var(--dsw-alias-label-error, #E11D48)" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">↺ ${reject}</text>
</svg>`
}

function orbitDispatchSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const title = isZh ? 'Orbit 调度台 · 多 Agent 并行推进与独立验收' : 'Orbit Dispatch · Parallel Multi-Agent Routing & Review'
  const routerTitle = isZh ? 'Router · 智能路由调度器' : 'Router · Strategy & Duty Dispatcher'
  const routerSub = isZh ? '策略：均衡 · 按职责选模型' : 'Balanced · Duty-based ranking'
  const w1 = isZh ? '代码实现 · Codex' : 'Code · Codex'
  const w1State = isZh ? '运行中' : 'Running'
  const w2 = isZh ? '方案调研 · Claude Code' : 'Research · Claude Code'
  const w2State = isZh ? '独立复核中' : 'Verifying'
  const w3 = isZh ? '文档撰写 · DSH' : 'Writing · DSH'
  const w3State = isZh ? '已验收' : 'Completed'
  const trig = isZh ? '定时任务 / 条件规则 / 只读邮箱触发器' : 'Schedules / Condition rules / Read-only mail triggers'

  return `<svg viewBox="0 0 640 284" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}">
  <defs>
    <linearGradient id="orb-accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="632" height="276" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <text x="26" y="34" fill="${TEXT_1}" font-size="12.5" font-weight="600" font-family="system-ui, sans-serif">${title}</text>

  <rect x="26" y="54" width="224" height="150" rx="13" fill="${SURFACE_CARD}" stroke="url(#orb-accent)" stroke-width="1.4"/>
  <circle cx="52" cy="84" r="14" fill="rgba(99, 102, 241, 0.14)"/>
  <circle cx="52" cy="84" r="3" fill="#6366F1"/>
  <ellipse cx="52" cy="84" rx="10" ry="4.8" transform="rotate(-26 52 84)" fill="none" stroke="#6366F1" stroke-width="1.5"/>
  <text x="76" y="81" fill="${TEXT_1}" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif">${routerTitle}</text>
  <text x="76" y="97" fill="${TEXT_3}" font-size="10" font-family="system-ui, sans-serif">${routerSub}</text>

  <rect x="40" y="114" width="196" height="32" rx="8" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <text x="52" y="134" fill="${TEXT_2}" font-size="10.5" font-family="system-ui, sans-serif">@codex / @claude / @dsh</text>

  <rect x="40" y="156" width="196" height="34" rx="8" fill="rgba(14, 165, 233, 0.1)" stroke="rgba(14, 165, 233, 0.35)"/>
  <text x="52" y="177" fill="#0284C7" font-size="10" font-weight="600" font-family="system-ui, sans-serif">togetherHost + togetherClient v1</text>

  <path d="M254 92h44" stroke="#6366F1" stroke-width="1.8"/>
  <polygon points="300,92 292,87 292,97" fill="#6366F1"/>
  <path d="M254 134h44" stroke="#0EA5E9" stroke-width="1.8"/>
  <polygon points="300,134 292,129 292,139" fill="#0EA5E9"/>
  <path d="M254 176h44" stroke="#10B981" stroke-width="1.8"/>
  <polygon points="300,176 292,171 292,181" fill="#10B981"/>

  <rect x="304" y="64" width="308" height="44" rx="10" fill="${SURFACE_CARD}" stroke="rgba(99, 102, 241, 0.45)" stroke-width="1.1"/>
  <text x="320" y="90" fill="${TEXT_1}" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif">${w1}</text>
  <rect x="524" y="75" width="76" height="22" rx="11" fill="rgba(99, 102, 241, 0.14)"/>
  <text x="562" y="89.5" text-anchor="middle" fill="#6366F1" font-size="10" font-weight="600" font-family="system-ui, sans-serif">● ${w1State}</text>

  <rect x="304" y="114" width="308" height="44" rx="10" fill="${SURFACE_CARD}" stroke="rgba(14, 165, 233, 0.45)" stroke-width="1.1"/>
  <text x="320" y="140" fill="${TEXT_1}" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif">${w2}</text>
  <rect x="514" y="125" width="86" height="22" rx="11" fill="rgba(14, 165, 233, 0.14)"/>
  <text x="557" y="139.5" text-anchor="middle" fill="#0284C7" font-size="10" font-weight="600" font-family="system-ui, sans-serif">◎ ${w2State}</text>

  <rect x="304" y="164" width="308" height="44" rx="10" fill="${SURFACE_CARD}" stroke="rgba(16, 185, 129, 0.45)" stroke-width="1.1"/>
  <text x="320" y="190" fill="${TEXT_1}" font-size="11.5" font-weight="600" font-family="system-ui, sans-serif">${w3}</text>
  <rect x="524" y="175" width="76" height="22" rx="11" fill="rgba(16, 185, 129, 0.14)"/>
  <text x="562" y="189.5" text-anchor="middle" fill="#059669" font-size="10" font-weight="600" font-family="system-ui, sans-serif">✓ ${w3State}</text>

  <rect x="26" y="222" width="586" height="40" rx="11" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="319" y="246" text-anchor="middle" fill="${TEXT_2}" font-size="11" font-family="system-ui, sans-serif">⏱ ${trig}</text>
</svg>`
}

/** Return localized showcase illustrations for one curated extension. */
export function extensionIllustrations(name: Extension, locale: IntroLocale): readonly ExtensionIllustration[] {
  const isZh = locale === 'zh'
  switch (name) {
    case 'dsh-orbit':
      return [
        {
          id: 'dispatch',
          label: isZh ? '多 Agent 调度台' : 'Dispatch Console',
          caption: isZh
            ? 'Router 按职责与策略并行派发任务给 DSH 与外部 Harness，自动跟踪进度、独立复核验收并响应定时/条件/邮箱触发器。'
            : 'The Router dispatches tasks across DSH and external Harnesses by duty and strategy, streams live progress, verifies outputs, and reacts to schedules, rules, or mail triggers.',
          svg: orbitDispatchSvg(locale),
        },
      ]
    case 'dsh-intelligent-ui':
      return intelligentUiExamples(locale)
    case 'dsh-side-chat':
      return [
        {
          id: 'workspace',
          label: isZh ? '右侧栏预览' : 'Sidebar Preview',
          caption: isZh
            ? '在 DSH 右侧栏直接开启独立侧边对话，自动生成主对话进度摘要与可点击的追问建议。'
            : 'Open an independent conversation in DSH’s right sidebar with AI progress briefings and clickable follow-up chips.',
          svg: sideChatWorkspaceSvg(locale),
        },
        {
          id: 'records',
          label: isZh ? '按需检索机制' : 'Lazy Retrieval',
          caption: isZh
            ? '通过 main_session_records 工具按需查阅主对话（概览 → 搜索 → 精确读取），无需一次性塞满上下文。'
            : 'Uses main_session_records to inspect the main session on demand (overview → search → read) without dumping full history.',
          svg: sideChatLazyRecordsSvg(locale),
        },
      ]
    case 'dsh-smart-titles':
      return [
        {
          id: 'sidebar',
          label: isZh ? '侧栏图标与摘要' : 'Icons & Summaries',
          caption: isZh
            ? '单次轻量模型请求同步产出精炼标题、可搜索摘要与 24×24 单色 SVG 侧栏图标（可按需开关图标）。'
            : 'A single auxiliary LLM request produces a concise title, searchable description, and optional 24×24 monochrome SVG icon.',
          svg: smartTitlesSidebarSvg(locale),
        },
        {
          id: 'rename',
          label: isZh ? '重命名建议弹窗' : 'Rename Suggestions',
          caption: isZh
            ? '打开会话重命名弹窗自动提供 3 个不同视角的候选标题与图标预览，支持一键替换或重新生成。'
            : 'Opening the rename dialog suggests up to three perspective-distinct titles with SVG icon previews and one-click regenerate.',
          svg: smartTitlesRenameSvg(locale),
        },
      ]
    case 'dsh-goal-plus':
      return [
        {
          id: 'dock',
          label: isZh ? '增强目标控制栏' : 'Goal Plus Dock',
          caption: isZh
            ? '输入框上方独立的目标控制栏，支持多行目标与停止条件编辑、跨 Harness 验收模型选择及后台任务策略切换。'
            : 'Dedicated composer dock with multi-line objective & stop-condition editor, cross-Harness verifier model picker, and job controls.',
          svg: goalPlusDockSvg(locale),
        },
        {
          id: 'loop',
          label: isZh ? '让位与验收闭环' : 'Yield & Verifier Loop',
          caption: isZh
            ? '后台任务运行时自动等待不耗轮次；提交完成或每轮结束时唤醒独立隐藏验收助手，未通过则携带具体反馈继续修复。'
            : 'Holds automatically while jobs run without spending rounds, then invokes an independent hidden verifier that either closes or wakes the main session with feedback.',
          svg: goalPlusLoopSvg(locale),
        },
      ]
    case 'dsh-style-plus':
      return [
        {
          id: 'materials',
          label: isZh ? '层级布局与玻璃材质' : 'Layered Frame & Glass',
          caption: isZh
            ? '悬浮层级架构搭配 7 套精选色卡（含 Together 星轨配色）、磨砂/液态玻璃全局材质与左下角事件提醒器。'
            : 'Layered window architecture paired with 7 curated palettes (including Together), Frosted/Liquid glass materials, and left-rail event reminders.',
          svg: stylePlusMaterialSvg(locale),
        },
        {
          id: 'dashboard',
          label: isZh ? '模块化起始页与桌面伙伴' : 'Modular Home & Mascots',
          caption: isZh
            ? 'Bento 起始页看板汇聚用量热力图、费用统计、模型雷达与近期工作，输入框上沿可选小鸽子或小鲸鱼 Deepy 实时互动。'
            : 'Bento start-page widgets display usage heatmaps, cost roll-ups, model radar, and recent threads, with interactive Little Dove or Deepy companions on the composer.',
          svg: stylePlusDashboardSvg(locale),
        },
      ]
  }
}

function stylePlusMaterialSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const title = isZh ? '悬浮层级布局 · 磨砂 / 液态玻璃与多引擎星轨' : 'Layered Frame · Frosted / Liquid Glass & Together Orbits'
  const wsLabel = isZh ? '工作区与会话' : 'Workspaces'
  const tab1 = isZh ? '对话' : 'Chat'
  const tab2 = isZh ? '轨迹' : 'Trace'
  const tab3 = isZh ? '画廊' : 'Gallery'
  const userMsg = isZh ? '已自动切换 Together 星轨主题与磨砂材质' : 'Together constellation & frosted glass active'
  const aiMsg = isZh ? '引擎徽标与环境光晕随当前选择的 Harness 实时联动。' : 'Hero badge & ambient glow adapt to the active Harness.'
  const reminderBadge = isZh ? '事件提醒 · 2' : 'Reminders · 2'

  return `<svg viewBox="0 0 640 300" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}">
  <defs>
    <linearGradient id="sp-accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#6366F1"/>
      <stop offset="100%" stop-color="#8B5CF6"/>
    </linearGradient>
    <radialGradient id="sp-glow" cx="65%" cy="48%" r="54%">
      <stop offset="0%" stop-color="#6366F1" stop-opacity="0.16"/>
      <stop offset="60%" stop-color="#8B5CF6" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#6366F1" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="4" y="4" width="632" height="292" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <rect x="14" y="14" width="40" height="272" rx="11" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <circle cx="34" cy="34" r="8" fill="url(#sp-accent)"/>
  <circle cx="34" cy="64" r="5" fill="${TEXT_3}" opacity="0.45"/>
  <circle cx="34" cy="90" r="5" fill="${TEXT_3}" opacity="0.35"/>
  <rect x="23" y="236" width="22" height="22" rx="7" fill="rgba(16, 185, 129, 0.16)" stroke="#10B981" stroke-width="1"/>
  <circle cx="42" cy="238" r="4.5" fill="#10B981"/>

  <rect x="62" y="14" width="144" height="272" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="76" y="36" fill="${TEXT_2}" font-size="11" font-weight="600" font-family="system-ui, sans-serif">${wsLabel}</text>
  <rect x="74" y="50" width="120" height="26" rx="7" fill="rgba(99, 102, 241, 0.14)"/>
  <circle cx="85" cy="63" r="3.5" fill="#6366F1"/>
  <rect x="95" y="60" width="84" height="6" rx="3" fill="${TEXT_1}" opacity="0.78"/>
  <rect x="74" y="84" width="120" height="24" rx="7" fill="${SURFACE_SUB}"/>
  <rect x="88" y="93" width="76" height="5" rx="2.5" fill="${TEXT_3}" opacity="0.5"/>
  <rect x="74" y="218" width="120" height="26" rx="8" fill="rgba(16, 185, 129, 0.11)" stroke="rgba(16, 185, 129, 0.36)"/>
  <text x="134" y="235" text-anchor="middle" fill="#10B981" font-size="10" font-weight="600" font-family="system-ui, sans-serif">${reminderBadge}</text>

  <rect x="214" y="14" width="412" height="272" rx="14" fill="${SURFACE_CARD}" stroke="url(#sp-accent)" stroke-width="1.3"/>
  <rect x="215" y="15" width="410" height="270" rx="13" fill="url(#sp-glow)"/>
  <ellipse cx="426" cy="148" rx="158" ry="68" transform="rotate(-16 426 148)" fill="none" stroke="#6366F1" stroke-opacity="0.24" stroke-width="1.1"/>
  <ellipse cx="426" cy="148" rx="126" ry="52" transform="rotate(19 426 148)" fill="none" stroke="#8B5CF6" stroke-opacity="0.22" stroke-width="1"/>
  <circle cx="552" cy="112" r="4.5" fill="#10B981"/>
  <circle cx="308" cy="186" r="4" fill="#D97757"/>
  <circle cx="486" cy="196" r="4" fill="#38BDF8"/>

  <rect x="352" y="24" width="136" height="24" rx="12" fill="${SURFACE_SUB}" stroke="${BORDER_1}"/>
  <text x="377" y="40" text-anchor="middle" fill="${TEXT_1}" font-size="10" font-weight="600" font-family="system-ui, sans-serif">${tab1}</text>
  <text x="420" y="40" text-anchor="middle" fill="${TEXT_3}" font-size="10" font-family="system-ui, sans-serif">${tab2}</text>
  <text x="463" y="40" text-anchor="middle" fill="${TEXT_3}" font-size="10" font-family="system-ui, sans-serif">${tab3}</text>

  <rect x="336" y="66" width="270" height="36" rx="18" fill="rgba(99, 102, 241, 0.16)" stroke="rgba(99, 102, 241, 0.45)" stroke-width="1.1"/>
  <text x="471" y="88" text-anchor="middle" fill="${TEXT_1}" font-size="10.5" font-weight="500" font-family="system-ui, sans-serif">${userMsg}</text>

  <rect x="236" y="116" width="352" height="58" rx="12" fill="${SURFACE_SUB}" stroke="${BORDER_2}"/>
  <text x="252" y="140" fill="${TEXT_1}" font-size="11" font-weight="600" font-family="system-ui, sans-serif">Together · Style Plus</text>
  <text x="252" y="159" fill="${TEXT_2}" font-size="10.5" font-family="system-ui, sans-serif">${aiMsg}</text>

  <g transform="translate(240, 192)">
    <circle cx="12" cy="10" r="7" fill="#4D6BFE"/>
    <circle cx="32" cy="10" r="7" fill="#0D9488"/>
    <circle cx="52" cy="10" r="7" fill="#7C5CFF"/>
    <circle cx="72" cy="10" r="7" fill="#D97706"/>
    <circle cx="92" cy="10" r="7" fill="#10B981"/>
    <circle cx="112" cy="10" r="7" fill="#E11D74"/>
    <circle cx="132" cy="10" r="8.5" fill="#6366F1" stroke="#FFFFFF" stroke-width="1.5"/>
  </g>

  <rect x="236" y="224" width="370" height="44" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_2}"/>
  <rect x="250" y="241" width="176" height="6" rx="3" fill="${TEXT_3}" opacity="0.42"/>
  <circle cx="584" cy="246" r="11" fill="url(#sp-accent)"/>
</svg>`
}

function stylePlusDashboardSvg(locale: IntroLocale): string {
  const isZh = locale === 'zh'
  const title = isZh ? 'Bento 起始页看板 · 用量热力图、近期会话与桌面伙伴' : 'Bento Start Dashboard · Usage Heatmap, Recent Work & Mascots'
  const card1 = isZh ? '30 天 Token 热力与费用' : '30-Day Token Heatmap & Cost'
  const card2 = isZh ? '多引擎模型用量占比' : 'Cross-Harness Model Share'
  const card3 = isZh ? '近期工作与一键引用' : 'Recent Work & @ Reference'
  const lyric = isZh ? '♫ 桌面伙伴实时响应工作与音乐律动' : '♫ Live mascot reacts to turns & lyrics'

  return `<svg viewBox="0 0 640 260" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${title}">
  <rect x="4" y="4" width="632" height="252" rx="16" fill="${SURFACE_OUTER}" stroke="${BORDER_2}" stroke-width="1.2"/>
  <text x="26" y="34" fill="${TEXT_1}" font-size="12.5" font-weight="600" font-family="system-ui, sans-serif">${title}</text>

  <rect x="24" y="50" width="190" height="122" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="38" y="72" fill="${TEXT_2}" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">${card1}</text>
  <text x="38" y="96" fill="#6366F1" font-size="17" font-weight="700" font-family="ui-monospace, monospace">12.4M</text>
  <g transform="translate(38, 112)">
    <rect x="0" y="0" width="12" height="12" rx="3" fill="rgba(99,102,241,0.18)"/>
    <rect x="16" y="0" width="12" height="12" rx="3" fill="rgba(99,102,241,0.38)"/>
    <rect x="32" y="0" width="12" height="12" rx="3" fill="rgba(99,102,241,0.72)"/>
    <rect x="48" y="0" width="12" height="12" rx="3" fill="#6366F1"/>
    <rect x="64" y="0" width="12" height="12" rx="3" fill="rgba(99,102,241,0.52)"/>
    <rect x="80" y="0" width="12" height="12" rx="3" fill="rgba(99,102,241,0.28)"/>
    <rect x="96" y="0" width="12" height="12" rx="3" fill="rgba(99,102,241,0.85)"/>
    <rect x="112" y="0" width="12" height="12" rx="3" fill="#6366F1"/>
    <rect x="0" y="16" width="12" height="12" rx="3" fill="rgba(99,102,241,0.44)"/>
    <rect x="16" y="16" width="12" height="12" rx="3" fill="#6366F1"/>
    <rect x="32" y="16" width="12" height="12" rx="3" fill="rgba(99,102,241,0.24)"/>
    <rect x="48" y="16" width="12" height="12" rx="3" fill="rgba(99,102,241,0.62)"/>
    <rect x="64" y="16" width="12" height="12" rx="3" fill="#6366F1"/>
    <rect x="80" y="16" width="12" height="12" rx="3" fill="rgba(99,102,241,0.48)"/>
    <rect x="96" y="16" width="12" height="12" rx="3" fill="rgba(99,102,241,0.32)"/>
    <rect x="112" y="16" width="12" height="12" rx="3" fill="rgba(99,102,241,0.78)"/>
  </g>

  <rect x="226" y="50" width="188" height="122" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="240" y="72" fill="${TEXT_2}" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">${card2}</text>
  <rect x="240" y="90" width="152" height="10" rx="5" fill="rgba(77,107,254,0.22)"/>
  <rect x="240" y="90" width="112" height="10" rx="5" fill="#4D6BFE"/>
  <rect x="240" y="112" width="152" height="10" rx="5" fill="rgba(16,185,129,0.2)"/>
  <rect x="240" y="112" width="86" height="10" rx="5" fill="#10B981"/>
  <rect x="240" y="134" width="152" height="10" rx="5" fill="rgba(217,119,87,0.2)"/>
  <rect x="240" y="134" width="64" height="10" rx="5" fill="#D97757"/>

  <rect x="426" y="50" width="190" height="122" rx="12" fill="${SURFACE_CARD}" stroke="${BORDER_1}"/>
  <text x="440" y="72" fill="${TEXT_2}" font-size="10.5" font-weight="600" font-family="system-ui, sans-serif">${card3}</text>
  <rect x="440" y="86" width="162" height="24" rx="7" fill="${SURFACE_SUB}"/>
  <circle cx="452" cy="98" r="3.5" fill="#10B981"/>
  <rect x="462" y="95" width="112" height="6" rx="3" fill="${TEXT_1}" opacity="0.72"/>
  <rect x="440" y="118" width="162" height="24" rx="7" fill="${SURFACE_SUB}"/>
  <circle cx="452" cy="130" r="3.5" fill="#6366F1"/>
  <rect x="462" y="127" width="96" height="6" rx="3" fill="${TEXT_2}" opacity="0.6"/>

  <rect x="116" y="190" width="408" height="46" rx="14" fill="${SURFACE_CARD}" stroke="#6366F1" stroke-width="1.2"/>
  <text x="136" y="217" fill="${TEXT_2}" font-size="10.5" font-family="system-ui, sans-serif">${lyric}</text>
  <circle cx="486" cy="184" r="14" fill="#6366F1"/>
  <circle cx="481" cy="182" r="2" fill="#FFFFFF"/>
  <circle cx="491" cy="182" r="2" fill="#FFFFFF"/>
  <path d="M482 188q4 3 8 0" stroke="#FFFFFF" stroke-width="1.5" fill="none" stroke-linecap="round"/>
</svg>`
}
