import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, __test__ } from '../index.js'

function setup(root, options = {}) {
  const tools = new Map()
  let section
  const disposers = []
  const handlers = new Map()
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    systemPrompt: {
      section(definition) {
        section = definition
        return () => {}
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    get(name) {
      if (name === 'workspaceRegistry') return options.workspaceRegistry
      return undefined
    },
    on(event, handler) {
      handlers.set(event, handler)
      return () => handlers.delete(event)
    },
  }
  apply(ctx, { root, settingsFile: path.join(root, 'test-settings.json'), ...(options.config || {}) })
  return { ctx, tools, section, handlers, dispose: () => disposers.forEach((fn) => fn()) }
}

function execFor(cwd) {
  return { agent: { session: { header: { cwd } } } }
}

test('projectSlug keeps the Qoder-compatible workspace folder name', () => {
  assert.equal(__test__.projectSlug('E:\\Qoder\\Ray'), 'E--Qoder-Ray')
  assert.equal(__test__.projectSlug('E:\\DSH'), 'E--DSH')
})

test('writes, updates, searches, reads, injects, and forgets markdown memories', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { tools, section, dispose } = setup(root)
  t.after(dispose)
  for (const name of ['memory_search', 'memory_read', 'memory_write', 'memory_forget']) {
    assert.ok(tools.has(name), `missing tool ${name}`)
  }
  const write = tools.get('memory_write')
  const read = tools.get('memory_read')
  const search = tools.get('memory_search')
  const forget = tools.get('memory_forget')
  const cwd = 'E:\\Qoder\\Ray'
  const exec = execFor(cwd)

  const created = await write.execute({
    scope: 'global',
    name: 'feedback-demo',
    title: '演示规则',
    description: '演示记忆规则描述',
    type: 'feedback',
    content: '# 演示规则\n\n正文包含 alpha 关键词。\n第二行内容。\n第三行内容。',
  }, exec)
  assert.equal(created.created, true)
  assert.equal(created.file, 'feedback-demo.md')
  const globalFile = path.join(root, 'global', 'feedback-demo.md')
  assert.ok(fs.existsSync(globalFile))
  const globalRaw = fs.readFileSync(globalFile, 'utf8')
  assert.match(globalRaw, /^---\nname: feedback-demo\n/)
  assert.match(globalRaw, /metadata:\n  type: feedback\n/)
  assert.match(globalRaw, /正文包含 alpha 关键词/)
  const globalIndexFile = path.join(root, 'global', 'MEMORY.md')
  const globalIndex = fs.readFileSync(globalIndexFile, 'utf8')
  assert.match(globalIndex, /\[演示规则\]\(feedback-demo\.md\) — 演示记忆规则描述/)

  const projectCreated = await write.execute({
    scope: 'project',
    name: 'project-709-demo',
    title: '709 演示',
    description: '项目专属记忆',
    type: 'project',
    content: '项目专属正文 alpha project-only-token。',
  }, exec)
  assert.equal(projectCreated.project, 'E--Qoder-Ray')
  const projectFile = path.join(root, 'projects', 'E--Qoder-Ray', 'project-709-demo.md')
  assert.ok(fs.existsSync(projectFile))
  const projectIndexFile = path.join(root, 'projects', 'E--Qoder-Ray', 'MEMORY.md')
  assert.match(fs.readFileSync(projectIndexFile, 'utf8'), /project-709-demo\.md/)

  const prompt = section.text({ session: { header: { cwd } } })
  assert.match(prompt, /DSH 长期记忆（Markdown 记忆文件）/)
  assert.match(prompt, /全局记忆索引/)
  assert.match(prompt, /当前项目记忆索引（E--Qoder-Ray）/)
  assert.match(prompt, /feedback-demo\.md/)
  assert.match(prompt, /project-709-demo\.md/)
  const otherPrompt = section.text({ session: { header: { cwd: 'E:\\DSH' } } })
  assert.match(otherPrompt, /当前项目尚未建立项目记忆索引/)
  assert.doesNotMatch(otherPrompt, /project-709-demo\.md/)

  const searchAuto = await search.execute({ query: 'alpha' }, exec)
  assert.equal(searchAuto.count, 2)
  assert.match(searchAuto.text, /feedback-demo\.md/)
  assert.match(searchAuto.text, /project-709-demo\.md/)
  const searchGlobal = await search.execute({ query: 'alpha', scope: 'global' }, exec)
  assert.equal(searchGlobal.count, 1)
  assert.equal(searchGlobal.results[0].scope, 'global')
  const searchChinese = await search.execute({ query: '关键词' }, exec)
  assert.ok(searchChinese.count >= 1)
  const searchNone = await search.execute({ query: 'zzzz-not-found' }, exec)
  assert.equal(searchNone.count, 0)
  assert.match(searchNone.text, /未找到匹配条目/)

  const readFull = await read.execute({ name: 'feedback-demo' }, exec)
  assert.equal(readFull.scope, 'global')
  assert.equal(readFull.truncated, false)
  assert.match(readFull.content, /正文包含 alpha 关键词/)
  assert.match(readFull.text, /\n\s*1\| ---/)
  const readPaged = await read.execute({ name: 'feedback-demo.md', offset: 8, limit: 2 }, exec)
  assert.equal(readPaged.offset, 8)
  assert.equal(readPaged.truncated, true)
  assert.equal(readPaged.nextOffset, 10)
  assert.equal(readPaged.content.split('\n').length, 2)
  const readBeyond = await read.execute({ name: 'feedback-demo.md', offset: 999, limit: 2 }, exec)
  assert.equal(readBeyond.content, '')
  assert.equal(readBeyond.truncated, false)
  assert.equal(readBeyond.nextOffset, null)
  assert.match(readBeyond.text, /行 0-0/)
  const readProject = await read.execute({ name: 'project-709-demo', scope: 'project' }, exec)
  assert.equal(readProject.scope, 'project')
  assert.match(readProject.content, /project-only-token/)

  await assert.rejects(() => read.execute({ name: 'does-not-exist' }, exec), /未找到记忆条目/)
  await assert.rejects(() => write.execute({ scope: 'global', name: '../evil', content: 'x' }, exec), /不能包含路径|ASCII slug/)
  await assert.rejects(() => write.execute({ scope: 'global', name: 'bad-type', type: 'other', content: 'x' }, exec), /type 必须是/)
  await assert.rejects(() => write.execute({ scope: 'global', name: 'empty-new' }, exec), /content 不能为空/)

  const updated = await write.execute({
    scope: 'global',
    name: 'feedback-demo',
    description: '更新后的描述',
    content: '更新后的正文 beta。',
  }, exec)
  assert.equal(updated.created, false)
  assert.equal(updated.updated, true)
  const afterUpdate = fs.readFileSync(globalFile, 'utf8')
  assert.match(afterUpdate, /更新后的正文 beta/)
  assert.match(afterUpdate, /metadata:\n  type: feedback\n/)
  const indexAfterUpdate = fs.readFileSync(globalIndexFile, 'utf8')
  assert.equal((indexAfterUpdate.match(/feedback-demo\.md/g) || []).length, 1)
  assert.match(indexAfterUpdate, /更新后的描述/)

  const updatedKeepBody = await write.execute({
    scope: 'global',
    name: 'feedback-demo',
    description: '只改描述',
  }, exec)
  assert.equal(updatedKeepBody.updated, true)
  assert.match(fs.readFileSync(globalFile, 'utf8'), /更新后的正文 beta/)

  const removed = await forget.execute({ scope: 'global', name: 'feedback-demo' }, exec)
  assert.equal(removed.removed, true)
  assert.equal(fs.existsSync(globalFile), false)
  assert.equal((fs.readFileSync(globalIndexFile, 'utf8').match(/feedback-demo\.md/g) || []).length, 0)
  await assert.rejects(() => forget.execute({ scope: 'global', name: 'feedback-demo' }, exec), /未找到要删除/)
})

test('global entries can be written without a workspace and no-project sessions stay global-only', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { tools, section, dispose } = setup(root)
  t.after(dispose)
  const write = tools.get('memory_write')
  const search = tools.get('memory_search')
  await write.execute({
    scope: 'global',
    name: 'reference-no-project',
    title: '无项目条目',
    description: '无项目描述',
    type: 'reference',
    content: '只有全局内容 unique-no-project-token。',
  }, { agent: { session: { header: {} } } })
  const prompt = section.text({ session: { header: {} } })
  assert.match(prompt, /只注入全局记忆索引/)
  assert.match(prompt, /当前会话既未关联 DSH 项目也没有工作区目录/)
  assert.match(prompt, /reference-no-project\.md/)
  const result = await search.execute({ query: 'unique-no-project-token' }, { agent: { session: { header: {} } } })
  assert.equal(result.count, 1)
})

