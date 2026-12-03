# Issue sync

`scripts/sync-issues.ts` reads `metadata/sync-report.json` and keeps GitHub
issues in step with it. Issues only. No pull requests.

## What it creates

- One rolling digest per ISO week, keyed `digest:<iso-week>`, updated in place.
  It lists new releases, version changes, visibility changes, and download
  changes, plus any decision keys opened that week. Labels: `sync`,
  `sync:digest`.
- A decision issue only for four conditions. Labels: `sync`,
  `sync:needs-decision`, `project:<id>`. Target 0 to 2 per week.
  - visibility flips to `public`: key `<id>:visibility:<from>-to-<to>`
  - a release has no publishable summary in the report or in
    `metadata/timeline.json`: key `<id>:release:<tag>`
  - timeline drift over 30 days: key `<id>:timeline:<tag>`
  - release facts disagree with `RELEASES.md`: key `<id>:release:<tag>`
- A broken issue when the report carries a non-empty `error` for a project.
  Labels: `sync`, `sync:broken`, `project:<id>`. Key `<id>:stale:<iso-week>`.

Labels are created idempotently when missing. Project labels use the neutral
color because the project set is open ended.

## Input contract

The detection branch writes `metadata/sync-report.json`. The shape is in
`metadata/sync-report.example.json`:

```json
{
  "generatedAt": "ISO",
  "projects": [
    {
      "id": "x",
      "name": "X",
      "tier": "published",
      "status": "changed",
      "changes": [{ "field": "release", "kind": "release", "from": "v1", "to": "v2" }],
      "lastChecked": "ISO",
      "error": ""
    }
  ]
}
```

`changes[].kind` drives the rules: `release`, `version`, `visibility`,
`downloads`, `timeline`, `releases-doc`. Optional fields:

- `summary`: the publishable summary. Missing or blank on a `release` change
  opens a decision issue.
- `tag`: the release tag for `timeline` and `releases-doc` keys. Falls back to
  `to`, then `from`.
- `driftDays`: overrides the drift computed from `from` and `to` dates.

Projects with `tier` `archived` or `private` are skipped for decisions. A
refresh error still opens a broken issue.

## Dedupe and closing

The ledger at `metadata/state/sync-ledger.json` is the only dedupe source. It
is never an issue search. Shape:

```json
{
  "keys": {
    "<key>": {
      "issue": 1,
      "pr": null,
      "branch": "status/facts",
      "state": "open",
      "firstSeen": "ISO",
      "lastSeen": "ISO",
      "resolvedBy": null
    }
  }
}
```

`state` moves `open` -> `resolving` on the first run where the key is absent,
then `resolving` -> `closed` on the second consecutive clean run. A key that
reappears goes back to `open` and the issue is reopened. `resolvedBy` is set to
`two consecutive runs` when the issue closes.

This means a decision issue stays open for one extra run after the fact is
fixed, and last week's digest stays open for one run after the new digest
lands. That overlap is deliberate: it keeps a single missed run from closing
anything.

## Commands

```powershell
npx tsx scripts/sync-issues.ts --dry-run    # print actions, no GitHub calls, no ledger write
npx tsx scripts/sync-issues.ts --self-test  # in-memory fixtures, no network
npx tsx scripts/sync-issues.ts              # apply, then write the ledger
```

`--report <path>` and `--ledger <path>` override the defaults.

## Ledger persistence

`detect.yml` persists state on the `status/sync` branch:

1. Restore `metadata/state/sync-ledger.json` and `detect-state.json` from `status/sync` when the branch exists.
2. Run detection and issue sync.
3. Commit only those two state files to `status/sync`, creating the branch on the first run. The ETag cache stays local and is not persisted.
4. Fail the job if the push fails, so an issue is never created without a durable ledger record.

`status/sync` is separate from `status/facts` because the weekly refresh force-pushes the facts branch. A ledger committed there would be discarded.

