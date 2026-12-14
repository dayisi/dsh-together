// shortcut: this local build requires the installed 0.3.0-rc.2 app, Together baseline and existing esbuild path; upgrade to a portable build only after a separate release review.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from '/Users/tim/projects/work_log/.handoff/together-team-fix/build-tools/runtime/node_modules/esbuild/lib/main.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const runtime = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'
const baseline = '/Users/tim/.dsh/profiles/desktop/node_modules/dsh-harness-together'
const together = resolve(root, '..')
const official = createRequire(join(runtime, 'package.json'))
const installed = createRequire(join(baseline, 'package.json'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const read = path => fs.readFileSync(path, 'utf8')
const write = (path, value) => { fs.mkdirSync(dirname(path), { recursive: true }); fs.writeFileSync(path, value) }
const sorted = value => Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
const provenance = JSON.parse(read(join(root, 'sources/provenance.json')))
assert.equal(JSON.parse(read(join(runtime, 'package.json'))).version, '0.3.0-rc.2')
for (const [file, sha256] of Object.entries(provenance.files)) {
  assert.equal(hash(fs.readFileSync(join(runtime, file))), sha256, `Source drift: ${file}`)
  const snapshot = file.includes('/dsh-web-app/')
    ? file.replace('node_modules/@deepseek-ai/dsh-web-app/', '')
    : file.endsWith('/LICENSE') ? 'LICENSE' : file.replace('node_modules/@deepseek-ai/dsh-compaction-basic/', 'compaction-basic/')
  assert.equal(hash(fs.readFileSync(join(root, 'sources', snapshot))), sha256, `Snapshot drift: ${snapshot}`)
}

const { parseEntryYaml, stringifyEntryYaml, applyEntryPatches } = await import(pathToFileURL(official.resolve('@deepseek-ai/cordis-plugin-include')))
const ids = ['standard', 'cordis', 'chat', 'ptc', 'minimal']
const backendName = 'dsh-harness-together/compaction-ownership'
const patches = []
for (const id of ids) {
  const original = parseEntryYaml(read(join(root, `sources/presets/${id}.patch.yml`)))
  const rows = applyEntryPatches([], original).data
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, `preset-${id}`)
  const row = structuredClone(rows[0])
  assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
  let matched = 0
  function replace(entries) {
    for (const entry of entries) {
      if (entry.id === 'compaction-basic') {
        assert.equal(entry.name, '@deepseek-ai/dsh-compaction-basic')
        entry.name = backendName
        matched++
      }
      if (entry.group && Array.isArray(entry.config)) replace(entry.config)
    }
  }
  replace(row.config.plugins)
  assert.equal(matched, 1, `Expected one backend in ${id}`)
  patches.push(row)
}
// Reject profile overrides rather than silently resetting a customized declaration.
for (const file of ['cordis.patch.yml', 'cordis.yml']) {
  const profile = `/Users/tim/.dsh/profiles/desktop/${file}`
  assert(fs.existsSync(profile), `Missing profile preflight: ${profile}`)
  const rows = parseEntryYaml(read(profile))
  const scan = value => {
    if (value === null || typeof value !== 'object') return
    assert(!ids.some(id => value.id === `preset-${id}`), `Custom preset override in ${profile}: ${value.id}`)
    for (const child of Object.values(value)) scan(child)
  }
  scan(rows)
}
const patch = stringifyEntryYaml(patches, { lineWidth: -1 })
assert.deepEqual(parseEntryYaml(patch), patches)
const originalPatch = read(join(baseline, 'cordis.patch.yml'))
assert.equal(originalPatch, read(join(together, 'cordis.patch.yml')))
const combinedPatch = originalPatch + '\n# Local single-package automatic compaction backend.\n' + patch

const runtimePins = { 'package.json': hash(fs.readFileSync(join(runtime, 'package.json'))), ...provenance.files }
const dependencies = {}
const anchored = {
  name: 'official-module-identity',
  setup(builder) {
    builder.onResolve({ filter: /^[^./]|^@/ }, args => {
      if (args.path.startsWith('node:')) return { path: args.path, external: true }
      let path
      try { path = official.resolve(args.path) }
      catch (error) {
        if (args.path.startsWith('@deepseek-ai/')) throw error
        path = installed.resolve(args.path)
      }
      dependencies[args.path] = path
      if (path.startsWith(runtime + '/')) runtimePins[path.slice(runtime.length + 1)] = hash(fs.readFileSync(path))
      return { path: pathToFileURL(path).href, external: true }
    })
  },
}
const options = { bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: true, plugins: [anchored], logLevel: 'silent' }
const artifact = join(root, 'artifacts/together')
// Copy the installed payload, never its installed node_modules or live state.
fs.rmSync(artifact, { recursive: true, force: true })
fs.mkdirSync(artifact, { recursive: true })
function copy(source, target) {
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(target, { recursive: true })
    for (const file of fs.readdirSync(source)) if (file !== 'node_modules') copy(join(source, file), join(target, file))
  } else { fs.copyFileSync(source, target) }
}
copy(baseline, artifact)
const changedPaths = new Set(['lib/index.js', 'lib/index.js.map', 'package.json', 'cordis.patch.yml'])
function add(source, path) {
  changedPaths.add(path)
  write(join(artifact, path), fs.readFileSync(source))
}
await build({ ...options, entryPoints: [join(together, 'src/index.ts')], outfile: join(artifact, 'lib/index.js'), define: { __TOGETHER_VERSION__: JSON.stringify(JSON.parse(read(join(baseline, 'package.json'))).version) }, banner: { js: "import '../runtime/verify-runtime.mjs';" } })
await build({ ...options, entryPoints: [join(root, 'src/index.ts')], outfile: join(artifact, 'compaction-ownership/index.js'), banner: { js: "import '../runtime/verify-runtime.mjs';" } })
for (const name of ['index.js', 'index.js.map']) changedPaths.add(`compaction-ownership/${name}`)
add(join(root, 'verify-runtime.mjs'), 'runtime/verify-runtime.mjs')
const pins = JSON.stringify({ root: runtime, version: '0.3.0-rc.2', files: sorted(runtimePins) }, null, 2) + '\n'
changedPaths.add('runtime/runtime-pins.json')
write(join(artifact, 'runtime/runtime-pins.json'), pins)
add(join(root, 'LICENSE'), 'compaction-ownership/LICENSE')
add(join(root, 'sources/provenance.json'), 'compaction-ownership/provenance.json')
add(join(root, 'icon.svg'), 'compaction-ownership/icon.svg')
for (const language of ['en', 'zh']) add(join(root, `locale/${language}.json`), `compaction-ownership/locale/${language}.json`)
for (const name of ['README.md', 'README.en.md', 'README.i18n.yaml']) add(join(together, name), name)
for (const name of ['single-package-compaction.md', 'single-package-compaction.zh.md', 'single-package-compaction.i18n.yaml']) {
  add(join(together, '.agents/notes/implemented/fix', name), `.agents/notes/implemented/fix/${name}`)
}
const manifest = JSON.parse(read(join(baseline, 'package.json')))
assert.equal(manifest.name, 'dsh-harness-together')
Object.assign(manifest.exports, {
  './compaction-ownership': './compaction-ownership/index.js',
  './compaction-ownership/locale/*.json': './compaction-ownership/locale/*.json',
  './compaction-ownership/icon': './compaction-ownership/icon.svg',
})
manifest.files.push('compaction-ownership', 'runtime')
write(join(artifact, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
write(join(artifact, 'cordis.patch.yml'), combinedPatch)
assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
assert.equal(manifest.exports['./permission-preset'], './lib/permission-preset.js')
const originalRows = [{ id: 'permission', name: '@deepseek-ai/dsh-permission-presets' }]
const presetRows = ids.map(id => applyEntryPatches([], parseEntryYaml(read(join(root, `sources/presets/${id}.patch.yml`)))).data[0])
const composed = applyEntryPatches([...originalRows, ...presetRows], parseEntryYaml(combinedPatch)).data
assert.equal(composed.length, originalRows.length + ids.length + 2)
assert.equal(composed.filter(row => row.name === 'dsh-harness-together').length, 1)
assert.equal(composed.filter(row => row.name === 'dsh-harness-together/permission-preset').length, 1)
assert(!composed.some(row => row.name === backendName))
for (const row of composed.filter(row => row.id.startsWith('preset-'))) {
  const backends = []
  const visit = rows => { for (const item of rows) { if (item.id === 'compaction-basic') backends.push(item.name); if (item.group) visit(item.config) } }
  visit(row.config.plugins)
  assert.deepEqual(backends, [backendName])
}
const unchanged = {}
function verifyCopy(source, prefix = '') {
  for (const file of fs.readdirSync(source)) {
    if (file === 'node_modules') continue
    const p = prefix + file
    if (fs.statSync(join(source, file)).isDirectory()) verifyCopy(join(source, file), p + '/')
    else if (!changedPaths.has(p)) {
      const expected = hash(fs.readFileSync(join(source, file)))
      assert.equal(hash(fs.readFileSync(join(artifact, p))), expected, `Unrelated payload changed: ${p}`)
      unchanged[p] = expected
    }
  }
}
verifyCopy(baseline)
const archive = join(root, 'artifacts/together-automatic-compaction.tgz')
const togetherPayload = {}
const togetherDirectories = []
// Normalize generated-tree timestamps so repeated acceptance builds reproduce the archive.
function normalizeTimes(path) {
  if (fs.statSync(path).isDirectory()) {
    togetherDirectories.push(path === artifact ? '' : path.slice(artifact.length + 1))
    for (const file of fs.readdirSync(path)) normalizeTimes(join(path, file))
  }
  else togetherPayload[path.slice(artifact.length + 1)] = hash(fs.readFileSync(path))
  fs.utimesSync(path, 0, 0)
}
normalizeTimes(artifact)
for (const path of Object.keys(togetherPayload)) assert(changedPaths.has(path) || path in unchanged, `Unexpected stage file: ${path}`)
for (const path of changedPaths) assert(path in togetherPayload, `Missing allowed stage file: ${path}`)
for (const path of ['lib/index.js', 'compaction-ownership/index.js', 'runtime/verify-runtime.mjs']) {
  assert(!read(join(artifact, path)).includes('/Users/tim/projects/dsh-lab/compaction-ownership/'), `Old companion dependency: ${path}`)
}
// Treat existing AppleDouble files as ordinary bytes instead of folding/skipping macOS metadata.
const tar = execFileSync('/usr/bin/tar', ['--disable-copyfile', '--format=ustar', '-cf', '-', '-C', join(root, 'artifacts'), 'together'], { maxBuffer: 32 * 1024 * 1024 })
write(archive, gzipSync(tar))
write(join(root, 'artifacts/build-manifest.json'), JSON.stringify({ backendName, officialVersion: provenance.version, localOnly: true, installStatus: 'not installed', runtimeVerifier: 'runtime/verify-runtime.mjs', dependencies: sorted(dependencies), unchangedTogetherPayload: sorted(unchanged), togetherPayload: sorted(togetherPayload), togetherDirectories: togetherDirectories.sort(), allowedChangedPaths: [...changedPaths].sort(), backendSha256: hash(fs.readFileSync(join(artifact, 'compaction-ownership/index.js'))), togetherHostSha256: hash(fs.readFileSync(join(artifact, 'lib/index.js'))), togetherArchiveSha256: hash(fs.readFileSync(archive)) }, null, 2) + '\n')
console.log('BUILD OK: one Together package; internal backend/verifier; five full preset overrides')
console.log(`Unchanged Together files: ${Object.keys(unchanged).length}; pinned official modules: ${Object.keys(runtimePins).length}`)
console.log('No installation, activation, network calls or session operations performed.')
console.log(`Archive SHA256: ${hash(fs.readFileSync(archive))}`)
