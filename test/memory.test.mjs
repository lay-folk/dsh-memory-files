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
  assert.equal(alpha.project, 'ws-alpha')
  assert.equal(alpha.projectTitle, '项目甲')
  assert.equal(alpha.workspaceId, 'ws-alpha')
  assert.ok(fs.existsSync(path.join(root, 'projects', 'ws-alpha', 'alpha-only.md')))
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'projects', 'ws-alpha', 'project.json'), 'utf8'))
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
  assert.equal(beta.project, 'ws-beta')
  assert.ok(fs.existsSync(path.join(root, 'projects', 'ws-beta', 'beta-only.md')))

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
  const rulesFileFor = (slug) => path.join(root, 'workspace-rules', slug, 'rules.md')
  const stateFileFor = (slug) => path.join(root, 'workspace-rules', slug, 'state.json')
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
  assert.equal(fs.existsSync(path.join(root, 'projects', 'ws-alpha', 'workspace-rules')), false)
  assert.equal(fs.existsSync(path.join(root, 'projects', 'ws-beta', 'workspace-rules')), false)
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
  const raw = fs.readFileSync(path.join(root, 'projects', 'ws-alpha', 'project-trigger-rule.md'), 'utf8')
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
  assert.equal(liveConfig.root, newRoot)
  assert.equal(migrateResult.value.overview.roots.root, newRoot)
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
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'memory')
  fs.mkdirSync(path.join(root, 'global'), { recursive: true })
  fs.writeFileSync(path.join(root, 'global', 'MEMORY.md'), '# Index\n', 'utf8')
  const hub = __test__.createMemoryWatchHub({ root }, () => {})
  t.after(() => hub.dispose())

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
