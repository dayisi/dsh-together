import { expect, it, vi } from 'vitest'
import {
  OFFICIAL_NPM_REGISTRY, applyExtension, applySelfUpdate, checkSelfUpdate, checkUpdate,
  extensions, findExtension, inspectPublished, inspectLocal, listExtensions, publishedPackageName,
} from '../src/client/extension-manager.ts'

const name = 'dsh-side-chat'
const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value })
const bundle = { name, enabled: false, version: '1.0.0', source: 'link:/dev/chat' }
const listBundles = () => ok([bundle])

it('looks up mounted namespaces on demand and respects unavailable management', async () => {
  const manager = { listBundles: vi.fn(listBundles) }
  const get = (key: string) => key === 'remote.pluginManager' ? manager : undefined
  await expect(listExtensions(get)).resolves.toMatchObject({ bundles: [bundle] })
  await expect(listExtensions(key => get(key) ?? { list: () => ok({ managementAvailable: false }) })).rejects.toThrow('management-unavailable')
  expect(manager.listBundles).toHaveBeenCalledOnce()
  await expect(listExtensions(() => undefined)).rejects.toThrow('remote.pluginManager')
})

it('supports both DSH 0.3.0+ options-taking listBundles and DSH 0.2.2 zero-arg listBundles', async () => {
  const v3ListBundles = vi.fn(async (...args: unknown[]) => {
    if (args.length !== 1) throw new Error(`client api: pluginManager/listBundles expected 1 argument(s), got ${String(args.length)}`)
    return { ok: true as const, value: [bundle] }
  })
  await expect(listExtensions(key => key === 'remote.pluginManager' ? { listBundles: v3ListBundles } : undefined))
    .resolves.toMatchObject({ bundles: [bundle] })
  expect(v3ListBundles).toHaveBeenCalledTimes(1)
  expect(v3ListBundles).toHaveBeenCalledWith({})

  const v2ListBundles = vi.fn(async (...args: unknown[]) => {
    if (args.length !== 0) throw new Error(`client api: pluginManager/listBundles expected 0 argument(s), got ${String(args.length)}`)
    return { ok: true as const, value: [bundle] }
  })
  await expect(listExtensions(key => key === 'remote.pluginManager' ? { listBundles: v2ListBundles } : undefined))
    .resolves.toMatchObject({ bundles: [bundle] })
  expect(v2ListBundles.mock.calls).toEqual([[{}], []])
})

it('retains transport and application errors', async () => {
  await expect(listExtensions(() => ({ list: async () => ({ ok: false, error: { message: 'denied' } }) }))).rejects.toThrow('denied')
  const manager = { listBundles, setBundleEnabled: () => ok({ application: 'failed', error: { code: 'locked' } }) }
  await expect(applyExtension(async () => ({ manager, bundles: [bundle] }), { name, packageName: name, kind: 'toggle', enabled: true })).rejects.toThrow('locked')
})

it('rejects implicit npm installs and checks local metadata before installing disabled', async () => {
  const inspect = vi.fn(async () => ({ ok: true as const, value: { status: 'accepted', name, version: '1.0.0', kind: 'path', bundle: true } }))
  const installBundle = vi.fn(() => ok({ application: 'applied' }))
  const manager = { listBundles, inspect, installBundle }
  const signal = new AbortController().signal
  await expect(inspectLocal(manager, name, name, signal)).rejects.toThrow('absolute-path')
  expect(inspect).not.toHaveBeenCalled()
  await expect(inspectLocal(manager, 'dsh-smart-titles', '/chat', signal)).rejects.toThrow('dsh-smart-titles')
  const plan = await inspectLocal(manager, name, '/chat', signal)
  expect(installBundle).not.toHaveBeenCalled()
  await applyExtension(async () => ({ manager, bundles: [] }), plan)
  expect(installBundle).toHaveBeenCalledWith('/chat', expect.objectContaining({ enabled: false, requestId: expect.any(String) }))
  expect(installBundle.mock.calls[0]?.[1]).not.toHaveProperty('expected')
})

