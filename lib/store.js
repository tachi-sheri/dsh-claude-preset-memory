/**
 * Memory store: a `MEMORY.md` index plus one topic file per memory.
 *
 * Layout:
 *   <root>/<project>/MEMORY.md        index, read capped at maxLines / maxBytes
 *   <root>/<project>/<slug>.md        one memory each, YAML frontmatter
 *   <root>/<project>/.stats.json      read counters per slug (sidecar, best-effort)
 *
 * The index is what enters context; topic files are read on demand. That split
 * is the whole point: a project can accumulate hundreds of memories without
 * any of them costing context until they are needed.
 *
 * No dependencies: plain node:fs + node:path.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'

/** Allowed memory kinds, in index order. */
export const TYPES = ['user', 'feedback', 'project', 'reference']

/** Human labels used by the index headings. */
export const TYPE_LABELS = {
  user: 'User role and preferences',
  feedback: 'Corrections from the user',
  project: 'Project work and decisions',
  reference: 'Where to find things',
}

const FRONTMATTER = /^---\s*\n([\s\S]*?)\n---\s*\n?/
const STATS_FILE = '.stats.json'

/** Filesystem-safe, readable slug; keeps CJK, drops punctuation. */
export function slugify(title) {
  const cleaned = String(title ?? '')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return (cleaned || 'memory').slice(0, 60)
}

/** Parse the leading `---` block into a flat string map. */
export function parseFrontmatter(text) {
  const match = FRONTMATTER.exec(text)
  if (match === null) return { meta: {}, body: text }
  const meta = {}
  for (const line of match[1].split('\n')) {
    const at = line.indexOf(':')
    if (at < 0) continue
    meta[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return { meta, body: text.slice(match[0].length) }
}

/** Character-bigram set of a string; the shared token unit for scoring. */
export function grams(value) {
  const s = value.toLowerCase()
  if (s.length < 2) return new Set(s === '' ? [] : [s])
  const out = new Set()
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2))
  return out
}

/** Share of `query`'s bigrams present in `text`, plus a small exact-substring bonus. */
function overlap(query, text) {
  const q = grams(query)
  if (q.size === 0) return 0
  const t = grams(text)
  let hit = 0
  for (const g of q) if (t.has(g)) hit += 1
  return hit / q.size + (text.toLowerCase().includes(query.toLowerCase()) ? 0.3 : 0)
}

/** Titles are one line; control characters would corrupt the frontmatter. */
function oneLine(value) {
  return String(value ?? '')
    .replace(/[\r\n\t\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** Project names become directory names: keep them inside the memory root. */
function safeProjectName(value, fallback) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[^\p{L}\p{N}_.-]+/gu, '-')
    .replace(/\.{2,}/g, '')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
  return cleaned || fallback
}

/** A slug from model input may only name a file inside the project directory. */
function assertSlug(slug) {
  const value = String(slug ?? '')
  if (value === '' || value.includes('..')) return null
  return /^[\p{L}\p{N}_.-]+$/u.test(value) ? value : null
}

/** Atomically replace a text file (used by every store write). */
export function replaceFile(path, text) {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, path)
}

export class MemoryStore {
  /**
   * @param {string} root - absolute directory holding one subdirectory per project
   * @param {{ maxLines?: number, maxBytes?: number, defaultProject?: string }} [options]
   */
  constructor(root, options = {}) {
    this.root = root
    this.maxLines = options.maxLines ?? 200
    this.maxBytes = options.maxBytes ?? 25 * 1024
    this.defaultProject = options.defaultProject ?? 'default'
  }

