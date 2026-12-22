/**
 * Unit tests for user-facing localized approval prompt formatting.
 */

import { describe, expect, it } from 'vitest'
import { formatApprovalReason } from '../src/approval-copy.ts'

describe('formatApprovalReason', () => {
  it('replaces ZCode generic side-effect boilerplate with readable localized copy', () => {
    expect(formatApprovalReason({
      locale: 'zh',
      harness: 'zcode',
      toolName: 'Bash',
      arguments: { command: 'pnpm test' },
      rawReason: 'Tool has side effects and requires approval',
    })).toBe('ZCode 请求运行命令：pnpm test')

    expect(formatApprovalReason({
      locale: 'en',
      harness: 'zcode',
      toolName: 'Bash',
      arguments: { command: 'pnpm test' },
      rawReason: 'Tool has side effects and requires approval',
    })).toBe('ZCode requests to run command: pnpm test')

    expect(formatApprovalReason({
      locale: 'zh',
      harness: 'zcode',
      toolName: 'Write',
      arguments: { file_path: '/etc/hosts' },
      rawReason: 'Tool has side effects and requires approval',
    })).toBe('ZCode 请求写入文件：/etc/hosts')
  })

  it('formats ACP, Claude, Codex, and DSH shared tools in Chinese and English', () => {
    expect(formatApprovalReason({
      locale: 'zh',
      harness: 'antigravity',
      toolName: 'Edit',
      arguments: { path: '../outside.txt' },
    })).toBe('Antigravity 请求编辑文件：../outside.txt')

    expect(formatApprovalReason({
      locale: 'en',
      harness: 'claude',
      toolName: 'WebFetch',
      arguments: { url: 'https://example.com' },
    })).toBe('Claude Code requests to fetch URL: https://example.com')

    expect(formatApprovalReason({
      locale: 'zh',
      harness: 'codex',
      toolName: 'codex.command_execution',
      arguments: { command: 'git push' },
    })).toBe('Codex 请求运行命令：git push')

    expect(formatApprovalReason({
      locale: 'zh',
      toolName: 'mcp__dsh_federated__dsh_notes_write',
    })).toBe('请求使用工具「重写笔记」')

    expect(formatApprovalReason({
      locale: 'en',
      toolName: 'mcp__dsh_federated__dsh_notes_write',
    })).toBe('Request to use tool "Rewrite notes"')

    expect(formatApprovalReason({
      locale: 'zh',
      harness: 'zcode',
      toolName: 'mcp__github__create_issue',
      arguments: { title: 'Fix bug' },
      rawReason: 'Tool has side effects and requires approval',
    })).toBe('ZCode 请求使用工具「github/create_issue」：Fix bug')
  })

  it('preserves genuinely informative custom reasons while discarding generic boilerplate', () => {
    expect(formatApprovalReason({
      locale: 'zh',
      harness: 'claude',
      toolName: 'Bash',
      arguments: { command: 'curl https://api.example.com' },
      rawReason: 'Network access outside sandbox',
    })).toBe('Claude Code 请求运行命令：curl https://api.example.com（Network access outside sandbox）')

    expect(formatApprovalReason({
      locale: 'en',
      toolName: 'web_fetch',
      arguments: { url: 'https://example.com' },
      rawReason: 'a gated web_fetch call is about to run',
    })).toBe('Request to fetch URL: https://example.com')
  })
})