test('project memories are isolated by DSH workspace, even in the same directory', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspaces = new Map([
    ['ws-alpha', { id: 'ws-alpha', title: '项目甲', defaultEnvironmentId: 'env-a' }],
    ['ws-beta', { id: 'ws-beta', title: '项目乙', defaultEnvironmentId: 'env-b' }],
  ])
  const sessionToWorkspace = new Map([
    ['session-alpha', 'ws-alpha'],
    ['session-beta', 'ws-beta'],
  ])
  const workspaceRegistry = {
    list() {
      return [...workspaces.values()]
    },
    resolveBySession(id) {
      return workspaces.get(sessionToWorkspace.get(id))
    },
    environments: {
      mainDirectory(envId) {
        if (envId === 'env-a' || envId === 'env-b') return 'E:\\DSH'
        return undefined
      },
    },
  }
  const { tools, section, dispose } = setup(root, { workspaceRegistry })
  t.after(dispose)
  const write = tools.get('memory_write')
  const read = tools.get('memory_read')
  const search = tools.get('memory_search')
  const execForSession = (session) => ({ agent: { session } })
  const alphaSession = { id: 'session-alpha', header: { cwd: 'E:\\DSH' } }
  const betaSession = { id: 'session-beta', header: { cwd: 'E:\\DSH' } }
  const childSession = { id: 'session-child', header: { cwd: 'E:\\DSH', parentSession: 'session-alpha' } }

  const alpha = await write.execute({
    scope: 'project',
    name: 'alpha-only',
    title: '甲项目规则',
    description: '只属于甲项目',
    content: '甲项目正文 alpha-project-token。',
  }, execForSession(alphaSession))
  assert.equal(alpha.project, '项目甲-ws-alpha')
  assert.equal(alpha.projectTitle, '项目甲')
  assert.equal(alpha.workspaceId, 'ws-alpha')
  assert.ok(fs.existsSync(path.join(root, 'projects', '项目甲-ws-alpha', 'alpha-only.md')))
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'projects', '项目甲-ws-alpha', 'project.json'), 'utf8'))
  assert.deepEqual(
    { id: metadata.id, title: metadata.title, mainDirectory: metadata.mainDirectory },
    { id: 'ws-alpha', title: '项目甲', mainDirectory: 'E:\\DSH' },
  )

  const beta = await write.execute({
    scope: 'project',
    name: 'beta-only',
    title: '乙项目规则',
    description: '只属于乙项目',
    content: '乙项目正文 beta-project-token。',
  }, execForSession(betaSession))
  assert.equal(beta.project, '项目乙-ws-beta')
  assert.ok(fs.existsSync(path.join(root, 'projects', '项目乙-ws-beta', 'beta-only.md')))

  const alphaPrompt = section.text({ session: alphaSession })
  const betaPrompt = section.text({ session: betaSession })
  assert.match(alphaPrompt, /当前项目记忆索引（项目甲）/)
  assert.match(alphaPrompt, /DSH 项目 ID：ws-alpha/)
  assert.match(alphaPrompt, /alpha-only\.md/)
  assert.doesNotMatch(alphaPrompt, /beta-only\.md/)
  assert.match(betaPrompt, /当前项目记忆索引（项目乙）/)
  assert.match(betaPrompt, /DSH 项目 ID：ws-beta/)
  assert.match(betaPrompt, /beta-only\.md/)
  assert.doesNotMatch(betaPrompt, /alpha-only\.md/)

  await assert.rejects(
    () => read.execute({ name: 'alpha-only', scope: 'project' }, execForSession(betaSession)),
    /未找到记忆条目/,
  )
  const betaSearch = await search.execute({ query: 'alpha-project-token', scope: 'project' }, execForSession(betaSession))
  assert.equal(betaSearch.count, 0)
  const betaOwn = await search.execute({ query: 'beta-project-token', scope: 'project' }, execForSession(betaSession))
  assert.equal(betaOwn.count, 1)
  assert.equal(betaOwn.results[0].file, 'beta-only.md')

  const childPrompt = section.text({ session: childSession })
  assert.match(childPrompt, /当前项目记忆索引（项目甲）/)
  const childSearch = await search.execute({ query: 'alpha-project-token', scope: 'project' }, execForSession(childSession))
  assert.equal(childSearch.count, 1)
  assert.equal(childSearch.results[0].file, 'alpha-only.md')
})

function workspaceFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-rules-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspaces = new Map([
    ['ws-alpha', { id: 'ws-alpha', title: '项目甲', defaultEnvironmentId: 'env-a' }],
    ['ws-beta', { id: 'ws-beta', title: '项目乙', defaultEnvironmentId: 'env-b' }],
  ])
  const sessionToWorkspace = new Map([
    ['session-alpha', 'ws-alpha'],
    ['session-beta', 'ws-beta'],
  ])
  const workspaceRegistry = {
    list() { return [...workspaces.values()] },
    resolveBySession(id) { return workspaces.get(sessionToWorkspace.get(id)) },
    environments: {
      mainDirectory(envId) {
        if (envId === 'env-a' || envId === 'env-b') return 'E:\\DSH'
        return undefined
      },
    },
  }
  const env = setup(root, { workspaceRegistry })
  t.after(env.dispose)
  const alphaSession = { id: 'session-alpha', header: { cwd: 'E:\\DSH' } }
  const betaSession = { id: 'session-beta', header: { cwd: 'E:\\DSH' } }
  const execForSession = (session) => ({ agent: { session } })
  // 工作区目录名 = <项目标题>-<工作区ID>（见 workspaceFolderName）
  const folderOf = (slug) => ({ 'ws-alpha': '项目甲-ws-alpha', 'ws-beta': '项目乙-ws-beta' }[slug] || slug)
  const rulesFileFor = (slug) => path.join(root, 'workspace-rules', folderOf(slug), 'rules.md')
  const stateFileFor = (slug) => path.join(root, 'workspace-rules', folderOf(slug), 'state.json')
  return { root, env, alphaSession, betaSession, execForSession, rulesFileFor, stateFileFor }
}

test('workspace rules are mandatory per-workspace indexes and update incrementally', async (t) => {
  const { root, env, alphaSession, betaSession, execForSession, rulesFileFor, stateFileFor } = workspaceFixture(t)
  const { tools, section } = env
  assert.ok(tools.has('memory_workspace_rules'), 'missing memory_workspace_rules tool')
  const write = tools.get('memory_write')
  const forget = tools.get('memory_forget')
  const rulesTool = tools.get('memory_workspace_rules')

  await write.execute({
    scope: 'global',
    name: 'feedback-global-rule',
    title: '全局表单编码规则',
    description: '全局表单编码必须唯一（全局条目主题）',
    type: 'feedback',
    content: '## 触发词\n- 表单编码\n- FD-\n\n正文秘密 global-body-secret。',
  }, execForSession(alphaSession))
  await write.execute({
    scope: 'project',
    name: 'project-a-rule',
    title: '甲工作区流程规则',
    description: '甲工作区专属流程主题',
    type: 'feedback',
    content: '甲项目正文 alpha-body-secret。',
    triggers: ['甲专属触发词'],
  }, execForSession(alphaSession))
  await write.execute({
    scope: 'project',
    name: 'project-b-rule',
    title: '乙工作区部署规则',
    description: '乙工作区专属部署主题',
    type: 'project',
    content: '乙项目正文 beta-body-secret。',
  }, execForSession(betaSession))

  const alphaRulesFile = rulesFileFor('ws-alpha')
  const betaRulesFile = rulesFileFor('ws-beta')
  assert.equal(fs.existsSync(alphaRulesFile), false)
  assert.equal(fs.existsSync(betaRulesFile), false)
  await rulesTool.execute({ action: 'sync' }, execForSession(alphaSession))
  await rulesTool.execute({ action: 'sync' }, execForSession(betaSession))
  assert.ok(fs.existsSync(alphaRulesFile))
  assert.ok(fs.existsSync(betaRulesFile))
  assert.notEqual(alphaRulesFile, betaRulesFile)
  assert.equal(fs.existsSync(path.join(root, 'projects', '项目甲-ws-alpha', 'workspace-rules')), false)
  assert.equal(fs.existsSync(path.join(root, 'projects', '项目乙-ws-beta', 'workspace-rules')), false)
  assert.equal(path.dirname(path.dirname(alphaRulesFile)), path.join(root, 'workspace-rules'))
  assert.equal(path.dirname(path.dirname(betaRulesFile)), path.join(root, 'workspace-rules'))
  const alphaRules = fs.readFileSync(alphaRulesFile, 'utf8')
  const betaRules = fs.readFileSync(betaRulesFile, 'utf8')
  assert.match(alphaRules, /工作区规则强制执行/)
  assert.match(alphaRules, /必须\*\*按索引读取对应记忆条目正文并严格执行/)
  assert.doesNotMatch(alphaRules, /global-body-secret/)
  assert.match(alphaRules, /（DSH 项目 ID：ws-alpha）/)
  assert.match(alphaRules, /feedback-global-rule\.md/)
  assert.match(alphaRules, /project-a-rule\.md/)
  assert.match(alphaRules, /甲专属触发词/)
  assert.match(alphaRules, /全局表单编码必须唯一（全局条目主题）/)
  assert.match(alphaRules, /表单编码/)
  assert.doesNotMatch(alphaRules, /project-b-rule\.md/)
  assert.doesNotMatch(alphaRules, /alpha-body-secret|beta-body-secret|global-body-secret/)
  assert.match(betaRules, /（DSH 项目 ID：ws-beta）/)
  assert.match(betaRules, /feedback-global-rule\.md/)
  assert.match(betaRules, /project-b-rule\.md/)
  assert.doesNotMatch(betaRules, /project-a-rule\.md|甲专属触发词/)
  assert.doesNotMatch(betaRules, /alpha-body-secret|beta-body-secret|global-body-secret/)

  const alphaPrompt = section.text({ session: alphaSession })
  assert.match(alphaPrompt, /当前工作区规则（强制执行）/)
  assert.match(alphaPrompt, /project-a-rule\.md/)
  assert.match(alphaPrompt, /甲专属触发词/)
  assert.doesNotMatch(alphaPrompt, /project-b-rule\.md/)
  const betaPrompt = section.text({ session: betaSession })
  assert.match(betaPrompt, /当前工作区规则（强制执行）/)
  assert.match(betaPrompt, /project-b-rule\.md/)
  assert.doesNotMatch(betaPrompt, /project-a-rule\.md/)

  const status = await rulesTool.execute({ action: 'status' }, execForSession(alphaSession))
  assert.equal(status.ok, true)
  assert.equal(status.workspaceId, 'ws-alpha')
  assert.equal(status.fileExists, true)
  assert.equal(status.rulesFile, alphaRulesFile)
  assert.equal(status.total, 2)
  assert.equal(status.totalGlobal, 1)
  assert.equal(status.totalProject, 1)

  const resync = await rulesTool.execute({ action: 'sync' }, execForSession(alphaSession))
  assert.equal(resync.ok, true)
  assert.equal(resync.added.length, 0)
  assert.equal(resync.updated.length, 0)
  assert.equal(resync.removed.length, 0)
  assert.equal(resync.unchanged, resync.total)
  assert.equal(resync.fileChanged, false)
  const resyncState = JSON.parse(fs.readFileSync(stateFileFor('ws-alpha'), 'utf8'))
  assert.equal(resyncState.workspaceId, 'ws-alpha')
  assert.equal(Object.keys(resyncState.entries).length, 2)

  await write.execute({
    scope: 'global',
    name: 'feedback-global-rule',
    description: '全局表单编码必须唯一（更新后主题）',
  }, execForSession(alphaSession))
  assert.doesNotMatch(fs.readFileSync(alphaRulesFile, 'utf8'), /更新后主题/)
  await rulesTool.execute({ action: 'sync' }, execForSession(alphaSession))
  await rulesTool.execute({ action: 'sync' }, execForSession(betaSession))
  assert.match(fs.readFileSync(alphaRulesFile, 'utf8'), /更新后主题/)
  assert.match(fs.readFileSync(betaRulesFile, 'utf8'), /更新后主题/)

  await forget.execute({ scope: 'project', name: 'project-b-rule' }, execForSession(betaSession))
  await rulesTool.execute({ action: 'sync' }, execForSession(betaSession))
  const betaAfterForget = fs.readFileSync(betaRulesFile, 'utf8')
  assert.doesNotMatch(betaAfterForget, /project-b-rule\.md/)
  assert.match(betaAfterForget, /feedback-global-rule\.md/)
  assert.match(fs.readFileSync(alphaRulesFile, 'utf8'), /project-a-rule\.md/)

  await write.execute({
    scope: 'project',
    name: 'project-b-rule',
    title: '乙工作区新规则',
    description: '乙工作区重建规则',
    type: 'project',
    content: '乙项目新正文。',
  }, execForSession(betaSession))
  await rulesTool.execute({ action: 'sync' }, execForSession(betaSession))
  const betaAfterRecreate = fs.readFileSync(betaRulesFile, 'utf8')
  assert.match(betaAfterRecreate, /project-b-rule\.md/)
  assert.match(betaAfterRecreate, /乙工作区重建规则/)
  assert.doesNotMatch(fs.readFileSync(alphaRulesFile, 'utf8'), /project-b-rule\.md|乙工作区重建规则/)
})

