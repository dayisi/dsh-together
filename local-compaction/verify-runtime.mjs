// shortcut: absolute module URLs target this local 0.3.0-rc.2 installation, rebuild and revalidate on any upgrade.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
export function verifyRuntime(pins = JSON.parse(fs.readFileSync(new URL('./runtime-pins.json', import.meta.url), 'utf8'))) {
  const manifest = JSON.parse(fs.readFileSync(join(pins.root, 'package.json'), 'utf8'))
  if (manifest.version !== pins.version) throw new Error('Compaction ownership: unsupported DSH version; rebuild required')
  for (const [path, expected] of Object.entries(pins.files)) {
    const actual = createHash('sha256').update(fs.readFileSync(join(pins.root, path))).digest('hex')
    if (actual !== expected) throw new Error(`Compaction ownership: source drift at ${path}; rebuild required`)
  }
}
verifyRuntime()
