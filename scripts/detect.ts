// scripts/detect.ts
// Detection half of portfolio Phase 1. Reads the human-owned tracked set,
// queries GitHub, PyPI, and npm for each non-ignored project, and writes a
// report of what differs from metadata/projects.json plus the last run.
//
//   npm run detect              write metadata/sync-report.json
//   npm run detect -- --dry-run print the report, write nothing
//   npm run detect -- --self-test  fixture run, no network
//
// An API failure is reported as status "error"; it is never folded into
// "unchanged".

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import assert from 'node:assert'
import { flushCache, getJson, HttpError } from './lib/github.ts'
import {
  detectProject,
  runDetection,
  type Baseline,
  type JsonGetter,
  type JsonResponse,
  type ObservedFacts,
  type ProjectReport,
  type Report,
  type TrackedProject,
} from './lib/detect-core.ts'

const root = process.cwd()
const REPORT_PATH = resolve(root, 'metadata/sync-report.json')
const STATE_PATH = resolve(root, 'metadata/state/detect-state.json')
const TRACKED_PATH = resolve(root, 'metadata/tracked-projects.json')
const BASELINE_PATH = resolve(root, 'metadata/projects.json')

const TIERS = new Set(['published', 'watch', 'ignore'])

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function readTracked(): TrackedProject[] {
  const data = readJson<{ projects?: TrackedProject[] }>(TRACKED_PATH)
  if (!Array.isArray(data.projects)) throw new Error(`${TRACKED_PATH} has no projects array`)
  const ids = new Set<string>()
  for (const project of data.projects) {
    if (!project.id) throw new Error(`${TRACKED_PATH} has a project without an id`)
    if (ids.has(project.id)) throw new Error(`${TRACKED_PATH} repeats id ${project.id}`)
    ids.add(project.id)
    if (!TIERS.has(project.tier)) throw new Error(`${TRACKED_PATH}: ${project.id} has unknown tier ${project.tier}`)
    if (project.repo && !/^[^/\s]+\/[^/\s]+$/.test(project.repo)) {
      throw new Error(`${TRACKED_PATH}: ${project.id} repo must be owner/name, got ${project.repo}`)
    }
  }
  return data.projects
}

function readBaseline(): Baseline[] {
  const data = readJson<{ projects?: Baseline[] }>(BASELINE_PATH)
  if (!Array.isArray(data.projects)) throw new Error(`${BASELINE_PATH} has no projects array`)
  return data.projects
}

function readState(): Record<string, ObservedFacts> {
  try {
    const data = readJson<{ projects?: Record<string, ObservedFacts> }>(STATE_PATH)
    return data.projects && typeof data.projects === 'object' ? data.projects : {}
  } catch {
    return {}
  }
}

function writeState(state: Record<string, ObservedFacts>, updatedAt: string): void {
  if (existsSync(STATE_PATH)) {
    try {
      const current = readJson<{ projects?: Record<string, ObservedFacts> }>(STATE_PATH)
      if (JSON.stringify(current.projects ?? {}) === JSON.stringify(state)) return
    } catch {
      // A malformed state file is replaced below.
    }
  }
  mkdirSync(dirname(STATE_PATH), { recursive: true })
  writeFileSync(STATE_PATH, `${JSON.stringify({ version: 1, updatedAt, projects: state }, null, 2)}\n`)
}