test('explicit triggers persist in frontmatter and auto triggers include technical terms', async (t) => {
  const { root, env, alphaSession, execForSession, rulesFileFor } = workspaceFixture(t)
  const write = env.tools.get('memory_write')
  const created = await write.execute({
    scope: 'project',
    name: 'project-trigger-rule',
    title: '接口对接说明',
    description: '处理 Redis 缓存并用 memory.mjs 同步',
    type: 'reference',
    content: '## 触发词\n- 出库复核\n- 库存对账\n\n正文不应出现在规则索引中 trigger-body-secret。',
    triggers: ['MQTT重连', 'a'],
  }, execForSession(alphaSession))
  assert.deepEqual(created.triggers, ['MQTT重连'])
  const raw = fs.readFileSync(path.join(root, 'projects', '项目甲-ws-alpha', 'project-trigger-rule.md'), 'utf8')
  assert.match(raw, /triggers:\n  - "?MQTT重连"?\n/)
  await env.tools.get('memory_workspace_rules').execute({ action: 'sync' }, execForSession(alphaSession))
  const rules = fs.readFileSync(rulesFileFor('ws-alpha'), 'utf8')
  assert.match(rules, /MQTT重连/)
  assert.match(rules, /出库复核/)
  assert.match(rules, /库存对账/)
  assert.match(rules, /memory\.mjs/)
  assert.match(rules, /Redis/)
  assert.doesNotMatch(rules, /trigger-body-secret/)

  const derived = __test__.deriveTriggers({
    title: '处理 DSH 的 workspaceId 字段',
    description: '说明 SQL 与 Redis 用法',
    body: '## 命中词\n- 刷新规则\n普通正文 seed-token',
    triggers: ['自定义词'],
  }, 8)
  assert.ok(derived.includes('自定义词'))
  assert.ok(derived.includes('刷新规则'))
  assert.ok(derived.includes('workspaceId'))
  assert.ok(derived.includes('Redis'))
  assert.ok(!derived.includes('SQL'))
  assert.ok(!derived.includes('DSH'))
  assert.ok(!derived.includes('seed-token'))

  const noisy = __test__.deriveTriggers({
    title: '自动启动 means turning off',
    description: '常规词：用户 硬规则 回归 禅道 测试 Bug MES WMS DSH resolved pass fail keep app only',
    body: '普通正文',
    file: 'feedback-autostart-only.md',
  }, 20)
  for (const bad of ['feedback-autostart-only', 'means', 'turning', 'off', 'only', 'keep', 'app', '用户', '硬规则', '回归', '禅道', '测试', 'Bug', 'MES', 'WMS', 'DSH', 'resolved', 'pass', 'fail']) {
    assert.ok(!noisy.includes(bad), `generic trigger should be filtered: ${bad}`)
  }
  const compound = __test__.deriveTriggers({
    title: '车联网 OTA 升级包签名校验规则',
    description: '说明 OTA 升级包签名与哈希校验',
    body: '普通正文',
    file: 'project-ota-sign-rule.md',
  }, 10)
  assert.ok(compound.includes('OTA'))
  assert.ok(compound.some((item) => /[\u4e00-\u9fff]{3,}/.test(item)))
  assert.ok(!compound.includes('规则'))

  const skipped = await env.tools.get('memory_workspace_rules').execute({ action: 'sync', refresh: true }, execForSession(alphaSession))
  assert.equal(skipped.ok, true)
  assert.ok(skipped.updated.length + skipped.unchanged >= 1)
})

test('new sessions and prompt assembly do not refresh workspace rules; explicit update requests still sync', async (t) => {
  const { env, alphaSession, betaSession, execForSession, rulesFileFor } = workspaceFixture(t)
  const { tools, handlers, section } = env
  const preStep = handlers.get('agent/pre-step')
  assert.equal(typeof preStep, 'function')
  assert.equal(handlers.get('agent/created'), undefined)
  const write = tools.get('memory_write')

  await write.execute({
    scope: 'project',
    name: 'project-auto-rule',
    title: '甲自动同步规则',
    description: '甲工作区自动同步主题',
    type: 'feedback',
    content: '甲规则正文 auto-body-secret。',
  }, execForSession(alphaSession))
  const alphaRulesFile = rulesFileFor('ws-alpha')
  assert.equal(fs.existsSync(alphaRulesFile), false)

  const alphaPrompt = section.text({ session: alphaSession })
  assert.match(alphaPrompt, /当前工作区规则（强制执行）/)
  assert.match(alphaPrompt, /当前工作区尚未生成工作区规则/)
  assert.equal(fs.existsSync(alphaRulesFile), false)

  const normalResult = await preStep({ agent: { session: alphaSession }, messages: [{ role: 'user', content: '今天天气怎么样' }] }, () => ({ next: true }))
  assert.deepEqual(normalResult, { next: true })
  assert.equal(fs.existsSync(alphaRulesFile), false)

  const triggeredResult = await preStep({ agent: { session: alphaSession }, messages: [{ role: 'user', content: '请更新工作区规则并继续' }] }, () => ({ next: true }))
  assert.deepEqual(triggeredResult, { next: true })
  assert.ok(fs.existsSync(alphaRulesFile))
  assert.match(fs.readFileSync(alphaRulesFile, 'utf8'), /project-auto-rule\.md/)
  assert.doesNotMatch(fs.readFileSync(alphaRulesFile, 'utf8'), /auto-body-secret/)

  const betaRulesFile = rulesFileFor('ws-beta')
  const betaPrompt = section.text({ session: betaSession })
  assert.match(betaPrompt, /当前工作区规则（强制执行）/)
  assert.match(betaPrompt, /当前工作区尚未生成工作区规则/)
  assert.equal(fs.existsSync(betaRulesFile), false)
})

test('fallback cwd sessions keep workspace rules in separate cwd-prefixed folders', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-rules-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { tools, section, dispose } = setup(root)
  t.after(dispose)
  const write = tools.get('memory_write')
  const rulesTool = tools.get('memory_workspace_rules')
  const cwd = 'E:\\DSH\\legacy-demo'
  const exec = { agent: { session: { header: { cwd } } } }

  await write.execute({
    scope: 'project',
    name: 'legacy-rule',
    title: '旧目录工作区规则',
    description: '按目录回退的项目规则',
    type: 'project',
    content: '旧目录正文 legacy-body-secret。',
  }, exec)

  const slug = 'E--DSH-legacy-demo'
  const rulesFile = path.join(root, 'workspace-rules', `cwd-${slug}`, 'rules.md')
  const stateFile = path.join(root, 'workspace-rules', `cwd-${slug}`, 'state.json')
  assert.equal(fs.existsSync(rulesFile), false)
  await rulesTool.execute({ action: 'sync' }, exec)
  assert.ok(fs.existsSync(rulesFile))
  assert.ok(fs.existsSync(stateFile))
  assert.equal(fs.existsSync(path.join(root, 'projects', slug, 'workspace-rules')), false)
  const rules = fs.readFileSync(rulesFile, 'utf8')
  assert.match(rules, /legacy-rule\.md/)
  assert.doesNotMatch(rules, /legacy-body-secret/)
  const status = await rulesTool.execute({ action: 'status' }, exec)
  assert.equal(status.rulesFile, rulesFile)
  const prompt = section.text({ session: { header: { cwd } } })
  assert.match(prompt, /当前工作区规则（强制执行）/)
  assert.match(prompt, /legacy-rule\.md/)
})

