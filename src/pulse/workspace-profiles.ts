/**
 * Background read-only workspace profile indexer for Orbit Router.
 *
 * Scans open workspaces asynchronously (bounded concurrency, 5-minute TTL, disk-cached)
 * so the Router always has instant awareness of each workspace's stack, purpose,
 * layout, recent git activity, and shared DSH project notes without ever blocking
 * the interactive router loop on filesystem I/O.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { projectNotesFile } from '../notes-paths.ts'
import type { Project } from './protocol.ts'

const execFileAsync = promisify(execFile)

const PROFILE_TTL_MS = 5 * 60_000
const SCAN_CONCURRENCY = 4
const GIT_TIMEOUT_MS = 1_200
const MAX_READ_BYTES = 16_384
const CACHE_FILE = 'workspace-profiles.v1.json'

const IGNORED_ENTRIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  'target',
  '.DS_Store',
  '.idea',
  '.vscode',
  'coverage',
])

export interface WorkspaceProfile {
  readonly path: string
  readonly scannedAt: number
  readonly stack: readonly string[]
  readonly summary?: string
  readonly readmeExcerpt?: string
  readonly scripts?: readonly string[]
  readonly topDirs: readonly string[]
  readonly topEntries: readonly string[]
  readonly branch?: string
  readonly recentCommits?: readonly string[]
  readonly notesExcerpt?: string
}

export interface CompactWorkspaceSummary {
  readonly id: string
  readonly name: string
  readonly stack?: readonly string[]
  readonly summary?: string
  readonly dirs?: readonly string[]
  readonly branch?: string
  readonly recent?: readonly string[]
  readonly hasNotes?: boolean
}

export interface WorkspaceProfileBrief {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly stack: readonly string[]
  readonly summary?: string
  readonly readmeExcerpt?: string
  readonly scripts?: readonly string[]
  readonly topEntries: readonly string[]
  readonly recentFiles?: readonly string[]
  readonly branch?: string
  readonly recentCommits?: readonly string[]
  readonly notesExcerpt?: string
}

export interface WorkspaceFileReadResult {
  readonly project: string
  readonly path: string
  readonly content?: string
  readonly truncated?: boolean
  readonly error?: string
}

export interface WorkspaceProfileIndex {
  /** Trigger background scanning for stale/missing workspaces and wait at most `maxWaitMs`. */
  warm(projects: readonly Project[], maxWaitMs?: number): Promise<void>
  /** Synchronous compact view for Router prompt injection (never blocks). */
  compact(project: Project): CompactWorkspaceSummary
  /** Detailed on-demand brief for Router's `project_brief(project)` read tool. */
  detailed(project: Project): Promise<WorkspaceProfileBrief>
  /** Strictly read-only, path-jailed file peek inside a workspace. */
  readFile(project: Project, relPath: string, maxChars?: number): Promise<WorkspaceFileReadResult>
}

interface DiskCache {
  version: 1
  profiles: Record<string, WorkspaceProfile>
}

async function readHeadText(filePath: string, maxChars = MAX_READ_BYTES): Promise<string | undefined> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size === 0) return undefined
    const raw = await readFile(filePath, 'utf8')
    return raw.length > maxChars ? raw.slice(0, maxChars) : raw
  } catch {
    return undefined
  }
}

