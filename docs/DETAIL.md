# dsh-memory-files 设计细节

## 1. 分层

- **全局记忆**：跨工作区共享的规则、偏好、通用参考资料。全局条目必须去项目化，不携带项目名、路径、IP、账号、Bug 号、项目专属字段。
- **项目记忆**：某个 DSH 工作区项目专属的事实、环境、决策、记录；按 DSH 项目 ID 隔离，不注入到其他项目（同一目录下的不同项目也互不可见）。
- **工作区硬规则**：仍由 DSH 原生的 `AGENTS.md` / `CLAUDE.md` 加载机制承担；插件不接管硬规则加载，也不把记忆当作执行层拦截。

本插件只负责全局/项目两层文件的注入、读写与检索；记忆是上下文，不是硬约束；优先级为：用户当轮最新指令 > `AGENTS.md`/工作区硬规则 > 项目记忆 > 全局记忆 > 模型默认行为。

## 2. 存储布局

```
<root>/
├─ global/
│  ├─ MEMORY.md
│  └─ <name>.md
└─ projects/
   ├─ <workspaceId>/
   │  ├─ project.json       # id/title/mainDirectory/updatedAt
   │  ├─ MEMORY.md
   │  └─ <name>.md
   └─ <cwd-slug>/          # 未关联 DSH 项目时的回退及旧 Qoder 目录
      ├─ MEMORY.md
      └─ <name>.md
```

`<root>` 默认 `$DSH_HOME/memory`。

**DSH 项目模式（首选）**：通过可选服务 `workspaceRegistry.resolveBySession(sessionId)` 解析会话所属的 DSH 工作区项目（侧栏中的工作区）；同一目录下可以建多个项目，各自按项目 ID 拥有独立记忆。当前会话未命中时尝试 `header.parentSession` 让子会话继承父项目。项目元数据在首次写入时落到 `project.json`，重命名项目不改记忆目录。

**cwd slug 回退（兼容）**：未关联 DSH 项目的会话由 `header.cwd` 得出目录名：`:`、`\`、`/` 分别替换为 `-`，不折叠连续 `-`。因此 `E:\Qoder\Ray` → `E--Qoder-Ray`，与旧 Qoder 目录名兼容。查找时从 cwd 起向上逐级匹配已存在的 `projects/<slug>`，未命中则用 cwd 自身 slug。旧 `E--Qoder-Ray` 记忆不会自动挂到同名/新 DSH 项目，需显式迁移。

## 3. 条目格式

```markdown
---
name: feedback-example
description: 索引中显示的一句话描述
metadata:
  type: feedback
---

# 标题

正文……
```

- `type` 允许：`user`、`feedback`、`project`、`reference`。`scope=global` 未指定时默认 `reference`；`scope=project` 未指定时默认 `project`。
- frontmatter 解析为轻量实现：支持 BOM、`name`、`description`、`metadata.type` 与顶层 `type`、带引号或不带引号的简单值；不做完整 YAML 解析。无 frontmatter 的历史条目仍会被读取，标题取正文首个 `#` 标题。
- `memory_write` 接受只带正文的内容；若 `content` 自带 frontmatter，会先解析并剥离，再把 `name`、`description`、`metadata.type` 规范回写。更新已有条目时，未提供的 `title` / `description` / `type` 保留旧值；省略 `content` 则保留原正文。
- 文件名只允许 ASCII slug（小写字母、数字、`-`、`_`），自动补 `.md`；禁止 `MEMORY`、路径分隔符与 `..`，避免目录穿越与覆盖索引。

## 4. 索引注入

- 插件通过 `ctx.systemPrompt.section({ name: 'dsh-memory-files:index', order: 130, interpolate: false, text: (context) => ... })` 注册动态 section。
- 每次组装 system prompt 时重新读取两个 `MEMORY.md`，因此 `memory_write`/`memory_forget` 之后下一轮即反映新索引，无需重启。
- 每个索引文件最多注入 `maxIndexChars`（默认 60000）字符；超出截断并提示用 `memory_read` 读全文。
- 没有所属 DSH 项目且没有 cwd：明确说明「当前会话没有所属 DSH 项目或工作区目录；本会话只注入全局记忆索引」。
- 有项目但尚无项目记忆目录：显示「当前项目尚未建立项目记忆索引；只有全局记忆可用」，便于 agent 知道可新建。
- 项目索引标题带 DSH 项目名称与项目 ID，路径指向 `projects/<workspaceId>/MEMORY.md`。
- 注入文本开头是使用规则（索引≠已读、先读正文、显式才写、全局去项目化、凭据不入库、硬规则优先、触发词、删除方式），后接两份索引。

## 5. 工具实现

### memory_search

