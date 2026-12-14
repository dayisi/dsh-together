// Read only the installed packages needed by this local fork, using Electron's ASAR-aware fs.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
const root = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'
const out = new URL('../sources/', import.meta.url).pathname
const hashes = {}
function copyTree(source, target) {
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(target, { recursive: true })
    for (const file of fs.readdirSync(source)) copyTree(join(source, file), join(target, file))
  } else {
    const bytes = fs.readFileSync(source)
    fs.mkdirSync(dirname(target), { recursive: true })
    fs.writeFileSync(target, bytes)
    hashes[relative(root, source)] = createHash('sha256').update(bytes).digest('hex')
  }
}
const base = join(root, 'node_modules/@deepseek-ai/dsh-compaction-basic')
for (const p of ['src', 'lib/index.js', 'package.json', 'locale']) copyTree(join(base, p), join(out, 'compaction-basic', p))
const web = join(root, 'node_modules/@deepseek-ai/dsh-web-app')
for (const id of ['standard', 'cordis', 'chat', 'ptc', 'minimal']) copyTree(join(web, `presets/${id}.patch.yml`), join(out, `presets/${id}.patch.yml`))
// The distribution's package license is also recorded; no unrelated archive content is extracted.
for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt']) {
  const candidates = [join(base, name), join(root, name), join(root, 'node_modules/@deepseek-ai/cordis', name)]
  const path = candidates.find(p => fs.existsSync(p))
  if (path) { copyTree(path, join(out, name)); break }
}
fs.writeFileSync(join(out, 'provenance.json'), JSON.stringify({ runtimeRoot: root, version: JSON.parse(fs.readFileSync(join(base, 'package.json'))).version, files: hashes }, null, 2) + '\n')
console.log('Snapshot:', Object.keys(hashes).length, 'files; official', JSON.parse(fs.readFileSync(join(base, 'package.json'))).version)
