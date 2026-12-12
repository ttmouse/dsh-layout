/**
 * dsh-layout test suite (plain Node, no test runner dependency).
 *
 * Run: node scripts/build.mjs && node test/run.mjs
 *
 * The bundle under test is the real built `lib/client.js` (the loader closure),
 * so the tests exercise the same code the browser loads. jsdom and React are
 * resolved from the environment (DSH_LAYOUT_JSDOM / DSH_LAYOUT_REACT env vars)
 * or from known local installations; the plugin itself has no runtime
 * dependency on either package.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const requireFromHere = createRequire(join(root, 'package.json'))

const CANDIDATES = {
  jsdom: [
    process.env.DSH_LAYOUT_JSDOM,
    '/opt/orderflow-src/freeze/app-h5/node_modules/jsdom',
    '/srv/pilot_v3/app-h5/node_modules/jsdom',
  ],
  react: [process.env.DSH_LAYOUT_REACT, '/tmp/tb-git/plugin/node_modules/react'],
}

function loadModule(name) {
  const specifiers = [...(CANDIDATES[name] ?? [])]
  for (const specifier of specifiers) {
    if (typeof specifier !== 'string' || specifier === '') continue
    try {
      return requireFromHere(specifier)
    } catch {
      // try the next candidate
    }
  }
  try {
    return requireFromHere(name)
  } catch {
    return undefined
  }
}

const { JSDOM } = loadModule('jsdom') ?? {}
const React = loadModule('react')
if (JSDOM === undefined || React === undefined) {
  console.error(
    'dsh-layout tests need jsdom and react on this machine. Set DSH_LAYOUT_JSDOM and DSH_LAYOUT_REACT to their package paths.',
  )
  process.exit(2)
}

//#region assertion helpers

let passed = 0
const failures = []

function assert(condition, message) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(message)
  console.error(`  ✗ ${message}`)
}

function assertEqual(actual, expected, message) {
  assert(
    Object.is(actual, expected),
    `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
  )
}

function assertDeepEqual(actual, expected, message) {
  const left = JSON.stringify(actual)
  const right = JSON.stringify(expected)
  assert(left === right, `${message} (expected ${right}, got ${left})`)
}

function test(name, body) {
  console.log(`\n# ${name}`)
  return Promise.resolve()
    .then(body)
    .catch((error) => {
      failures.push(`${name}: ${error?.stack ?? error}`)
      console.error(`  ✗ ${name} threw: ${error?.stack ?? error}`)
    })
}

//#endregion

//#region harness

const bundleText = await readFile(join(root, 'lib/client.js'), 'utf8')

/** A DOM that allows `window.eval` (the built bundle is evaluated there). */
function newDom() {
  return new JSDOM('<!doctype html><body></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
}

/**
 * Evaluate the built bundle in a jsdom window, capture the factory, and
 * materialise its exports with a `require` that only answers the shared
 * platform modules this plugin uses.
 */
function loadBundle(window) {
  let factory
  window.__ModuleLoader__ = {
    load: ({ id, factory: materialize }) => {
      if (id !== 'dsh-layout') throw new Error(`unexpected bundle id ${id}`)
      factory = materialize
    },
  }
  window.eval(bundleText)
  if (typeof factory !== 'function') throw new Error('the bundle did not register a factory')
  const fakeRequire = (specifier) => {
    if (specifier === 'react') return React
    throw new Error(`the bundle requested an unexpected module: ${specifier}`)
  }
  return factory(fakeRequire)
}

function createLocale() {
  const dictionaries = new Map()
  const listeners = new Set()
  return {
    dictionaries,
    register(namespace, dictionary) {
      dictionaries.set(namespace, dictionary)
      return () => dictionaries.delete(namespace)
    },
    bind(namespace) {
      return (key, params = {}) => {
        const dictionary = dictionaries.get(namespace) ?? {}
        const template = dictionary.zh?.[key] ?? dictionary[key] ?? key
        return String(template).replace(/\{(\w+)\}/g, (match, name) =>
          params[name] === undefined ? match : String(params[name]),
        )
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit() {
      for (const listener of [...listeners]) listener()
    },
  }
}

function createCtx({ panels = [], extra = {} } = {}) {
  const registrations = []
  const effects = []
  const injects = []
  const selectedPanels = []
  let panelEntries = panels.map((panel) => ({ options: panel }))
  const extraEntries = new Map(
    Object.entries(extra).map(([name, rows]) => [name, rows.map((row) => ({ options: row }))]),
  )

  const slots = {
    entriesOfSlot(name) {
      if (name === 'sidebar.panellist') return panelEntries
      return extraEntries.get(name) ?? []
    },
    subscribe(name, listener) {
      slots.listeners.push({ name, listener })
      return () => {
        slots.listeners = slots.listeners.filter((row) => row.listener !== listener)
      }
    },
    listeners: [],
    inject(name, factory) {
      injects.push(name)
      const disposable = factory()
      return () => disposable?.()
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }

  const layout = {
    selectPanel(id) {
      if (!registrations.some((row) => row.options.name === 'main' && row.options.key === id)) {
        throw new Error(`main key ${id} is not registered`)
      }
      selectedPanels.push(id)
    },
  }

  const ctx = {
    slots,
    layout,
    locale: createLocale(),
    get(name) {
      return name === 'layout' ? layout : undefined
    },
    effect(factory, label) {
      const dispose = factory()
      effects.push({ label, dispose })
      return () => dispose?.()
    },
    setPanels(next) {
      panelEntries = next.map((panel) => ({ options: panel }))
      for (const { name, listener } of slots.listeners) {
        if (name === 'sidebar.panellist') listener()
      }
    },
    setExtraEntries(name, rows) {
      extraEntries.set(name, rows.map((row) => ({ options: row })))
      for (const { name: key, listener } of slots.listeners) {
        if (key === name) listener()
      }
    },
  }
  return { ctx, registrations, effects, injects, selectedPanels, layout }
}

function createNav(document, labels) {
  const host = document.createElement('div')
  const nav = document.createElement('nav')
  nav.setAttribute('aria-label', '全局面板')
  for (const label of labels) {
    const button = document.createElement('button')
    button.setAttribute('type', 'button')
    button.setAttribute('aria-label', label)
    const span = document.createElement('span')
    span.textContent = label
    button.appendChild(span)
    nav.appendChild(button)
  }
  // The sidebar renders the More launcher as a wrapper around its button.
  const more = document.createElement('div')
  const moreButton = document.createElement('button')
  moreButton.setAttribute('type', 'button')
  moreButton.setAttribute('aria-label', '更多')
  moreButton.setAttribute('aria-haspopup', 'menu')
  more.appendChild(moreButton)
  nav.appendChild(more)
  host.appendChild(nav)
  document.body.appendChild(host)
  return { nav, more, rows: Array.from(nav.querySelectorAll('button[aria-label]:not([aria-haspopup])')) }
}

const PANELS = [
  { id: 'plugins', order: 0, label: '插件' },
  { id: 'schedules', order: 10, label: '自动化任务' },
  { id: 'taskboard', order: 20, label: '任务看板' },
  { id: 'recent', order: 30, label: '最近' },
]

//#endregion

//#region tests

await test('normalizeConfig keeps order unique and valid states only', () => {
  const { normalizeConfig } = __load()
  const config = normalizeConfig({
    order: ['a', 'b', 'a', 3, ''],
    states: { a: 'hidden', b: 'folded', c: 'visible', d: 'bogus' },
  })
  assertDeepEqual(config.order, ['a', 'b'], 'order is deduped and type-filtered')
  assertDeepEqual(config.states, { a: 'hidden', b: 'folded' }, 'only hidden/folded states persist')
  assertEqual(config.nav, 'list', 'the navigation style defaults to a list')
  assertEqual(normalizeConfig({ nav: 'strip' }).nav, 'strip', 'the icon-row style is accepted')
  assertEqual(normalizeConfig({ nav: 'grid' }).nav, 'list', 'unknown navigation styles fall back to the list')
  const extra = normalizeConfig({
    extra: {
      'sidebar.footer.action': { 'auto-memory-pre': 'hidden', recent: 'visible', '': 'hidden' },
      'sidebar.unknown': { ghost: 'hidden' },
      'sidebar.settings': { 'some-id': 'hidden' },
    },
  }).extra
  assertDeepEqual(
    extra,
    { 'sidebar.footer.action': { 'auto-memory-pre': 'hidden' }, 'sidebar.settings': { 'some-id': 'hidden' } },
    'only known slots and hidden entries survive normalization',
  )
})

await test('effectiveOrder puts saved ids first, drops stale, appends new', () => {
  const { effectiveOrder } = __load()
  const order = effectiveOrder(PANELS, { order: ['taskboard', 'plugins', 'gone'], states: {} })
  assertDeepEqual(
    order,
    ['taskboard', 'plugins', 'schedules', 'recent'],
    'saved ids keep their relative order and new entries follow in registration order',
  )
})

await test('matchRows maps rows by label and falls back to registry order', () => {
  const { matchRows } = __load()
  const row = (label) => ({ getAttribute: () => label })
  const ids = matchRows([row('任务看板'), row('插件'), row('未知入口')], PANELS)
  assertDeepEqual(ids, ['taskboard', 'plugins', 'schedules'], 'labels map by aria-label; unknown rows take the next unassigned id')
})

await test('createStore persists and restores the choice via localStorage', () => {
  const dom = newDom()
  const storage = dom.window.localStorage
  const { createStore, STORAGE_KEY } = __load()
  const store = createStore(storage)
  store.setState('taskboard', 'hidden')
  store.setState('recent', 'folded')
  store.move('recent', -1, PANELS)
  const raw = JSON.parse(storage.getItem(STORAGE_KEY))
  assertDeepEqual(raw.states, { taskboard: 'hidden', recent: 'folded' }, 'states are written')
  const restored = createStore(storage)
  assertDeepEqual(restored.getSnapshot().states, { taskboard: 'hidden', recent: 'folded' }, 'states are restored')
  assert(restored.getSnapshot().order.indexOf('recent') >= 0, 'order is restored')
  restored.setNav('strip')
  assertEqual(restored.getSnapshot().nav, 'strip', 'the icon-row style is stored and exposed')
  const reRestored = createStore(storage)
  assertEqual(reRestored.getSnapshot().nav, 'strip', 'the icon-row style is restored')
  reRestored.setState('plugins', 'hidden')
  assertEqual(reRestored.getSnapshot().nav, 'strip', 'other edits keep the navigation style')
  reRestored.setExtra('sidebar.footer.action', 'auto-memory-pre', 'hidden')
  assertEqual(
    reRestored.getSnapshot().extra['sidebar.footer.action']['auto-memory-pre'],
    'hidden',
    'hidden extra entries are stored',
  )
  const extraRestored = createStore(storage)
  assertEqual(
    extraRestored.getSnapshot().extra['sidebar.footer.action']['auto-memory-pre'],
    'hidden',
    'hidden extra entries are restored',
  )
  extraRestored.setExtra('sidebar.footer.action', 'auto-memory-pre', null)
  assertDeepEqual(extraRestored.getSnapshot().extra['sidebar.footer.action'], undefined, 'showing again removes the entry')
  reRestored.reset()
  assertDeepEqual(reRestored.getSnapshot().states, {}, 'reset clears states')
  assertDeepEqual(reRestored.getSnapshot().order, [], 'reset clears order')
  assertEqual(reRestored.getSnapshot().nav, 'list', 'reset restores the list style')
  assertDeepEqual(reRestored.getSnapshot().extra, {}, 'reset clears the hidden extra entries')
})

await test('applyToNav hides, reorders and keeps the More launcher last', () => {
  const dom = newDom()
  const document = dom.window.document
  const { applyToNav, createStore } = __load()
  const { nav, more, rows } = createNav(document, PANELS.map((panel) => panel.label))
  const store = createStore(dom.window.localStorage)
  store.setState('taskboard', 'hidden')
  store.move('schedules', -1, PANELS)
  applyToNav(nav, PANELS, store.getSnapshot())

  // CSS `order` reorders the flex items without moving DOM nodes, so the
  // visible sequence is read back from the numbers, not from DOM order.
  const visible = rows
    .filter((row) => row.style.display !== 'none')
    .map((row) => ({ id: row.getAttribute('data-dsh-layout-id'), order: Number(row.style.order) }))
    .sort((left, right) => left.order - right.order)
  assertDeepEqual(
    visible.map((row) => row.id),
    ['schedules', 'plugins', 'recent'],
    'one move up puts schedules first and renumbers the visible rows without gaps',
  )
  assertEqual(rows[2].style.display, 'none', 'the hidden row is display:none')
  assertEqual(rows[2].style.order, '', 'the hidden row keeps no order')
  assertEqual(rows[3].style.display, '', 'the remaining visible row is shown')
  assertEqual(more.style.order, '100000', 'the More launcher is pinned last')

  // Idempotent: a second pass changes nothing.
  applyToNav(nav, PANELS, store.getSnapshot())
  assertEqual(rows[2].style.display, 'none', 'second pass keeps the hidden row hidden')
})

await test('applyToNav switches the nav into the icon row and back', () => {
  const dom = newDom()
  const document = dom.window.document
  const { applyToNav, createStore } = __load()
  const { nav, more, rows } = createNav(document, PANELS.map((panel) => panel.label))
  const store = createStore(dom.window.localStorage)
  store.setNav('strip')
  applyToNav(nav, PANELS, store.getSnapshot())

  assertEqual(nav.getAttribute('data-dsh-layout-nav'), 'strip', 'the nav carries the icon-row marker')
  assertEqual(rows[0].getAttribute('title'), '插件', 'icon rows get a native title for the hidden name')
  assertEqual(rows[0].getAttribute('data-dsh-layout-id'), 'plugins', 'the icon row still maps to its entry')
  assertEqual(more.querySelector('button').getAttribute('title'), '更多', 'the More launcher gets a title too')
  assertEqual(more.style.order, '100000', 'the More launcher stays last in the row')

  store.setNav('list')
  applyToNav(nav, PANELS, store.getSnapshot())
  assertEqual(nav.getAttribute('data-dsh-layout-nav'), null, 'the icon-row marker is removed')
  assertEqual(rows[0].getAttribute('title'), null, 'the added title is removed in list mode')
  assertEqual(rows[0].getAttribute('data-dsh-layout-id'), 'plugins', 'the entry mapping survives the switch')
})

await test('findPanelNav ignores unrelated navs and picks the sidebar panel nav', () => {
  const dom = newDom()
  const document = dom.window.document
  const decoy = document.createElement('nav')
  decoy.setAttribute('aria-label', '会话视图')
  const decoyButton = document.createElement('button')
  decoyButton.setAttribute('aria-label', '对话')
  decoy.appendChild(decoyButton)
  document.body.appendChild(decoy)
  const { findPanelNav } = __load()
  const { nav } = createNav(document, PANELS.map((panel) => panel.label))
  assertEqual(findPanelNav(document, PANELS), nav, 'the nav whose labels match the registry wins over an earlier unrelated nav')
})

await test('the applier picks up rows rendered after apply and mirrors saved state', async () => {
  const dom = newDom()
  const document = dom.window.document
  dom.window.localStorage.setItem(
    'dsh-layout:sidebar:v1',
    JSON.stringify({ version: 1, order: ['recent', 'plugins'], states: { taskboard: 'hidden' } }),
  )
  const exports = loadBundle(dom.window)
  const { ctx } = createCtx({ panels: PANELS.map((panel) => ({ ...panel })) })
  exports.apply(ctx)

  // The sidebar renders later than the plugin: a mounted applier must still
  // find the rows through its document observer.
  const { rows } = createNav(document, PANELS.map((panel) => panel.label))
  await new Promise((resolve) => dom.window.requestAnimationFrame(() => resolve()))
  await new Promise((resolve) => dom.window.requestAnimationFrame(() => resolve()))

  const hidden = rows.find((row) => row.getAttribute('aria-label') === '任务看板')
  assertEqual(hidden.style.display, 'none', 'the saved hidden entry is hidden once its row appears')
  const visible = rows
    .filter((row) => row.style.display !== 'none')
    .map((row) => ({ id: row.getAttribute('data-dsh-layout-id'), order: Number(row.style.order) }))
    .sort((left, right) => left.order - right.order)
  assertDeepEqual(
    visible.map((row) => row.id),
    ['recent', 'plugins', 'schedules'],
    'the saved order is mirrored onto the rows',
  )
})

await test('the applier hides other plugins\' footer entries from the saved config', async () => {
  const dom = newDom()
  const document = dom.window.document
  dom.window.localStorage.setItem(
    'dsh-layout:sidebar:v1',
    JSON.stringify({
      version: 1,
      order: [],
      states: {},
      nav: 'list',
      extra: { 'sidebar.footer.action': { 'auto-memory-pre': 'hidden' } },
    }),
  )
  const exports = loadBundle(dom.window)
  const { ctx } = createCtx({
    panels: PANELS.map((panel) => ({ ...panel })),
    extra: {
      'sidebar.footer.action': [
        { id: 'auto-memory-pre', order: 5, label: '记忆' },
        { id: 'recent', order: 10, label: '最近' },
      ],
    },
  })
  exports.apply(ctx)

  // The sidebar's footer anchor appears later, exactly like the real render.
  const anchor = document.createElement('div')
  anchor.setAttribute('data-slot', 'sidebar.footer.action')
  anchor.style.display = 'contents'
  const memory = document.createElement('button')
  memory.setAttribute('title', '记忆面板')
  memory.textContent = '记忆'
  const recent = document.createElement('button')
  recent.textContent = '最近'
  anchor.append(memory, recent)
  document.body.appendChild(anchor)

  await new Promise((resolve) => dom.window.requestAnimationFrame(() => resolve()))
  await new Promise((resolve) => dom.window.requestAnimationFrame(() => resolve()))

  assertEqual(memory.style.display, 'none', 'the saved hidden footer entry is hidden')
  assertEqual(recent.style.display, '', 'the visible footer entry stays')
  assertEqual(
    memory.getAttribute('data-dsh-layout-extra'),
    'sidebar.footer.action:auto-memory-pre',
    'the entry is mapped back to its registration id',
  )
})

await test('bundle applies: registers the page and the More rows', () => {
  const dom = newDom()
  const exports = loadBundle(dom.window)
  assertEqual(exports.inject.join(','), 'slots,locale', 'declares its client services')
  assert(typeof exports.apply === 'function', 'apply is exported')

  const { ctx, registrations, injects } = createCtx({
    panels: PANELS.map((panel) => ({ ...panel })),
  })
  exports.apply(ctx)

  const byName = new Map(registrations.map((row) => [row.options.name, row]))
  assert(byName.has('main'), 'a main panel is registered')
  assertEqual(byName.get('main').options.key, 'dsh-layout', 'the main key is dsh-layout')
  assert(!byName.has('sidebar.footer.action'), 'no footer icon is registered (the More menu is the only entry point)')
  assert(byName.has('sidebar.panellist.actions'), 'a More-menu registration exists (keeps the More launcher alive)')
  assert(injects.includes('main'), 'main slot is awaited before registering')
  assert(injects.includes('sidebar.panellist.actions'), 'the More slot is awaited before registering')

  const t = ctx.locale.bind('dshLayout')
  assertEqual(t('open'), '界面布局', 'zh dictionary is registered')
  assertEqual(t('page.count', { count: 3 }), '共 3 项', 'interpolation works')
})

await test('opening the page selects the registered main key', () => {
  const dom = newDom()
  const exports = loadBundle(dom.window)
  const { ctx, registrations, selectedPanels } = createCtx({ panels: PANELS.map((panel) => ({ ...panel })) })
  exports.apply(ctx)
  const more = registrations.find((row) => row.options.name === 'sidebar.panellist.actions')
  const props = more.options.inject()
  props.openLayout()
  assertDeepEqual(selectedPanels, ['dsh-layout'], 'selectPanel was called with the layout key')
})

await test('the page renders the registered entries with their state', async () => {
  const dom = newDom()
  const exports = loadBundle(dom.window)
  const { ctx, registrations } = createCtx({
    panels: PANELS.map((panel) => ({ ...panel })),
    extra: { 'sidebar.footer.action': [{ id: 'auto-memory-pre', label: '记忆' }] },
  })
  exports.apply(ctx)
  const main = registrations.find((row) => row.options.name === 'main')
  const props = { ...main.options.inject(), t: ctx.locale.bind('dshLayout') }
  // The page only lists extra entries that actually rendered a sidebar node.
  const footerAnchor = dom.window.document.createElement('div')
  footerAnchor.setAttribute('data-slot', 'sidebar.footer.action')
  const memoryButton = dom.window.document.createElement('button')
  memoryButton.setAttribute('title', '记忆面板')
  memoryButton.textContent = '记忆'
  footerAnchor.appendChild(memoryButton)
  dom.window.document.body.appendChild(footerAnchor)
  // react-dom/server keeps this a pure render check; the component only needs
  // createElement/useSyncExternalStore, both available in a server render.
  const { renderToStaticMarkup } = requireFromHere(
    process.env.DSH_LAYOUT_REACT_DOM_SERVER ?? '/tmp/tb-git/plugin/node_modules/react-dom/server',
  )
  const markup = renderToStaticMarkup(React.createElement(main.component, props))
  assert(markup.includes('界面布局'), 'the page title renders')
  assert(markup.includes('插件') && markup.includes('任务看板'), 'every registered entry renders')
  assert(markup.includes('恢复默认布局'), 'the reset control renders')
  assert(markup.includes('导航样式') && markup.includes('横向图标'), 'the navigation style control renders')
  assert(markup.includes('其他插件入口') && markup.includes('记忆'), 'entries other plugins added are listed')
})

await test('the More menu renders its entry points', () => {
  const dom = newDom()
  dom.window.localStorage.setItem(
    'dsh-layout:sidebar:v1',
    JSON.stringify({ version: 1, order: [], states: { taskboard: 'folded' } }),
  )
  const exports = loadBundle(dom.window)
  const { ctx, registrations } = createCtx({ panels: PANELS.map((panel) => ({ ...panel })) })
  exports.apply(ctx)
  const { renderToStaticMarkup } = requireFromHere(
    process.env.DSH_LAYOUT_REACT_DOM_SERVER ?? '/tmp/tb-git/plugin/node_modules/react-dom/server',
  )
  const t = ctx.locale.bind('dshLayout')

  const more = registrations.find((row) => row.options.name === 'sidebar.panellist.actions')
  const moreMarkup = renderToStaticMarkup(
    React.createElement(more.component, {
      ...more.options.inject(),
      entries: [],
      onOpen() {},
      onPinnedChange() {},
      onDismiss() {},
      t,
    }),
  )
  assert(moreMarkup.includes('任务看板'), 'a folded entry is listed back in the More menu')
  assert(moreMarkup.includes('界面布局…'), 'the More menu carries the labelled settings row')
  assert(moreMarkup.includes('role="menuitem"'), 'the added rows participate in menu keyboard navigation')
})

await test('applyExtra hides and restores entries other plugins added', () => {
  const dom = newDom()
  const document = dom.window.document
  const { applyExtra, createStore } = __load()
  const anchor = document.createElement('div')
  anchor.setAttribute('data-slot', 'sidebar.footer.action')
  anchor.style.display = 'contents'
  const memory = document.createElement('button')
  memory.textContent = '记忆'
  const recent = document.createElement('button')
  recent.textContent = '最近'
  anchor.append(memory, recent)
  document.body.appendChild(anchor)

  const extra = {
    'sidebar.footer.action': [
      { id: 'auto-memory-pre', label: '记忆' },
      { id: 'recent', label: '最近' },
    ],
  }
  const store = createStore(dom.window.localStorage)
  store.setExtra('sidebar.footer.action', 'auto-memory-pre', 'hidden')
  applyExtra(document, extra, store.getSnapshot())
  assertEqual(memory.style.display, 'none', 'the hidden entry is removed from layout')
  assertEqual(recent.style.display, '', 'other entries stay visible')
  assertEqual(
    memory.getAttribute('data-dsh-layout-extra'),
    'sidebar.footer.action:auto-memory-pre',
    'the hidden entry is marked',
  )

  store.setExtra('sidebar.footer.action', 'auto-memory-pre', null)
  applyExtra(document, extra, store.getSnapshot())
  assertEqual(memory.style.display, '', 'the entry comes back when shown again')
})

await test('applyExtra falls back to label matching when the child count drifts', () => {
  const dom = newDom()
  const document = dom.window.document
  const { applyExtra, createStore } = __load()
  const anchor = document.createElement('div')
  anchor.setAttribute('data-slot', 'sidebar.footer.action')
  const stray = document.createElement('div')
  stray.textContent = 'portal'
  const memory = document.createElement('button')
  memory.textContent = '记忆'
  anchor.append(stray, memory)
  document.body.appendChild(anchor)

  const store = createStore(dom.window.localStorage)
  store.setExtra('sidebar.footer.action', 'auto-memory-pre', 'hidden')
  applyExtra(
    document,
    { 'sidebar.footer.action': [{ id: 'auto-memory-pre', label: '记忆' }] },
    store.getSnapshot(),
  )
  assertEqual(memory.style.display, 'none', 'the labelled entry is found among extra nodes')
  assertEqual(stray.style.display, '', 'unmapped nodes are left alone')
})

await test('extra source discovers entries and notifies subscribers', () => {
  const dom = newDom()
  const exports = loadBundle(dom.window)
  const { ctx } = createCtx({
    panels: [],
    extra: { 'sidebar.footer.action': [{ id: 'auto-memory-pre', label: '记忆' }] },
  })
  const source = exports.__internals.createExtraSource(ctx)
  const snapshot = source.getSnapshot()
  assertDeepEqual(
    snapshot['sidebar.footer.action'].map((row) => row.id),
    ['auto-memory-pre'],
    'footer entries are discovered',
  )
  assertEqual(snapshot['sidebar.footer.action'][0].label, '记忆', 'entry labels are resolved')

  let hits = 0
  const off = source.subscribe(() => {
    hits += 1
  })
  ctx.setExtraEntries('sidebar.footer.action', [
    { id: 'auto-memory-pre', label: '记忆' },
    { id: 'recent', label: '最近' },
  ])
  assertEqual(hits, 1, 'subscribers are notified when an entry appears')
  off()
})

//#endregion

function __load() {
  const dom = newDom()
  return loadBundle(dom.window).__internals
}

console.log(`\n${passed} assertions passed, ${failures.length} failed`)
if (failures.length > 0) {
  console.error('\nFailures:')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
