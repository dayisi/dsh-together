/** Optional DSH management Remote; each operation resolves the currently mounted services. */
import type { ReactNode } from 'react'
import { PLUGIN_PACKAGE_NAME, pluginReleaseSchema, pluginUpdateState } from '../plugin-update-contract.ts'
import type { ExtensionSettingsSource, TogetherExtensionSettingsOwnerProps } from './extension-settings-contract.ts'

export const extensions = ['dsh-orbit', 'dsh-side-chat', 'dsh-smart-titles', 'dsh-goal-plus', 'dsh-intelligent-ui', 'dsh-style-plus'] as const
export type Extension = typeof extensions[number]
type Reply<T> = Promise<{ ok: true; value: T } | { ok: false; error: { message: string } }>
const published = {
  'dsh-orbit': '@harness-together/orbit',
  'dsh-side-chat': '@harness-together/side-chat',
  'dsh-smart-titles': '@harness-together/smart-titles',
  'dsh-goal-plus': '@harness-together/goal-plus',
  'dsh-intelligent-ui': '@harness-together/intelligent-ui',
  'dsh-style-plus': '@harness-together/style-plus',
} as const

/** Return the published npm package name for a curated Harness Together extension. */
export function publishedPackageName(name: Extension): string {
  return published[name]
}

