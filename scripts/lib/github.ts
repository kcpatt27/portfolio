// scripts/lib/github.ts
// JSON GET helper for the detection pass: ETag cache, timeout, bounded
// retries, and typed errors. The cache lives in metadata/state/ so a repeated
// run can answer 304 Not Modified without spending quota.
//
// Only api.github.com gets the GITHUB_TOKEN header. PyPI and npm are public and
// must never receive it.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export type HttpErrorKind = 'timeout' | 'network' | 'status' | 'parse'

export class HttpError extends Error {
  readonly kind: HttpErrorKind
  readonly url: string
  readonly status: number
  readonly retryable: boolean

  constructor(kind: HttpErrorKind, url: string, message: string, options: { status?: number; retryable?: boolean } = {}) {
    super(message)
    this.name = 'HttpError'
    this.kind = kind
    this.url = url
    this.status = options.status ?? 0
    this.retryable = options.retryable ?? false
  }
}

export interface JsonResult<T = unknown> {
  status: number
  data: T | null
  etag: string
  cached: boolean
}

export interface GetJsonOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  retries?: number
  allow404?: boolean
}

interface CacheEntry {
  etag: string
  fetchedAt: string
  data: unknown
}

type CacheFile = Record<string, CacheEntry>

export const CACHE_PATH = resolve(process.cwd(), 'metadata/state/github-cache.json')

let cache: CacheFile | null = null
let dirty = false

function loadCache(): CacheFile {
  if (cache) return cache
  try {
    const parsed = JSON.parse(readFileSync(CACHE_PATH, 'utf8')) as unknown
    cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as CacheFile) : {}
  } catch {
    cache = {}
  }
  return cache
}

export function flushCache(): void {
  if (!dirty) return
  mkdirSync(dirname(CACHE_PATH), { recursive: true })
  writeFileSync(CACHE_PATH, `${JSON.stringify(loadCache(), null, 2)}\n`)
  dirty = false
}

export function cachedCount(): number {
  return Object.keys(loadCache()).length
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function backoffMs(attempt: number, response?: Response): number {
  const retryAfter = Number(response?.headers.get('retry-after') ?? '')
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(5000, retryAfter * 1000)
  return Math.min(2000, 250 * 2 ** attempt)
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name
  return name === 'TimeoutError' || name === 'AbortError'
}

function headersFor(url: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    'user-agent': 'portfolio-detect',
    ...extra,
  }
  if (new URL(url).hostname === 'api.github.com') {
    headers.accept = 'application/vnd.github+json'
    const token = process.env.GITHUB_TOKEN
    if (token) headers.authorization = `Bearer ${token}`
  }
  return headers
}

// GET a JSON document. A 404 is returned as { status: 404, data: null } when
// allow404 is set; otherwise it is an HttpError like any other bad status.
// Retries cover timeouts, network errors, 429, and 5xx, never 4xx auth or
// validation failures.
export async function getJson<T = unknown>(url: string, options: GetJsonOptions = {}): Promise<JsonResult<T>> {
  const { timeoutMs = 8000, retries = 2, allow404 = false } = options
  const entry = loadCache()[url]
  const headers = headersFor(url, options.headers)
  if (entry?.etag) headers['if-none-match'] = entry.etag

  let attempt = 0
  for (;;) {
    let response: Response
    try {
      response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      const kind: HttpErrorKind = isTimeout(error) ? 'timeout' : 'network'
      if (attempt < retries) {
        await sleep(backoffMs(attempt))
        attempt += 1
        continue
      }
      const detail = (error as Error).message
      throw new HttpError(kind, url, `${kind} error for ${url}: ${detail}`, { retryable: true })
    }

    if (response.status === 304) {
      if (!entry) throw new HttpError('status', url, `HTTP 304 without a cached body for ${url}`, { status: 304 })
      return { status: 304, data: entry.data as T, etag: entry.etag, cached: true }
    }

    if (response.status === 404 && allow404) {
      return { status: 404, data: null, etag: '', cached: false }
    }

    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500
      if (retryable && attempt < retries) {
        await sleep(backoffMs(attempt, response))
        attempt += 1
        continue
      }
      throw new HttpError('status', url, `HTTP ${response.status} ${response.statusText} for ${url}`, {
        status: response.status,
        retryable,
      })
    }

    const text = await response.text()
    let data: T
    try {
      data = JSON.parse(text) as T
    } catch {
      throw new HttpError('parse', url, `invalid JSON from ${url}`)
    }

    const etag = response.headers.get('etag') ?? ''
    if (etag) {
      loadCache()[url] = { etag, fetchedAt: new Date().toISOString(), data }
      dirty = true
    }
    return { status: response.status, data, etag, cached: false }
  }
}