it('filters registry releases and refuses to replace a local link even after a profile change', async () => {
  const stable = { version: '1.1.0', bundle: true, prerelease: false }
  const listVersions = vi.fn(() => ok({ status: 'listed' as const, registry: null, installed: '1.0.0', versions: [
    { ...stable, version: '3.0.0', incompatible: {} }, { ...stable, version: '2.1.0', deprecated: 'old' },
    { ...stable, version: '2.0.0', bundle: false }, { ...stable, version: '1.2.0-beta', prerelease: true }, stable,
  ] }))
  const updateBundle = vi.fn(() => ok({ result: { application: 'restart-required' } }))
  const manager = { listBundles, listVersions, updateBundle }
  await expect(checkUpdate(manager, name, bundle)).rejects.toThrow('not-updatable')
  expect(listVersions).not.toHaveBeenCalled()
  const registry = { ...bundle, name: '@harness-together/side-chat', source: '@harness-together/side-chat', update: 'registry' as const }
  const plan = await checkUpdate(manager, name, registry)
  expect(plan?.version).toBe('1.1.0')
  await expect(applyExtension(async () => ({ manager, bundles: [bundle] }), plan!)).rejects.toThrow('profile-changed')
  expect(updateBundle).not.toHaveBeenCalled()
  await expect(applyExtension(async () => ({ manager, bundles: [registry] }), plan!)).resolves.toBe('restart-required')
})

it('retries an unreachable registry with the approved mirror and keeps the exact inspected source', async () => {
  const registry = 'https://registry.npmmirror.com/'
  const packageName = '@harness-together/side-chat'
  const inspect = vi.fn().mockResolvedValueOnce({ ok: true, value: { status: 'refused', problem: 'network' } }).mockResolvedValueOnce({ ok: true,
    value: { status: 'accepted', name: packageName, version: '0.1.0', kind: 'registry', registry, bundle: true } })
  const plan = await inspectPublished({ listBundles, inspect }, name, new AbortController().signal)
  expect(inspect.mock.calls[1]?.[1]).toEqual({ registry })
  expect(plan).toMatchObject({ registry, spec: `${packageName}@0.1.0` })
})

it('installs the inspected scoped release, never the unrelated unscoped registry package', async () => {
  const packageName = '@harness-together/side-chat'
  const registry = 'https://registry.npmjs.org/'
  const inspect = vi.fn(() => ok({ status: 'accepted', name: packageName, version: '0.1.0', kind: 'registry', registry, bundle: true }))
  const installBundle = vi.fn(() => ok({ application: 'applied' }))
  const manager = { listBundles, inspect, installBundle }
  expect(findExtension([{ ...bundle, source: '^1.0.0', update: 'registry' }], name)).toBeUndefined()
  expect(extensions).toContain('dsh-goal-plus')
  expect(extensions).toContain('dsh-style-plus')
  expect(publishedPackageName('dsh-goal-plus')).toBe('@harness-together/goal-plus')
  expect(publishedPackageName('dsh-style-plus')).toBe('@harness-together/style-plus')
  expect(findExtension([{ name: 'dsh-goal-plus', enabled: true, version: '0.1.1', source: 'link:/dev/goal-plus' }], 'dsh-goal-plus')?.name).toBe('dsh-goal-plus')
  expect(findExtension([{ name: 'dsh-style-plus', enabled: true, version: '0.20.0', source: 'link:/dev/style-plus' }], 'dsh-style-plus')?.name).toBe('dsh-style-plus')
  expect(findExtension([{ name: '@harness-together/style-plus', enabled: true, version: '0.20.0', source: '0.20.0', update: 'registry' }], 'dsh-style-plus')?.name).toBe('@harness-together/style-plus')
  expect(findExtension([{ name: '@harness-together/goal-plus', enabled: true, version: '0.1.1', source: '0.1.1', update: 'registry' }], 'dsh-goal-plus')?.name).toBe('@harness-together/goal-plus')
  const plan = await inspectPublished(manager, name, new AbortController().signal)
  expect(installBundle).not.toHaveBeenCalled()
  await applyExtension(async () => ({ manager, bundles: [] }), plan)
  expect(installBundle).toHaveBeenCalledWith(`${packageName}@0.1.0`, expect.objectContaining({ registry, saveExact: true, enabled: false, requestId: expect.any(String) }))
  expect(installBundle.mock.calls[0]?.[1]).not.toHaveProperty('expected')
  await expect(applyExtension(async () => ({ manager, bundles: [bundle] }), plan)).rejects.toThrow('profile-changed')
})

