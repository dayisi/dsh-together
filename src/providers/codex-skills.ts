/** Codex owns which skills are enabled in the current account and workspace. */
import { isAbsolute, resolve } from 'node:path'
import type { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import { z } from 'zod'

const entry = z.object({ cwd: z.string(), skills: z.array(z.unknown()) })
const skill = z.object({
  name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,127}$/u),
  path: z.string().refine(isAbsolute), enabled: z.boolean().optional(),
  description: z.string().nullish(), shortDescription: z.string().nullish(),
  interface: z.object({ shortDescription: z.string().nullish() }).nullish(),
})

/** @returns Only skills from the requested workspace. Ambiguous names cannot be selected by name. */
export function codexSkills(result: unknown, cwd: string) {
  const entries = z.object({ data: z.array(z.unknown()) }).parse(result).data
  const rows = new Map<string, { name: string; description: string; path: string } | null>()
  for (const raw of entries) {
    const group = entry.safeParse(raw)
    if (!group.success || !isAbsolute(group.data.cwd) || resolve(group.data.cwd) !== resolve(cwd)) continue
    for (const value of group.data.skills) {
      const parsed = skill.safeParse(value)
      if (!parsed.success || parsed.data.enabled === false) continue
      const { name, path, ...info } = parsed.data
      const description = (info.interface?.shortDescription || info.shortDescription || info.description || '')
        .replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 240)
      if (rows.has(name) && rows.get(name)?.path !== path) rows.set(name, null)
      else rows.set(name, { name, path, description })
    }
  }
  return [...rows.values()].filter(row => row !== null)
}

/** @returns The native input for a leading $skill, resolved by this turn's server, never a client path. */
export async function codexSkillInput(transport: JsonRpcLineTransport, cwd: string, text: string, signal: AbortSignal) {
  const name = /^\s*\$([a-zA-Z0-9][a-zA-Z0-9:._-]{0,127})(?=\s|$)/u.exec(text)?.[1]
  if (!name) return []
  try {
    const result = await transport.request('skills/list', { cwds: [cwd] }, AbortSignal.any([signal, AbortSignal.timeout(5000)]))
    const match = codexSkills(result, cwd).find(row => row.name === name)
    return match ? [{ type: 'skill', name, path: match.path }] : []
  } catch (error) {
    // Older app servers still accept the original literal $name as text.
    signal.throwIfAborted()
    return []
  }
}