  /** Absolute directory for one project; created on demand. */
  projectDir(project) {
    const name = safeProjectName(project ?? '', this.defaultProject)
    const dir = join(this.root, name)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  statsPath(project) {
    return join(this.projectDir(project), STATS_FILE)
  }

  /** Read counters keyed by slug; unreadable sidecars read as empty. */
  loadStats(project) {
    const path = this.statsPath(project)
    if (!existsSync(path)) return {}
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  saveStats(project, stats) {
    try {
      replaceFile(this.statsPath(project), JSON.stringify(stats, null, 2))
    } catch {
      // Counters are advisory; a failed sidecar write must not fail the read.
    }
  }

  recordRead(project, slug) {
    const stats = this.loadStats(project)
    const entry = stats[String(slug)] ?? { reads: 0, lastRead: null }
    entry.reads = Number(entry.reads ?? 0) + 1
    entry.lastRead = new Date().toISOString()
    stats[String(slug)] = entry
    this.saveStats(project, stats)
    return entry
  }

  /** Read counters for one slug; `{ reads: 0 }` when never read. */
  stat(project, slug) {
    return this.loadStats(project)[String(slug)] ?? { reads: 0, lastRead: null }
  }

  /** Current index text, truncated to the read budget. */
  indexText(project) {
    const path = join(this.projectDir(project), 'MEMORY.md')
    if (!existsSync(path)) return ''
    return this.capIndex(readFileSync(path, 'utf8'))
  }

  /** Enforce the line and byte caps, marking the cut instead of truncating silently. */
  capIndex(text) {
    if (text === '') return ''
    const marker = '…[index truncated at its read cap — run a memory "review" to slim it]'
    const body = text.replace(/\n$/, '')
    let lines = body.split('\n')
    let cut = false
    // The marker line is part of the cap: reserve it while trimming.
    while (lines.length > 0
      && (lines.length + 1 > this.maxLines
        || Buffer.byteLength(`${lines.join('\n')}\n${marker}`, 'utf8') > this.maxBytes)) {
      lines = lines.slice(0, -1)
      cut = true
    }
    if (!cut) return text
    if (lines.length === 0) {
      // One line longer than the byte cap: hard-cut it on a character boundary.
      const budget = Math.max(0, this.maxBytes - Buffer.byteLength(`\n${marker}`, 'utf8'))
      let out = ''
      for (const char of body) {
        if (Buffer.byteLength(out + char, 'utf8') > budget) break
        out += char
      }
      return out === '' ? marker : `${out}\n${marker}`
    }
    return `${lines.join('\n')}\n${marker}`
  }

  /** Index size against its cap; `over` means the next session would lose entries. */
  usage(project) {
    const path = join(this.projectDir(project), 'MEMORY.md')
    const full = existsSync(path) ? readFileSync(path, 'utf8') : ''
    const lines = full === '' ? 0 : full.replace(/\n$/, '').split('\n').length
    const bytes = Buffer.byteLength(full, 'utf8')
    return {
      lines,
      bytes,
      maxLines: this.maxLines,
      maxBytes: this.maxBytes,
      over: lines > this.maxLines || bytes > this.maxBytes,
    }
  }

  /** All topic files for a project, newest first, with read counters. */
  list(project) {
    const dir = this.projectDir(project)
    const stats = this.loadStats(project)
    const out = []
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.md') || file === 'MEMORY.md') continue
      const slug = file.slice(0, -3)
      const { meta } = parseFrontmatter(readFileSync(join(dir, file), 'utf8'))
      const counters = stats[slug] ?? {}
      out.push({
        slug,
        type: TYPES.includes(meta.type) ? meta.type : 'project',
        title: meta.title ?? slug,
        modified: meta.modified ?? '',
        created: meta.created ?? '',
        reads: Number(counters.reads ?? 0),
        lastRead: counters.lastRead ?? null,
      })
    }
    out.sort((a, b) => String(b.modified).localeCompare(String(a.modified)))
    return out
  }

  /** Rebuild MEMORY.md from the topic files. */
  rewriteIndex(project) {
    const dir = this.projectDir(project)
    const entries = this.list(project)
    const lines = [`# Memory index (${basename(dir)})`, '', '> One line per memory. Details live in the topic files; read them only when needed.', '']
    for (const type of TYPES) {
      const group = entries.filter((entry) => entry.type === type)
      if (group.length === 0) continue
      lines.push(`## ${TYPE_LABELS[type]}`, '')
      for (const entry of group) {
        lines.push(`- [${entry.title}](${entry.slug}.md) — ${String(entry.modified).slice(0, 10)}`)
      }
      lines.push('')
    }
    const text = lines.join('\n')
    replaceFile(join(dir, 'MEMORY.md'), text)
    return text
  }

  /**
   * Create or replace one memory. A file whose frontmatter title matches is
   * replaced in place (created date preserved, links stay valid); a colliding
   * slug with a different title gets `-2`, `-3`, … instead of overwriting.
   * @returns {{ slug: string, type: string, title: string, created: string, modified: string, path: string, replaced: boolean, index: object }}
   */
  write(project, { type, title, body }) {
    const kind = TYPES.includes(type) ? type : 'project'
    const heading = oneLine(title)
    const content = String(body ?? '').trim()
    if (heading === '' || content === '') throw new Error('memory.write requires a non-empty title and body')
    const dir = this.projectDir(project)
    const base = slugify(heading)
    let slug = base
    let replaced = false
    for (let n = 2; n < 100; n += 1) {
      const path = join(dir, `${slug}.md`)
      if (!existsSync(path)) break
      const { meta: old } = parseFrontmatter(readFileSync(path, 'utf8'))
      if (old.title === heading) {
        replaced = true
        break
      }
      slug = `${base}-${n}`
    }
    const path = join(dir, `${slug}.md`)
    const existing = existsSync(path) ? parseFrontmatter(readFileSync(path, 'utf8')).meta : {}
    const now = new Date().toISOString()
    const created = existing.created ?? now
    const text = [
      '---',
      `type: ${kind}`,
      `title: ${heading}`,
      `created: ${created}`,
      `modified: ${now}`,
      '---',
      '',
      content,
      '',
    ].join('\n')
    replaceFile(path, text)
    this.rewriteIndex(project)
    return { slug, type: kind, title: heading, created, modified: now, path, replaced, index: this.usage(project) }
  }

  /** Topic file contents, or null when it does not exist or the slug is unsafe. */
  read(project, slug, { record = true } = {}) {
    const safe = assertSlug(slug)
    if (safe === null) return null
    const path = join(this.projectDir(project), `${safe}.md`)
    if (!existsSync(path)) return null
    if (record) this.recordRead(project, safe)
    return readFileSync(path, 'utf8')
  }

  /** Remove one memory, its counters, and refresh the index. */
  remove(project, slug) {
    const safe = assertSlug(slug)
    if (safe === null) return false
    const path = join(this.projectDir(project), `${safe}.md`)
    if (!existsSync(path)) return false
    rmSync(path)
    const stats = this.loadStats(project)
    if (Object.hasOwn(stats, safe)) {
      delete stats[safe]
      this.saveStats(project, stats)
    }
    this.rewriteIndex(project)
    return true
  }

  /** Score topic files against the query; title hits count double. */
  search(project, query, limit = 5) {
    const text = String(query ?? '').trim()
    if (text === '') return []
    const terms = text.split(/\s+/).filter((term) => term !== '')
    const dir = this.projectDir(project)
    const hits = []
    for (const entry of this.list(project)) {
      const raw = readFileSync(join(dir, `${entry.slug}.md`), 'utf8')
      const { body } = parseFrontmatter(raw)
      let score = 0
      for (const term of terms) {
        score += 2 * overlap(term, entry.title) + overlap(term, body)
      }
      if (score <= 0) continue
      hits.push({
        slug: entry.slug,
        type: entry.type,
        title: entry.title,
        modified: entry.modified,
        score: Number(score.toFixed(3)),
        excerpt: excerptAround(terms, body),
      })
    }
    hits.sort((a, b) => b.score - a.score)
    return hits.slice(0, limit)
  }
}

/** A short window around the first query-term occurrence in a body. */
function excerptAround(terms, body) {
  const trimmed = body.trim()
  if (trimmed === '') return ''
  const lower = trimmed.toLowerCase()
  let at = -1
  for (const term of terms) {
    const found = lower.indexOf(term.toLowerCase())
    if (found >= 0 && (at < 0 || found < at)) at = found
  }
  const start = Math.max(0, (at < 0 ? 0 : at) - 60)
  const end = Math.min(trimmed.length, start + 240)
  let excerpt = trimmed.slice(start, end).replace(/\s+/g, ' ').trim()
  if (start > 0) excerpt = `…${excerpt}`
  if (end < trimmed.length) excerpt += '…'
  return excerpt
}