/** Return whether a curated extension is gated behind the Experimental features switch. */
export function isExperimentalExtension(name: Extension): boolean {
  return name === 'dsh-orbit'
}
export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org/'
const npmRegistry = OFFICIAL_NPM_REGISTRY
const npmMirror = 'https://registry.npmmirror.com/'
interface Bundle {
  name: string; enabled: boolean; version?: string; source?: string; update?: 'registry' | 'git'
  readOnlyReason?: string; error?: { code: string; diagnostic?: string }
}
interface Change { application: string; error?: { code: string; diagnostic?: string } }
interface Version { version: string; bundle: boolean; prerelease: boolean; incompatible?: object; deprecated?: string }
type VersionList = { status: 'refused'; reason: string } | { status: 'listed'; registry: string | null; installed: string; versions: Version[] }
interface UpdateReply { from?: string; to?: string; step?: string; result: Change; restore?: Change }
interface Manager {
  listBundles(options?: { readonly names?: readonly string[] }): Reply<Bundle[]>
  setBundleEnabled?(name: string, enabled: boolean): Reply<Change>
  inspect?(spec: string, options: object, signal: AbortSignal): Reply<{ status: string; problem?: string; reason?: string; registry?: string | null; kind?: string; name?: string; version?: string; bundle?: boolean; description?: string }>
  installBundle?(spec: string, options: { registry?: string; saveExact?: boolean; enabled: boolean; requestId: string; expected?: { name: string; version: string } }): Reply<Change>
  listVersions?(name: string, options: { registry?: string | null }): Reply<VersionList>
  updateBundle?(name: string, version: string, options: { registry: string | null; requestId: string }): Reply<UpdateReply>
}
interface Inventory { list(): Reply<{ managementAvailable: boolean }> }
export interface ExtensionActions {
  loadExtensions?: () => Promise<{ manager: Manager; bundles: Bundle[] }>
  openPlugins?: () => void
  openPluginBundle?: (packageName: string) => void
  extensionSettings?: ExtensionSettingsSource
  renderExtensionSettings?: (entryKey: string, owner: TogetherExtensionSettingsOwnerProps) => ReactNode
}
async function unwrap<T>(answer: Reply<T>) {
  const result = await answer
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/** Call `pluginManager.listBundles` across DSH 0.2.2 (0 args) and 0.3.0+ (1 optional options arg). */
async function callListBundles(manager: Manager): Promise<Bundle[]> {
  try {
    return await unwrap(manager.listBundles({}))
  } catch (error) {
    if (error instanceof Error && /expected 0 argument/u.test(error.message)) {
      return await unwrap(manager.listBundles())
    }
    throw error
  }
}

/** Read optional namespaces without making plugin management a startup dependency. */
export async function listExtensions(get: (key: string) => unknown) {
  const inventory = get('remote.pluginInventory') as Inventory | undefined
  if (inventory && !(await unwrap(inventory.list())).managementAvailable) throw new Error('management-unavailable')
  const manager = get('remote.pluginManager') as Manager | undefined
  if (!manager?.listBundles) throw new Error('remote.pluginManager')
  return { manager, bundles: await callListBundles(manager) }
}

/** Prefer scoped releases. Unscoped registry packages belong to other publishers. */
export function findExtension(bundles: readonly Bundle[], name: Extension) {
  return bundles.find(item => item.name === published[name]) ?? bundles.find(item => item.name === name && !item.update && /^(link:|file:|\/|[A-Za-z]:[\\/])/u.test(item.source ?? ''))
}

export type Plan = { name: Extension; packageName: string; version: string } & (
  { kind: 'install'; spec: string; registry?: string; description?: string } |
  { kind: 'update'; registry: string | null; installed: string; source: string | undefined })

/** Inspect the scoped package and pin the version shown to the user. */
export async function inspectPublished(manager: Manager, name: Extension, signal: AbortSignal): Promise<Plan> {
  const packageName = published[name]
  if (!manager.inspect) throw new Error('management-unavailable')
  const first = await unwrap(manager.inspect(packageName, { registry: npmRegistry }, signal))
  const info = first.status === 'refused' && first.problem === 'network' && !signal.aborted
    ? await unwrap(manager.inspect(packageName, { registry: npmMirror }, signal)) : first
  const registry = info.registry?.replace(/\/?$/u, '/')
  if (info.status !== 'accepted' || info.kind !== 'registry' || !info.bundle || info.name !== packageName || !info.version || !/^\d+\.\d+\.\d+$/u.test(info.version) || (registry !== npmRegistry && registry !== npmMirror)) {
    throw new Error(info.reason ?? `expected ${packageName}`)
  }
  return { name, packageName, kind: 'install', spec: `${packageName}@${info.version}`, registry, version: info.version, ...(info.description && { description: info.description }) }
}

/** Local directories can contain a legacy or scoped build. */
export async function inspectLocal(manager: Manager, name: Extension, path: string, signal: AbortSignal): Promise<Plan> {
  const spec = path.trim()
  if (!manager.inspect || !/^(?:\/|[A-Za-z]:[\\/])/u.test(spec)) throw new Error('absolute-path-required')
  const info = await unwrap(manager.inspect(spec, {}, signal))
  if (info.status !== 'accepted' || info.kind !== 'path' || !info.bundle || (info.name !== name && info.name !== published[name]) || !info.version) {
    throw new Error(info.reason ?? `expected ${name}`)
  }
  return { name, packageName: info.name, kind: 'install', spec, version: info.version, ...(info.description && { description: info.description }) }
}

/** Select a stable compatible release only for a registry installation identified by DSH. */
export async function checkUpdate(manager: Manager, name: Extension, bundle: Bundle): Promise<Plan | undefined> {
  if (bundle.name !== published[name] || bundle.update !== 'registry' || !manager.listVersions) throw new Error('not-updatable')
  const list = await unwrap(manager.listVersions(bundle.name, {}))
  if (list.status === 'refused') throw new Error(list.reason)
  const next = list.versions.find(v => v.bundle && !v.prerelease && !v.incompatible && v.deprecated === undefined)
  if (!next) return
  return { name, packageName: bundle.name, kind: 'update', version: next.version, registry: list.registry, installed: list.installed, source: bundle.source }
}

/** Recheck the profile before applying a confirmed operation. */
export async function applyExtension(load: ExtensionActions['loadExtensions'], action: Plan | { kind: 'toggle'; name: Extension; packageName: string; enabled: boolean }) {
  if (!load) throw new Error('management-unavailable')
  const { manager, bundles } = await load()
  const name = action.packageName
  const current = findExtension(bundles, action.name)
  if (current && current.name !== name) throw new Error('profile-changed')
  let change: Change
  if (action.kind === 'toggle' && current && !current.readOnlyReason && manager.setBundleEnabled) {
    change = await unwrap(manager.setBundleEnabled(name, action.enabled))
  } else if (action.kind === 'install' && !current && !bundles.some(item => item.name === name) && manager.installBundle) {
    // Omit `expected` (matching DSH's official Plugin Manager UI): DSH's `expected` guard
    // rolls back the install with `unexpected-package` whenever `pnpm add` reconciles any
    // unrelated direct dependency in the profile, causing the first install to fail and the
    // second install (after rollback's repair `pnpm install`) to succeed. Registry specs are
    // already pinned to an exact version with `saveExact: true`, and DSH still validates the
    // installed bundle manifest, compatibility, and overlay patches.
    change = await unwrap(manager.installBundle(action.spec, { ...(action.registry && { registry: action.registry, saveExact: true }), enabled: false, requestId: crypto.randomUUID() }))
  } else if (action.kind === 'update' && name === published[action.name] && current?.update === 'registry' && !current.readOnlyReason && current.version === action.installed && current.source === action.source && manager.updateBundle) {
    change = (await unwrap(manager.updateBundle(name, action.version, { registry: action.registry, requestId: crypto.randomUUID() }))).result
  } else throw new Error('profile-changed')
  if (change.application !== 'applied' && change.application !== 'restart-required') throw new Error(change.error?.diagnostic ?? change.error?.code ?? change.application)
  return change.application
}

/** Exact registry update plan for Together itself, delegated to DSH's host plugin manager. */
export interface SelfUpdatePlan {
  readonly packageName: string
  readonly version: string
  readonly installed: string
  readonly registry: string | null
  readonly source: string | undefined
}

/** Host-verified self-update eligibility and target state. */
export type SelfUpdateCheck =
  | { readonly kind: 'ready'; readonly plan: SelfUpdatePlan }
  | { readonly kind: 'restart-pending'; readonly version: string }
  | { readonly kind: 'incompatible'; readonly version: string }
  | { readonly kind: 'current'; readonly installed: string }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'unavailable'; readonly reason?: string }

