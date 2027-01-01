import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const clientSource = fs.readFileSync(path.join(__dirname, '..', 'client', 'client.js'), 'utf8')

// ── 极简 React hooks 渲染器（仅测试 client.js 的状态流与 DOM 输出，不引入第三方依赖） ──

function createMiniReact() {
  let instances = new Map()
  let pendingEffects = []
  let current = null
  let dirty = true

  function createElement(type, props, ...children) {
    const p = Object.assign({}, props || {})
    let kids
    if (children.length > 0) kids = children
    else if (p.children !== undefined) kids = Array.isArray(p.children) ? p.children : [p.children]
    else kids = []
    p.children = kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true)
    return { type, props: p }
  }

  function useState(initial) {
    const inst = current
    const idx = inst.hookIndex++
    if (inst.hooks[idx] === undefined) {
      inst.hooks[idx] = { value: typeof initial === 'function' ? initial() : initial }
    }
    const hook = inst.hooks[idx]
    const set = (next) => {
      const value = typeof next === 'function' ? next(hook.value) : next
      if (!Object.is(value, hook.value)) {
        hook.value = value
        dirty = true
      }
    }
    return [hook.value, set]
  }

  function useRef(initial) {
    const inst = current
    const idx = inst.hookIndex++
    if (inst.hooks[idx] === undefined) inst.hooks[idx] = { current: initial }
    return inst.hooks[idx]
  }

  function useEffect(fn, deps) {
    const inst = current
    const idx = inst.hookIndex++
    const prev = inst.hooks[idx]
    const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length ||
      deps.some((d, i) => !Object.is(d, prev.deps[i]))
    if (changed) pendingEffects.push({ inst, idx, fn, deps })
  }

  function renderNode(node, keyPath) {
    if (node === null || node === undefined) return null
    if (typeof node === 'string' || typeof node === 'number') return { text: String(node) }
    if (Array.isArray(node)) {
      return node.map((child, i) => renderNode(child, keyPath + '.' + i)).filter((c) => c !== null)
    }
    if (typeof node.type === 'function') {
      const key = (node.props && node.props.key !== undefined) ? keyPath + '#k' + String(node.props.key) : keyPath
      let inst = instances.get(key)
      if (!inst || inst.component !== node.type) {
        inst = { component: node.type, hooks: [], hookIndex: 0 }
        instances.set(key, inst)
      }
      inst.hookIndex = 0
      const prev = current
      current = inst
      let out
      try {
        out = node.type(node.props)
      } finally {
        current = prev
      }
      return renderNode(out, key + '/o')
    }
    const props = Object.assign({}, node.props)
    const children = (node.props.children || [])
      .map((child, i) => renderNode(child, keyPath + '/' + i))
      .filter((c) => c !== null)
    props.children = children
    return { type: node.type, props }
  }

  const api = {
    createElement,
    useState,
    useRef,
    useEffect,
    render(Component, props) {
      pendingEffects = []
      dirty = false
      const tree = renderNode(createElement(Component, props), 'root')
      const effects = pendingEffects
      pendingEffects = []
      for (const e of effects) {
        const prev = e.inst.hooks[e.idx]
        if (prev && typeof prev.cleanup === 'function') {
          try { prev.cleanup() } catch { /* ignore */ }
        }
        let cleanup
        try { cleanup = e.fn() } catch (err) { throw err }
        e.inst.hooks[e.idx] = { deps: e.deps, cleanup: typeof cleanup === 'function' ? cleanup : null }
      }
      api.lastTree = tree
      return tree
    },
    isDirty() { return dirty },
    markDirty() { dirty = true },
  }
  return api
}

function textOf(node) {
  if (!node) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (node.text !== undefined) return node.text
  if (node.props && node.props.children) return textOf(node.props.children)
  return ''
}

function findAll(node, predicate, out = []) {
  if (!node) return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (node.text !== undefined) return out
  if (predicate(node)) out.push(node)
  if (node.props && node.props.children) findAll(node.props.children, predicate, out)
  return out
}

function findButton(tree, label) {
  return findAll(tree, (n) => n.type === 'button' && textOf(n).includes(label))[0] || null
}

function findInput(tree, id) {
  return findAll(tree, (n) => n.type === 'input' && n.props.id === id)[0] || null
}

function findInputByType(tree, type) {
  return findAll(tree, (n) => n.type === 'input' && n.props.type === type)[0] || null
}

async function settle(react, maxRounds = 40) {
  for (let i = 0; i < maxRounds; i++) {
    if (react.isDirty()) react.render(apiRoot.component, apiRoot.props)
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (!react.isDirty()) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (!react.isDirty()) return
    }
  }
  throw new Error('react tree did not settle')
}

const apiRoot = { component: null, props: {} }