- 范围 `auto`（默认）：`global` 与当前项目（DSH 项目模式即使尚无目录也纳入范围，搜索时只扫描已存在目录；cwd 回退模式仅目录存在时纳入）；`global`：仅全局；`project`：仅当前项目。
- 扫描各目录非 `MEMORY.md` 的 `.md` 条目，按标题、描述、`#` 标题行、正文计算匹配权重；支持多词（空格分隔）与中文 bigram；标题/描述/标题行权重高于正文。结果按分数排序并截取 `limit`。
- 每条结果给出 `scope`、`file`、`name`、`title`、`description`、`type`、`score`、`snippets`（命中行号与片段）和最终文本 `text`。

### memory_read

- `name` 可传带 `.md` 后缀或条目名；先按文件名精确匹配；否则在各目标目录中按 frontmatter `name` 匹配。
- 返回 `offset`（行号从 1）、`limit`（默认 250，最大 1000）、`totalLines`、`truncated`、`nextOffset` 和带行号（`%4s| `）的 `content`；读取空目录/无匹配会给出明确错误。offset 超过总行数时返回空内容、`truncated: false`、`nextOffset: null`（已修复旧实现夹到末行重读最后一行的问题）。
- 搜索范围在 `auto` 下项目优先、再全局；显式 `scope` 只读对应层。

### memory_write

- 必须指定 `scope` 与 `name`；新建时 `content` 必填；写项目记忆必须有当前 DSH 项目（或回退的 cwd），DSH 项目首次写入同时创建 `project.json`。
- 新建：写 frontmatter + 正文，并把 `- [title](file.md) — description` 追加到索引末尾的「DSH 新增条目（memory_write 自动维护）」段。
- 更新：重写条目时保留未指定的元数据；索引已有该文件链接时就地更新描述，不重复添加；索引缺失时补上链接。
- 写入先写同目录临时文件，再 `rename` 覆盖；rename 失败时回退直接写。临时文件名包含 pid、时间与随机串，避免撞名。
- 写操作 `isConcurrencySafe` 为 false，读/搜为 true。

### memory_forget

- 删除条目文件，并从该层 `MEMORY.md` 中移除所有指向该文件的链接行；找不到条目时报错。
- 未提供 `indexChanged` 时保持原索引不变。

## 6. 事件与生命周期

- `export const inject = ['tools', 'systemPrompt']`：使用 tools 与 systemPrompt 服务。
- `apply(ctx, config)` 中通过 `ctx.effect` 注册 section 与四个工具，并返回统一清理函数；插件卸载/禁用时自动撤销。
- 不使用 `agent/pre-step` 事件、不订阅会话消息、不做自动反思/自动写入、不依赖 meow-memory 的 SQLite 数据库。
- 无外部服务、无后台定时任务、无网络请求。

## 7. 错误与边界

- 路径穿越：拒绝含 `/`、`\`、`..`、空字节的 `name`；拒绝 `MEMORY` 防止索引被条目覆盖。
- 非法 `type`、空 `content`（新建时）、空 `query` 均返回工具错误。
- 未关联 DSH 项目且缺 cwd 时：全局可用；项目读写/搜索明确报错，不静默写入错误目录。
- 会话所属项目优先由 `workspaceRegistry` 判定，不再拿 cwd 猜测工作区项目；多项目同目录也能隔离。
- 索引文件被手工改写：读取时容错；`memory_write` 找不到文件链接时追加到维护段；`memory_forget` 只移除匹配链接，不重排其余索引。
- 文本编码：统一 UTF-8（读写），保留原有正文换行风格由写入内容决定。
- 并发：同一 Node 进程内同步读写，原子 rename 防止半文件；跨进程同时写同一路径未做跨进程锁（DSH 单 host 进程场景不涉及）。

## 8. 与旧 meow-memory 的关系

- 本插件独立实现，不依赖、不读取、不写入 meow-memory 的 SQLite 库（`.dsh-meow/memory.db`）。
- 迁移方案：旧库导出的 Markdown 资料放入 `$DSH_HOME/memory/global` 或 `projects/<slug>`；本插件直接使用这些文件与 `MEMORY.md` 索引。
- 两者同时启用可能注册同名/近义记忆工具并产生两套注入，应停用/卸载其一；本机以本插件替代旧插件。

## 9. 已知限制

- frontmatter 解析只覆盖常用子集，非完整 YAML（复杂嵌套、多行块标量、列表等不会解析），避免引入依赖。
- 索引是普通 Markdown，锚点/标题结构由使用者维护；插件只自动维护自身新增的条目段和已有链接行。
- 大索引截断后依赖 `memory_read` 查看全文；不按语义分段或向量检索，搜索为词法匹配。
- 不自动把对话写入记忆，写入需要显式调用 `memory_write`；不会自动生成摘要。
- 不会阻止模型把项目专属信息写进全局记忆（提示词约束 + 工具层不校验内容），需要人工复核。
- 不会阻止写入疑似凭据内容（仅提示词约束，工具层不扫描敏感字段）。
- 子会话仅通过会话头 `parentSession` 继承项目，当前实现向上查一层；多级嵌套孙会话可能回退到 cwd slug。
- 跨进程并发写同一项目索引无文件锁（单 DSH host 进程内同步执行不会交错）。
