# Vendored Claude Code preset

The files in this directory come from the npm package
[`dsh-claude-preset`](https://github.com/killher1/dsh-claude-preset) v1.0.3
(MIT, © the dsh-claude-preset authors; see `LICENSE`), copied byte-identical.

They are vendored here (instead of kept as a separate profile bundle) so that
the Claude Code prompt, tool-description shadows, Plan Mode structure, 9-section
compaction, and this bundle's auto memory share one plugin lifecycle and one
patch layer. Behavior is unchanged from upstream 1.0.3: the only integration
edits live outside this directory —

- `../cordis.patch.yml` points the `claude-code-prompt` row at
  `dsh-claude-preset-memory/preset` and the `compaction-basic` row at
  `dsh-claude-preset-memory/compaction` (this package's export map), instead of
  `dsh-claude-preset` and `dsh-claude-preset/compaction`.
- Everything else (the `!!js` availability probes, plan-mode section text,
  isolation groups, compaction mode resolution from `~/.dsh/settings.yaml`)
  is upstream code, unchanged.

To pick up upstream preset updates, refresh the files here and keep the two
row names in the patch pointing at this package's exports.