function createHarness(options = {}) {
  const react = createMiniReact()
  apiRoot.component = null
  apiRoot.props = {}
  let loaded = null
  const windowStub = {
    __ModuleLoader__: {
      load(definition) { loaded = definition },
    },
  }
  const styleElements = new Map()
  const documentStub = {
    head: { appendChild(el) { if (el && el.id) styleElements.set(el.id, el) } },
    createElement() { return { id: '', textContent: '' } },
    getElementById(id) { return styleElements.get(id) || null },
  }
  new Function('window', 'document', 'console', clientSource)(windowStub, documentStub, console)
  assert.ok(loaded, 'ModuleLoader.load should be called')
  assert.equal(loaded.id, 'dsh-memory-files')
  const moduleExports = loaded.factory((name) => {
    if (name === 'react') return react
    throw new Error('unexpected require: ' + name)
  })

  const registrations = new Map()
  const declaredSlots = new Set(options.declaredSlots || [])
  const pendingInjects = []
  const slots = {
    inject(name, callback) {
      const record = { name, callback, active: true, cleanup: null }
      const run = () => {
        if (!record.active) return
        const result = callback()
        record.cleanup = typeof result === 'function' ? result : null
      }
      if (options.deferInject && !declaredSlots.has(name)) {
        pendingInjects.push(record)
      } else {
        record.declared = true
        run()
      }
      return function dispose() {
        record.active = false
        if (typeof record.cleanup === 'function') {
          try { record.cleanup() } catch { /* ignore */ }
          record.cleanup = null
        }
      }
    },
    register(opts, component) {
      const name = opts.name
      if (!registrations.has(name)) registrations.set(name, [])
      const entry = { opts, component }
      registrations.get(name).push(entry)
      return function dispose() {
        const list = registrations.get(name)
        if (!list) return
        const idx = list.indexOf(entry)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
  }

  const rpcCalls = []
  const rpcHandlers = Object.assign(
    { 'memory.watch': () => new Promise(() => {}) },
    options.handlers || {},
  )
  const rpc = {
    call(channel, endpoint, payload) {
      rpcCalls.push({ channel, endpoint, payload })
      const handler = rpcHandlers[endpoint]
      if (!handler) return Promise.reject(new Error('no fake handler for ' + endpoint))
      try {
        const value = handler(payload)
        if (value && value.__reject) return Promise.reject(value.error)
        return Promise.resolve({ ok: true, value })
      } catch (error) {
        return Promise.reject(error)
      }
    },
  }
  const panelSelections = []
  const ctx = {
    __registrations: registrations,
    __pendingInjects: pendingInjects,
    declareSlot(name) {
      declaredSlots.add(name)
      for (const record of pendingInjects) {
        if (record.name === name && record.active && !record.declared) {
          record.declared = true
          const result = record.callback()
          record.cleanup = typeof result === 'function' ? result : null
        }
      }
    },
    slots,
    connection: { rpc },
    __layout: { selectPanel(id) { panelSelections.push(id) } },
    __uiWorkspace: options.uiWorkspace || null,
    get(name) {
      if (name === 'layout') return ctx.__layout
      if (name === 'connection') return ctx.connection
      if (name === 'uiWorkspace') return ctx.__uiWorkspace
      return undefined
    },
    on() { return () => {} },
    __rpcCalls: rpcCalls,
    __panelSelections: panelSelections,
  }

  function entries(name) {
    return registrations.get(name) || []
  }

  return {
    react,
    moduleExports,
    ctx,
    entries,
    rpcCalls,
    panelSelections,
  }
}

function makeOverview(overrides = {}) {
  const settings = Object.assign({
    root: '',
    globalDir: '',
    projectsDir: '',
    workspaceRulesDir: '',
    inject: true,
    workspaceRules: true,
    autoSync: false,
    maxIndexChars: 60000,
    workspaceRulesMaxTriggers: 8,
    workspaceRulesMaxChars: 30000,
    sidebarPosition: 'top',
  }, overrides.settings || {})
  return Object.assign({
    settings,
    defaults: {
      root: '',
      globalDir: '',
      projectsDir: '',
      workspaceRulesDir: '',
      inject: true,
      workspaceRules: true,
      autoSync: false,
      maxIndexChars: 60000,
      workspaceRulesMaxTriggers: 8,
      workspaceRulesMaxChars: 30000,
      sidebarPosition: 'top',
    },
    settingsFile: 'E:\\DSH\\memory\\settings.json',
    settingsLoadError: null,
    roots: {
      root: 'E:\\DSH\\memory',
      globalDir: 'E:\\DSH\\memory\\global',
      projectsDir: 'E:\\DSH\\memory\\projects',
      workspaceRulesDir: 'E:\\DSH\\memory\\workspace-rules',
    },
    global: {
      dir: 'E:\\DSH\\memory\\global',
      indexFile: 'E:\\DSH\\memory\\global\\MEMORY.md',
      indexExists: true,
      entries: [
        { file: 'a.md', name: 'a', title: '全局A', description: 'descA' },
        { file: 'b.md', name: 'b', title: '全局B', description: 'descB' },
      ],
    },
    projects: [
      {
        slug: 'p1', kind: 'workspace', workspaceId: 'p1', title: '项目一',
        mainDirectory: 'E:\\work\\p1', dir: 'E:\\DSH\\memory\\projects\\p1',
        indexExists: true, entries: [{ file: 'x.md', name: 'x', title: '项目一X', description: 'descX' }],
      },
      {
        slug: 'cf804d57', kind: 'workspace', workspaceId: 'cf804d57', title: '项目二',
        mainDirectory: 'E:\\work\\p2', dir: 'E:\\DSH\\memory\\projects\\cf804d57',
        indexExists: true, entries: [],
      },
    ],
    rules: [
      { folder: 'p1', workspaceId: 'p1', title: '工作区规则一', mainDirectory: 'E:\\work\\p1', total: 2, totalGlobal: 1, totalProject: 1 },
      { folder: 'cf804d57', workspaceId: 'cf804d57', title: '工作区规则二', mainDirectory: 'E:\\work\\p2', total: 0, totalGlobal: 0, totalProject: 0 },
    ],
  }, overrides)
}

function renderApp(harness, Component, props) {
  apiRoot.component = Component
  apiRoot.props = props || {}
  return harness.react.render(Component, apiRoot.props || {})
}

test('client bundle registers main panel, settings section and sidebar entry', async () => {
  let overview = makeOverview()
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => overview,
      'memory.file': (payload) => ({ path: 'E:\\DSH\\memory\\' + (payload.file || 'MEMORY.md'), size: 12, mtimeMs: 1700000000000, content: 'content for ' + payload.kind }),
    },
  })

  assert.equal(harness.moduleExports.name, 'dsh-memory-files')
  assert.deepEqual(harness.moduleExports.inject, ['slots', 'connection'])
  harness.moduleExports.apply(harness.ctx)

  const main = harness.entries('main')
  assert.equal(main.length, 1)
  assert.equal(main[0].opts.key, 'dsh-memory-files')
  assert.equal(typeof main[0].component, 'function')

  const sections = harness.entries('settings.section')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].opts.id, 'dsh-memory-files')
  assert.equal(typeof sections[0].opts.label, 'function')
  assert.equal(sections[0].opts.label(), '记忆管理')

  const icons = harness.entries('settings.section.icon')
  assert.equal(icons.length, 1)
  assert.equal(icons[0].opts.id, 'dsh-memory-files')

  const panellist = harness.entries('sidebar.panellist')
  assert.equal(panellist.length, 1)
  assert.equal(panellist[0].opts.id, 'dsh-memory-files')
  assert.equal(panellist[0].opts.order, 20)
  assert.equal(panellist[0].opts.label(), '记忆管理')
  assert.equal(harness.entries('sidebar.footer.action').length, 0)

  await settle(harness.react)
  assert.equal(harness.rpcCalls.filter((c) => c.endpoint === 'memory.overview').length >= 1, true)
  assert.equal(harness.rpcCalls.every((c) => c.channel === '/dsh-memory-files'), true)
})