it('checks Together self-update on official npm first, falls back to configured registry, and reports non-registry installs', async () => {
  const selfBundle = { name: 'dsh-harness-together', enabled: true, version: '0.1.12', source: '0.1.12', update: 'registry' as const }
  const stable = { version: '0.1.13', bundle: true, prerelease: false }
  const listVersions = vi.fn()
    .mockResolvedValueOnce({ ok: true as const, value: { status: 'refused' as const, reason: 'network timeout' } })
    .mockResolvedValueOnce({ ok: true as const, value: { status: 'listed' as const, registry: 'https://registry.npmmirror.com/', installed: '0.1.12', versions: [
      { ...stable, version: '0.2.0', incompatible: {} }, { ...stable, version: '0.1.14-rc.1', prerelease: true }, stable,
    ] } })
  const updateBundle = vi.fn(() => ok({ from: '0.1.12', to: '0.1.13', step: 'install', result: { application: 'restart-required' } }))
  const load = async () => ({ manager: { listBundles, listVersions, updateBundle }, bundles: [selfBundle] })

  const checked = await checkSelfUpdate(load, '0.1.12')
  expect(listVersions.mock.calls).toEqual([
    ['dsh-harness-together', { registry: OFFICIAL_NPM_REGISTRY }],
    ['dsh-harness-together', {}],
  ])
  expect(checked).toEqual({
    kind: 'ready',
    plan: {
      packageName: 'dsh-harness-together',
      version: '0.1.13',
      installed: '0.1.12',
      registry: 'https://registry.npmmirror.com/',
      source: '0.1.12',
    },
  })

  await expect(applySelfUpdate(load, checked.kind === 'ready' ? checked.plan : (() => { throw new Error('expected ready') })()))
    .resolves.toEqual({ status: 'restart-required', version: '0.1.13' })
  expect(updateBundle).toHaveBeenCalledWith('dsh-harness-together', '0.1.13', expect.objectContaining({
    registry: 'https://registry.npmmirror.com/',
    requestId: expect.any(String),
  }))

  const localLoad = async () => ({
    manager: { listBundles, listVersions, updateBundle },
    bundles: [{ name: 'dsh-harness-together', enabled: true, version: '0.1.12', source: 'file:/tmp/dsh-harness-together-0.1.12.tgz' }],
  })
  listVersions.mockClear()
  await expect(checkSelfUpdate(localLoad, '0.1.12')).resolves.toEqual({ kind: 'unsupported' })
  expect(listVersions).not.toHaveBeenCalled()
})

it('detects pending restarts, incompatible releases, profile changes, and automatic rollbacks during self-update', async () => {
  const selfBundle = { name: 'dsh-harness-together', enabled: true, version: '0.1.13', source: '0.1.13', update: 'registry' as const }
  const listVersions = vi.fn()
  const updateBundle = vi.fn(() => ok({
    from: '0.1.12',
    to: '0.1.13',
    step: 'install',
    result: { application: 'failed', error: { code: 'operation-error', diagnostic: 'ERR_PNPM_FETCH_500' } },
    restore: { application: 'applied' },
  }))
  await expect(checkSelfUpdate(async () => ({ manager: { listBundles, listVersions, updateBundle }, bundles: [selfBundle] }), '0.1.12'))
    .resolves.toEqual({ kind: 'restart-pending', version: '0.1.13' })
  expect(listVersions).not.toHaveBeenCalled()

  const olderBundle = { ...selfBundle, version: '0.1.12', source: '0.1.12' }
  listVersions.mockResolvedValueOnce({
    ok: true as const,
    value: { status: 'listed' as const, registry: OFFICIAL_NPM_REGISTRY, installed: '0.1.12', versions: [{ version: '0.2.0', bundle: true, prerelease: false, incompatible: { reason: 'dsh' } }] },
  })
  await expect(checkSelfUpdate(async () => ({ manager: { listBundles, listVersions, updateBundle }, bundles: [olderBundle] }), '0.1.12'))
    .resolves.toEqual({ kind: 'incompatible', version: '0.2.0' })

  const plan = { packageName: 'dsh-harness-together', version: '0.1.13', installed: '0.1.12', registry: OFFICIAL_NPM_REGISTRY, source: '0.1.12' }
  await expect(applySelfUpdate(async () => ({ manager: { listBundles, updateBundle }, bundles: [{ name: olderBundle.name, enabled: olderBundle.enabled, version: olderBundle.version, source: 'link:/dev/together' }] }), plan))
    .rejects.toThrow('profile-changed')
  await expect(applySelfUpdate(async () => ({ manager: { listBundles, updateBundle }, bundles: [olderBundle] }), plan))
    .resolves.toEqual({ status: 'failed', detail: 'ERR_PNPM_FETCH_500', restoredFrom: '0.1.12' })
})
