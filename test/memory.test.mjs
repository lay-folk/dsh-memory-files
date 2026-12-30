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
  }
  apply(ctx, { root })
  return { ctx, tools, section, dispose: () => disposers.forEach((fn) => fn()) }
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