/** Result of delegating Together's self-update to `remote.pluginManager.updateBundle`. */
export type SelfUpdateOutcome =
  | { readonly status: 'applied'; readonly version: string }
  | { readonly status: 'restart-required'; readonly version: string }
  | { readonly status: 'failed'; readonly detail: string; readonly restoredFrom?: string }

function isNewerStable(current: string, candidate: string | undefined): candidate is string {
  if (!candidate || !pluginReleaseSchema.safeParse({ tag: candidate }).success) return false
  return pluginUpdateState(current, candidate) === 'available'
}

/**
 * Inspect whether Together itself can be updated through DSH's host plugin manager.
 * Queries official npm first to bypass mirror lag and `installedFrom` stickiness,
 * falling back to the user's configured registry plan if direct npmjs.org is refused.
 * @param load - On-demand loader for `remote.pluginManager` and profile bundles.
 * @param currentVersion - The running bundle's built version.
 * @returns Host-checked update readiness, compatibility, or non-registry reason.
 */
export async function checkSelfUpdate(
  load: NonNullable<ExtensionActions['loadExtensions']>,
  currentVersion: string,
): Promise<SelfUpdateCheck> {
  let loaded: Awaited<ReturnType<NonNullable<ExtensionActions['loadExtensions']>>>
  try { loaded = await load() }
  catch (error) { return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) } }
  const { manager, bundles } = loaded
  const bundle = bundles.find(item => item.name === PLUGIN_PACKAGE_NAME)
  if (!bundle) return { kind: 'unsupported' }
  if (isNewerStable(currentVersion, bundle.version)) return { kind: 'restart-pending', version: bundle.version }
  if (bundle.update !== 'registry' || bundle.readOnlyReason || !manager.listVersions || !manager.updateBundle) {
    return { kind: 'unsupported' }
  }
  let list: VersionList
  try {
    const primary = await unwrap(manager.listVersions(bundle.name, { registry: npmRegistry })).catch(() => undefined)
    list = primary?.status === 'listed' ? primary : await unwrap(manager.listVersions(bundle.name, {}))
  } catch (error) {
    return { kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) }
  }
  if (list.status === 'refused') return { kind: 'unavailable', reason: list.reason }
  if (isNewerStable(currentVersion, list.installed)) return { kind: 'restart-pending', version: list.installed }
  const next = list.versions.find(v => v.bundle && !v.prerelease && !v.incompatible && v.deprecated === undefined)
  if (next) {
    return {
      kind: 'ready',
      plan: {
        packageName: bundle.name,
        version: next.version,
        installed: list.installed,
        registry: list.registry,
        source: bundle.source,
      },
    }
  }
  const incompatible = list.versions.find(v => v.bundle && !v.prerelease && v.incompatible !== undefined && v.deprecated === undefined)
  if (incompatible) return { kind: 'incompatible', version: incompatible.version }
  return { kind: 'current', installed: list.installed }
}

/**
 * Reverify the installed bundle and delegate Together's update to DSH's host plugin manager.
 * Passing an exact version bypasses pnpm's default non-strict minimumReleaseAge downgrade while
 * preserving DSH's file locking, compatibility checks, and automatic rollback on failure.
 * @param load - On-demand loader for `remote.pluginManager` and profile bundles.
 * @param plan - Verified update target produced by {@link checkSelfUpdate}.
 * @returns Applied/restart status or failure details including automatic rollback info.
 */
export async function applySelfUpdate(
  load: ExtensionActions['loadExtensions'],
  plan: SelfUpdatePlan,
): Promise<SelfUpdateOutcome> {
  if (!load) throw new Error('management-unavailable')
  const { manager, bundles } = await load()
  const current = bundles.find(item => item.name === plan.packageName)
  if (
    plan.packageName !== PLUGIN_PACKAGE_NAME
    || current?.update !== 'registry'
    || current.readOnlyReason
    || current.version !== plan.installed
    || current.source !== plan.source
    || !manager.updateBundle
  ) {
    throw new Error('profile-changed')
  }
  const outcome = await unwrap(manager.updateBundle(plan.packageName, plan.version, {
    registry: plan.registry,
    requestId: crypto.randomUUID(),
  }))
  if (outcome.result.application === 'applied' || outcome.result.application === 'restart-required') {
    return { status: outcome.result.application, version: plan.version }
  }
  const detail = outcome.result.error?.diagnostic ?? outcome.result.error?.code ?? outcome.result.application
  const restored = outcome.restore?.application === 'applied' || outcome.restore?.application === 'restart-required'
  return {
    status: 'failed',
    detail,
    ...(restored ? { restoredFrom: outcome.from || plan.installed } : {}),
  }
}
