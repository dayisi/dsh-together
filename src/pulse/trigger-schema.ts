/** Local, user-owned trigger definitions. Credentials and change cursors are never part of a public rule. */
import { z } from 'zod'

const field = z.string().trim().min(1)
const provider = z.enum(['gmail', 'outlook', 'imap'])
export const triggerSpec = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('timer'), cron: field.max(100), zone: field.max(80) }),
  z.strictObject({ kind: z.literal('program'), script: field.max(512) }),
  z.strictObject({ kind: z.literal('mail'), provider, from: field.max(254).optional(), subject: field.max(160).optional() }),
])
export type TriggerSpec = z.infer<typeof triggerSpec>
export const createTrigger = z.strictObject({ op: z.literal('create_trigger'), id: z.uuid(), name: field.max(60),
  project: field.max(256).optional(), instruction: field.max(500), spec: triggerSpec, mode: z.enum(['notify', 'confirm', 'plan', 'work']) })
export type CreateTrigger = z.infer<typeof createTrigger>
export const bindMailbox = z.strictObject({ op: z.literal('bind_mailbox'), id: z.uuid(), connection: z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('imap'), host: z.hostname(), port: z.number().int().min(1).max(65535),
    user: field.max(254), password: z.string().min(1).max(1024) }),
  z.strictObject({ provider: z.enum(['gmail', 'outlook']), clientId: field.max(512), clientSecret: field.max(512).optional() }),
]) })
export type MailBinding = z.infer<typeof bindMailbox>
export const triggerHealth = z.enum(['unbound', 'authorizing', 'auth', 'connection', 'cursor', 'invalid', 'routing', 'workspace'])
export type TriggerHealth = z.infer<typeof triggerHealth>