test('main panel browses global, project and workspace-rule files through RPC', async () => {
  const overview = makeOverview()
  const fileRequests = []
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => overview,
      'memory.file': (payload) => {
        fileRequests.push(payload)
        if (payload.kind === 'rules-file' && payload.file === 'state.json') {
          return { path: '...state.json', size: 42, mtimeMs: 1700000000000, content: '{"workspaceId":"p1","entries":{}}' }
        }
        return { path: 'E:\\DSH\\memory\\demo.md', size: 42, mtimeMs: 1700000000000, content: '# demo\n' + payload.kind + '\n' + (payload.file || '') }
      },
    },
  })
  harness.moduleExports.apply(harness.ctx)
  const Panel = harness.entries('main')[0].component
  const tree = renderApp(harness, Panel)
  await settle(harness.react)

  const text = textOf(apiRoot ? harness.react.lastTree : tree)
  assert.match(text, /记忆管理/)
  assert.match(text, /全局记忆/)
  assert.match(text, /项目记忆/)
  assert.match(text, /工作区规则/)
  // directory groups start collapsed by default
  assert.ok(!text.includes('全局A'), 'global entries should be hidden until expanded')
  assert.ok(!text.includes('项目一'), 'project rows should be hidden until expanded')
  assert.ok(!text.includes('工作区规则一'), 'rule rows should be hidden until expanded')
  assert.deepEqual(fileRequests[0], { kind: 'global-index' })
  assert.match(textOf(harness.react.lastTree), /# demo\nglobal-index/)

  // click a group header to expand, click it again to collapse
  let t = harness.react.lastTree
  let carets = findAll(t, (n) => n.props && n.props.className === 'dmf-group-caret')
  assert.equal(carets.length, 3, 'each group head should have a collapse caret')
  assert.equal(textOf(carets[0]), '▸')
  let globalHead = findAll(t, (n) => n.type === 'button' && n.props.className.includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  assert.ok(globalHead, 'collapsed global header should exist')
  assert.equal(globalHead.props['aria-expanded'], 'false')
  globalHead.props.onClick()
  await settle(harness.react)
  assert.ok(textOf(harness.react.lastTree).includes('全局A'), 'clicking a collapsed header should expand the group')

  t = harness.react.lastTree
  carets = findAll(t, (n) => n.props && n.props.className === 'dmf-group-caret')
  assert.equal(textOf(carets[0]), '▾')
  globalHead = findAll(t, (n) => n.type === 'button' && n.props.className.includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  assert.equal(globalHead.props['aria-expanded'], 'true')
  globalHead.props.onClick()
  await settle(harness.react)
  assert.ok(!textOf(harness.react.lastTree).includes('全局A'), 'clicking an expanded header should collapse the group')
  globalHead = findAll(harness.react.lastTree, (n) => n.type === 'button' && n.props.className.includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  assert.ok(globalHead, 'collapsed global header should remain visible')
  assert.equal(globalHead.props['aria-expanded'], 'false')
  globalHead.props.onClick()
  await settle(harness.react)
  assert.ok(textOf(harness.react.lastTree).includes('全局A'), 'clicking a collapsed header should expand the group')

  // expand projects group: each project title is collapsible/expandable independently
  t = harness.react.lastTree
  const projectsHead = findAll(t, (n) => n.type === 'button' && n.props.className.includes('dmf-group-head') && textOf(n).includes('项目记忆'))[0]
  assert.ok(projectsHead, 'projects group head should exist')
  projectsHead.props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  let projectToggles = findAll(t, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('项目'))
  assert.equal(projectToggles.length, 2, 'each project title should be a collapse toggle')
  assert.equal(projectToggles[0].props['aria-expanded'], 'false', 'project nodes start collapsed')
  assert.ok(textOf(t).includes('项目一') && textOf(t).includes('项目二'), 'both project titles should be visible')
  assert.ok(!textOf(t).includes('项目一X'), 'collapsed project hides its entries')
  projectToggles[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.ok(textOf(t).includes('项目一X'), 'clicking project title expands its files')
  projectToggles = findAll(t, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('项目'))
  assert.equal(projectToggles[0].props['aria-expanded'], 'true')
  assert.equal(projectToggles[1].props['aria-expanded'], 'false', 'other project remains collapsed')
  projectToggles[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.ok(!textOf(t).includes('项目一X'), 'clicking project title again collapses its files')
  projectToggles = findAll(t, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('项目'))
  projectToggles[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  const globalHeadAfterProjects = findAll(t, (n) => n.type === 'button' && n.props.className.includes('dmf-group-head') && textOf(n).includes('项目记忆'))[0]
  assert.equal(globalHeadAfterProjects.props['aria-expanded'], 'true')
  const projectIndexRow = findAll(t, (n) => n.type === 'button' && textOf(n).includes('MEMORY.md') && textOf(n).includes('索引 · 1 条'))[0]
  assert.ok(projectIndexRow, 'project MEMORY.md row should appear when expanded')
  projectIndexRow.props.onClick()
  await settle(harness.react)
  assert.equal(fileRequests[fileRequests.length - 1].kind, 'project-index')
  assert.equal(fileRequests[fileRequests.length - 1].slug, 'p1')
  assert.match(textOf(harness.react.lastTree), /项目一X/)

  // select project entry
  t = harness.react.lastTree
  const entryButton = findAll(t, (n) => n.type === 'button' && textOf(n).includes('项目一X'))[0]
  assert.ok(entryButton, 'project entry row should exist')
  entryButton.props.onClick()
  await settle(harness.react)
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'project-entry', slug: 'p1', file: 'x.md' })

  // select rules module and rule
  t = harness.react.lastTree
  const rulesHead = findAll(t, (n) => n.type === 'button' && textOf(n).includes('工作区规则') && textOf(n).includes('2'))[0]
  assert.ok(rulesHead, 'rules group head should exist')
  rulesHead.props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  let ruleToggles = findAll(t, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('工作区规则'))
  assert.equal(ruleToggles.length, 2, 'each rule title should be a collapse toggle')
  assert.equal(findAll(t, (n) => n.type === 'button' && textOf(n).includes('state.json')).length, 0, 'rule files start collapsed')
  ruleToggles[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.equal(findAll(t, (n) => n.type === 'button' && textOf(n).includes('state.json')).length, 1, 'only expanded rule folder shows its files')
  const lastRulesReq = fileRequests[fileRequests.length - 1]
  assert.equal(lastRulesReq.kind, 'rules-file')
  assert.equal(lastRulesReq.folder, 'p1')
  assert.equal(lastRulesReq.file, 'rules.md')
  ruleToggles = findAll(t, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('工作区规则'))
  ruleToggles[0].props.onClick()
  await settle(harness.react)
  assert.ok(!textOf(harness.react.lastTree).includes('state.json'), 'clicking rule title again collapses its files')
  ruleToggles = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('工作区规则'))
  ruleToggles[0].props.onClick()
  await settle(harness.react)

  // open state.json
  t = harness.react.lastTree
  const stateButton = findAll(t, (n) => n.type === 'button' && textOf(n).includes('state.json'))[0]
  assert.ok(stateButton, 'state.json row should exist')
  stateButton.props.onClick()
  await settle(harness.react)
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'rules-file', folder: 'p1', file: 'state.json' })
  assert.match(textOf(harness.react.lastTree), /"workspaceId": "p1"/)
})

test('settings form saves with keep decision and moves sidebar entry top to bottom and back', async () => {
  let currentSettings = makeOverview().settings
  const plans = []
  const saveCalls = []
  let nextSave = 'plan'
  let nextPlanCanMigrate = true
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => makeOverview({ settings: currentSettings }),
      'memory.file': (payload) => ({ path: 'E:\\DSH\\memory\\demo.md', size: 1, mtimeMs: 1700000000000, content: payload.kind }),
      'memory.settings.save': (payload) => {
        saveCalls.push(payload)
        if (nextSave === 'error') return { __reject: true, error: new Error('保存被拒绝：测试错误') }
        if (nextSave === 'plan') {
          const plan = {
            required: true,
            canMigrate: nextPlanCanMigrate,
            items: [{
              key: 'root', label: '记忆根目录', from: 'E:\\DSH\\memory', to: payload.settings.root,
              fileCount: 3, canMigrate: nextPlanCanMigrate, conflicts: nextPlanCanMigrate ? [] : ['a.md 内容不同'],
            }],
          }
          plans.push(plan)
          return { saved: false, needsDecision: true, plan }
        }
        if (nextSave === 'error-after-plan') return { __reject: true, error: new Error('迁移失败：磁盘只读') }
        currentSettings = Object.assign({}, payload.settings)
        return {
          saved: true,
          needsDecision: false,
          settings: currentSettings,
          migrated: null,
          overview: makeOverview({ settings: currentSettings }),
        }
      },
    },
  })
  harness.moduleExports.apply(harness.ctx)
  await settle(harness.react)
  const Panel = harness.entries('main')[0].component
  renderApp(harness, Panel)
  await settle(harness.react)

  // open settings view
  let t = harness.react.lastTree
  const settingsButton = findButton(t, '设置')
  assert.ok(settingsButton, '设置 button should exist')
  settingsButton.props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.match(textOf(t), /记忆目录/)
  assert.match(textOf(t), /注入与自动同步/)
  assert.match(textOf(t), /侧边栏入口/)
  assert.ok(findInput(t, 'dmf-setting-root'), 'root input should exist')
  assert.ok(findInput(t, 'dmf-setting-globalDir'), 'globalDir input should exist and be editable')
  assert.ok(findInput(t, 'dmf-setting-projectsDir'), 'projectsDir input should exist and be editable')
  assert.ok(findInput(t, 'dmf-setting-workspaceRulesDir'), 'workspaceRulesDir input should exist and be editable')
  assert.match(textOf(t), /E:\\DSH\\memory\\global/)
  assert.match(textOf(t), /E:\\DSH\\memory\\projects/)
  assert.match(textOf(t), /E:\\DSH\\memory\\workspace-rules/)
  assert.match(textOf(t), /上面（全局面板区）/)
  assert.match(textOf(t), /下面（侧边栏底部）/)

  // change root and sidebar position, save -> plan modal
  const rootInput = findInput(t, 'dmf-setting-root')
  assert.equal(rootInput.props.value, '')
  rootInput.props.onChange({ target: { value: 'D:\\new-memory' } })
  await settle(harness.react)
  t = harness.react.lastTree
  assert.equal(findInput(t, 'dmf-setting-globalDir').props.value, 'D:\\new-memory\\global')
  assert.equal(findInput(t, 'dmf-setting-projectsDir').props.value, 'D:\\new-memory\\projects')
  assert.equal(findInput(t, 'dmf-setting-workspaceRulesDir').props.value, 'D:\\new-memory\\workspace-rules')
  const bottomBtn = findButton(t, '下面（侧边栏底部）')
  assert.ok(bottomBtn)
  bottomBtn.props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  const saveBtn = findButton(t, '保存设置')
  assert.ok(saveBtn)
  assert.equal(saveBtn.props.disabled, false)
  nextSave = 'plan'
  saveBtn.props.onClick()
  await settle(harness.react)
  assert.equal(saveCalls.length, 1)
  assert.equal(saveCalls[0].settings.root, 'D:\\new-memory')
  assert.equal(saveCalls[0].settings.globalDir, 'D:\\new-memory\\global')
  assert.equal(saveCalls[0].settings.projectsDir, 'D:\\new-memory\\projects')
  assert.equal(saveCalls[0].settings.workspaceRulesDir, 'D:\\new-memory\\workspace-rules')
  assert.equal(saveCalls[0].settings.sidebarPosition, 'bottom')
  assert.equal(typeof saveCalls[0].settings.maxIndexChars, 'number')
  assert.equal(saveCalls[0].decision, undefined)
  t = harness.react.lastTree
  assert.match(textOf(t), /是否迁移已有记忆文件？/)
  assert.match(textOf(t), /3 个文件/)
  assert.match(textOf(t), /记忆根目录/)
  // sidebar should not move until save actually succeeds
  assert.equal(harness.entries('sidebar.panellist').length, 1)
  assert.equal(harness.entries('sidebar.footer.action').length, 0)

  // choose keep: settings saved, sidebar moves to footer action
  t = harness.react.lastTree
  const keepBtn = findButton(t, '仅切换，不迁移')
  assert.ok(keepBtn)
  nextSave = 'saved'
  keepBtn.props.onClick()
  await settle(harness.react)
  assert.equal(saveCalls.length, 2)
  assert.equal(saveCalls[1].decision, 'keep')
  assert.equal(harness.entries('sidebar.panellist').length, 0)
  assert.equal(harness.entries('sidebar.footer.action').length, 1)
  assert.equal(harness.entries('sidebar.footer.action')[0].opts.id, 'dsh-memory-files')
  t = harness.react.lastTree
  assert.match(textOf(t), /设置已保存并生效/)
  assert.equal(findButton(t, '仅切换，不迁移'), null)

  // footer action wide/narrow rendering and click opens main panel
  const Footer = harness.entries('sidebar.footer.action')[0].component
  const wideTree = Footer({ wide: true })
  assert.match(textOf(wideTree), /记忆管理/)
  const narrowTree = Footer({ wide: false })
  assert.equal(textOf(narrowTree).trim(), '')
  assert.equal(findAll(narrowTree, (n) => n.type === 'button')[0].props['aria-label'], '打开记忆管理')
  const footerBtn = findAll(wideTree, (n) => n.type === 'button')[0]
  const footerCss = (clientSource.match(/\.dmf-footer-btn\{[^}]*\}/) || [''])[0]
  assert.match(footerCss, /color:var\(--dsw-alias-label-primary/)
  assert.match(footerCss, /font:inherit/)
  assert.doesNotMatch(footerCss, /font-size:/)
  footerBtn.props.onClick()
  assert.deepEqual(harness.panelSelections, ['dsh-memory-files'])

  // move back to top: change seg and save
  t = harness.react.lastTree
  const topBtn = findButton(t, '上面（全局面板区）')
  assert.ok(topBtn)
  topBtn.props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  const saveBtn2 = findButton(t, '保存设置')
  assert.ok(saveBtn2)
  nextSave = 'saved'
  saveBtn2.props.onClick()
  await settle(harness.react)
  assert.equal(harness.entries('sidebar.footer.action').length, 0)
  assert.equal(harness.entries('sidebar.panellist').length, 1)
  assert.equal(harness.entries('sidebar.panellist')[0].opts.order, 20)

  // cannot migrate plan disables the migrate button
  t = harness.react.lastTree
  const rootInput2 = findInput(t, 'dmf-setting-root')
  rootInput2.props.onChange({ target: { value: 'D:\\another-memory' } })
  await settle(harness.react)
  t = harness.react.lastTree
  nextSave = 'plan'
  nextPlanCanMigrate = false
  findButton(t, '保存设置').props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.match(textOf(t), /目标位置存在冲突/)
  const migrateBtn = findButton(t, '迁移并保存')
  assert.ok(migrateBtn)
  assert.equal(migrateBtn.props.disabled, true)
  const keepBtn2 = findButton(t, '仅切换，不迁移')
  assert.ok(keepBtn2)
  assert.equal(keepBtn2.props.disabled, false)

  // cancellation closes modal without saving
  const beforeCancel = saveCalls.length
  findButton(t, '取消').props.onClick()
  await settle(harness.react)
  assert.equal(saveCalls.length, beforeCancel)
  assert.equal(findButton(harness.react.lastTree, '迁移并保存'), null)

  // save error shows error banner and modal stays open for decision errors
  t = harness.react.lastTree
  findButton(t, '保存设置').props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.ok(findButton(t, '迁移并保存'))
  nextSave = 'error-after-plan'
  findButton(t, '迁移并保存').props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.match(textOf(t), /迁移失败：磁盘只读/)
  assert.ok(findButton(t, '迁移并保存'))
  nextSave = 'error'
  findButton(t, '取消').props.onClick()
  await settle(harness.react)
  findButton(harness.react.lastTree, '保存设置').props.onClick()
  await settle(harness.react)
  assert.match(textOf(harness.react.lastTree), /保存被拒绝：测试错误/)

  // reset defaults restores fields
  findButton(harness.react.lastTree, '恢复默认值').props.onClick()
  await settle(harness.react)
  assert.equal(findInput(harness.react.lastTree, 'dmf-setting-root').props.value, '')
})