test('host RPC serves overview, memory files, validates settings and migrates directories', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-ui-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const oldRoot = path.join(temp, 'old-memory')
  const newRoot = path.join(temp, 'new-memory')
  const settingsFile = path.join(temp, 'settings.json')
  fs.mkdirSync(path.join(oldRoot, 'global'), { recursive: true })
  fs.mkdirSync(path.join(oldRoot, 'projects', 'p1'), { recursive: true })
  fs.mkdirSync(path.join(oldRoot, 'workspace-rules', 'p1'), { recursive: true })
  fs.writeFileSync(path.join(oldRoot, 'global', 'a.md'), '---\nname: a\ntitle: 全局A\n---\n内容A\n', 'utf8')
  fs.writeFileSync(path.join(oldRoot, 'global', 'MEMORY.md'), '# Global Index\n- [全局A](a.md)\n', 'utf8')
  fs.writeFileSync(path.join(oldRoot, 'projects', 'p1', 'MEMORY.md'), '# Project Index\n- x\n', 'utf8')
  fs.writeFileSync(path.join(oldRoot, 'projects', 'p1', 'x.md'), '---\nname: x\ntitle: 项目X\n---\n内容X\n', 'utf8')
  fs.writeFileSync(path.join(oldRoot, 'workspace-rules', 'p1', 'rules.md'), '# Rules\n', 'utf8')
  fs.writeFileSync(path.join(oldRoot, 'workspace-rules', 'p1', 'state.json'), '{"workspaceId":"p1","entries":{}}\n', 'utf8')

  const baseConfig = { root: oldRoot }
  const liveConfig = { ...baseConfig, settingsFile }
  const state = { baseConfig, savedSettings: {}, settingsFile, loadError: null }

  const overviewResult = await __test__.handleMemoryRpc(liveConfig, state, 'memory.overview', {})
  assert.equal(overviewResult.ok, true)
  const overview = overviewResult.value
  assert.equal(overview.settings.sidebarPosition, 'top')
  assert.equal(overview.settings.autoSync, false)
  assert.equal(overview.defaults.sidebarPosition, 'top')
  assert.equal(overview.roots.root, oldRoot)
  assert.ok(overview.global.entries.some((entry) => entry.file === 'a.md'))
  assert.ok(overview.projects.some((project) => project.slug === 'p1'))
  assert.ok(overview.rules.some((rule) => rule.folder === 'p1' && rule.total >= 0))

  const fileResult = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file', { kind: 'project-entry', slug: 'p1', file: 'x.md' })
  assert.equal(fileResult.ok, true)
  assert.match(fileResult.value.content, /内容X/)
  assert.equal(fileResult.value.path, path.join(oldRoot, 'projects', 'p1', 'x.md'))
  assert.equal(fileResult.value.truncated, false)

  const badFile = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file', { kind: 'global-entry', file: '../secret.md' })
  assert.equal(badFile.ok, false)
  assert.equal(badFile.error.code, 'bad-request')

  const badSettings = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...overview.settings, maxIndexChars: 5 },
  })
  assert.equal(badSettings.ok, false)
  assert.match(badSettings.error.message, /1000–200000/)
  assert.equal(fs.existsSync(settingsFile), false)

  const badSidebar = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...overview.settings, sidebarPosition: 'left' },
  })
  assert.equal(badSidebar.ok, false)
  assert.match(badSidebar.error.message, /sidebarPosition/)

  // 仅改侧边栏位置：无需迁移，立即写入设置文件
  const positionResult = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...overview.settings, sidebarPosition: 'bottom' },
  })
  assert.equal(positionResult.ok, true)
  assert.equal(positionResult.value.saved, true)
  assert.equal(positionResult.value.needsDecision, false)
  assert.equal(positionResult.value.migrated, null)
  assert.equal(positionResult.value.settings.sidebarPosition, 'bottom')
  assert.equal(positionResult.value.overview.settings.sidebarPosition, 'bottom')
  assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).sidebarPosition, 'bottom')
  assert.equal(liveConfig.sidebarPosition, 'bottom')
  const currentSettings = positionResult.value.settings

  // 修改 root：先返回迁移计划，未决定前不保存/不移动文件
  const planResult = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...currentSettings, root: newRoot },
  })
  assert.equal(planResult.ok, true)
  assert.equal(planResult.value.saved, false)
  assert.equal(planResult.value.needsDecision, true)
  assert.equal(planResult.value.plan.required, true)
  assert.equal(planResult.value.plan.canMigrate, true)
  assert.ok(planResult.value.plan.items.length >= 3)
  assert.ok(planResult.value.plan.items.every((item) => item.copyCount >= 0 && item.fileCount > 0))
  assert.equal(fs.existsSync(newRoot), false)
  assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).root, oldRoot)

  // 选择迁移：复制+校验+清理旧目录并写入设置
  const migrateResult = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...currentSettings, root: newRoot },
    decision: 'migrate',
  })
  assert.equal(migrateResult.ok, true)
  assert.equal(migrateResult.value.saved, true)
  assert.equal(migrateResult.value.settings.root, newRoot)
  assert.ok(migrateResult.value.migrated.items.length >= 3)
  assert.ok(migrateResult.value.migrated.items.every((item) => typeof item.copyCount === 'number'))
  assert.ok(fs.existsSync(path.join(newRoot, 'global', 'a.md')))
  assert.ok(fs.existsSync(path.join(newRoot, 'global', 'MEMORY.md')))
  assert.ok(fs.existsSync(path.join(newRoot, 'projects', 'p1', 'x.md')))
  assert.ok(fs.existsSync(path.join(newRoot, 'workspace-rules', 'p1', 'rules.md')))
  assert.equal(fs.existsSync(path.join(newRoot, 'projects', 'p1', 'MEMORY.md')), true)
  assert.equal(fs.existsSync(path.join(oldRoot, 'global')), false)
  assert.equal(fs.existsSync(path.join(oldRoot, 'projects')), false)
  assert.equal(fs.existsSync(path.join(oldRoot, 'workspace-rules')), false)
  assert.equal(fs.readFileSync(path.join(newRoot, 'global', 'a.md'), 'utf8'), '---\nname: a\ntitle: 全局A\n---\n内容A\n')
  const savedJson = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  assert.equal(savedJson.root, newRoot)
  assert.equal(savedJson.sidebarPosition, 'bottom')
  assert.equal(savedJson.globalDir, path.join(newRoot, 'global'))
  assert.equal(savedJson.projectsDir, path.join(newRoot, 'projects'))
  assert.equal(savedJson.workspaceRulesDir, path.join(newRoot, 'workspace-rules'))
  assert.equal(migrateResult.value.settings.globalDir, path.join(newRoot, 'global'))
  assert.equal(liveConfig.root, newRoot)
  assert.equal(migrateResult.value.overview.roots.root, newRoot)
  // 迁移后已有工作区规则头部应自动指向新目录，状态文件同步新路径与生成时间
  assert.equal(migrateResult.value.rulesRefreshed.length, 1)
  assert.equal(migrateResult.value.rulesRefreshed[0].ok, true)
  assert.equal(migrateResult.value.rulesRefreshWarning, null)
  const migratedRules = fs.readFileSync(path.join(newRoot, 'workspace-rules', 'p1', 'rules.md'), 'utf8')
  assert.ok(migratedRules.includes(path.join(newRoot, 'global', 'MEMORY.md')))
  assert.ok(migratedRules.includes(path.join(newRoot, 'projects', 'p1', 'MEMORY.md')))
  assert.ok(!migratedRules.includes(oldRoot))
  const migratedRuleState = JSON.parse(fs.readFileSync(path.join(newRoot, 'workspace-rules', 'p1', 'state.json'), 'utf8'))
  assert.equal(migratedRuleState.rulesFile, path.join(newRoot, 'workspace-rules', 'p1', 'rules.md'))
  assert.equal(typeof migratedRuleState.generatedAt, 'string')
  assert.ok(!Number.isNaN(Date.parse(migratedRuleState.generatedAt)))
})

