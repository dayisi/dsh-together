/** Run from the plugin root; an optional argument names a bundled baseline reviewer module. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

function fixture(path) {
  let lines = ''
  for (let i = 0; i < 83_276; i++) {
    const review = {
      sessionId: `session-${i % 675}`, id: `review-${i}`, toolName: 'bash', callId: `call-${i}`,
      action: `action-${i} ` + 'a'.repeat(592), reason: '说明'.repeat(65),
      status: 'approved', source: 'model', startedAt: i + 1,
    }
    if (i < 73_353) lines += JSON.stringify({ ...review, status: 'reviewing' }) + '\n'
    lines += JSON.stringify({ ...review, settledAt: i + 2, rationale: 'ok' }) + '\n'
    if (i % 500 === 0) {
      appendFileSync(path, lines)
      lines = ''
    }
  }
  appendFileSync(path, lines)
}

async function measure(module, path, mode) {
  const { AutoApproveReviewer } = await import(pathToFileURL(module).href)
  global.gc()
  const before = process.memoryUsage()
  const reviewer = new AutoApproveReviewer({ on() {}, get() {}, logger: { warn: console.warn } }, {}, {}, path)
  let maxGapMs = 0
  let last = performance.now()
  const tick = () => {
    const now = performance.now()
    maxGapMs = Math.max(maxGapMs, now - last)
    last = now
  }
  const timer = setInterval(tick, 2)
  try {
    const start = performance.now()
    const rows = await reviewer.list('session-0')
    const elapsedMs = performance.now() - start
    tick()
    clearInterval(timer)
    assert.equal(rows.length, 50)
    assert.equal((await reviewer.listByCall('call-1'))[0].id, 'review-1')
    const lookups = performance.now()
    for (let i = 0; i < 100; i++) assert.equal((await reviewer.listByAction(`not-found-${i}`)).length, 0)
    const missesMs = performance.now() - lookups
    global.gc()
    const after = process.memoryUsage()
    const index = `${path}.d/offsets-v1.sqlite`
    console.log(JSON.stringify({ mode, elapsedMs, maxGapMs, missesMs,
      heapMiB: (after.heapUsed - before.heapUsed) / 2 ** 20, rssMiB: (after.rss - before.rss) / 2 ** 20,
      indexMiB: existsSync(index) ? statSync(index).size / 2 ** 20 : 0 }))
  } finally {
    clearInterval(timer)
    await reviewer.dispose?.()
  }
}

if (process.argv[2] === '--sample') {
  await measure(process.argv[3], process.argv[4], process.argv[5])
} else {
  const { build } = await import('esbuild')
  const root = mkdtempSync(resolve('.bench-audit-'))
  try {
    const module = join(root, 'reviewer.mjs')
    await build({ entryPoints: ['src/auto-approve.ts'], bundle: true, platform: 'node', format: 'esm',
      outfile: module, external: ['@deepseek-ai/*'] })
    copyFileSync('src/auto-approve-audit-worker.mjs', join(root, 'auto-approve-audit-worker.mjs'))
    for (let run = 1; run <= 3; run++) {
      const path = join(root, `${run}.jsonl`)
      fixture(path)
      console.log({ run, bytes: statSync(path).size })
      for (const mode of process.argv[2] ? ['baseline', 'cold', 'reopen'] : ['cold', 'reopen']) {
        const target = mode === 'baseline' ? resolve(process.argv[2]) : module
        const child = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--sample', target, path, mode],
          { timeout: 60_000, stdio: 'inherit' })
        if (child.status !== 0) throw child.error ?? new Error(`Sample exited with ${child.status}`)
      }
      rmSync(path)
      rmSync(`${path}.d`, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