test('overview with bottom positioning registers footer action and settings section renders standalone', async () => {
  const overview = makeOverview({ settings: { sidebarPosition: 'bottom' } })
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => overview,
      'memory.file': (payload) => ({ path: 'p', size: 1, mtimeMs: 1700000000000, content: payload.kind }),
    },
  })
  harness.moduleExports.apply(harness.ctx)
  await settle(harness.react)
  assert.equal(harness.entries('sidebar.panellist').length, 0)
  assert.equal(harness.entries('sidebar.footer.action').length, 1)
  const Section = harness.entries('settings.section')[0].component
  renderApp(harness, Section, {})
  await settle(harness.react)
  const text = textOf(harness.react.lastTree)
  assert.match(text, /记忆管理/)
  assert.match(text, /管理记忆文件目录/)
  assert.ok(findInput(harness.react.lastTree, 'dmf-setting-root'))
})

test('settings directory fields pick local folders through uiWorkspace.pickDirectory', async () => {
  const picks = []
  let nextPick = 'E:\\Picked\\memory'
  let failNext = false
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    uiWorkspace: {
      pickDirectory() {
        picks.push(nextPick)
        if (failNext) return Promise.reject(new Error('对话框不可用'))
        return Promise.resolve(nextPick)
      },
    },
    handlers: {
      'memory.overview': () => makeOverview(),
      'memory.file': (payload) => ({ path: 'p', size: 1, mtimeMs: 1700000000000, content: '' }),
    },
  })
  harness.moduleExports.apply(harness.ctx)
  await settle(harness.react)
  const Section = harness.entries('settings.section')[0].component
  renderApp(harness, Section, {})
  await settle(harness.react)

  let t = harness.react.lastTree
  let pickButtons = findAll(t, (n) => n.type === 'button' && textOf(n).includes('选择文件夹'))
  assert.equal(pickButtons.length, 4, 'root and the three memory subdirectory inputs each need a picker button')

  // pick root directory
  pickButtons[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.equal(picks.length, 1)
  assert.equal(findInput(t, 'dmf-setting-root').props.value, 'E:\\Picked\\memory')

  // canceling the dialog keeps the current value
  nextPick = null
  pickButtons = findAll(t, (n) => n.type === 'button' && textOf(n).includes('选择文件夹'))
  pickButtons[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.equal(findInput(t, 'dmf-setting-root').props.value, 'E:\\Picked\\memory')

  // picker failure shows an error instead of throwing
  failNext = true
  pickButtons = findAll(t, (n) => n.type === 'button' && textOf(n).includes('选择文件夹'))
  pickButtons[0].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.match(textOf(t), /选择文件夹失败：对话框不可用/)

  // pick a custom global directory and verify it is written into its own field
  nextPick = 'E:\\Picked\\memory\\custom-global'
  failNext = false
  pickButtons = findAll(t, (n) => n.type === 'button' && textOf(n).includes('选择文件夹'))
  pickButtons[1].props.onClick()
  await settle(harness.react)
  t = harness.react.lastTree
  assert.equal(findInput(t, 'dmf-setting-globalDir').props.value, 'E:\\Picked\\memory\\custom-global')
})

