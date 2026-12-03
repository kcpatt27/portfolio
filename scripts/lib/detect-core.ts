// scripts/lib/detect-core.ts
// Diff and classification for the detection pass. Kept free of fs and network
// so --self-test and the unit test can drive it with fixtures.
//
// Baseline priority:
//   release, pypiVersion, npmVersion, visibility  -> metadata/projects.json
//   tag                                           -> previous observation
//   npmDownloadsAllTime                           -> previous observation
// A tag is not a site fact, and downloads move constantly, so both are
// compared against the last run instead of the committed fact sheet.

export type Tier = 'published' | 'watch' | 'ignore'
export type ChangeKind = 'release' | 'version' | 'visibility' | 'downloads' | 'stale' | 'error'
export type ProjectStatus = 'changed' | 'unchanged' | 'error'

export interface TrackedProject {
  id: string
  name: string
  repo: string
  pypi: string
  npm: string
  tier: Tier
  why?: string
}

export interface Baseline {
  id: string
  name?: string
  repo?: string
  pypi?: string
  npm?: string
  visibility?: string
  release?: string
  pypiVersion?: string
  npmVersion?: string
  npmDownloadsAllTime?: number | null
  version?: string
}

export interface ObservedFacts {
  repo: string
  visibility: string
  archived: boolean
  release: string
  tag: string
  pypiVersion: string
  npmVersion: string
  npmDownloadsAllTime: number | null
}

export interface Observed extends ObservedFacts {
  checked: {
    repo: boolean
    release: boolean
    tag: boolean
    pypi: boolean
    npm: boolean
    downloads: boolean
  }
}

export interface Change {
  field: string
  kind: ChangeKind
  from: string
  to: string
}

export interface ProjectReport {
  id: string
  name: string
  tier: Tier
  status: ProjectStatus
  changes: Change[]
  lastChecked: string
  error: string
}

export interface Report {
  generatedAt: string
  projects: ProjectReport[]
}

export interface JsonResponse<T = unknown> {
  status: number
  data: T | null
}

export type JsonGetter = <T = unknown>(url: string, options?: { allow404?: boolean }) => Promise<JsonResponse<T>>

export function emptyFacts(): ObservedFacts {
  return {
    repo: '',
    visibility: '',
    archived: false,
    release: '',
    tag: '',
    pypiVersion: '',
    npmVersion: '',
    npmDownloadsAllTime: null,
  }
}

export function emptyObserved(): Observed {
  return {
    ...emptyFacts(),
    checked: { repo: false, release: false, tag: false, pypi: false, npm: false, downloads: false },
  }
}

function text(value: string | undefined | null): string {
  return value ?? ''
}