function cleanMarkdownSnippet(raw: string, maxChars: number): string | undefined {
  const lines = raw
    .replace(/\r\n/gu, '\n')
    .replace(/<!--[\s\S]*?-->/gu, '')
    .split('\n')
  const picked: string[] = []
  let inCode = false
  let chars = 0
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.startsWith('```') || line.startsWith('~~~')) {
      inCode = !inCode
      continue
    }
    if (inCode || !line) continue
    // Skip markdown badges, HTML tags, horizontal rules, pure image links
    if (/^(?:<[^>]+>|!\[[^\]]*\]\([^)]*\)|\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)|[-*_]{3,})$/u.test(line)) continue
    const plain = line
      .replace(/^#+\s*/u, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
      .replace(/[`*_~]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (!plain || plain.length < 3) continue
    if (chars + plain.length > maxChars && picked.length > 0) break
    picked.push(plain)
    chars += plain.length + 1
    if (chars >= maxChars) break
  }
  const joined = picked.join(' · ').trim()
  if (!joined) return undefined
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 1)}…` : joined
}

function extractTomlField(raw: string, field: string): string | undefined {
  const match = new RegExp(`^\\s*${field}\\s*=\\s*["']([^"'\\n]{3,240})["']`, 'mu').exec(raw)
  return match?.[1]?.trim() || undefined
}

async function readGitSummary(cwd: string): Promise<{ branch?: string; recentCommits?: string[] }> {
  if (!existsSync(join(cwd, '.git'))) return {}
  const opts = { timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true }
  const [branchRes, logRes] = await Promise.allSettled([
    execFileAsync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], opts),
    execFileAsync('git', ['-C', cwd, 'log', '-n', '6', '--pretty=format:%s'], opts),
  ])
  const branch = branchRes.status === 'fulfilled' ? branchRes.value.stdout.trim() || undefined : undefined
  const commits = logRes.status === 'fulfilled'
    ? logRes.value.stdout
      .split(/\r?\n/u)
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => (s.length > 90 ? `${s.slice(0, 89)}…` : s))
      .slice(0, 6)
    : undefined
  return {
    ...(branch && branch !== 'HEAD' ? { branch } : {}),
    ...(commits?.length ? { recentCommits: commits } : {}),
  }
}