test('settings directory fields prefer the desktop __DSH_DIRECTORY_PICKER__ bridge over uiWorkspace', async () => {
  const desktopPicks = []
  let nextDesktopPick = 'D:\\Desktop\\picked-memory'
  let workspaceCalls = 0
  const previous = globalThis.__DSH_DIRECTORY_PICKER__
  globalThis.__DSH_DIRECTORY_PICKER__ = {
    pick() {
      desktopPicks.push(nextDesktopPick)
      return Promise.resolve(nextDesktopPick)
    },
  }
  try {
    const harness = createHarness({
      declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
      uiWorkspace: {
        pickDirectory() {
          workspaceCalls += 1
          return Promise.resolve('E:\\ShouldNotBeUsed')
        },
      },
      handlers: {
        'memory.overview': () => makeOverview(),
        'memory.file': (payload) => ({ path: 'p', size: 1, mtimeMs: 1700000000000, content: '' }),
      },
    })
    harness.moduleExports.apply(harness.ctx)
    await settle(harness.react)
    const Section = harness.entries('settings.section')[0].component
    renderApp(harness, Section, {})
    await settle(harness.react)

    let t = harness.react.lastTree
    const pickButtons = findAll(t, (n) => n.type === 'button' && textOf(n).includes('选择文件夹'))
    assert.equal(pickButtons.length, 4)
    pickButtons[0].props.onClick()
    await settle(harness.react)
    t = harness.react.lastTree
    assert.equal(desktopPicks.length, 1)
    assert.equal(workspaceCalls, 0, 'desktop bridge must take priority so it works even without the uiWorkspace service')
    assert.equal(findInput(t, 'dmf-setting-root').props.value, 'D:\\Desktop\\picked-memory')

    nextDesktopPick = null
    findAll(t, (n) => n.type === 'button' && textOf(n).includes('选择文件夹'))[0].props.onClick()
    await settle(harness.react)
    t = harness.react.lastTree
    assert.equal(findInput(t, 'dmf-setting-root').props.value, 'D:\\Desktop\\picked-memory')
  } finally {
    if (previous === undefined) delete globalThis.__DSH_DIRECTORY_PICKER__
    else globalThis.__DSH_DIRECTORY_PICKER__ = previous
  }
})

