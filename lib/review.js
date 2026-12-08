/**
 * Maintenance scan over a memory project — the dreaming half of the memory
 * system. It never rewrites anything itself: it computes what looks duplicated,
 * stale, oversized or over-budget, and hands the model an action list to
 * execute with the ordinary write/delete actions, plus the correction
 * discipline (dated replacements, marked conflicts) to apply while doing so.
 */
import { join } from 'node:path'
import { grams, parseFrontmatter } from './store.js'

/** Jaccard similarity at or above this counts as a duplicate candidate. */
export const SIMILARITY_THRESHOLD = 0.72
/** Topic bodies larger than this are flagged for trimming. */
export const OVERSIZED_BYTES = 8000

/** Jaccard similarity of two texts over character-bigram sets (0..1). */
export function similarity(a, b) {
  const ga = grams(a)
  const gb = grams(b)
  if (ga.size === 0 || gb.size === 0) return 0
  let shared = 0
  for (const g of ga) if (gb.has(g)) shared += 1
  return shared / (ga.size + gb.size - shared)
}

export function ageDays(iso, now = Date.now()) {
  const t = Date.parse(String(iso ?? ''))
  if (Number.isNaN(t)) return 0
  return Math.max(0, (now - t) / 86_400_000)
}

/**
 * Memories whose body is close to a candidate body, for the write path.
 * Body-only on purpose: the same topic rewritten under a new title is the
 * classic duplicate; a same-title replace is already handled by `write`.
 * @returns {Array<{ slug: string, title: string, score: number }>}
 */
export function similarMemories(store, project, { body, excludeSlug, limit = 3, threshold = SIMILARITY_THRESHOLD }) {
  const query = String(body ?? '')
  const hits = []
  for (const entry of store.list(project)) {
    if (entry.slug === excludeSlug) continue
    const raw = store.read(project, entry.slug, { record: false })
    if (raw === null) continue
    const score = similarity(query, parseFrontmatter(raw).body.trim())
    if (score >= threshold) hits.push({ slug: entry.slug, title: entry.title, score: Number(score.toFixed(3)) })
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, limit)
}

function bodyOf(store, project, entry) {
  const raw = store.read(project, entry.slug, { record: false })
  if (raw === null) return ''
  return parseFrontmatter(raw).body.trim()
}

/**
 * Full maintenance report for one project.
 * @param {import('./store.js').MemoryStore} store
 */
export function buildReview(store, project, { staleDays = 120, now = Date.now() } = {}) {
  const usage = store.usage(project)
  const entries = store.list(project)
  const byType = {}
  for (const entry of entries) byType[entry.type] = (byType[entry.type] ?? 0) + 1

  const bodies = new Map(entries.map((entry) => [entry.slug, bodyOf(store, project, entry)]))

  const duplicatePairs = []
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]
      const b = entries[j]
      // Bodies only: near-identical bodies under different titles are the
      // duplicate pattern that matters; similar titles with different bodies
      // are just related memories.
      const score = similarity(bodies.get(a.slug), bodies.get(b.slug))
      if (score >= SIMILARITY_THRESHOLD) {
        duplicatePairs.push({ score: Number(score.toFixed(3)), memories: [
          { slug: a.slug, title: a.title },
          { slug: b.slug, title: b.title },
        ] })
      }
    }
  }
  duplicatePairs.sort((x, y) => y.score - x.score)
  const duplicates = duplicatePairs.slice(0, 6)

  const stale = []
  const oversized = []
  for (const entry of entries) {
    const body = bodies.get(entry.slug) ?? ''
    if (ageDays(entry.modified, now) > staleDays && entry.reads <= 1) {
      stale.push({
        slug: entry.slug,
        title: entry.title,
        modified: entry.modified,
        reads: entry.reads,
        lastRead: entry.lastRead,
      })
    }
    const bytes = Buffer.byteLength(body, 'utf8')
    if (bytes > OVERSIZED_BYTES) oversized.push({ slug: entry.slug, title: entry.title, bytes })
  }

  const nextActions = []
  if (usage.over) {
    nextActions.push(
      `The index is over its cap (${usage.lines}/${usage.maxLines} lines, ${usage.bytes}/${usage.maxBytes} bytes). `
      + 'Merge or delete memories until it fits; "project" entries usually carry the most mergeable history.',
    )
  }
  for (const pair of duplicates) {
    const [a, b] = pair.memories
    nextActions.push(
      `Merge "${a.title}" (${a.slug}) and "${b.title}" (${b.slug}) — ${pair.score} similar. `
      + 'Keep the better title, carry every fact from both files, then delete the other slug.',
    )
  }
  if (stale.length > 0) {
    nextActions.push(
      `Rewrite or delete ${stale.length} stale, rarely-read ${stale.length === 1 ? 'memory' : 'memories'} `
      + `(${stale.map((s) => s.slug).join(', ')}): verify against the session records first, then update in place or remove.`,
    )
  }
  for (const o of oversized) {
    nextActions.push(`Trim "${o.title}" (${o.slug}, ${o.bytes} bytes): distil it to rules and pointers instead of copying source material.`)
  }
  if (nextActions.length === 0) nextActions.push('Nothing to maintain: index under budget, no duplicates, no stale or oversized memories.')

  return {
    project,
    usage,
    total: entries.length,
    byType,
    duplicates,
    stale,
    oversized,
    nextActions,
    hints: [
      'When correcting a memory, record what it replaced with date and source ("was X until <date>, per <source>") instead of silently overwriting.',
      'When two memories conflict and you cannot tell which is current, keep both and mark "CONFLICT:" with each side — do not guess which is right.',
    ],
  }
}