function writeReport(report: Report): void {
  mkdirSync(dirname(REPORT_PATH), { recursive: true })
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`)
}

function summarize(report: Report): void {
  const counts = { changed: 0, unchanged: 0, error: 0 }
  for (const project of report.projects) counts[project.status] += 1
  console.log(
    `Detect: ${report.projects.length} tracked, ${counts.changed} changed, ${counts.unchanged} unchanged, ${counts.error} error`,
  )
  for (const project of report.projects) {
    if (project.status === 'unchanged') continue
    const detail = project.changes.map((change) => `${change.field} ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`).join(', ')
    console.log(`  ${project.status} ${project.id}: ${detail || project.error}`)
  }
}

// --self-test fixtures -------------------------------------------------------

type Route = { status?: number; data?: unknown } | Error

function fixtureGetter(routes: Record<string, Route>): JsonGetter {
  return async <T = unknown>(url: string): Promise<JsonResponse<T>> => {
    const route = routes[url]
    if (route === undefined) throw new Error(`self-test made an unexpected request: ${url}`)
    if (route instanceof Error) throw route
    return { status: route.status ?? 200, data: (route.data ?? null) as T | null }
  }
}

function repoRoute(fullName: string, options: { visibility?: string; archived?: boolean } = {}): Route {
  return { data: { full_name: fullName, visibility: options.visibility ?? 'public', archived: options.archived ?? false } }
}

async function selfTest(): Promise<void> {
  const now = new Date('2026-12-03T12:00:00.000Z')
  const tracked: TrackedProject[] = [
    { id: 'rel', name: 'Release', repo: 'o/rel', pypi: '', npm: '', tier: 'published' },
    { id: 'pkg', name: 'Package', repo: 'o/pkg', pypi: 'pkg', npm: '', tier: 'published' },
    { id: 'vis', name: 'Visibility', repo: 'o/vis', pypi: '', npm: '', tier: 'published' },
    { id: 'arch', name: 'Archived', repo: 'o/arch', pypi: '', npm: '', tier: 'published' },
    { id: 'redir', name: 'Redirect', repo: 'o/redir', pypi: '', npm: '', tier: 'published' },
    { id: 'fail', name: 'Failure', repo: 'o/fail', pypi: '', npm: '', tier: 'published' },
    { id: 'same', name: 'Same', repo: 'o/same', pypi: '', npm: 'same', tier: 'published' },
    { id: 'download', name: 'Downloads', repo: '', pypi: '', npm: 'download', tier: 'published' },
    { id: 'watch', name: 'Watch', repo: 'o/watch', pypi: '', npm: '', tier: 'watch' },
    { id: 'skip', name: 'Skip', repo: 'o/skip', pypi: '', npm: '', tier: 'ignore' },
  ]

  const baseline: Baseline[] = [
    { id: 'rel', visibility: 'public', release: 'v0.1.0' },
    { id: 'pkg', visibility: 'public', release: '', pypiVersion: '1.0.0' },
    { id: 'vis', visibility: 'public', release: '' },
    { id: 'arch', visibility: 'public', release: '' },
    { id: 'redir', repo: 'o/redir', visibility: 'public', release: '' },
    { id: 'fail', visibility: 'public', release: '' },
    { id: 'same', visibility: 'public', release: 'v1.0.0', npmVersion: '1.0.0', npmDownloadsAllTime: 100 },
    { id: 'download', visibility: 'public', release: '', npmVersion: '1.0.0', npmDownloadsAllTime: 100 },
  ]

  const previous: Record<string, ObservedFacts> = {
    same: {
      repo: 'o/same',
      visibility: 'public',
      archived: false,
      release: 'v1.0.0',
      tag: 'v1.0.0',
      pypiVersion: '',
      npmVersion: '1.0.0',
      npmDownloadsAllTime: 100,
    },
    watch: {
      repo: 'o/watch',
      visibility: 'public',
      archived: false,
      release: 'v0.1.0',
      tag: '',
      pypiVersion: '',
      npmVersion: '',
      npmDownloadsAllTime: null,
    },
  }

  const routes: Record<string, Route> = {
    'https://api.github.com/repos/o/rel': repoRoute('o/rel'),
    'https://api.github.com/repos/o/rel/releases/latest': { data: { tag_name: 'v0.2.0' } },
    'https://api.github.com/repos/o/rel/tags?per_page=1': { data: [{ name: 'v0.2.0' }] },

    'https://api.github.com/repos/o/pkg': repoRoute('o/pkg'),
    'https://api.github.com/repos/o/pkg/releases/latest': { status: 404 },
    'https://api.github.com/repos/o/pkg/tags?per_page=1': { status: 404 },
    'https://pypi.org/pypi/pkg/json': { data: { info: { version: '1.1.0' } } },

    'https://api.github.com/repos/o/vis': repoRoute('o/vis', { visibility: 'private' }),
    'https://api.github.com/repos/o/vis/releases/latest': { status: 404 },
    'https://api.github.com/repos/o/vis/tags?per_page=1': { status: 404 },

    'https://api.github.com/repos/o/arch': repoRoute('o/arch', { archived: true }),
    'https://api.github.com/repos/o/arch/releases/latest': { status: 404 },
    'https://api.github.com/repos/o/arch/tags?per_page=1': { status: 404 },

    'https://api.github.com/repos/o/redir': repoRoute('o/redir-new'),
    'https://api.github.com/repos/o/redir/releases/latest': { status: 404 },
    'https://api.github.com/repos/o/redir/tags?per_page=1': { status: 404 },

    'https://api.github.com/repos/o/fail': new HttpError('status', 'https://api.github.com/repos/o/fail', 'HTTP 500 Internal Server Error', { status: 500, retryable: true }),

    'https://api.github.com/repos/o/same': repoRoute('o/same'),
    'https://api.github.com/repos/o/same/releases/latest': { data: { tag_name: 'v1.0.0' } },
    'https://api.github.com/repos/o/same/tags?per_page=1': { data: [{ name: 'v1.0.0' }] },
    'https://registry.npmjs.org/same/latest': { data: { version: '1.0.0' } },
    'https://api.npmjs.org/downloads/point/2015-01-10:2026-12-03/same': { data: { downloads: 100 } },

    'https://registry.npmjs.org/download/latest': { data: { version: '1.0.0' } },
    'https://api.npmjs.org/downloads/point/2015-01-10:2026-12-03/download': { data: { downloads: 250 } },

    'https://api.github.com/repos/o/watch': repoRoute('o/watch'),
    'https://api.github.com/repos/o/watch/releases/latest': { data: { tag_name: 'v0.2.0' } },
    'https://api.github.com/repos/o/watch/tags?per_page=1': { data: [{ name: 'v0.2.0' }] },
  }

  const { report, state } = await runDetection({ tracked, baseline, state: previous, getJson: fixtureGetter(routes), now })
  const byId = new Map(report.projects.map((project) => [project.id, project]))

  const expectStatus = (id: string, status: string): ProjectReport => {
    const project = byId.get(id)
    assert.ok(project, `missing report for ${id}`)
    assert.strictEqual(project.status, status, `${id} status`)
    return project
  }

  const hasChange = (id: string, kind: string, field: string, from: string, to: string): void => {
    const project = byId.get(id)
    assert.ok(project, `missing report for ${id}`)
    assert.ok(
      project.changes.some((change) => change.kind === kind && change.field === field && change.from === from && change.to === to),
      `${id} should report ${kind} ${field} ${from} -> ${to}, got ${JSON.stringify(project.changes)}`,
    )
  }

  expectStatus('rel', 'changed')
  hasChange('rel', 'release', 'release', 'v0.1.0', 'v0.2.0')

  expectStatus('pkg', 'changed')
  hasChange('pkg', 'version', 'pypiVersion', '1.0.0', '1.1.0')
  assert.ok(!byId.get('pkg')?.changes.some((change) => change.kind === 'error'), 'a 404 on releases/latest is not an error')

  expectStatus('vis', 'changed')
  hasChange('vis', 'visibility', 'visibility', 'public', 'private')

  expectStatus('arch', 'changed')
  hasChange('arch', 'stale', 'archived', 'false', 'true')

  expectStatus('redir', 'changed')
  hasChange('redir', 'stale', 'repo', 'o/redir', 'o/redir-new')

  expectStatus('fail', 'error')
  assert.ok(byId.get('fail')?.error.includes('HTTP 500'), 'failure message is kept')
  hasChange('fail', 'error', 'github', '', 'HTTP 500 Internal Server Error')

  expectStatus('same', 'unchanged')
  assert.deepStrictEqual(byId.get('same')?.changes, [])

  expectStatus('download', 'changed')
  hasChange('download', 'downloads', 'npmDownloadsAllTime', '100', '250')

  expectStatus('watch', 'changed')
  hasChange('watch', 'release', 'release', 'v0.1.0', 'v0.2.0')

  assert.ok(!byId.has('skip'), 'ignore tier is skipped')
  assert.strictEqual(report.projects.length, 9)
  assert.strictEqual(state.watch.release, 'v0.2.0', 'state records the observed release')
  assert.ok(!Number.isNaN(Date.parse(report.generatedAt)), 'generatedAt is an ISO timestamp')

  for (const project of report.projects) {
    for (const change of project.changes) {
      assert.strictEqual(typeof change.from, 'string', `${project.id}.${change.field} from is a string`)
      assert.strictEqual(typeof change.to, 'string', `${project.id}.${change.field} to is a string`)
    }
  }

  // A published project with no baseline record is drift, not a silent pass.
  const orphan = await detectProject(
    { id: 'orphan', name: 'Orphan', repo: 'o/orphan', pypi: '', npm: '', tier: 'published' },
    null,
    null,
    { getJson: fixtureGetter({}), now },
  )
  assert.strictEqual(orphan.report.status, 'error')
  assert.ok(orphan.report.error.includes('no record in metadata/projects.json'))

  console.log('detect self-test: ok')
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2))
  const known = new Set(['--self-test', '--dry-run', '--help'])
  const unknown = [...args].filter((arg) => !known.has(arg))
  if (unknown.length > 0) throw new Error(`unknown argument(s): ${unknown.join(', ')}`)

  if (args.has('--help')) {
    console.log('Usage: npm run detect -- [--dry-run|--self-test]')
    return
  }

  if (args.has('--self-test')) {
    await selfTest()
    return
  }

  const dryRun = args.has('--dry-run')
  const tracked = readTracked()
  const baseline = readBaseline()
  const state = readState()

  const { report, state: nextState } = await runDetection({ tracked, baseline, state, getJson })

  if (dryRun) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  writeReport(report)
  writeState(nextState, report.generatedAt)
  flushCache()
  summarize(report)
  console.log(`Report: ${REPORT_PATH}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