test('deferred slot injection does not leave a stale top entry after switching to bottom', async () => {
  const overview = makeOverview({ settings: { sidebarPosition: 'bottom' } })
  const harness = createHarness({
    deferInject: true,
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => overview,
      'memory.file': (payload) => ({ path: 'p', size: 1, mtimeMs: 1700000000000, content: payload.kind }),
    },
  })
  harness.moduleExports.apply(harness.ctx)
  await settle(harness.react)
  // overview resolved with bottom: footer action should be queued; top entry was disposed before its slot was declared
  for (const record of harness.ctx.__pendingInjects.slice()) {
    // simulate shell declaring the slots
    if (['sidebar.panellist', 'sidebar.footer.action'].includes(record.name) && record.active && !record.declared) {
      record.declared = true
      const result = record.callback()
      record.cleanup = typeof result === 'function' ? result : null
    }
  }
  assert.equal(harness.entries('sidebar.panellist').length, 0)
  assert.equal(harness.entries('sidebar.footer.action').length, 1)
})

test('main panel edits a markdown memory file, saves through RPC and shows saved state', async () => {
  const overview = makeOverview()
  const saveCalls = []
  let currentContent = '# 旧内容\n'
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => overview,
      'memory.file': () => ({ path: 'E:\\DSH\\memory\\global\\MEMORY.md', size: currentContent.length, mtimeMs: 1700000000000, content: currentContent, editable: true, truncated: false }),
      'memory.file.save': (payload) => {
        saveCalls.push(payload)
        currentContent = payload.content
        return { path: 'E:\\DSH\\memory\\global\\MEMORY.md', size: currentContent.length, mtimeMs: 1700000001000, content: currentContent, editable: true, truncated: false, saved: true, changed: true }
      },
    },
  })
  harness.moduleExports.apply(harness.ctx)
  const Panel = harness.entries('main')[0].component
  renderApp(harness, Panel)
  await settle(harness.react)

  assert.match(textOf(harness.react.lastTree), /# 旧内容/)
  const editBtn = findButton(harness.react.lastTree, '编辑')
  assert.ok(editBtn, 'edit button should exist for an editable markdown file')
  assert.equal(editBtn.props.disabled, false)
  editBtn.props.onClick()
  await settle(harness.react)

  const textarea = findAll(harness.react.lastTree, (n) => n.type === 'textarea' && n.props.className === 'dmf-editor')[0]
  assert.ok(textarea, 'editor textarea should be rendered after clicking edit')
  assert.equal(textarea.props.value, '# 旧内容\n')
  textarea.props.onChange({ target: { value: '# 新内容\n' } })
  await settle(harness.react)
  assert.match(textOf(harness.react.lastTree), /已修改，点击保存写入记忆文件/)

  const saveBtn = findButton(harness.react.lastTree, '保存')
  assert.ok(saveBtn, 'save button should exist')
  assert.equal(saveBtn.props.disabled, false)
  saveBtn.props.onClick()
  await settle(harness.react)
  assert.equal(saveCalls.length, 1)
  assert.equal(saveCalls[0].kind, 'global-index')
  assert.equal(saveCalls[0].content, '# 新内容\n')
  assert.match(textOf(harness.react.lastTree), /# 新内容/)
  assert.match(textOf(harness.react.lastTree), /已保存/)
  assert.equal(findAll(harness.react.lastTree, (n) => n.type === 'textarea' && n.props.className === 'dmf-editor').length, 0, 'editor should close after save')
})

test('opening the memory panel refreshes the list so newly written memories appear without restart', async () => {
  const base = makeOverview({ settings: { sidebarPosition: 'bottom' } })
  let overview = base
  const harness = createHarness({
    declaredSlots: ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action'],
    handlers: {
      'memory.overview': () => overview,
      'memory.file': (payload) => ({ path: 'p', size: 1, mtimeMs: 1700000000000, content: '# ' + payload.kind }),
    },
  })
  harness.moduleExports.apply(harness.ctx)
  await settle(harness.react)
  const countOverview = () => harness.rpcCalls.filter((c) => c.endpoint === 'memory.overview').length
  const afterBoot = countOverview()

  // new memory file written during the session; overview now includes it
  overview = makeOverview({
    settings: { sidebarPosition: 'bottom' },
    global: Object.assign({}, base.global, {
      entries: base.global.entries.concat([{ file: 'new.md', name: 'new', title: '会话新记忆', description: 'fresh' }]),
    }),
  })

  // clicking the sidebar/footer entry must refresh immediately (panel may still be mounted or hidden)
  const Footer = harness.entries('sidebar.footer.action')[0].component
  const footerBtn = findAll(Footer({ wide: true }), (n) => n.type === 'button')[0]
  footerBtn.props.onClick()
  await settle(harness.react)
  assert.ok(countOverview() > afterBoot, 'opening the panel should request memory.overview')

  // mounting the main panel also refreshes even though the store was already loaded
  const beforeMount = countOverview()
  const Panel = harness.entries('main')[0].component
  renderApp(harness, Panel)
  await settle(harness.react)
  assert.ok(countOverview() > beforeMount, 'mounting the panel should refresh an already-loaded store')

  const head = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  head.props.onClick()
  await settle(harness.react)
  assert.match(textOf(harness.react.lastTree), /会话新记忆/)
})

