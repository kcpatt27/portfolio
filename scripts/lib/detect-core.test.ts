// scripts/lib/detect-core.test.ts
// Unit test for classify(). Run with: npx tsx --test scripts/lib/detect-core.test.ts

import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, emptyObserved, type Baseline, type Observed, type ObservedFacts } from './detect-core.ts'

function observed(overrides: Partial<Observed> = {}): Observed {
  return { ...emptyObserved(), ...overrides, checked: { ...emptyObserved().checked, ...(overrides.checked ?? {}) } }
}

function previous(overrides: Partial<ObservedFacts> = {}): ObservedFacts {
  return {
    repo: '',
    visibility: '',
    archived: false,
    release: '',
    tag: '',
    pypiVersion: '',
    npmVersion: '',
    npmDownloadsAllTime: null,
    ...overrides,
  }
}

test('release change against metadata/projects.json', () => {
  const baseline: Baseline = { id: 'x', release: 'v0.1.2' }
  const changes = classify(baseline, null, observed({ release: 'v0.2.0', checked: { ...emptyObserved().checked, release: true } }))
  assert.deepEqual(changes, [{ field: 'release', kind: 'release', from: 'v0.1.2', to: 'v0.2.0' }])
})

test('matching facts produce no changes', () => {
  const baseline: Baseline = { id: 'x', release: 'v1.0.0', pypiVersion: '1.0.0', visibility: 'public', npmDownloadsAllTime: 5 }
  const before = previous({ repo: 'o/x', visibility: 'public', release: 'v1.0.0', pypiVersion: '1.0.0', tag: 'v1.0.0', npmDownloadsAllTime: 5 })
  const changes = classify(
    baseline,
    before,
    observed({
      repo: 'o/x',
      visibility: 'public',
      release: 'v1.0.0',
      pypiVersion: '1.0.0',
      tag: 'v1.0.0',
      npmDownloadsAllTime: 5,
      checked: { repo: true, release: true, tag: true, pypi: true, npm: true, downloads: true },
    }),
  )
  assert.deepEqual(changes, [])
})

test('visibility change', () => {
  const changes = classify(
    { id: 'x', visibility: 'public' },
    null,
    observed({ visibility: 'private', checked: { ...emptyObserved().checked, repo: true } }),
  )
  assert.deepEqual(changes, [{ field: 'visibility', kind: 'visibility', from: 'public', to: 'private' }])
})

test('downloads compare against the previous run, then the fact sheet', () => {
  const first = classify(
    { id: 'x', npmDownloadsAllTime: 100 },
    null,
    observed({ npmDownloadsAllTime: 250, checked: { ...emptyObserved().checked, downloads: true } }),
  )
  assert.deepEqual(first, [{ field: 'npmDownloadsAllTime', kind: 'downloads', from: '100', to: '250' }])

  const second = classify(
    { id: 'x', npmDownloadsAllTime: 100 },
    previous({ npmDownloadsAllTime: 250 }),
    observed({ npmDownloadsAllTime: 250, checked: { ...emptyObserved().checked, downloads: true } }),
  )
  assert.deepEqual(second, [], 'a stale fact sheet does not re-report a download that already moved')
})

test('archived and redirected repos are stale', () => {
  const archived = classify(
    { id: 'x', repo: 'o/x', visibility: 'public' },
    previous({ repo: 'o/x', visibility: 'public', archived: false }),
    observed({ repo: 'o/x', visibility: 'public', archived: true, checked: { ...emptyObserved().checked, repo: true } }),
  )
  assert.deepEqual(archived, [{ field: 'archived', kind: 'stale', from: 'false', to: 'true' }])

  const redirected = classify(
    { id: 'x', repo: 'o/old' },
    null,
    observed({ repo: 'o/new', checked: { ...emptyObserved().checked, repo: true } }),
  )
  assert.deepEqual(redirected, [{ field: 'repo', kind: 'stale', from: 'o/old', to: 'o/new' }])
})

test('first observation of a watch project seeds instead of inventing a change', () => {
  const changes = classify(
    null,
    null,
    observed({ release: 'v1.0.0', tag: 'v1.0.0', visibility: 'public', checked: { ...emptyObserved().checked, repo: true, release: true, tag: true } }),
  )
  assert.deepEqual(changes, [])
})

test('a watch project compares against its previous observation', () => {
  const changes = classify(
    null,
    previous({ release: 'v1.0.0', tag: 'v1.0.0' }),
    observed({ release: 'v1.1.0', tag: 'v1.1.0', checked: { ...emptyObserved().checked, release: true, tag: true } }),
  )
  assert.deepEqual(changes, [
    { field: 'release', kind: 'release', from: 'v1.0.0', to: 'v1.1.0' },
    { field: 'tag', kind: 'release', from: 'v1.0.0', to: 'v1.1.0' },
  ])
})

test('unchecked sources are ignored', () => {
  const changes = classify(
    { id: 'x', pypiVersion: '1.0.0' },
    null,
    observed({ pypiVersion: '2.0.0' }),
  )
  assert.deepEqual(changes, [])
})
