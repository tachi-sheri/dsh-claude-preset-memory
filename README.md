# dsh-claude-preset-memory

One DeepSeek Harness bundle with the two layers a Claude-Code-style agent needs:

1. **The Claude Code agent preset** — behavioral system prompt, 11 core tool
   descriptions, Plan Mode structure, and 9-section context compaction,
   vendored byte-identical from [`dsh-claude-preset`](https://github.com/killher1/dsh-claude-preset)
   v1.0.3 (MIT, see `claude/LICENSE` and `claude/README.md`). Pick
   **Claude Code** from the agent preset roster when starting a session.
2. **Auto memory** — the memory layer Claude Code itself has: a short
   `MEMORY.md` index, **auto-injected into context at every session start**
   (capped at 200 lines / 25 KiB, like Claude Code), plus one topic file per
   memory, read on demand. The model maintains it through a single `memory`
   tool; a `review` action plays the "dreaming" role on demand: it reports
   duplicates, stale, and oversized memories and proposes merges, corrections
   with dated sources, and `CONFLICT` marks.

The design follows Anthropic's
[*The components of agent memory*](https://www.anthropic.com/research/components-of-agent-memory):
the model writes notes when something predicts the future (verified rules with
their evidence, traps, user corrections, tested successes — not only failures);
the harness injects only a lean index; maintenance fixes wrong notes against
what actually happened instead of piling up near-duplicates.

```
~/.dsh/auto-memory/<project>/
├─ MEMORY.md            index, one line per memory, read capped at 200 lines / 25 KiB
├─ <slug>.md            one memory each, YAML frontmatter (type, title, created, modified)
└─ .stats.json          read counters per slug (powers the stale check in "review")
```

## What the memory layer adds

- a `memory` tool: `index` / `list` / `read` / `write` / `search` /
  `review` / `delete`
- an auto-injected system-prompt section with the capped index plus a one-line
  budget status (`OVER BUDGET` tells the model to run a review)
- a system-prompt section with the writing rules:
  - record verified rules **with how they were verified**, plus traps; tested
    successes too
  - never store secrets or credentials (writes are scanned and warned)
  - when correcting a memory, note what it replaced with date and source
    ("was X until <date>, per <source>"); when two memories clash, keep both
    and mark `CONFLICT:` instead of guessing
  - don't memorize what can be re-read on demand, what CLAUDE.md already
    states, or one-off task detail
- `write` checks for near-duplicate memories (body-similarity) and warns about
  credentials, instruction-like phrasing, and invisible characters
- `read` counts usage into `.stats.json`; `review` flags duplicates
  (Jaccard ≥ 0.72 on bodies), stale (`modified` older than `staleDays` and
  read at most once), oversized (> 8 KiB) bodies, and an over-budget index,
  and returns a concrete action list to execute with `write` / `delete`

## Memory types

| type    | holds                                                               |
|---------|---------------------------------------------------------------------|
| `user`      | who the user is, their expertise, working preferences           |
| `feedback`  | corrections the user gave, methods they confirmed                |
| `project`   | ongoing work, deadlines, decisions not visible in code           |
| `reference` | where to find things outside the repo                             |

## Configuration (auto-memory rows)

| key            | default               | meaning                                        |
|----------------|-----------------------|------------------------------------------------|
| `memoryRoot`   | `~/.dsh/auto-memory`  | one subdirectory per project                   |
| `project`      | `default`             | project used when a call omits `project`       |
| `maxLines`     | `200`                 | index read cap, lines                           |
| `maxBytes`     | `25600`               | index read cap, bytes                           |
| `promptSection`| `true`                | inject the memory writing rules                 |
| `injectIndex`  | `true`                 | auto-inject the capped index at session start  |
| `staleDays`    | `120`                 | age (with ≤1 read) after which `review` flags a memory as stale |

## Claude preset settings (unchanged from upstream)

Compaction mode is resolved as `config > env > ~/.dsh/settings.yaml > 'claude'`:

```yaml
# ~/.dsh/settings.yaml
claude-code-preset:
  compaction: claude   # claude | weave | basic | off
  disableCompaction: false
```

Environment: `DSH_CLAUDE_PRESET_COMPACTION` (same values),
`DSH_CLAUDE_PRESET_DISABLE_COMPACTION=1` disables compaction.

## Install

From GitHub, paste this into **Plugins** → **Add plugin**:

```
github:tachi-sheri/dsh-claude-preset-memory
```

Or install a local checkout by pasting its directory:

```
D:\tool\dsh-claude-preset-memory
```

Upgrading from the two-bundle setup: remove the standalone `dsh-claude-preset`
bundle — this bundle already provides (and registers under the same
`preset-claude-code` row id) everything it shipped.

## Limitations

- search is character-bigram relevance, not semantic
- the review pass is a report plus rules; the model executes the merges
- auto-injection covers the configured `project`; multi-workspace routing
  still means configuring `project` per profile

See `docs/DETAIL.md` for the full design notes (Chinese), including the
mapping to Anthropic's four-layer memory model and the mechanisms borrowed
from other open-source memory systems.