test('memory panel refreshes automatically when memory.watch reports a file change', async () => {
  const slots = ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action']
  let overview = makeOverview()
  const watchPayloads = []
  const watchResolvers = []
  let overviewCalls = 0
  const harness = createHarness({
    declaredSlots: slots,
    handlers: {
      'memory.overview': () => { overviewCalls += 1; return overview },
      'memory.file': (payload) => ({ path: 'E:\\DSH\\memory\\' + (payload.file || 'MEMORY.md'), size: 10, mtimeMs: 1700000000000, content: '# ' + payload.kind }),
      'memory.watch': (payload) => {
        watchPayloads.push(payload)
        return new Promise((resolve) => watchResolvers.push(resolve))
      },
    },
  })
  harness.moduleExports.apply(harness.ctx)
  assert.equal(harness.rpcCalls.filter((c) => c.endpoint === 'memory.watch').length, 0, 'watch loop must only start when a panel mounts')

  const Panel = harness.entries('main')[0].component
  const overviewBeforeMount = overviewCalls
  renderApp(harness, Panel)
  await settle(harness.react)

  assert.ok(overviewCalls > overviewBeforeMount, 'mount loads a fresh overview')
  const overviewAfterMount = overviewCalls
  assert.equal(watchPayloads.length, 1, 'watch loop starts with one long-poll')
  assert.equal(watchPayloads[0].since, null)
  assert.equal(watchPayloads[0].timeoutMs, 20000)

  // initial version handshake: no refresh, continue polling with the returned version
  watchResolvers.shift()({ version: 7, changed: false })
  await settle(harness.react)
  assert.equal(watchPayloads.length, 2)
  assert.equal(watchPayloads[1].since, 7)
  assert.equal(overviewCalls, overviewAfterMount, 'version handshake without change must not refresh')

  // new memory file written by a session: watcher reports change; list refreshes silently
  overview = makeOverview({
    global: Object.assign({}, overview.global, {
      entries: overview.global.entries.concat([{ file: 'live.md', name: 'live', title: '会话新写入记忆', description: 'live' }]),
    }),
  })
  watchResolvers.shift()({ version: 8, changed: true })
  await settle(harness.react)

  assert.equal(overviewCalls, overviewAfterMount + 1, 'change event triggers overview refresh')
  assert.equal(watchPayloads[watchPayloads.length - 1].since, 8, 'polling continues from new version')
  const head = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  head.props.onClick()
  await settle(harness.react)
  assert.match(textOf(harness.react.lastTree), /会话新写入记忆/, 'newly written memory appears without reopening the panel')
})

test('memory panel deletes entry files only after confirmation and falls back to the index', async () => {
  const slots = ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action']
  let overview = makeOverview()
  const deleteCalls = []
  const fileRequests = []
  let overviewCalls = 0
  const harness = createHarness({
    declaredSlots: slots,
    handlers: {
      'memory.overview': () => { overviewCalls += 1; return overview },
      'memory.file': (payload) => {
        fileRequests.push(payload)
        return {
          path: 'E:\\DSH\\memory\\' + (payload.kind === 'global-entry' ? 'global\\' + payload.file : 'global\\MEMORY.md'),
          size: 10, mtimeMs: 1700000000000, content: '# content ' + payload.kind + ' ' + (payload.file || ''),
        }
      },
      'memory.file.delete': (payload) => {
        deleteCalls.push(payload)
        overview = makeOverview({
          global: Object.assign({}, overview.global, {
            entries: overview.global.entries.filter((entry) => entry.file !== payload.file),
          }),
        })
        return { deleted: true, kind: payload.kind, file: payload.file }
      },
    },
  })
  harness.moduleExports.apply(harness.ctx)
  const Panel = harness.entries('main')[0].component
  renderApp(harness, Panel)
  await settle(harness.react)

  // index selected initially: index files are not deletable
  let head = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  head.props.onClick()
  await settle(harness.react)
  assert.equal(findButton(harness.react.lastTree, '删除'), null, 'MEMORY.md index must not show a delete button')

  // select global entry a.md
  let entryBtn = findAll(harness.react.lastTree, (n) => n.type === 'button' && textOf(n).includes('全局A'))[0]
  assert.ok(entryBtn, 'global entry row should exist')
  entryBtn.props.onClick()
  await settle(harness.react)
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'global-entry', file: 'a.md' })
  assert.ok(findButton(harness.react.lastTree, '删除'), 'entry file should expose delete next to edit')

  // deleting while editing is unavailable
  findButton(harness.react.lastTree, '编辑').props.onClick()
  await settle(harness.react)
  assert.equal(findButton(harness.react.lastTree, '删除'), null, 'delete is hidden while editing')
  findButton(harness.react.lastTree, '取消').props.onClick()
  await settle(harness.react)

  // open confirmation and cancel: nothing deleted
  findButton(harness.react.lastTree, '删除').props.onClick()
  await settle(harness.react)
  let dialog = findAll(harness.react.lastTree, (n) => n.props && n.props.role === 'dialog')[0]
  assert.ok(dialog, 'delete confirmation dialog should open')
  assert.match(textOf(dialog), /确认删除记忆文件？/)
  assert.match(textOf(dialog), /global\\a\.md/)
  assert.match(textOf(dialog), /此操作不可撤销/)
  findButton(dialog, '取消').props.onClick()
  await settle(harness.react)
  assert.equal(deleteCalls.length, 0)
  assert.equal(findAll(harness.react.lastTree, (n) => n.props && n.props.role === 'dialog').length, 0)

  // confirm delete: RPC called, overview refreshed, selection falls back to global index
  findButton(harness.react.lastTree, '删除').props.onClick()
  await settle(harness.react)
  dialog = findAll(harness.react.lastTree, (n) => n.props && n.props.role === 'dialog')[0]
  const callsBeforeConfirm = overviewCalls
  findButton(dialog, '确认删除').props.onClick()
  await settle(harness.react)
  assert.deepEqual(deleteCalls, [{ kind: 'global-entry', file: 'a.md' }])
  assert.ok(overviewCalls > callsBeforeConfirm, 'overview refreshed after deletion')
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'global-index' })
  assert.ok(!textOf(harness.react.lastTree).includes('全局A'), 'deleted entry disappears from the list')
  assert.equal(findAll(harness.react.lastTree, (n) => n.props && n.props.role === 'dialog').length, 0)
})