export function classify(baseline: Baseline | null, previous: ObservedFacts | null, observed: Observed): Change[] {
  const changes: Change[] = []
  const repoRef = text(baseline?.repo) || text(previous?.repo)
  const visibilityRef = text(baseline?.visibility) || text(previous?.visibility)
  const releaseRef = baseline ? text(baseline.release) : text(previous?.release)
  const pypiRef = baseline ? text(baseline.pypiVersion) : text(previous?.pypiVersion)
  const npmRef = baseline ? text(baseline.npmVersion) : text(previous?.npmVersion)
  const downloadsRef = previous ? previous.npmDownloadsAllTime : (baseline?.npmDownloadsAllTime ?? null)
  const archivedRef = previous ? previous.archived : false
  // A first observation of a watch project has nothing to compare against.
  // Seeding it must not look like a release or a download event.
  const hasRef = baseline !== null || previous !== null

  if (observed.checked.repo) {
    if (repoRef && observed.repo && observed.repo !== repoRef) {
      changes.push({ field: 'repo', kind: 'stale', from: repoRef, to: observed.repo })
    }
    if (hasRef && observed.archived !== archivedRef) {
      changes.push({ field: 'archived', kind: 'stale', from: String(archivedRef), to: String(observed.archived) })
    }
    if (visibilityRef && observed.visibility && observed.visibility !== visibilityRef) {
      changes.push({ field: 'visibility', kind: 'visibility', from: visibilityRef, to: observed.visibility })
    }
  }

  if (hasRef && observed.checked.release && observed.release !== releaseRef) {
    changes.push({ field: 'release', kind: 'release', from: releaseRef, to: observed.release })
  }

  if (observed.checked.tag && previous && observed.tag !== previous.tag) {
    changes.push({ field: 'tag', kind: 'release', from: previous.tag, to: observed.tag })
  }

  if (hasRef && observed.checked.pypi && observed.pypiVersion !== pypiRef) {
    changes.push({ field: 'pypiVersion', kind: 'version', from: pypiRef, to: observed.pypiVersion })
  }

  if (hasRef && observed.checked.npm && observed.npmVersion !== npmRef) {
    changes.push({ field: 'npmVersion', kind: 'version', from: npmRef, to: observed.npmVersion })
  }

  if (hasRef && observed.checked.downloads && observed.npmDownloadsAllTime !== downloadsRef) {
    changes.push({
      field: 'npmDownloadsAllTime',
      kind: 'downloads',
      from: downloadsRef === null ? '' : String(downloadsRef),
      to: observed.npmDownloadsAllTime === null ? '' : String(observed.npmDownloadsAllTime),
    })
  }

  return changes
}

export interface DetectContext {
  getJson: JsonGetter
  now: Date
}