async function scanWorkspace(root: string, cwd: string): Promise<WorkspaceProfile> {
  const stack = new Set<string>()
  const topDirs: string[] = []
  const topEntries: string[] = []
  let summary: string | undefined
  let readmeExcerpt: string | undefined
  let scripts: string[] | undefined

  let entries: Array<{ name: string; isDir: boolean }> = []
  try {
    const dirEntries = await readdir(cwd, { withFileTypes: true })
    entries = dirEntries
      .filter(d => !IGNORED_ENTRIES.has(d.name))
      .map(d => ({ name: d.name, isDir: d.isDirectory() }))
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
  } catch {
    return {
      path: cwd,
      scannedAt: Date.now(),
      stack: [],
      topDirs: [],
      topEntries: [],
    }
  }

  const names = new Set(entries.map(e => e.name))
  const lowerMap = new Map(entries.map(e => [e.name.toLowerCase(), e.name]))

  for (const e of entries) {
    if (e.isDir && !e.name.startsWith('.') && topDirs.length < 10) topDirs.push(e.name)
    if (topEntries.length < 24) topEntries.push(e.isDir ? `${e.name}/` : e.name)
  }

  if (names.has('package.json')) stack.add('node')
  if (names.has('tsconfig.json')) stack.add('typescript')
  if (names.has('pnpm-workspace.yaml')) stack.add('monorepo')
  if (names.has('pyproject.toml') || names.has('requirements.txt') || names.has('setup.py')) stack.add('python')
  if (names.has('Cargo.toml')) stack.add('rust')
  if (names.has('go.mod')) stack.add('go')
  if (names.has('pom.xml') || names.has('build.gradle') || names.has('build.gradle.kts')) stack.add('java')
  if (names.has('CMakeLists.txt')) stack.add('c/c++')
  if (names.has('Dockerfile') || names.has('docker-compose.yml') || names.has('compose.yaml')) stack.add('docker')
  if (entries.some(e => e.name.endsWith('.tex'))) stack.add('latex')
  if (entries.some(e => e.name.endsWith('.ipynb'))) stack.add('jupyter')
  if (names.has('Makefile') && stack.size === 0) stack.add('make')

  const readmeCandidate = [
    'readme.zh.md',
    'readme.zh-cn.md',
    'readme.md',
    'agents.md',
    'claude.md',
    'log.md',
    'status.md',
    'todo.md',
    'notes.md',
  ]
    .map(k => lowerMap.get(k))
    .find((v): v is string => Boolean(v))

  const notesPath = projectNotesFile(root, cwd)

  const [pkgRaw, pyprojectRaw, cargoRaw, readmeRaw, notesRaw, gitInfo] = await Promise.all([
    names.has('package.json') ? readHeadText(join(cwd, 'package.json'), 12_000) : Promise.resolve(undefined),
    names.has('pyproject.toml') ? readHeadText(join(cwd, 'pyproject.toml'), 8_000) : Promise.resolve(undefined),
    names.has('Cargo.toml') ? readHeadText(join(cwd, 'Cargo.toml'), 8_000) : Promise.resolve(undefined),
    readmeCandidate ? readHeadText(join(cwd, readmeCandidate), 8_000) : Promise.resolve(undefined),
    readHeadText(notesPath, 4_000),
    readGitSummary(cwd),
  ])

  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        description?: unknown
        scripts?: Record<string, unknown>
        dependencies?: Record<string, unknown>
        devDependencies?: Record<string, unknown>
      }
      if (typeof pkg.description === 'string' && pkg.description.trim()) {
        summary = pkg.description.trim().slice(0, 180)
      }
      if (pkg.scripts && typeof pkg.scripts === 'object') {
        const keys = Object.keys(pkg.scripts).slice(0, 8)
        if (keys.length) scripts = keys
      }
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
      if ('react' in deps) stack.add('react')
      if ('next' in deps) stack.add('nextjs')
      if ('vue' in deps) stack.add('vue')
      if ('vite' in deps) stack.add('vite')
      if ('electron' in deps) stack.add('electron')
      if ('typescript' in deps) stack.add('typescript')
    } catch {
      // ignore malformed package.json
    }
  }

  if (!summary && pyprojectRaw) {
    summary = extractTomlField(pyprojectRaw, 'description')
    if (/torch|pytorch/iu.test(pyprojectRaw)) stack.add('pytorch')
    if (/fastapi/iu.test(pyprojectRaw)) stack.add('fastapi')
  }

  if (!summary && cargoRaw) {
    summary = extractTomlField(cargoRaw, 'description')
  }

  if (readmeRaw) {
    readmeExcerpt = cleanMarkdownSnippet(readmeRaw, 700)
    if (!summary && readmeExcerpt) {
      summary = readmeExcerpt.length > 160 ? `${readmeExcerpt.slice(0, 159)}…` : readmeExcerpt
    }
  }

  const notesExcerpt = notesRaw ? cleanMarkdownSnippet(notesRaw, 700) : undefined

  if (stack.size === 0 && entries.some(e => e.name.endsWith('.md'))) {
    stack.add('docs')
  }

  return {
    path: cwd,
    scannedAt: Date.now(),
    stack: [...stack].slice(0, 6),
    ...(summary ? { summary } : {}),
    ...(readmeExcerpt ? { readmeExcerpt } : {}),
    ...(scripts ? { scripts } : {}),
    topDirs,
    topEntries,
    ...(gitInfo.branch ? { branch: gitInfo.branch } : {}),
    ...(gitInfo.recentCommits?.length ? { recentCommits: gitInfo.recentCommits } : {}),
    ...(notesExcerpt ? { notesExcerpt } : {}),
  }
}

