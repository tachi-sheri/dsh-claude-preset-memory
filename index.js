/**
 * dsh-claude-preset-memory — Claude Code preset + auto memory for DeepSeek Harness.
 *
 * DSH already ships two of the four memory layers from Anthropic's "components
 * of agent memory":
 *   - instructions: CLAUDE.md / AGENTS.md are loaded by the harness itself
 *   - transcript:   session logs (zstd JSONL under ~/.dsh/sessions) are the
 *                   ground truth to verify memories against
 *   - compaction:   the 9-section checkpoint compressor lives in
 *                   dsh-compaction-basic
 *
 * This bundle adds the layers that were missing: the notes the model writes
 * for itself (store + tool), and the small auto-injected slice of them that
 * opens every session (the capped index, registered as a system-prompt
 * section whose text is re-read at each assembly), plus a maintenance scan
 * ("review") that plays the dreaming role on demand.
 *
 * `defineTool` is resolved at apply time from the running installation rather
 * than imported at the top level. A bundle installed as a linked directory keeps
 * its real path outside the profile, so Node's ESM resolution cannot see the
 * harness' own packages from here; `ctx.loader.import` and a require anchored at
 * DSH_INSTALL_DIR both can. This mirrors how dsh-claude-preset loads its
 * compaction backend, and it keeps the bundle free of npm dependencies.
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from './lib/store.js'
import { createMemoryTool } from './lib/tools.js'
import { PROMPT_SECTION, buildIndexSection } from './lib/prompt.js'

export const name = 'auto-memory'

/** The Host process must be able to register the tool and the prompt section. */
export const inject = ['tools']

/** Locate the harness' own `defineTool`, which a linked bundle cannot import bare. */
async function resolveDefineTool(ctx) {
  const attempts = []
  if (typeof ctx?.loader?.import === 'function') {
    attempts.push(() => ctx.loader.import('@deepseek-ai/dsh-tools'))
  }
  const install = process.env.DSH_INSTALL_DIR
  if (typeof install === 'string' && install !== '') {
    attempts.push(async () => {
      const anchor = createRequire(join(install, 'index.js'))
      return import(pathToFileURL(anchor.resolve('@deepseek-ai/dsh-tools')).href)
    })
  }
  attempts.push(() => import('@deepseek-ai/dsh-tools'))

  const failures = []
  for (const attempt of attempts) {
    try {
      const mod = await attempt()
      const defineTool = mod?.defineTool ?? mod?.default?.defineTool
      if (typeof defineTool === 'function') return defineTool
      failures.push('module did not export defineTool')
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(`auto-memory: cannot resolve @deepseek-ai/dsh-tools (${failures.join('; ')})`)
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ memoryRoot?: string, project?: string, maxLines?: number, maxBytes?: number, promptSection?: boolean, injectIndex?: boolean, staleDays?: number }} [config]
 */
export async function apply(ctx, config) {
  const resolved = {
    memoryRoot: typeof config?.memoryRoot === 'string' && config.memoryRoot !== ''
      ? config.memoryRoot
      : join(homedir(), '.dsh', 'auto-memory'),
    project: typeof config?.project === 'string' && config.project !== '' ? config.project : 'default',
    maxLines: typeof config?.maxLines === 'number' ? config.maxLines : 200,
    maxBytes: typeof config?.maxBytes === 'number' ? config.maxBytes : 25 * 1024,
    promptSection: config?.promptSection !== false,
    injectIndex: config?.injectIndex !== false,
    staleDays: typeof config?.staleDays === 'number' ? config.staleDays : 120,
  }

  const defineTool = await resolveDefineTool(ctx)

  const store = new MemoryStore(resolved.memoryRoot, {
    maxLines: resolved.maxLines,
    maxBytes: resolved.maxBytes,
    defaultProject: resolved.project,
  })

  /** @type {Array<() => void>} */
  const disposers = []

  return ctx.effect(() => {
    disposers.push(
      ctx.tools.register(defineTool(createMemoryTool(store, {
        project: resolved.project,
        injectIndex: resolved.injectIndex,
        staleDays: resolved.staleDays,
      }))),
    )

    const systemPrompt = ctx.get('systemPrompt')
    if (systemPrompt && typeof systemPrompt.section === 'function') {
      if (resolved.promptSection) {
        disposers.push(
          systemPrompt.section({
            name: 'auto-memory:rules',
            order: 520,
            text: PROMPT_SECTION,
            interpolate: false,
          }),
        )
      }
      // The injected index is re-read at each prompt assembly, so a fresh
      // session always starts from the current MEMORY.md and a memory written
      // mid-session shows up in the next assembly. An empty project injects
      // nothing (empty sections are dropped by the assembler), and the builder
      // swallows disk errors so assembly can never fail here.
      if (resolved.injectIndex) {
        disposers.push(
          systemPrompt.section({
            name: 'auto-memory:index',
            order: 530,
            text: () => buildIndexSection(store, resolved.project),
            interpolate: false,
          }),
        )
      }
    }

    return () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          // An already-disposed registration must not block teardown.
        }
      }
    }
  }, 'auto-memory: tool, injected index, and prompt rules')
}
