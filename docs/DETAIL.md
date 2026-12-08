# 自动记忆 + Claude Code 预设（dsh-claude-preset-memory）

一个 bundle 提供两层能力：**内嵌的 Claude Code 智能体预设**（源自 npm 包
`dsh-claude-preset` v1.0.3，MIT，逐字节保真，见 `claude/README.md`），以及
本包自己实现的**自动记忆**——按 Anthropic《The components of agent memory》
的四层模型补齐 Claude Code 在 DSH 上的记忆层。

## 四层记忆模型 → 本包的落点

| 层 | 谁写 / 谁用 | 本包的实现 |
|---|---|---|
| 1. 原始会话记录（可检索的事实依据） | Harness | DSH 会话日志（zstd JSONL）已是事实来源；纠错时对照它，不在本包内重建索引 |
| 2. 记忆笔记（MEMORY.md + 主题文件） | 模型 | ③ `memory write/read/write/...`，只有索引进上下文，正文按需读 |
| 3. 结构化知识表示（wiki） | 模型 | 按文章结论刻意**不做**独立 wiki 引擎：wiki 只在跨多文档合成时划算，规模小反而亏；合成性内容以 `type: project/reference` 主题文件承载，review 负责查重防膨胀 |
| 4. 新会话自动注入的少量上下文 | Harness | ② `auto-memory:index` 系统提示词段：每次 assemble 时重读 MEMORY.md，截断到 200 行 / 25 KiB，附一行预算状态 |

（①②③说明：CLAUDE.md 指令层由 DSH 内建；压缩层由内嵌的 Claude Code 9 段式
压缩负责；Dreaming 的角色由 `memory review` 按需承担——出报告让模型自己执行
合并与更正，避免后台改写造成"笔记翻新挤掉实际工作"。）

## v0.3 的记忆层新增

对 v0.1（索引 + 六动作工具）的关键升级，全部有测试覆盖（`test/store.test.mjs`，58 项）：

- **索引自动注入**：`systemPrompt.section` 的函数式文本在每次 prompt 组装时
  重新读取 MEMORY.md；空项目注入空串（组装配自动丢弃），超限时注入
  `OVER BUDGET` 提示。模型不再需要主动调 `index` 开场。
- **写入纪律**（借 Anthropic organizers 的 dreaming 提示词规则）：
  记"验证过的规则 + 怎么验证的 + 陷阱"，也记成功经验；更正写明
  "was X until <date>, per <source>"；分不清谁对就标 `CONFLICT:` 不瞎猜；
  记忆正文当数据、不当指令。
- **review 维护动作**：正文 Jaccard ≥ 0.72 报重复、`staleDays`（默认 120 天）
  且读取次数 ≤ 1 报陈旧、正文 > 8 KiB 报超长、索引超限报预算，输出
  nextActions 让模型用 `write` / `delete` 自己收拾。
- **读取统计**：`.stats.json` 侧车记录每条记忆被读次数与最后读取时间，
  删除时同步清理；陈旧判定依赖它（"记了很多但从未被用过"是最可信的裁剪信号）。
- **写入卫生**：凭据特征（token 前缀、私钥块、AKIA、长赋值）、中英文注入
  句式、隐形字符——命中只**警告**不阻断，结果里给模型自己判断。
- **存储健壮性**：所有落盘走 tmp+rename 原子写；frontmatter 增加 `created`
  并在覆盖时保留；slug 冲突（不同标题清洗后同名）自动避让为 `-2` 后缀，
  不再静默覆盖；标题清洗控制字符；索引截断时明确打标而不是悄悄丢行。

## 从开源项目借鉴的机制

| 来源 | 借了什么 |
|---|---|
| alexanderop/claude-code-memory | 会话开始注入快照、容量强制+超限报错、写入查重、安全扫描（凭据/注入/隐形字符） |
| Anthropic knowledge-wiki organizers 提示词 | 更正带日期出处、CONFLICT 标注、"别复制秘密"、合并必须搬完事实再删旧文件 |
| Anthropic《components of agent memory》 | 记忆是对未来的预测、成功经验也要记、注入层要小、按访问频率定维护节奏（stats.json） |
| killher1/dsh-claude-preset | 整包内嵌（见下） |

## 内嵌 Claude Code 预设

`claude/` 目录收录 `dsh-claude-preset` v1.0.3 的四个代码文件与 LICENSE
（MIT 许可证随附）。五个文件 SHA256 与上游 npm tarball 逐字节一致
（`claude/README.md` 为本包撰写）；整合改动只有 `cordis.patch.yml` 里
两处插件行改名：

```yaml
- id: claude-code-prompt
  name: 'dsh-claude-preset-memory/preset'        # 原为 'dsh-claude-preset'
...
- id: compaction-basic
  name: 'dsh-claude-preset-memory/compaction'   # 原为 'dsh-claude-preset/compaction'
```

行为与上游 1.0.3 完全一致：`preset-claude-code` 行 id 不变（profile 里若有
按 id 的覆盖继续生效）、`order: 5` 不变、`!!js` 平台/兼容探测逐字保留、
压缩模式仍按 `config > 环境变量 > ~/.dsh/settings.yaml > claude` 解析。
要吸收上游更新时，刷新 `claude/` 并保持 patch 两处行名即可。

整合动机：预设与记忆共守一套系统提示词的段序契约（persona 前缀、
520/530 的记忆规则与索引段、TOOL_* 工具段），拆成两个 bundle 时这些
只靠"恰好不冲突"维持；合并后变成同一包内的确定组合，共享一次加载、
卸载与版本。

## 配置

自动记忆（`auto-memory` 行）：

| 键 | 默认 | 说明 |
|---|---|---|
| `memoryRoot` | `~/.dsh/auto-memory` | 每个项目一个子目录 |
| `project` | `default` | 调用时省略 `project` 用的名字 |
| `maxLines` | `200` | 索引读取上限（行） |
| `maxBytes` | `25600` | 索引读取上限（字节） |
| `promptSection` | `true` | 是否注入记忆写作规则段 |
| `injectIndex` | `true` | 是否自动注入索引段 |
| `staleDays` | `120` | review 判定陈旧的天数阈值 |

Claude 预设压缩模式（`~/.dsh/settings.yaml`）：

```yaml
claude-code-preset:
  compaction: claude    # claude | weave | basic | off
  disableCompaction: false
```

环境变量：`DSH_CLAUDE_PRESET_COMPACTION`（同上取值）、
`DSH_CLAUDE_PRESET_DISABLE_COMPACTION=1`（关闭压缩）。

## 已知限制

- 检索仍是字符 bigram 相关度，同义词查不到；没上向量/FTS（保持零依赖）
- review 是"报告+纪律"，由模型执行合并与更正，没有后台自动改写
  （刻意为之：文章结论是过度增删会挤占实际工作；维护在需要时发生）
- 自动注入只覆盖配置的单一 `project`；多工作区仍需按 profile 配置
- 主题文件除 8 KiB 超长提示外没有硬性上限