test('refresh button calls memory.refresh first and renders the reconciled overview', async () => {
  const slots = ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action']
  let overview = makeOverview()
  let overviewCalls = 0
  const refreshCalls = []
  const fileRequests = []
  let refreshed = null
  let refreshCount = 0
  const harness = createHarness({
    declaredSlots: slots,
    handlers: {
      'memory.overview': () => { overviewCalls += 1; return overview },
      'memory.refresh': (payload) => {
        refreshCalls.push(payload)
        refreshCount += 1
        const nextOverrides = {
          global: {
            dir: 'E:\\DSH\\memory\\global',
            indexFile: 'E:\\DSH\\memory\\global\\MEMORY.md',
            indexExists: true,
            entries: [
              { file: 'b.md', name: 'b', title: '全局B', description: 'descB' },
              { file: 'c.md', name: 'c', title: '全局C新增', description: 'descC' },
            ],
          },
        }
        if (refreshCount >= 2) {
          nextOverrides.rules = [
            { folder: 'cf804d57', workspaceId: 'cf804d57', title: '工作区规则二', mainDirectory: 'E:\\work\\p2', total: 1, totalGlobal: 1, totalProject: 0 },
          ]
        }
        refreshed = makeOverview(nextOverrides)
        overview = refreshed
        return { refreshedAt: '2027-01-01T00:00:00.000Z', globalIndex: { added: ['c.md'], removed: ['a.md'], updated: [] }, rules: [{ folder: 'cf804d57', added: ['b.md'], removed: ['a.md'], updated: [] }], overview }
      },
      'memory.file': (payload) => {
        fileRequests.push(payload)
        return { path: 'E:\\DSH\\memory\\' + (payload.file || 'MEMORY.md'), size: 10, mtimeMs: 1700000000000, content: '# ' + (payload.file || payload.kind) }
      },
    },
  })
  harness.moduleExports.apply(harness.ctx)
  const Panel = harness.entries('main')[0].component
  renderApp(harness, Panel)
  await settle(harness.react)

  // 展开全局记忆并选中 a.md（刷新后该文件被删除）
  let head = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-group-head') && textOf(n).includes('全局记忆'))[0]
  head.props.onClick()
  await settle(harness.react)
  let entryBtn = findAll(harness.react.lastTree, (n) => n.type === 'button' && textOf(n).includes('全局A'))[0]
  entryBtn.props.onClick()
  await settle(harness.react)
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'global-entry', file: 'a.md' })

  // 第一次刷新：全局目录新增 c.md、删除 a.md；选中项回退到全局索引
  const overviewBeforeRefresh = overviewCalls
  const refreshBtn = findButton(harness.react.lastTree, '刷新')
  assert.ok(refreshBtn, 'refresh button should exist')
  refreshBtn.props.onClick()
  await settle(harness.react)

  assert.deepEqual(refreshCalls, [{}], 'refresh must ask the host to reconcile memory files first')
  assert.equal(overviewCalls, overviewBeforeRefresh, 'reconciled overview comes from memory.refresh without a separate memory.overview call')
  const treeText = textOf(harness.react.lastTree)
  assert.ok(!treeText.includes('全局A'), 'deleted memory file disappears after refresh')
  assert.ok(treeText.includes('全局C新增'), 'new memory file appears after refresh')
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'global-index' }, 'selection falls back to the global index when its file was removed')

  // 选中工作区规则一的 rules.md
  let rulesHead = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-group-head') && textOf(n).includes('工作区规则'))[0]
  rulesHead.props.onClick()
  await settle(harness.react)
  let ruleToggle = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-node-toggle') && textOf(n).includes('工作区规则一'))[0]
  assert.ok(ruleToggle, 'workspace rule row should exist')
  ruleToggle.props.onClick()
  await settle(harness.react)
  let ruleFile = findAll(harness.react.lastTree, (n) => n.type === 'button' && String(n.props.className || '').includes('dmf-file-row') && textOf(n).includes('rules.md'))[0]
  ruleFile.props.onClick()
  await settle(harness.react)
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'rules-file', folder: 'p1', file: 'rules.md' })

  // 第二次刷新：该规则目录被移除，选中项回退到仍存在的规则
  const overviewBeforeSecond = overviewCalls
  findButton(harness.react.lastTree, '刷新').props.onClick()
  await settle(harness.react)
  assert.equal(refreshCalls.length, 2)
  assert.equal(overviewCalls, overviewBeforeSecond, 'second refresh also reloads overview from memory.refresh')
  // 被删除的工作区规则目录从列表消失，选中项回退到仍存在的规则
  const refreshedText = textOf(harness.react.lastTree)
  assert.ok(!refreshedText.includes('工作区规则一'), 'removed workspace rule disappears after refresh')
  assert.ok(refreshedText.includes('工作区规则二'), 'remaining workspace rule stays listed')
  assert.deepEqual(fileRequests[fileRequests.length - 1], { kind: 'rules-file', folder: 'cf804d57', file: 'rules.md' }, 'selection falls back to an existing rule when the selected rule was removed')
})

test('refresh button falls back to memory.overview on a host without memory.refresh', async () => {
  const slots = ['main', 'settings.section', 'settings.section.icon', 'sidebar.panellist', 'sidebar.footer.action']
  let overviewCalls = 0
  const harness = createHarness({
    declaredSlots: slots,
    handlers: {
      'memory.overview': () => makeOverview(),
      'memory.file': (payload) => ({ path: 'p', size: 1, mtimeMs: 1700000000000, content: '# ' + (payload.file || payload.kind) }),
    },
  })
  const rpc = harness.ctx.connection.rpc
  const originalCall = rpc.call.bind(rpc)
  rpc.call = (channel, endpoint, payload) => {
    if (endpoint !== 'memory.refresh') return originalCall(channel, endpoint, payload)
    // 模拟旧版宿主：接口不存在（not-found）
    rpcCallsForFallback.push(endpoint)
    harness.rpcCalls.push({ channel, endpoint, payload })
    return Promise.resolve({ ok: false, error: { code: 'not-found', message: '未知接口：memory.refresh' } })
  }
  const rpcCallsForFallback = []
  harness.moduleExports.apply(harness.ctx)
  const Panel = harness.entries('main')[0].component
  renderApp(harness, Panel)
  await settle(harness.react)
  const before = harness.rpcCalls.filter((c) => c.endpoint === 'memory.overview').length
  findButton(harness.react.lastTree, '刷新').props.onClick()
  await settle(harness.react)
  assert.deepEqual(rpcCallsForFallback, ['memory.refresh'])
  const after = harness.rpcCalls.filter((c) => c.endpoint === 'memory.overview').length
  assert.ok(after > before, 'legacy host falls back to memory.overview')
  assert.equal(findButton(harness.react.lastTree, '刷新') === null, false, 'refresh button returns to idle after fallback')
  assert.ok(!textOf(harness.react.lastTree).includes('刷新失败'), 'not-found fallback must not surface an error banner')
})