export function createWorkspaceProfileIndex(root: string): WorkspaceProfileIndex {
  const cachePath = join(root, 'pulse', CACHE_FILE)
  const profiles = new Map<string, WorkspaceProfile>()
  const inflight = new Map<string, Promise<WorkspaceProfile>>()
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  const loadDiskCache = () => {
    try {
      if (!existsSync(cachePath)) return
      const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<DiskCache>
      if (parsed?.version !== 1 || !parsed.profiles || typeof parsed.profiles !== 'object') return
      for (const [key, value] of Object.entries(parsed.profiles)) {
        if (value && typeof value.path === 'string' && typeof value.scannedAt === 'number' && Array.isArray(value.stack)) {
          profiles.set(key, value)
        }
      }
    } catch {
      // ignore corrupt cache; scans will rebuild it
    }
  }

  const flushDiskCache = () => {
    saveTimer = undefined
    try {
      mkdirSync(dirname(cachePath), { recursive: true })
      const record: Record<string, WorkspaceProfile> = {}
      const entries = [...profiles.entries()].slice(-128)
      for (const [k, v] of entries) record[k] = v
      const payload: DiskCache = { version: 1, profiles: record }
      const tmp = `${cachePath}.tmp.${process.pid}`
      writeFileSync(tmp, JSON.stringify(payload))
      renameSync(tmp, cachePath)
    } catch {
      // best-effort disk cache
    }
  }

  const scheduleSave = () => {
    if (saveTimer) return
    saveTimer = setTimeout(flushDiskCache, 400)
    saveTimer.unref?.()
  }

  loadDiskCache()

  const isFresh = (profile: WorkspaceProfile | undefined): profile is WorkspaceProfile =>
    Boolean(profile && Date.now() - profile.scannedAt < PROFILE_TTL_MS)

  const refreshOne = (cwd: string): Promise<WorkspaceProfile> => {
    const running = inflight.get(cwd)
    if (running) return running
    const task = scanWorkspace(root, cwd)
      .then(profile => {
        profiles.set(cwd, profile)
        scheduleSave()
        return profile
      })
      .finally(() => {
        if (inflight.get(cwd) === task) inflight.delete(cwd)
      })
    inflight.set(cwd, task)
    return task
  }

  const warm = async (projects: readonly Project[], maxWaitMs = 250): Promise<void> => {
    const stale = projects.filter(p => !isFresh(profiles.get(p.path)))
    if (!stale.length) return
    let cursor = 0
    const workerCount = Math.min(SCAN_CONCURRENCY, stale.length)
    const runner = Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < stale.length) {
          const item = stale[cursor++]!
          await refreshOne(item.path).catch(() => undefined)
        }
      }),
    ).then(() => undefined)
    if (maxWaitMs <= 0) return
    await Promise.race([
      runner,
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, maxWaitMs)
        timer.unref?.()
      }),
    ])
  }

  const compact = (project: Project): CompactWorkspaceSummary => {
    const p = profiles.get(project.path)
    if (!p) return { id: project.id, name: project.name }
    return {
      id: project.id,
      name: project.name,
      ...(p.stack.length ? { stack: p.stack.slice(0, 3) } : {}),
      ...(p.summary ? { summary: p.summary.slice(0, 80) } : {}),
      ...(p.topDirs.length ? { dirs: p.topDirs.slice(0, 4) } : {}),
      ...(p.branch ? { branch: p.branch } : {}),
      ...(p.recentCommits?.length ? { recent: p.recentCommits.slice(0, 1) } : {}),
      ...(p.notesExcerpt ? { hasNotes: true } : {}),
    }
  }

  const listRecentFiles = async (cwd: string): Promise<string[]> => {
    const found: Array<{ rel: string; mtimeMs: number }> = []
    try {
      const top = await readdir(cwd, { withFileTypes: true })
      const subdirs: string[] = []
      await Promise.all(top.slice(0, 40).map(async d => {
        if (IGNORED_ENTRIES.has(d.name) || d.name.startsWith('.')) return
        const full = join(cwd, d.name)
        if (d.isFile()) {
          const st = await stat(full).catch(() => undefined)
          if (st?.isFile()) found.push({ rel: d.name, mtimeMs: st.mtimeMs })
        } else if (d.isDirectory() && subdirs.length < 8) {
          subdirs.push(d.name)
        }
      }))
      await Promise.all(subdirs.map(async dir => {
        const children = await readdir(join(cwd, dir), { withFileTypes: true }).catch(() => [])
        await Promise.all(children.slice(0, 24).map(async d => {
          if (IGNORED_ENTRIES.has(d.name) || d.name.startsWith('.') || !d.isFile()) return
          const full = join(cwd, dir, d.name)
          const st = await stat(full).catch(() => undefined)
          if (st?.isFile()) found.push({ rel: `${dir}/${d.name}`, mtimeMs: st.mtimeMs })
        }))
      }))
    } catch {
      return []
    }
    return found
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 24)
      .map(f => f.rel)
  }

  const detailed = async (project: Project): Promise<WorkspaceProfileBrief> => {
    const cached = profiles.get(project.path)
    const [p, recentFiles] = await Promise.all([
      isFresh(cached) ? Promise.resolve(cached) : refreshOne(project.path),
      listRecentFiles(project.path),
    ])
    return {
      id: project.id,
      name: project.name,
      path: project.path,
      stack: p.stack,
      ...(p.summary ? { summary: p.summary } : {}),
      ...(p.readmeExcerpt ? { readmeExcerpt: p.readmeExcerpt } : {}),
      ...(p.scripts?.length ? { scripts: p.scripts } : {}),
      topEntries: p.topEntries,
      ...(recentFiles.length ? { recentFiles } : {}),
      ...(p.branch ? { branch: p.branch } : {}),
      ...(p.recentCommits?.length ? { recentCommits: p.recentCommits } : {}),
      ...(p.notesExcerpt ? { notesExcerpt: p.notesExcerpt } : {}),
    }
  }

  const readWorkspaceFile = async (
    project: Project,
    relPath: string,
    maxChars = 4000,
  ): Promise<WorkspaceFileReadResult> => {
    const cleanRel = relPath.trim().replace(/^[/\\]+/u, '')
    if (!cleanRel || cleanRel.includes('\0') || isAbsolute(relPath.trim())) {
      return { project: project.id, path: relPath, error: 'Path must be relative to workspace root' }
    }
    const baseName = basename(cleanRel).toLowerCase()
    if (/^(?:\.env(?:\..+)?|.*\.(?:pem|key|p12|pfx|keystore)|.*(?:secret|credential|token|password).*\.(?:json|ya?ml|toml|ini|txt))$/iu.test(baseName)) {
      return { project: project.id, path: cleanRel, error: 'Refused to read sensitive file' }
    }
    try {
      const rootReal = await realpath(project.path)
      const targetResolved = resolve(rootReal, cleanRel)
      const targetReal = await realpath(targetResolved)
      const relCheck = relative(rootReal, targetReal)
      if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck) || targetReal === rootReal || !targetReal.startsWith(rootReal + sep)) {
        return { project: project.id, path: cleanRel, error: 'Path escapes workspace root' }
      }
      const info = await stat(targetReal)
      if (!info.isFile()) return { project: project.id, path: cleanRel, error: 'Not a regular file' }
      if (info.size > 2_000_000) return { project: project.id, path: cleanRel, error: 'File too large to peek (>2MB); dispatch a worker instead' }
      const raw = await readFile(targetReal, 'utf8')
      if (raw.slice(0, 1024).includes('\0')) {
        return { project: project.id, path: cleanRel, error: 'Binary file cannot be read as text' }
      }
      const capped = Math.min(Math.max(256, maxChars), 8000)
      const truncated = raw.length > capped
      return {
        project: project.id,
        path: cleanRel,
        content: truncated ? `${raw.slice(0, capped)}\n…(truncated, ${raw.length} chars total)` : raw,
        truncated,
      }
    } catch (err) {
      return { project: project.id, path: cleanRel, error: err instanceof Error ? err.message : 'Unable to read file' }
    }
  }

  return { warm, compact, detailed, readFile: readWorkspaceFile }
}
