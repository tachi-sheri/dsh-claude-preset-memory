/**
 * The model-facing `memory` tool.
 *
 * One tool rather than seven: the actions share a store and a mental model, and
 * a single definition costs less prompt than several descriptions that would
 * have to repeat the same rules.
 */
import { scanMemoryBody } from './security.js'
import { buildReview, similarMemories } from './review.js'

const ACTIONS = ['index', 'list', 'read', 'write', 'search', 'review', 'delete']
const TYPES = ['user', 'feedback', 'project', 'reference']

/** Render any tool value as pretty text. */
function describe(value) {
  try {
    if (typeof value === 'string') return value
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const output = {
  schema: { type: 'json' },
  render(_args, value) {
    return [{ type: 'text', text: describe(value) }]
  },
}

/**
 * @param {import('./store.js').MemoryStore} store
 * @param {{ project?: string, injectIndex?: boolean, staleDays?: number }} config
 */
export function createMemoryTool(store, config = {}) {
  const project = (args) => {
    const value = typeof args?.project === 'string' && args.project.trim() !== ''
      ? args.project.trim()
      : config.project
    return value
  }

  const autoInjected = config.injectIndex !== false
  const description =
    "This project's long-term memory: a short MEMORY.md index plus one topic file per memory. "
    + (autoInjected
      ? 'The index is injected into your context automatically at session start; call "index" only to re-read it after changing memories, or for another project. '
      : 'Call "index" once at the start of a session. ')
    + 'Use "search" then "read" to pull a topic file on demand; "write" to save what should outlive this conversation — corrections, lasting preferences, verified rules with their evidence, and traps. '
    + '"review" returns a maintenance plan (duplicates, stale or oversized memories, index over budget): run it when a write reports the index over its cap, or when maintenance is due.'

  return {
    name: 'memory',
    description,
    parameters: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description:
          '"index" returns the MEMORY.md text, the store location and its size against the cap; '
          + '"list" returns one row per memory with read counters; "read" returns one topic file by slug; '
          + '"write" creates or replaces a memory (checks duplicates, scans for credentials or injected phrasing); '
          + '"search" ranks memories by relevance; "review" returns the maintenance plan; "delete" removes one.',
      },
      project: {
        type: 'string',
        description: 'Project name whose memories to use. Defaults to the configured project.',
      },
      type: {
        type: 'string',
        enum: TYPES,
        description:
          'Only for "write". "user" is who the user is and how they work; "feedback" is a correction they gave '
          + 'or a method they confirmed; "project" is ongoing work, deadlines and decisions not derivable from code; '
          + '"reference" is where to find something outside the repo.',
      },
      title: {
        type: 'string',
        description: 'Only for "write". One short line; it becomes the index entry and the filename.',
      },
      body: {
        type: 'string',
        description:
          'Only for "write". The detail that stays out of the index. Where they apply, include: the rule itself, '
          + 'how it was verified, date and source of a correction, and known traps. Keep it self-contained; '
          + 'the next reader sees this file alone.',
      },
      slug: {
        type: 'string',
        description: 'Only for "read" and "delete". The slug shown by "list" or returned by "write".',
      },
      query: {
        type: 'string',
        description: 'Only for "search". Keywords or a phrase from the memory you are looking for.',
      },
      limit: {
        type: 'number',
        description: 'Only for "search". Maximum hits to return (default 5, maximum 20).',
      },
    },
    output,
    timeoutMs: 20_000,
    execute(args) {
      const name = project(args)
      const action = args?.action ?? 'index'

      if (action === 'index') {
        return {
          project: name,
          root: store.projectDir(name),
          index: store.indexText(name),
          usage: store.usage(name),
          hint:
            'Topic files are not in context. Use action "search" or "read" when you need details, '
            + 'and "write" to save a memory worth keeping across sessions.',
        }
      }

      if (action === 'list') {
        return { project: name, memories: store.list(name), usage: store.usage(name) }
      }

      if (action === 'read') {
        const text = store.read(name, String(args?.slug ?? ''))
        if (text === null) return { project: name, slug: args?.slug ?? '', found: false }
        return { project: name, slug: args?.slug ?? '', found: true, content: text, reads: store.stat(name, args?.slug) }
      }

      if (action === 'write') {
        const record = store.write(name, {
          type: args?.type,
          title: args?.title,
          body: args?.body,
        })
        const duplicates = similarMemories(store, name, {
          body: String(args?.body ?? ''),
          excludeSlug: record.slug,
        })
        const result = {
          project: name,
          written: record,
          usage: record.index,
        }
        if (duplicates.length > 0) {
          result.duplicates = duplicates
          result.duplicateAdvice =
            'These memories look similar to the one just written. If they cover the same topic, '
            + 'merge into one (carry every fact from both) and delete the other; if they differ, ignore this.'
        }
        const warnings = scanMemoryBody(`${args?.title ?? ''}\n${args?.body ?? ''}`)
        if (warnings.length > 0) result.warnings = warnings
        return result
      }

      if (action === 'search') {
        const requested = Number(args?.limit ?? 5)
        const limit = Number.isFinite(requested) ? Math.min(20, Math.max(1, Math.trunc(requested))) : 5
        return { project: name, query: args?.query ?? '', hits: store.search(name, args?.query, limit) }
      }

      if (action === 'review') {
        return buildReview(store, name, { staleDays: config.staleDays ?? 120 })
      }

      if (action === 'delete') {
        const removed = store.remove(name, String(args?.slug ?? ''))
        return { project: name, slug: args?.slug ?? '', removed, usage: store.usage(name) }
      }

      return { error: `unknown action "${String(action)}"; expected one of ${ACTIONS.join(', ')}` }
    },
  }
}
