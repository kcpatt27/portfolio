// scripts/facts-report.mjs
// Builds the body of the weekly "chore: portfolio facts refresh" issue.
// Old facts come from HEAD (the commit the job started from); new facts come
// from the working tree after `npm run refresh`. Run locally with:
//   node scripts/facts-report.mjs
// Self-check: node scripts/facts-report.mjs --self-test

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert'

const FILE = 'metadata/projects.json'

function diffProjects(oldProjects, newProjects) {
  const oldById = new Map(oldProjects.map((project) => [project.id, project]))
  const touched = []
  const blocks = []
  let fields = 0

  for (const project of newProjects) {
    const before = oldById.get(project.id)
    const rows = []
    if (!before) {
      rows.push(`+ ${project.id}: added`)
      fields += 1
    } else {
      for (const key of Object.keys(project)) {
        const a = JSON.stringify(before[key] ?? null)
        const b = JSON.stringify(project[key] ?? null)
        if (a !== b) {
          rows.push(`- ${project.id}.${key}: ${a}`)
          rows.push(`+ ${project.id}.${key}: ${b}`)
          fields += 1
        }
      }
    }
    if (rows.length > 0) {
      touched.push(project.id)
      blocks.push(rows.join('\n'))
    }
  }

  const newIds = new Set(newProjects.map((project) => project.id))
  for (const old of oldProjects) {
    if (!newIds.has(old.id)) {
      touched.push(old.id)
      blocks.push(`- ${old.id}: removed`)
      fields += 1
    }
  }

  return { touched, blocks, fields }
}

function summarize(diff) {
  if (diff.touched.length === 0) return 'No metadata field changes; only rendered output changed.'
  const projects = diff.touched.length === 1 ? 'project' : 'projects'
  const fields = diff.fields === 1 ? 'field' : 'fields'
  return `${diff.touched.length} ${projects} changed (${diff.fields} ${fields}): ${diff.touched.join(', ')}.`
}

function main() {
  const oldData = JSON.parse(execFileSync('git', ['show', `HEAD:${FILE}`], { encoding: 'utf8' }))
  const newData = JSON.parse(readFileSync(FILE, 'utf8'))
  const diff = diffProjects(oldData.projects ?? [], newData.projects ?? [])
  const stat = execFileSync('git', ['diff', '--stat'], { encoding: 'utf8' }).trim()
  const repo = process.env.GITHUB_REPOSITORY ?? 'kcpatt27/portfolio'
  const server = process.env.GITHUB_SERVER_URL ?? 'https://github.com'
  const compare = `https://github.com/${repo}/compare/main...status/facts?expand=1`
  const runUrl = process.env.RUN_URL ?? `${server}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID ?? 'unknown'}`

  const body = [
    summarize(diff),
    '',
    `Compare: ${compare}`,
    '',
    `Run: ${runUrl}`,
    '',
    '```',
    stat || '(no diff)',
    '```',
    '',
    `<details><summary>Field diff: ${FILE}</summary>`,
    '',
    '```diff',
    diff.blocks.join('\n') || '(no field changes)',
    '```',
    '',
    '</details>',
    '',
    'Review the diff and merge to deploy.',
    '',
  ]

  console.log(body.join('\n'))
}

if (process.argv.includes('--self-test')) {
  const before = [{ id: 'x', version: 'v1', status: 'Public' }, { id: 'gone', version: '' }]
  const after = [{ id: 'x', version: 'v2', status: 'Public' }, { id: 'new', version: 'v1' }]
  const diff = diffProjects(before, after)
  assert.deepStrictEqual(diff.touched, ['x', 'new', 'gone'])
  assert.strictEqual(diff.fields, 3)
  assert.ok(diff.blocks[0].includes('- x.version: "v1"'))
  assert.ok(diff.blocks[0].includes('+ x.version: "v2"'))
  assert.ok(!diff.blocks[0].includes('status'))
  assert.strictEqual(diffProjects(before, before).touched.length, 0)
  assert.ok(summarize(diffProjects(before, before)).includes('No metadata field changes'))
  console.log('facts-report self-test: ok')
  process.exit(0)
}

main()
