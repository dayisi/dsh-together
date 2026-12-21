/** Per-binding OAuth flow. Never expose the PKCE verifier, token responses or account secrets to the UI. */
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { z } from 'zod'
import { MailError, type OAuth } from './mail-sync.ts'

const microsoft = 'https://login.microsoftonline.com/common/oauth2/v2.0'
const endpoints = {
  gmail: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/gmail.metadata' },
  outlook: { authorize: `${microsoft}/authorize`, token: `${microsoft}/token`, scope: 'offline_access https://graph.microsoft.com/Mail.ReadBasic' },
}
const grant = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), expires_in: z.number().positive().optional() })
export type Authorized = OAuth & { refresh: string; access: string; expires: number }

async function exchange(app: OAuth, body: Record<string, string>, signal: AbortSignal): Promise<Authorized> {
  const payload = new URLSearchParams({ ...body, client_id: app.clientId })
  if (app.provider === 'gmail' && app.clientSecret) payload.set('client_secret', app.clientSecret)
  const response = await fetch(endpoints[app.provider].token, { method: 'POST', body: payload, redirect: 'error', signal })
  if (!response.ok) throw new MailError(response.status === 400 || response.status === 401 ? 'auth' : 'connection')
  const data = grant.parse(await response.json())
  const refresh = data.refresh_token ?? body.refresh_token
  if (!refresh) throw new MailError('auth')
  return { ...app, access: data.access_token, refresh, expires: Date.now() + (data.expires_in ?? 3600) * 1000 }
}

/** @param account Stored grant. @param signal Poll deadline. @returns Current or atomically replaceable rotated grant. */
export async function refreshed(account: Authorized, signal: AbortSignal) {
  if (account.expires > Date.now() + 60000) return account
  return exchange(account, { grant_type: 'refresh_token', refresh_token: account.refresh }, signal)
}

/** @param app Desktop OAuth application. @param signal User cancellation, deadline or plugin shutdown. @returns Consent URL and one pending token exchange. */
export async function authorize(app: OAuth, signal: AbortSignal) {
  signal.throwIfAborted()
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const server = createServer({ requestTimeout: 8000, headersTimeout: 8000 })
  server.maxConnections = 8
  const close = () => { server.close(); server.closeAllConnections() }
  const listening = once(server, 'listening', { signal })
  server.listen({ host: '127.0.0.1', port: 0, signal })
  try { await listening } catch (error) { close(); throw error }
  const address = server.address()
  if (!address || typeof address === 'string') { close(); throw new MailError('connection') }
  // Microsoft matches ephemeral native redirect ports on localhost. The listener stays IPv4 loopback only.
  const host = `${app.provider === 'outlook' ? 'localhost' : '127.0.0.1'}:${address.port}`
  const redirect = `http://${host}/`
  const api = endpoints[app.provider]
  const query = new URLSearchParams({ response_type: 'code', client_id: app.clientId, redirect_uri: redirect, scope: api.scope,
    state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'consent' })
  if (app.provider === 'gmail') query.set('access_type', 'offline')
  const callback = new Promise<string>((resolve, reject) => {
    const abort = () => reject(new MailError('auth'))
    signal.addEventListener('abort', abort, { once: true })
    server.once('close', () => { signal.removeEventListener('abort', abort); abort() })
    server.on('error', abort)
    if (signal.aborted) abort()
    let used = false
    server.on('request', (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      const params = new URLSearchParams(req.url?.slice(2))
      if (used || req.method !== 'GET' || req.headers.host !== host || !req.url?.startsWith('/?') || params.get('state') !== state) {
        res.writeHead(400).end('Invalid authorization callback.'); return
      }
      used = true
      const code = params.get('code')
      res.setHeader('Connection', 'close')
      res.end('请返回 Orbit 查看邮箱连接状态。Return to Orbit to check connection status.', () => {
        if (code && !params.has('error')) resolve(code)
        else abort()
      })
    })
  })
  return { url: `${api.authorize}?${query}`, result: callback.finally(close).then(code => exchange(app, {
    code, grant_type: 'authorization_code', code_verifier: verifier, redirect_uri: redirect,
  }, signal)) }
}