test('settings save refreshes existing workspace rules paths when subdirectories change', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-subdirs-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory-root')
  const settingsFile = path.join(temp, 'settings.json')
  const projectDir = path.join(root, 'projects', '项目甲-ws-alpha')
  const rulesDir = path.join(root, 'workspace-rules', '项目甲-ws-alpha')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.mkdirSync(projectDir, { recursive: true })
  fs.mkdirSync(rulesDir, { recursive: true })
  fs.writeFileSync(path.join(root, 'global', 'MEMORY.md'), '# Global\n', 'utf8')
  fs.writeFileSync(path.join(projectDir, 'project.json'), JSON.stringify({ id: 'ws-alpha', title: '项目甲', mainDirectory: 'E:\\proj-alpha' }), 'utf8')
  fs.writeFileSync(path.join(projectDir, 'MEMORY.md'), '# Project\n', 'utf8')
  const oldGeneratedAt = '2026-01-01T00:00:00.000Z'
  const ruleState = {
    version: 2,
    workspaceId: 'ws-alpha',
    workspaceSlug: 'ws-alpha',
    title: '项目甲',
    mainDirectory: 'E:\\proj-alpha',
    rulesFile: path.join(rulesDir, 'rules.md'),
    generatedAt: oldGeneratedAt,
    entries: {
      'global:g.md': { scope: 'global', file: 'g.md', title: '全局条目', topic: '全局主题', triggers: ['全局触发词'], signature: '1:10' },
    },
  }
  fs.writeFileSync(path.join(rulesDir, 'state.json'), `${JSON.stringify(ruleState, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(rulesDir, 'rules.md'), `> 全局记忆索引：${path.join(root, 'global', 'MEMORY.md')}\n`, 'utf8')

  const baseConfig = { root }
  const liveConfig = { ...baseConfig, settingsFile }
  const state = { baseConfig, savedSettings: {}, settingsFile, loadError: null }
  const customGlobal = path.join(root, 'my-global')
  const customRules = path.join(root, 'my-rules')
  const saved = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { root, globalDir: customGlobal, projectsDir: path.join(root, 'projects'), workspaceRulesDir: customRules },
  })
  // 修改子目录且旧目录有文件时，先返回迁移计划，不保存、不创建新目录、不刷新规则
  assert.equal(saved.ok, true)
  assert.equal(saved.value.needsDecision, true)
  assert.equal(saved.value.saved, false)
  assert.equal(fs.existsSync(customRules), false)
  assert.equal(fs.existsSync(rulesDir), true)
  const beforeRules = fs.readFileSync(path.join(rulesDir, 'rules.md'), 'utf8')
  assert.ok(beforeRules.includes(path.join(root, 'global', 'MEMORY.md')))
  assert.equal(JSON.parse(fs.readFileSync(path.join(rulesDir, 'state.json'), 'utf8')).generatedAt, oldGeneratedAt)

  const migrated = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { root, globalDir: customGlobal, projectsDir: path.join(root, 'projects'), workspaceRulesDir: customRules },
    decision: 'migrate',
  })
  assert.equal(migrated.ok, true)
  assert.equal(migrated.value.saved, true)
  assert.equal(migrated.value.rulesRefreshed.length, 1)
  assert.equal(migrated.value.rulesRefreshed[0].folder, '项目甲-ws-alpha')
  assert.equal(migrated.value.rulesRefreshed[0].ok, true)
  const rulesFile = path.join(customRules, '项目甲-ws-alpha', 'rules.md')
  const refreshedRules = fs.readFileSync(rulesFile, 'utf8')
  assert.ok(refreshedRules.includes(path.join(customGlobal, 'MEMORY.md')))
  assert.ok(refreshedRules.includes(path.join(root, 'projects', '项目甲-ws-alpha', 'MEMORY.md')))
  assert.match(refreshedRules, /全局条目/)
  assert.match(refreshedRules, /全局触发词/)
  assert.ok(!refreshedRules.includes(path.join(root, 'global', 'MEMORY.md')))
  const nextState = JSON.parse(fs.readFileSync(path.join(customRules, '项目甲-ws-alpha', 'state.json'), 'utf8'))
  assert.equal(nextState.rulesFile, rulesFile)
  assert.equal(migrated.value.rulesRefreshed[0].changed, true)
  assert.notEqual(nextState.generatedAt, oldGeneratedAt)
  assert.equal(fs.existsSync(rulesDir), false)
  assert.equal(nextState.entries['global:g.md'].title, '全局条目')
})

test('settings save auto-creates default subdirectories and accepts custom subdirectories inside root', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-settings-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory-root')
  const settingsFile = path.join(temp, 'settings.json')
  const baseConfig = { root }
  const liveConfig = { ...baseConfig, settingsFile }
  const state = { baseConfig, savedSettings: {}, settingsFile, loadError: null }

  // 只给根目录：自动创建 global / projects / workspace-rules 并回写实际路径
  const created = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { root },
  })
  assert.equal(created.ok, true)
  assert.equal(created.value.saved, true)
  assert.equal(fs.existsSync(path.join(root, 'global')), true)
  assert.equal(fs.existsSync(path.join(root, 'projects')), true)
  assert.equal(fs.existsSync(path.join(root, 'workspace-rules')), true)
  assert.equal(created.value.settings.root, root)
  assert.equal(created.value.settings.globalDir, path.join(root, 'global'))
  assert.equal(created.value.settings.projectsDir, path.join(root, 'projects'))
  assert.equal(created.value.settings.workspaceRulesDir, path.join(root, 'workspace-rules'))
  const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  assert.equal(saved.globalDir, path.join(root, 'global'))
  assert.equal(saved.projectsDir, path.join(root, 'projects'))
  assert.equal(saved.workspaceRulesDir, path.join(root, 'workspace-rules'))

  // 显式指定根目录内的自定义子目录：优先使用指定路径
  const customGlobal = path.join(root, 'my-global')
  const customProjects = path.join(root, 'custom', 'my-projects')
  const customRules = path.join(root, 'my-rules')
  const custom = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: {
      root,
      globalDir: customGlobal,
      projectsDir: customProjects,
      workspaceRulesDir: customRules,
    },
  })
  assert.equal(custom.ok, true)
  assert.equal(custom.value.saved, true)
  assert.equal(custom.value.settings.globalDir, customGlobal)
  assert.equal(custom.value.overview.roots.globalDir, customGlobal)
  assert.equal(custom.value.overview.roots.projectsDir, customProjects)
  assert.equal(custom.value.overview.roots.workspaceRulesDir, customRules)
  assert.equal(fs.existsSync(customGlobal), true)
  assert.equal(fs.existsSync(customProjects), true)
  assert.equal(fs.existsSync(customRules), true)

  // 根目录之外的子目录必须拒绝
  const outside = path.join(temp, 'outside-global')
  const rejectedOutside = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { root, globalDir: outside },
  })
  assert.equal(rejectedOutside.ok, false)
  assert.match(rejectedOutside.error.message, /必须位于记忆根目录内/)
  assert.equal(fs.existsSync(outside), false)

  // 子目录等于根目录或互相重叠必须拒绝
  const rejectedRoot = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { root, projectsDir: root },
  })
  assert.equal(rejectedRoot.ok, false)
  const rejectedNested = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { root, globalDir: path.join(root, 'shared'), projectsDir: path.join(root, 'shared', 'nested') },
  })
  assert.equal(rejectedNested.ok, false)
  assert.match(rejectedNested.error.message, /不能相同或互相嵌套/)
})

test('memory.file.save writes edited markdown, refreshes rules, and rejects unsafe input', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-save-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory')
  const settingsFile = path.join(temp, 'settings.json')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.mkdirSync(path.join(root, 'projects', 'p1'), { recursive: true })
  fs.mkdirSync(path.join(root, 'workspace-rules', 'p1'), { recursive: true })
  fs.writeFileSync(path.join(root, 'global', 'a.md'), '---\nname: a\ntitle: 全局A\n---\n内容A\n', 'utf8')
  fs.writeFileSync(path.join(root, 'global', 'MEMORY.md'), '# Global Index\n- [全局A](a.md)\n', 'utf8')
  fs.writeFileSync(path.join(root, 'projects', 'p1', 'x.md'), '---\nname: x\ntitle: 项目X\ndescription: 旧描述\n---\n内容X\n', 'utf8')
  fs.writeFileSync(path.join(root, 'projects', 'p1', 'MEMORY.md'), '# Project Index\n- [项目X](x.md)\n', 'utf8')
  fs.writeFileSync(path.join(root, 'workspace-rules', 'p1', 'rules.md'), '# Rules\n', 'utf8')
  fs.writeFileSync(path.join(root, 'workspace-rules', 'p1', 'state.json'), '{"workspaceId":"p1","entries":{}}\n', 'utf8')
  const baseConfig = { root }
  const liveConfig = { ...baseConfig, settingsFile }
  const state = { baseConfig, savedSettings: {}, settingsFile, loadError: null }
  const edited = '---\nname: x\ntitle: 项目X\ndescription: 新描述\ntriggers:\n  - 记忆保存测试词\n---\n内容X-已编辑\n'

  const saveResult = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'project-entry', slug: 'p1', file: 'x.md', content: edited,
  })
  assert.equal(saveResult.ok, true)
  assert.equal(saveResult.value.saved, true)
  assert.equal(saveResult.value.changed, true)
  assert.equal(saveResult.value.content, edited)
  assert.equal(saveResult.value.editable, true)
  assert.equal(fs.readFileSync(path.join(root, 'projects', 'p1', 'x.md'), 'utf8'), edited)
  const rulesAfter = fs.readFileSync(path.join(root, 'workspace-rules', 'p1', 'rules.md'), 'utf8')
  assert.match(rulesAfter, /记忆保存测试词/)

  const again = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'project-entry', slug: 'p1', file: 'x.md', content: edited,
  })
  assert.equal(again.ok, true)
  assert.equal(again.value.changed, false)

  // 索引文件与 global 条目同样可编辑
  const globalSave = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'global-entry', file: 'a.md', content: '---\nname: a\ntitle: 全局A\n---\n全局改动\n',
  })
  assert.equal(globalSave.ok, true)
  assert.equal(fs.readFileSync(path.join(root, 'global', 'a.md'), 'utf8'), '---\nname: a\ntitle: 全局A\n---\n全局改动\n')

  const badContent = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'project-entry', slug: 'p1', file: 'x.md', content: 'bad\u0000content',
  })
  assert.equal(badContent.ok, false)
  assert.equal(badContent.error.code, 'bad-request')
  assert.equal(fs.readFileSync(path.join(root, 'projects', 'p1', 'x.md'), 'utf8'), edited)

  const badTraversal = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'global-entry', file: '../secret.md', content: 'x',
  })
  assert.equal(badTraversal.ok, false)
  assert.equal(badTraversal.error.code, 'bad-request')

  const stateBefore = fs.readFileSync(path.join(root, 'workspace-rules', 'p1', 'state.json'), 'utf8')
  const nonMarkdown = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'rules-file', folder: 'p1', file: 'state.json', content: '{}',
  })
  assert.equal(nonMarkdown.ok, false)
  assert.match(nonMarkdown.error.message, /仅支持编辑 Markdown/)
  assert.equal(fs.readFileSync(path.join(root, 'workspace-rules', 'p1', 'state.json'), 'utf8'), stateBefore)

  const missing = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'global-entry', file: 'nope.md', content: 'x',
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error.message, /文件不存在/)
  assert.equal(fs.existsSync(path.join(root, 'global', 'nope.md')), false)

  const missingContent = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.save', {
    kind: 'global-entry', file: 'a.md',
  })
  assert.equal(missingContent.ok, false)
  assert.match(missingContent.error.message, /缺少文件内容/)
})

test('memory.file.delete removes entry files, updates indexes, refreshes rules and rejects unsafe targets', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-delete-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.mkdirSync(path.join(root, 'projects', 'p1'), { recursive: true })
  fs.mkdirSync(path.join(root, 'workspace-rules', 'p1'), { recursive: true })
  fs.writeFileSync(path.join(root, 'global', 'a.md'), '---\nname: a\ntitle: 全局A\ndescription: d\n---\n内容A\n', 'utf8')
  fs.writeFileSync(path.join(root, 'global', 'b.md'), '---\nname: b\ntitle: 全局B\n---\n内容B\n', 'utf8')
  fs.writeFileSync(path.join(root, 'global', 'MEMORY.md'), '# Global Index\n- [全局A](a.md) - d\n- [全局B](b.md)\n', 'utf8')
  fs.writeFileSync(path.join(root, 'projects', 'p1', 'x.md'), '---\nname: x\ntitle: 项目X\ntriggers:\n  - 删除测试词\n---\n内容X\n', 'utf8')
  fs.writeFileSync(path.join(root, 'projects', 'p1', 'MEMORY.md'), '# Project Index\n- [项目X](x.md)\n', 'utf8')
  fs.writeFileSync(path.join(root, 'workspace-rules', 'p1', 'rules.md'), '# Rules\n- 删除测试词\n', 'utf8')
  fs.writeFileSync(path.join(root, 'workspace-rules', 'p1', 'state.json'), '{"workspaceId":"p1","entries":{}}\n', 'utf8')
  const liveConfig = { root }
  const state = { baseConfig: { root }, savedSettings: {}, settingsFile: path.join(temp, 'settings.json'), loadError: null }

  // 全局条目删除：文件与索引条目移除，工作区规则刷新不再引用
  const beforeRules = fs.readFileSync(path.join(root, 'workspace-rules', 'p1', 'rules.md'), 'utf8')
  assert.match(beforeRules, /删除测试词|项目X/)
  const delGlobal = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.delete', { kind: 'global-entry', file: 'a.md' })
  assert.equal(delGlobal.ok, true)
  assert.equal(delGlobal.value.deleted, true)
  assert.equal(fs.existsSync(path.join(root, 'global', 'a.md')), false)
  const globalIndex = fs.readFileSync(path.join(root, 'global', 'MEMORY.md'), 'utf8')
  assert.ok(!globalIndex.includes('[全局A]'))
  assert.ok(globalIndex.includes('[全局B]'))
  assert.ok(fs.existsSync(path.join(root, 'global', 'b.md')))

  // 项目条目删除：文件、索引和规则引用同步移除
  const delProject = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.delete', { kind: 'project-entry', slug: 'p1', file: 'x.md' })
  assert.equal(delProject.ok, true)
  assert.equal(fs.existsSync(path.join(root, 'projects', 'p1', 'x.md')), false)
  assert.ok(!fs.readFileSync(path.join(root, 'projects', 'p1', 'MEMORY.md'), 'utf8').includes('[项目X]'))
  const afterRules = fs.readFileSync(path.join(root, 'workspace-rules', 'p1', 'rules.md'), 'utf8')
  assert.ok(!afterRules.includes('删除测试词'))
  assert.match(afterRules, /暂无|0/)

  // 索引、规则文件与非记忆文件不可删除
  for (const payload of [
    { kind: 'global-index' },
    { kind: 'project-index', slug: 'p1' },
    { kind: 'global-entry', file: 'MEMORY.md' },
    { kind: 'rules-file', folder: 'p1', file: 'rules.md' },
    { kind: 'rules-file', folder: 'p1', file: 'state.json' },
    { kind: 'global-entry', file: '../secret.md' },
  ]) {
    const res = await __test__.handleMemoryRpc(liveConfig, state, 'memory.file.delete', payload)
    assert.equal(res.ok, false, JSON.stringify(payload))
    assert.equal(res.error.code, 'bad-request')
  }
  assert.ok(fs.existsSync(path.join(root, 'global', 'MEMORY.md')))
  assert.ok(fs.existsSync(path.join(root, 'projects', 'p1', 'MEMORY.md')))
  assert.ok(fs.existsSync(path.join(root, 'workspace-rules', 'p1', 'rules.md')))
})

test('memory.watch long-polls version changes from the memory directory and reports changes once', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-watch-'))
  let hub
  // 必须先关闭 fs.watch 再删临时目录：Windows 下 watcher 未关闭时 rmSync 会 ENOTEMPTY，
  // 而 t.after 按注册顺序执行且前一个 hook 抛错会跳过后续 hook，导致 watcher 泄漏、测试进程不退出。
  t.after(() => {
    hub?.dispose?.()
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const root = path.join(temp, 'memory')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.writeFileSync(path.join(root, 'global', 'MEMORY.md'), '# Index\n', 'utf8')
  hub = __test__.createMemoryWatchHub({ root }, () => {})

  const initial = await hub.wait(undefined, 1000)
  assert.equal(initial.changed, false)
  assert.equal(typeof initial.version, 'number')
  const stale = await hub.wait(initial.version - 1, 1000)
  assert.equal(stale.changed, true)
  assert.equal(stale.version, initial.version)

  const pending = hub.wait(initial.version, 4000)
  await new Promise((resolve) => setTimeout(resolve, 120))
  fs.writeFileSync(path.join(root, 'global', 'new.md'), '---\nname: new\ntitle: 新记忆\n---\n内容\n', 'utf8')
  const changed = await pending
  assert.equal(changed.changed, true)
  assert.ok(changed.version > initial.version)

  // 版本一致且无变更时等到超时返回 changed=false
  const idle = await hub.wait(changed.version, 1000)
  assert.equal(idle.changed, false)
  assert.equal(idle.version, changed.version)

  // 支持通过 RPC 长轮询
  const state = { baseConfig: { root }, savedSettings: {}, settingsFile: path.join(temp, 'settings.json'), loadError: null, watchHub: hub }
  const rpcInitial = await __test__.handleMemoryRpc({ root }, state, 'memory.watch', {})
  assert.equal(rpcInitial.ok, true)
  assert.equal(rpcInitial.value.changed, false)
  const rpcPending = __test__.handleMemoryRpc({ root }, state, 'memory.watch', { since: rpcInitial.value.version, timeoutMs: 3000 })
  await new Promise((resolve) => setTimeout(resolve, 150))
  fs.unlinkSync(path.join(root, 'global', 'MEMORY.md'))
  const rpcChanged = await rpcPending
  assert.equal(rpcChanged.ok, true)
  assert.equal(rpcChanged.value.changed, true)
  assert.ok(rpcChanged.value.version > rpcInitial.value.version)
})

test('memory.refresh reconciles indexes and workspace rules with files added, edited and deleted on disk', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-refresh-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory')
  const globalDir = path.join(root, 'global')
  const p1Dir = path.join(root, 'projects', 'p1')
  const legacyDir = path.join(root, 'projects', 'legacy-proj')
  const p2Dir = path.join(root, 'projects', 'p2')
  const rulesDir = path.join(root, 'workspace-rules')
  for (const dir of [globalDir, p1Dir, legacyDir, p2Dir, path.join(rulesDir, 'p1'), path.join(rulesDir, 'cwd-legacy-proj'), path.join(rulesDir, 'cwd-E--DSH')]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const writeFile = (file, content, mtimeMs) => {
    fs.writeFileSync(file, content, 'utf8')
    if (mtimeMs !== undefined) fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
  }
  const base = Date.now() - 60_000
  const indexTime = base + 10_000
  const editedTime = base + 20_000

  // 全局：a 描述由索引人工维护（文件更旧，不得覆盖）；b 为磁盘新增（索引缺链接）；ghost 已删除（索引残留悬空链接）；c 在索引之后被编辑
  writeFile(path.join(globalDir, 'a.md'), '---\nname: a\ntitle: 全局A\ndescription: 旧描述\ntriggers:\n  - 全局刷新词\n---\n内容A\n', base)
  writeFile(path.join(globalDir, 'b.md'), '---\nname: b\ntitle: 全局B\ndescription: 新增描述\n---\n内容B\n', base)
  writeFile(path.join(globalDir, 'c.md'), '---\nname: c\ntitle: 全局C\ndescription: 新的描述\ntriggers:\n  - 全局刷新词\n---\n内容C\n', editedTime)
  writeFile(path.join(globalDir, 'MEMORY.md'), '# User Memory Index\n\n- [人工标题A](a.md) — 人工维护描述\n- [全局C](c.md) — 旧描述\n- [已删除](ghost.md) — 残留\n', indexTime)

  // 项目 p1（workspace）：x 被编辑（描述+触发词变更），y 新增未入索引，gone 已删除但索引/规则残留
  writeFile(path.join(p1Dir, 'project.json'), JSON.stringify({ id: 'ws-1', title: '工作区1', mainDirectory: 'E:\\Work' }), base)
  writeFile(path.join(p1Dir, 'x.md'), '---\nname: x\ntitle: 项目X\ndescription: X新描述\ntriggers:\n  - 新触发词\n---\n内容X\n', editedTime)
  writeFile(path.join(p1Dir, 'y.md'), '---\nname: y\ntitle: 项目Y\ndescription: Y描述\n---\n内容Y\n', base)
  writeFile(path.join(p1Dir, 'MEMORY.md'), '# Project Memory Index\n- [项目X](x.md) — X旧描述\n- [已删除X](gone.md) — 残留\n', indexTime)

  // 旧版 legacy 项目（无 project.json）：规则目录以 cwd- 前缀命名，应被匹配并刷新而不是删除
  writeFile(path.join(legacyDir, 'l.md'), '---\nname: l\ntitle: 旧项目L\ndescription: L描述\n---\n内容L\n', base)
  writeFile(path.join(legacyDir, 'MEMORY.md'), '# Project Memory Index\n- [旧项目L](l.md) — L描述\n', indexTime)

  // p2：磁盘存在项目记忆但没有工作区规则目录，刷新后应补齐
  writeFile(path.join(p2Dir, 'z.md'), '---\nname: z\ntitle: 项目Z\ndescription: Z描述\n---\n内容Z\n', base)
  writeFile(path.join(p2Dir, 'MEMORY.md'), '# Project Memory Index\n- [项目Z](z.md) — Z描述\n', indexTime)

  const staleRule = JSON.stringify({ version: 2, workspaceId: 'ws-1', workspaceSlug: 'p1', title: '工作区1', generatedAt: '2020-01-01T00:00:00.000Z', entries: { 'global:ghost.md': { file: 'ghost.md', scope: 'global', title: '已删除', topic: 'x', triggers: [], signature: '1:1' }, 'project:x.md': { file: 'x.md', scope: 'project', title: '项目X', topic: '旧主题', triggers: [], signature: '1:1' } } })
  writeFile(path.join(rulesDir, 'p1', 'rules.md'), '# Rules\n- 已删除\n', base)
  writeFile(path.join(rulesDir, 'p1', 'state.json'), staleRule, base)
  writeFile(path.join(rulesDir, 'cwd-legacy-proj', 'rules.md'), '# Rules\n', base)
  writeFile(path.join(rulesDir, 'cwd-legacy-proj', 'state.json'), JSON.stringify({ workspaceId: null, entries: {} }), base)
  // 已删除项目（projects 下无对应目录）的孤儿规则目录
  writeFile(path.join(rulesDir, 'cwd-E--DSH', 'rules.md'), '# Rules\n- 孤儿词\n', base)
  writeFile(path.join(rulesDir, 'cwd-E--DSH', 'state.json'), JSON.stringify({ workspaceId: null, title: 'E--DSH', entries: { 'global:a.md': { file: 'a.md', scope: 'global', title: '全局A', topic: 't', triggers: [], signature: '1:1' } } }), base)

  const liveConfig = { root }
  const state = { baseConfig: { root }, savedSettings: {}, settingsFile: path.join(temp, 'settings.json'), loadError: null }

  const res = await __test__.handleMemoryRpc(liveConfig, state, 'memory.refresh', {})
  assert.equal(res.ok, true)
  const value = res.value
  assert.equal(typeof value.refreshedAt, 'string')

  // 全局索引对账
  const globalIndex = fs.readFileSync(path.join(globalDir, 'MEMORY.md'), 'utf8')
  assert.match(globalIndex, /\[人工标题A\]\(a\.md\) — 人工维护描述/)
  assert.ok(!globalIndex.includes('旧描述'))
  assert.match(globalIndex, /\[b\]\(b\.md\) — 新增描述/)
  assert.match(globalIndex, /\[全局C\]\(c\.md\) — 新的描述/)
  assert.ok(!globalIndex.includes('ghost.md'))
  assert.deepEqual(value.globalIndex.added, ['b.md'])
  assert.deepEqual(value.globalIndex.updated, ['c.md'])
  assert.deepEqual(value.globalIndex.removed, ['ghost.md'])
  assert.equal(value.globalIndex.changed, true)

  // 项目索引对账
  const p1Index = fs.readFileSync(path.join(p1Dir, 'MEMORY.md'), 'utf8')
  assert.match(p1Index, /\[项目X\]\(x\.md\) — X新描述/)
  assert.ok(!p1Index.includes('X旧描述'))
  assert.match(p1Index, /\[y\]\(y\.md\) — Y描述/)
  assert.ok(!p1Index.includes('gone.md'))
  const p1IndexResult = value.projectIndexes.find((item) => item.slug === 'p1')
  assert.deepEqual(p1IndexResult.added, ['y.md'])
  assert.deepEqual(p1IndexResult.updated, ['x.md'])
  assert.deepEqual(p1IndexResult.removed, ['gone.md'])

  // 工作区规则：p1 条目按磁盘重算，x 更新、y 补充、gone 与幽灵条目移除
  const p1Rule = value.rules.find((item) => item.folder === 'p1')
  assert.ok(p1Rule && p1Rule.ok)
  assert.ok(p1Rule.updated.includes('x.md'))
  assert.ok(p1Rule.added.includes('y.md'))
  assert.ok(p1Rule.removed.includes('ghost.md'))
  const p1RulesMd = fs.readFileSync(path.join(rulesDir, 'p1', 'rules.md'), 'utf8')
  assert.match(p1RulesMd, /X新描述/)
  assert.match(p1RulesMd, /Y描述/)
  assert.ok(!p1RulesMd.includes('已删除'))
  const p1State = JSON.parse(fs.readFileSync(path.join(rulesDir, 'p1', 'state.json'), 'utf8'))
  assert.ok(p1State.entries['project:x.md'])
  assert.ok(p1State.entries['project:y.md'])
  assert.ok(!p1State.entries['global:ghost.md'])
  assert.equal(p1State.workspaceId, 'ws-1')
  assert.equal(p1State.title, '工作区1')
  assert.notEqual(p1State.generatedAt, '2020-01-01T00:00:00.000Z')

  // 孤儿规则目录被移除；legacy 规则目录保留并刷新；p2 的规则目录被补齐
  assert.equal(fs.existsSync(path.join(rulesDir, 'cwd-E--DSH')), false)
  assert.equal(value.rulesRemoved.length, 1)
  assert.equal(value.rulesRemoved[0].folder, 'cwd-E--DSH')
  assert.equal(value.rulesRemoved[0].deleted, true)
  assert.ok(fs.existsSync(path.join(rulesDir, 'cwd-legacy-proj', 'rules.md')))
  assert.ok(value.rules.some((item) => item.folder === 'cwd-legacy-proj' && item.ok && item.total >= 2))
  assert.ok(fs.existsSync(path.join(rulesDir, 'cwd-p2', 'rules.md')))
  assert.ok(value.rules.some((item) => item.folder === 'cwd-p2' && item.ok && item.total >= 2))

  // 返回的 overview 也是刷新后的结果
  assert.ok(value.overview.global.entries.some((entry) => entry.file === 'b.md'))
  assert.ok(value.overview.projects.some((project) => project.slug === 'p1' && project.entries.some((entry) => entry.file === 'y.md')))
  assert.ok(!value.overview.rules.some((rule) => rule.folder === 'cwd-E--DSH'))
  assert.ok(value.overview.rules.some((rule) => rule.folder === 'p1' && rule.total === p1Rule.total))

  // 再次刷新幂等：没有索引/规则内容变化
  const again = await __test__.handleMemoryRpc(liveConfig, state, 'memory.refresh', {})
  assert.equal(again.ok, true)
  assert.equal(again.value.globalIndex.changed, false)
  assert.ok(again.value.projectIndexes.every((item) => !item.changed))
  assert.ok(again.value.rules.every((item) => item.ok && item.fileChanged === false && item.entriesChanged === false))
  assert.equal(again.value.rulesRemoved.length, 0)
})

test('renaming a workspace project renames its memory and workspace-rules folders and keeps entries readable', async (t) => {
  const fx = workspaceFixture(t)
  const { root, env, alphaSession, execForSession } = fx
  const write = env.tools.get('memory_write')
  const read = env.tools.get('memory_read')
  const rulesTool = env.tools.get('memory_workspace_rules')
  const registry = env.ctx.get('workspaceRegistry')
  const alphaWorkspace = registry.list().find((item) => item.id === 'ws-alpha')

  await write.execute({
    scope: 'project',
    name: 'rename-me',
    title: '改名前规则',
    description: '项目甲条目',
    content: '正文 alpha-rename-token。',
  }, execForSession(alphaSession))
  const synced = await rulesTool.execute({ action: 'sync' }, execForSession(alphaSession))
  assert.equal(synced.ok, true)
  assert.ok(fs.existsSync(path.join(root, 'projects', '项目甲-ws-alpha', 'rename-me.md')))
  assert.ok(fs.existsSync(path.join(root, 'workspace-rules', '项目甲-ws-alpha', 'rules.md')))

  // 模拟用户在 DSH 侧栏重命名项目：注册表标题变化后，下一次解析/组装提示词即改名
  alphaWorkspace.title = '项目甲改'
  const prompt = env.section.text({ session: alphaSession })
  assert.match(prompt, /当前项目记忆索引（项目甲改）/)
  assert.match(prompt, /rename-me\.md/)
  assert.ok(!fs.existsSync(path.join(root, 'projects', '项目甲-ws-alpha')))
  assert.ok(!fs.existsSync(path.join(root, 'workspace-rules', '项目甲-ws-alpha')))
  assert.ok(fs.existsSync(path.join(root, 'projects', '项目甲改-ws-alpha', 'rename-me.md')))
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'projects', '项目甲改-ws-alpha', 'project.json'), 'utf8'))
  assert.deepEqual({ id: metadata.id, title: metadata.title }, { id: 'ws-alpha', title: '项目甲改' })

  const newRulesDir = path.join(root, 'workspace-rules', '项目甲改-ws-alpha')
  const rulesMd = fs.readFileSync(path.join(newRulesDir, 'rules.md'), 'utf8')
  assert.match(rulesMd, /工作区「项目甲改」/)
  assert.ok(rulesMd.includes(path.join(root, 'projects', '项目甲改-ws-alpha', 'MEMORY.md')))
  assert.ok(!rulesMd.includes(path.join('projects', '项目甲-ws-alpha')))
  const state = JSON.parse(fs.readFileSync(path.join(newRulesDir, 'state.json'), 'utf8'))
  assert.equal(state.title, '项目甲改')
  assert.equal(state.workspaceSlug, '项目甲改-ws-alpha')
  assert.equal(state.workspaceId, 'ws-alpha')
  assert.equal(state.rulesFile, path.join(newRulesDir, 'rules.md'))
  assert.ok(state.entries['project:rename-me.md'])

  const entry = await read.execute({ name: 'rename-me', scope: 'project' }, execForSession(alphaSession))
  assert.match(entry.text, /alpha-rename-token/)
  const syncedAgain = await rulesTool.execute({ action: 'sync' }, execForSession(alphaSession))
  assert.equal(syncedAgain.ok, true)
  assert.equal(syncedAgain.rulesFile, path.join(newRulesDir, 'rules.md'))

  // 含非法/空白字符的新标题按清洗规则生成目录名
  alphaWorkspace.title = '项目 甲/改'
  env.section.text({ session: alphaSession })
  assert.ok(fs.existsSync(path.join(root, 'projects', '项目-甲-改-ws-alpha', 'rename-me.md')))
  assert.ok(fs.existsSync(path.join(root, 'workspace-rules', '项目-甲-改-ws-alpha', 'rules.md')))

  // 设置页概览加载时也按注册表标题补做改名（未打开会话的项目）
  const betaWorkspace = registry.list().find((item) => item.id === 'ws-beta')
  await write.execute({
    scope: 'project', name: 'beta-doc', title: '乙条目', description: '乙项目条目', content: '乙正文。',
  }, execForSession(fx.betaSession))
  const betaSynced = await rulesTool.execute({ action: 'sync' }, execForSession(fx.betaSession))
  assert.equal(betaSynced.ok, true)
  assert.ok(fs.existsSync(path.join(root, 'workspace-rules', '项目乙-ws-beta', 'rules.md')))
  betaWorkspace.title = '项目乙改'
  const liveConfig = { root }
  const stateFixture = { baseConfig: { root }, savedSettings: {}, settingsFile: path.join(root, 'test-settings.json'), loadError: null }
  const overview = await __test__.handleMemoryRpc(liveConfig, stateFixture, 'memory.overview', {}, undefined, env.ctx)
  assert.equal(overview.ok, true)
  assert.ok(fs.existsSync(path.join(root, 'projects', '项目乙改-ws-beta', 'beta-doc.md')))
  assert.ok(fs.existsSync(path.join(root, 'workspace-rules', '项目乙改-ws-beta', 'rules.md')))
  assert.ok(!fs.existsSync(path.join(root, 'projects', '项目乙-ws-beta')))
  assert.ok(!fs.existsSync(path.join(root, 'workspace-rules', '项目乙-ws-beta')))
  assert.ok(overview.value.projects.some((project) => project.slug === '项目乙改-ws-beta' && project.title === '项目乙改'))
  assert.ok(overview.value.rules.some((rule) => rule.folder === '项目乙改-ws-beta' && rule.title === '项目乙改'))
})

test('frontmatter top-level type, title updates and strict slug names work as documented', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-entry-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { tools, dispose } = setup(root)
  t.after(dispose)
  const write = tools.get('memory_write')
  const read = tools.get('memory_read')
  const exec = execFor(root)

  assert.equal(__test__.parseFrontmatter('---\ntype: feedback\ntitle: 顶层类型\n---\n正文').type, 'feedback')
  assert.equal(__test__.parseFrontmatter('---\ntype: "project"\n---\n正文').type, 'project')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'global', 'manual-type.md'),
    '---\nname: manual-type\ntitle: 手工条目\ntype: feedback\ndescription: 顶层类型条目\n---\n手工正文 manual-token。\n',
    'utf8',
  )
  const overview = await __test__.handleMemoryRpc(
    { root },
    { baseConfig: { root }, savedSettings: {}, settingsFile: path.join(root, 'test-settings.json'), loadError: null },
    'memory.overview',
    {},
  )
  assert.equal(overview.ok, true)
  const manual = overview.value.global.entries.find((entry) => entry.file === 'manual-type.md')
  assert.equal(manual?.type, 'feedback')

  await write.execute({
    scope: 'global',
    name: 'rename-title',
    title: '旧标题',
    description: '保留的描述',
    type: 'reference',
    content: '标题更新正文 title-token。',
    triggers: ['保留触发词'],
  }, exec)
  const indexFile = path.join(root, 'global', 'MEMORY.md')
  assert.match(fs.readFileSync(indexFile, 'utf8'), /\[旧标题\]\(rename-title\.md\) — 保留的描述/)
  const updated = await write.execute({ scope: 'global', name: 'rename-title', title: '新标题' }, exec)
  assert.equal(updated.title, '新标题')
  const indexAfter = fs.readFileSync(indexFile, 'utf8')
  assert.match(indexAfter, /\[新标题\]\(rename-title\.md\) — 保留的描述/)
  assert.doesNotMatch(indexAfter, /旧标题/)
  const raw = fs.readFileSync(path.join(root, 'global', 'rename-title.md'), 'utf8')
  assert.match(raw, /标题更新正文 title-token。/)
  assert.match(raw, /保留触发词/)
  const got = await read.execute({ name: 'rename-title', scope: 'global' }, exec)
  assert.match(got.content, /标题更新正文 title-token。/)
  assert.match(got.content, /保留触发词/)

  for (const bad of ['Foo', 'v1.2', 'foo bar', '中文名', 'UPPER_case', 'a'.repeat(121), '._x']) {
    await assert.rejects(
      () => write.execute({ scope: 'global', name: bad, title: '非法名', description: '非法名测试', content: '非法名正文。' }, exec),
      /小写字母\/数字/,
      `应拒绝名称 ${bad}`,
    )
  }
  for (const good of ['foo_bar-1', 'v1', 'a'.repeat(120)]) {
    const result = await write.execute({
      scope: 'global', name: good, title: `合法-${good}`, description: '合法名称', content: '合法名称正文。',
    }, exec)
    assert.equal(result.created, true)
    assert.ok(fs.existsSync(path.join(root, 'global', `${good}.md`)))
  }
})

test('disabling workspace rules removes the whole forced workspace-rules prompt block', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-rules-off-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = { id: 'ws-a', title: '项目A', defaultEnvironmentId: 'env-a' }
  const workspaceRegistry = {
    list() { return [workspace] },
    resolveBySession(id) { return id === 'session-a' ? workspace : undefined },
    environments: { mainDirectory(envId) { return envId === 'env-a' ? 'E:\\DSH' : undefined } },
  }
  const { tools, section, dispose } = setup(root, { workspaceRegistry, config: { workspaceRules: false } })
  t.after(dispose)
  const write = tools.get('memory_write')
  const session = { id: 'session-a', header: { cwd: 'E:\\DSH' } }
  await write.execute({
    scope: 'project',
    name: 'off-rule',
    title: '关闭规则条目',
    description: '关闭规则主题',
    type: 'project',
    content: '关闭规则正文 off-token。',
  }, { agent: { session } })
  const prompt = section.text({ session })
  assert.match(prompt, /当前项目记忆索引（项目A）/)
  assert.match(prompt, /off-rule\.md/)
  assert.doesNotMatch(prompt, /当前工作区规则（强制执行）/)
  assert.doesNotMatch(prompt, /当前工作区尚未生成工作区规则/)
  assert.doesNotMatch(prompt, /memory_workspace_rules\(action="sync"\)/)
})

test('grandchild sessions inherit project memories and workspace rules through the full parentSession chain', async (t) => {
  const fx = workspaceFixture(t)
  const { env, alphaSession, rulesFileFor } = fx
  const write = env.tools.get('memory_write')
  const read = env.tools.get('memory_read')
  const rulesTool = env.tools.get('memory_workspace_rules')
  await write.execute({
    scope: 'project',
    name: 'deep-child',
    title: '多级继承规则',
    description: '多级继承主题',
    type: 'project',
    content: '多级继承正文 deep-token。',
  }, fx.execForSession(alphaSession))
  const child = { id: 'session-child', header: { cwd: 'E:\\DSH', parentSession: 'session-alpha' } }
  const grandchild = { id: 'session-grandchild', header: { cwd: 'E:\\DSH', parentSession: 'session-child' } }
  const deepGreatGrandchild = { id: 'session-great', header: { cwd: 'E:\\DSH', parentSession: 'session-grandchild' } }
  const agents = new Map([
    ['session-alpha', { session: alphaSession }],
    ['session-child', { session: child }],
    ['session-grandchild', { session: grandchild }],
  ])
  env.ctx.agents = { get(id) { return agents.get(id) } }

  const prompt = env.section.text({ session: deepGreatGrandchild })
  assert.match(prompt, /当前项目记忆索引（项目甲）/)
  assert.match(prompt, /deep-child\.md/)
  assert.doesNotMatch(prompt, /项目乙/)
  const got = await read.execute({ name: 'deep-child', scope: 'project' }, { agent: { session: grandchild } })
  assert.match(got.content, /deep-token/)
  const synced = await rulesTool.execute({ action: 'sync' }, { agent: { session: child } })
  assert.equal(synced.ok, true)
  assert.equal(synced.rulesFile, rulesFileFor('ws-alpha'))
  assert.ok(fs.existsSync(rulesFileFor('ws-alpha')))
  assert.match(fs.readFileSync(rulesFileFor('ws-alpha'), 'utf8'), /deep-child\.md/)
})

test('settings validation rejects directories outside root, equal or nested subdirectories, and conflicting migration targets', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-settings-guard-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory')
  const settingsFile = path.join(temp, 'settings.json')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.writeFileSync(path.join(root, 'global', 'a.md'), '---\nname: a\ntitle: A\n---\n正文A\n', 'utf8')
  const baseConfig = { root }
  const liveConfig = { ...baseConfig, settingsFile }
  const state = { baseConfig, savedSettings: {}, settingsFile, loadError: null }
  const overview = await __test__.handleMemoryRpc(liveConfig, state, 'memory.overview', {})
  assert.equal(overview.ok, true)
  const base = { ...overview.value.settings, globalDir: '', projectsDir: '', workspaceRulesDir: '' }
  const save = (patch, extra = {}) => __test__.handleMemoryRpc(
    liveConfig, state, 'memory.settings.save', { settings: { ...base, ...patch }, ...extra },
  )

  const outsideDir = path.join(temp, 'elsewhere')
  const outside = await save({ globalDir: outsideDir })
  assert.equal(outside.ok, false)
  assert.match(outside.error.message, /必须位于记忆根目录内/)
  assert.equal(fs.existsSync(outsideDir), false)
  assert.equal(fs.existsSync(settingsFile), false)

  const sameDir = path.join(root, 'same')
  const equalDirs = await save({ globalDir: sameDir, projectsDir: sameDir })
  assert.equal(equalDirs.ok, false)
  assert.match(equalDirs.error.message, /不能相同或互相嵌套/)

  const nestedDirs = await save({ globalDir: path.join(root, 'a'), workspaceRulesDir: path.join(root, 'a', 'b') })
  assert.equal(nestedDirs.ok, false)
  assert.match(nestedDirs.error.message, /不能相同或互相嵌套/)

  const rootItself = await save({ globalDir: root })
  assert.equal(rootItself.ok, false)
  assert.match(rootItself.error.message, /必须位于记忆根目录内/)
  assert.equal(fs.existsSync(path.join(root, 'same')), false)
  assert.equal(fs.existsSync(path.join(root, 'a')), false)

  // 目标目录存在同名但内容不同的文件时，拒绝自动迁移且不覆盖目标内容
  const newRoot = path.join(temp, 'new-memory')
  fs.mkdirSync(path.join(newRoot, 'global'), { recursive: true })
  fs.writeFileSync(path.join(newRoot, 'global', 'a.md'), '---\nname: a\ntitle: A\n---\n不同的正文\n', 'utf8')
  const planResult = await save({ root: newRoot }, { decision: undefined })
  assert.equal(planResult.ok, true)
  assert.equal(planResult.value.needsDecision, true)
  assert.equal(planResult.value.plan.canMigrate, false)
  const conflict = await save({ root: newRoot }, { decision: 'migrate' })
  assert.equal(conflict.ok, false)
  assert.match(conflict.error.message, /冲突/)
  assert.equal(fs.readFileSync(path.join(newRoot, 'global', 'a.md'), 'utf8'), '---\nname: a\ntitle: A\n---\n不同的正文\n')
  assert.equal(fs.existsSync(settingsFile), false)
})

test('saving rule-related settings recalculates existing workspace rules immediately', async (t) => {
  const fx = workspaceFixture(t)
  const { root, env, alphaSession, execForSession, rulesFileFor, stateFileFor } = fx
  const write = env.tools.get('memory_write')
  const rulesTool = env.tools.get('memory_workspace_rules')
  await write.execute({
    scope: 'project',
    name: 'cap-rule',
    title: '触发词上限规则',
    description: '触发词上限主题',
    type: 'feedback',
    content: '规则正文 cap-token。',
    triggers: ['触发词一', '触发词二', '触发词三', '触发词四', '触发词五'],
  }, execForSession(alphaSession))
  const synced = await rulesTool.execute({ action: 'sync' }, execForSession(alphaSession))
  assert.equal(synced.ok, true)
  const rulesBefore = fs.readFileSync(rulesFileFor('ws-alpha'), 'utf8')
  for (const word of ['触发词一', '触发词二', '触发词三', '触发词四', '触发词五']) {
    assert.ok(rulesBefore.includes(word), `同步后规则应包含 ${word}`)
  }

  const liveConfig = { root }
  const state = {
    baseConfig: { root },
    savedSettings: {},
    settingsFile: path.join(root, 'test-settings.json'),
    loadError: null,
  }
  const overview = await __test__.handleMemoryRpc(liveConfig, state, 'memory.overview', {}, undefined, env.ctx)
  assert.equal(overview.ok, true)
  const saved = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...overview.value.settings, workspaceRulesMaxTriggers: 1 },
  }, undefined, env.ctx)
  assert.equal(saved.ok, true)
  assert.equal(saved.value.saved, true)
  const alphaRule = saved.value.rulesRefreshed.find((item) => item.folder === '项目甲-ws-alpha')
  assert.ok(alphaRule, '保存设置后应返回项目甲规则的重算结果')
  assert.equal(alphaRule.ok, true)
  assert.equal(alphaRule.changed, true)
  const rulesAfter = fs.readFileSync(rulesFileFor('ws-alpha'), 'utf8')
  assert.ok(rulesAfter.includes('触发词一'))
  for (const word of ['触发词二', '触发词三', '触发词四', '触发词五']) {
    assert.ok(!rulesAfter.includes(word), `上限降为 1 后规则不应再包含 ${word}`)
  }
  const stateAfter = JSON.parse(fs.readFileSync(stateFileFor('ws-alpha'), 'utf8'))
  assert.equal(stateAfter.maxTriggers, 1)
  assert.equal(stateAfter.entries['project:cap-rule.md'].triggers.length, 1)

  // 关闭工作区规则后保存同样走重算流程：规则功能停用，不重算任何规则
  const disabled = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...saved.value.settings, workspaceRules: false },
  }, undefined, env.ctx)
  assert.equal(disabled.ok, true)
  assert.equal(disabled.value.saved, true)
  assert.equal(disabled.value.rulesRefreshed.length, 0)
  // 重新开启后立即按当前记忆条目与上限重建规则
  const enabled = await __test__.handleMemoryRpc(liveConfig, state, 'memory.settings.save', {
    settings: { ...disabled.value.settings, workspaceRules: true },
  }, undefined, env.ctx)
  assert.equal(enabled.ok, true)
  assert.equal(enabled.value.saved, true)
  assert.ok(enabled.value.rulesRefreshed.some((item) => item.folder === '项目甲-ws-alpha' && item.ok === true))
  const rulesEnabled = fs.readFileSync(rulesFileFor('ws-alpha'), 'utf8')
  assert.ok(rulesEnabled.includes('触发词一'))
  assert.ok(!rulesEnabled.includes('触发词二'))
})