interface SourceError {
  source: string
  message: string
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

async function observeGithub(project: TrackedProject, baseline: Baseline | null, observed: Observed, errors: SourceError[], getJson: JsonGetter): Promise<void> {
  const url = `https://api.github.com/repos/${project.repo}`
  let repo: { full_name?: string; visibility?: string; archived?: boolean } | null
  try {
    const result = await getJson<{ full_name?: string; visibility?: string; archived?: boolean }>(url, { allow404: true })
    if (result.status === 404) {
      if (baseline?.visibility === 'public') {
        observed.repo = project.repo
        observed.visibility = 'unavailable'
        observed.checked.repo = true
      } else {
        errors.push({ source: 'github', message: `repository ${project.repo} is not readable (404)` })
      }
      return
    }
    repo = result.data
  } catch (error) {
    errors.push({ source: 'github', message: errorMessage(error) })
    return
  }

  if (!repo) {
    errors.push({ source: 'github', message: `empty repository response for ${project.repo}` })
    return
  }

  observed.repo = text(repo.full_name) || project.repo
  observed.visibility = text(repo.visibility) || 'unknown'
  observed.archived = repo.archived === true
  observed.checked.repo = true

  try {
    const release = await getJson<{ tag_name?: string }>(`${url}/releases/latest`, { allow404: true })
    observed.release = release.status === 404 ? '' : text(release.data?.tag_name)
    observed.checked.release = true
  } catch (error) {
    errors.push({ source: 'github.release', message: errorMessage(error) })
  }

  try {
    const tags = await getJson<Array<{ name?: string }>>(`${url}/tags?per_page=1`, { allow404: true })
    observed.tag = tags.status === 404 ? '' : text(tags.data?.[0]?.name)
    observed.checked.tag = true
  } catch (error) {
    errors.push({ source: 'github.tags', message: errorMessage(error) })
  }
}

async function observePypi(project: TrackedProject, observed: Observed, errors: SourceError[], getJson: JsonGetter): Promise<void> {
  try {
    const result = await getJson<{ info?: { version?: string } }>(`https://pypi.org/pypi/${project.pypi}/json`)
    const version = text(result.data?.info?.version)
    if (!version) {
      errors.push({ source: 'pypi', message: `PyPI response for ${project.pypi} has no info.version` })
      return
    }
    observed.pypiVersion = version
    observed.checked.pypi = true
  } catch (error) {
    errors.push({ source: 'pypi', message: errorMessage(error) })
  }
}

async function observeNpm(project: TrackedProject, today: string, observed: Observed, errors: SourceError[], getJson: JsonGetter): Promise<void> {
  const name = encodeURIComponent(project.npm)
  try {
    const result = await getJson<{ version?: string }>(`https://registry.npmjs.org/${name}/latest`)
    const version = text(result.data?.version)
    if (!version) {
      errors.push({ source: 'npm', message: `npm response for ${project.npm} has no version` })
      return
    }
    observed.npmVersion = version
    observed.checked.npm = true
  } catch (error) {
    errors.push({ source: 'npm', message: errorMessage(error) })
  }

  try {
    const result = await getJson<{ downloads?: number }>(`https://api.npmjs.org/downloads/point/2015-01-10:${today}/${name}`)
    const downloads = result.data?.downloads
    if (typeof downloads !== 'number' || !Number.isFinite(downloads)) {
      errors.push({ source: 'npm.downloads', message: `npm downloads response for ${project.npm} has no count` })
      return
    }
    observed.npmDownloadsAllTime = downloads
    observed.checked.downloads = true
  } catch (error) {
    errors.push({ source: 'npm.downloads', message: errorMessage(error) })
  }
}

export async function detectProject(
  project: TrackedProject,
  baseline: Baseline | null,
  previous: ObservedFacts | null,
  ctx: DetectContext,
): Promise<{ report: ProjectReport; facts: ObservedFacts }> {
  const lastChecked = ctx.now.toISOString()

  if (project.tier === 'published' && !baseline) {
    const message = `published project ${project.id} has no record in metadata/projects.json`
    return {
      report: {
        id: project.id,
        name: project.name,
        tier: project.tier,
        status: 'error',
        changes: [{ field: 'baseline', kind: 'error', from: '', to: message }],
        lastChecked,
        error: message,
      },
      facts: previous ?? emptyFacts(),
    }
  }

  const observed = emptyObserved()
  if (previous) Object.assign(observed, previous)

  const errors: SourceError[] = []
  if (project.repo) await observeGithub(project, baseline, observed, errors, ctx.getJson)
  if (project.pypi) await observePypi(project, observed, errors, ctx.getJson)
  if (project.npm) await observeNpm(project, ctx.now.toISOString().slice(0, 10), observed, errors, ctx.getJson)

  const changes = classify(baseline, previous, observed)
  for (const error of errors) {
    changes.push({ field: error.source, kind: 'error', from: '', to: error.message })
  }

  const facts: ObservedFacts = {
    repo: observed.repo,
    visibility: observed.visibility,
    archived: observed.archived,
    release: observed.release,
    tag: observed.tag,
    pypiVersion: observed.pypiVersion,
    npmVersion: observed.npmVersion,
    npmDownloadsAllTime: observed.npmDownloadsAllTime,
  }

  return {
    report: {
      id: project.id,
      name: project.name,
      tier: project.tier,
      status: errors.length > 0 ? 'error' : changes.length > 0 ? 'changed' : 'unchanged',
      changes,
      lastChecked,
      error: errors.map((error) => error.message).join('; '),
    },
    facts,
  }
}

export interface RunInput {
  tracked: TrackedProject[]
  baseline: Baseline[]
  state: Record<string, ObservedFacts>
  getJson: JsonGetter
  now?: Date
}

export async function runDetection(input: RunInput): Promise<{ report: Report; state: Record<string, ObservedFacts> }> {
  const now = input.now ?? new Date()
  const byId = new Map(input.baseline.map((project) => [project.id, project]))
  const state: Record<string, ObservedFacts> = { ...input.state }
  const reports: ProjectReport[] = []

  for (const project of input.tracked) {
    if (project.tier === 'ignore') continue
    const result = await detectProject(project, byId.get(project.id) ?? null, state[project.id] ?? null, {
      getJson: input.getJson,
      now,
    })
    reports.push(result.report)
    state[project.id] = result.facts
  }

  return { report: { generatedAt: now.toISOString(), projects: reports }, state }
}
