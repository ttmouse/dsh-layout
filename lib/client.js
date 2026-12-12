// Browser half of dsh-layout. Loaded through the web plugin loader
// (window.__ModuleLoader__); built by scripts/build.mjs from src/client.js.
window.__ModuleLoader__.load({ id: 'dsh-layout', factory: (require) => {
  var module = { exports: {} }; var exports = module.exports;
  /**
   * dsh-layout — browser half.
   *
   * Customize the left sidebar's top navigation (the global "panel entries"
   * registered into the `sidebar.panellist` slot: Plugins, Automations and any
   * third-party plugin entry) without patching the sidebar plugin itself.
   *
   * What it does
   * - A "Layout" settings page (a `main` panel) lists every registered entry and
   *   lets the operator choose Visible / Folded / Hidden and move entries up or
   *   down. The footer button and the sidebar's More menu open that page.
   * - The choice is persisted per browser (`localStorage`), so it survives a
   *   reload and is independent per machine.
   * - A document-level applier mirrors the choice onto the rendered sidebar rows
   *   (`display:none` for hidden/folded, CSS `order` for the sort). Folded entries
   *   are listed back inside the sidebar's own More menu, so folding hides an
   *   entry without making it unreachable.
   *
   * Why DOM application instead of a slot
   * - The sidebar owns the panel list: it renders exactly the registered entries
   *   and owns the only pin/filter state, in memory. There is no service that
   *   filters or reorders `sidebar.panellist` from outside, so a plugin that wants
   *   to hide or reorder those rows has to touch the rendered buttons.
   * - The rows are stable in the one thing that matters: the button's `aria-label`
   *   is the resolved entry label, and the panel registry gives us the same
   *   `{ id, label, order }` list. We match on the label and key the saved state
   *   on the id, so a label that changes with the locale still maps to the same
   *   entry as long as the DOM and the registry agree at read time.
   * - All writes are inline `style` / `data-*` on rows React itself does not
   *   style. React re-renders replace rows on list changes; a `MutationObserver`
   *   re-applies the choice on every such update, and the applier is idempotent.
   *
   * Registry option shape (verified in dsh-client-ui-sidebar 0.2.1-rc.5):
   * `entriesOfSlot('sidebar.panellist')` yields `{ options: { id, order, label } }`
   * where `label` may be a function; the sidebar resolves it with
   * `typeof label === 'function' ? label() : label` and renders it as the row's
   * `aria-label`.
   */

  const NS = 'dshLayout'
  const PANEL_ID = 'dsh-layout'
  const STORAGE_KEY = 'dsh-layout:sidebar:v1'
  const CSS_ID = 'dsh-layout:styles'
  const STATES = ['visible', 'folded', 'hidden']

  /** Slots other plugins use to add sidebar entries of their own. */
  const EXTRA_SLOTS = Object.freeze([
    Object.freeze({ key: 'sidebar.footer.action', labelKey: 'extra.slot.footer' }),
    Object.freeze({ key: 'sidebar.settings', labelKey: 'extra.slot.settings' }),
    Object.freeze({ key: 'sidebar.workspaces', labelKey: 'extra.slot.workspaces' }),
  ])

  const React = require('react')

  const h = React.createElement
  const useSyncExternalStore = React.useSyncExternalStore

  //#region locales

  const DICTIONARIES = {
    zh: {
      open: '界面布局',
      'menu.open': '界面布局…',
      'page.title': '界面布局',
      'page.subtitle':
        '自定义左侧导航栏里显示哪些入口、以什么顺序出现；也可以把入口折叠进「更多」菜单，或直接隐藏。',
      'nav.section': '导航样式',
      'nav.arrange': '顶部入口排列',
      'nav.list': '竖列表',
      'nav.strip': '横向图标',
      'nav.hint': '横向图标只显示方形图标，悬停可看名称，放不下时自动换行。',
      'extra.section': '其他插件入口',
      'extra.count': '{count} 项',
      'extra.empty': '暂未发现其他插件往侧栏添加的入口。',
      'extra.hint': '这些入口由其他插件注册到侧栏；隐藏只影响这台浏览器，随时可以恢复。',
      'extra.slot.footer': '底部',
      'extra.slot.settings': '设置区',
      'extra.slot.workspaces': '会话区',
      'page.section': '左侧导航栏',
      'page.count': '共 {count} 项',
      'page.empty': '当前没有可自定义的入口。',
      'page.reset': '恢复默认布局',
      'page.footHint': '设置保存在这台设备的浏览器里，刷新页面后仍然生效。',
      'state.visible': '显示',
      'state.folded': '折叠',
      'state.hidden': '隐藏',
      'move.up': '上移',
      'move.down': '下移',
      'more.folded': '已折叠 {count} 项',
      'more.hint': '折叠的入口收在「更多」里。',
    },
    en: {
      open: 'Layout',
      'menu.open': 'Layout…',
      'page.title': 'Layout',
      'page.subtitle':
        'Choose which entries show at the top of the left sidebar and in what order. Fold an entry into the More menu, or hide it entirely.',
      'nav.section': 'Navigation style',
      'nav.arrange': 'Top entries layout',
      'nav.list': 'List',
      'nav.strip': 'Icon row',
      'nav.hint': 'The icon row shows square icons only; hover for the name, and it wraps when full.',
      'extra.section': 'Other plugin entries',
      'extra.count': '{count} entries',
      'extra.empty': 'No other plugin has added a sidebar entry yet.',
      'extra.hint': 'These entries are registered by other plugins; hiding affects this browser only and can be undone anytime.',
      'extra.slot.footer': 'Footer',
      'extra.slot.settings': 'Settings',
      'extra.slot.workspaces': 'Sessions',
      'page.section': 'Left sidebar',
      'page.count': '{count} entries',
      'page.empty': 'There are no entries to customize right now.',
      'page.reset': 'Reset layout',
      'page.footHint': 'Saved in this browser only; the choice survives a page reload.',
      'state.visible': 'Show',
      'state.folded': 'Fold',
      'state.hidden': 'Hide',
      'move.up': 'Move up',
      'move.down': 'Move down',
      'more.folded': '{count} folded',
      'more.hint': 'Folded entries live in More.',
    },
  }

  //#endregion

  //#region config

  /** Coerce persisted JSON into the shape this plugin understands. */
  function normalizeConfig(raw) {
    const order = []
    const states = {}
    const extra = {}
    let nav = 'list'
    if (raw !== null && typeof raw === 'object') {
      if (raw.nav === 'strip') nav = 'strip'
      if (raw.extra !== null && typeof raw.extra === 'object') {
        for (const slot of EXTRA_SLOTS) {
          const group = raw.extra[slot.key]
          if (group === null || typeof group !== 'object' || Array.isArray(group)) continue
          const kept = {}
          for (const id of Object.keys(group)) {
            if (id !== '' && group[id] === 'hidden') kept[id] = 'hidden'
          }
          if (Object.keys(kept).length > 0) extra[slot.key] = kept
        }
      }
      if (Array.isArray(raw.order)) {
        for (const id of raw.order) {
          if (typeof id === 'string' && id !== '' && !order.includes(id)) order.push(id)
        }
      }
      if (raw.states !== null && typeof raw.states === 'object') {
        for (const id of Object.keys(raw.states)) {
          const value = raw.states[id]
          if (value === 'hidden' || value === 'folded') states[id] = value
        }
      }
    }
    return { order, states, nav, extra }
  }

  /** The browser's localStorage when it is usable, otherwise null. */
  function safeStorage() {
    try {
      const storage = globalThis.localStorage
      const probe = '__dsh_layout_probe__'
      storage.setItem(probe, '1')
      storage.removeItem(probe)
      return storage
    } catch {
      return null
    }
  }

  function readStored(storage) {
    try {
      const raw = storage?.getItem(STORAGE_KEY)
      return raw === null || raw === undefined ? null : JSON.parse(raw)
    } catch {
      return null
    }
  }

  function writeStored(storage, config) {
    try {
      storage?.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: 1, order: config.order, states: config.states, nav: config.nav, extra: config.extra }),
      )
    } catch {
      // A full or blocked storage must not break the UI; the choice is simply
      // not durable for this browser session.
    }
  }

  /**
   * The effective, complete order: saved ids first (only those still
   * registered), then every remaining registered entry in registration order.
   */
  function effectiveOrder(panels, config) {
    const known = new Set(panels.map((panel) => panel.id))
    const seen = new Set()
    const order = []
    for (const id of config.order) {
      if (known.has(id) && !seen.has(id)) {
        order.push(id)
        seen.add(id)
      }
    }
    for (const panel of panels) {
      if (!seen.has(panel.id)) {
        order.push(panel.id)
        seen.add(panel.id)
      }
    }
    return order
  }

  /** Snapshot of the persisted shape; a new object only when it changed. */
  function snapshotOf(config) {
    const extra = {}
    for (const key of Object.keys(config.extra ?? {})) {
      extra[key] = Object.freeze({ ...config.extra[key] })
    }
    return Object.freeze({
      order: Object.freeze(config.order.slice()),
      states: Object.freeze({ ...config.states }),
      nav: config.nav === 'strip' ? 'strip' : 'list',
      extra: Object.freeze(extra),
    })
  }

  /** The layout choice, shared by every surface (page, menus, applier). */
  function createStore(storage) {
    let config = normalizeConfig(readStored(storage))
    let snapshot = snapshotOf(config)
    const listeners = new Set()

    function commit(partial) {
      config = { ...config, ...partial }
      snapshot = snapshotOf(config)
      writeStored(storage, config)
      for (const listener of [...listeners]) listener()
    }

    return {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      setState(id, state) {
        const states = { ...config.states }
        if (state === 'hidden' || state === 'folded') states[id] = state
        else delete states[id]
        commit({ order: config.order.slice(), states })
      },
      move(id, delta, panels) {
        const order = effectiveOrder(panels, config)
        const from = order.indexOf(id)
        const to = from + delta
        if (from < 0 || to < 0 || to >= order.length) return
        order[from] = order[to]
        order[to] = id
        commit({ order, states: { ...config.states } })
      },
      setNav(nav) {
        commit({ nav: nav === 'strip' ? 'strip' : 'list' })
      },
      setExtra(slotKey, id, state) {
        if (typeof id !== 'string' || id === '') return
        const extra = {}
        for (const key of Object.keys(config.extra)) extra[key] = { ...config.extra[key] }
        const group = { ...(extra[slotKey] ?? {}) }
        if (state === 'hidden') group[id] = 'hidden'
        else delete group[id]
        if (Object.keys(group).length === 0) delete extra[slotKey]
        else extra[slotKey] = group
        commit({ extra })
      },
      reset() {
        commit({ order: [], states: {}, nav: 'list', extra: {} })
      },
    }
  }

  //#endregion

  //#region panel registry

  function resolveLabel(label) {
    return typeof label === 'function' ? label() : label
  }

  /**
   * Live list of the registered sidebar panel entries, sorted exactly the way the
   * sidebar sorts them (ascending `order`, registration order for ties).
   */
  function readPanels(ctx) {
    try {
      const entries = ctx.slots.entriesOfSlot('sidebar.panellist')
      const seen = new Set()
      const panels = []
      for (const entry of entries) {
        const options = entry?.options ?? entry ?? {}
        const id = options.id === undefined || options.id === null ? undefined : String(options.id)
        if (id === undefined || id === '' || seen.has(id)) continue
        seen.add(id)
        let label
        try {
          label = resolveLabel(options.label)
        } catch {
          label = undefined
        }
        panels.push({
          id,
          order: Number.isFinite(Number(options.order)) ? Number(options.order) : 0,
          label: label === undefined || label === null ? id : String(label),
        })
      }
      return panels.sort((left, right) => left.order - right.order)
    } catch {
      return []
    }
  }

  function samePanels(left, right) {
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      const a = left[index]
      const b = right[index]
      if (a.id !== b.id || a.label !== b.label || a.order !== b.order) return false
    }
    return true
  }

  function createPanelsSource(ctx) {
    let snapshot = Object.freeze(readPanels(ctx))
    const listeners = new Set()

    const sync = () => {
      const next = readPanels(ctx)
      if (samePanels(snapshot, next)) return
      snapshot = Object.freeze(next)
      for (const listener of [...listeners]) listener()
    }

    ctx.effect(
      () =>
        typeof ctx.slots.subscribe === 'function'
          ? ctx.slots.subscribe('sidebar.panellist', sync)
          : () => {},
      'dsh-layout: panel entries',
    )
    ctx.effect(
      () => (typeof ctx.locale.subscribe === 'function' ? ctx.locale.subscribe(sync) : () => {}),
      'dsh-layout: panel labels',
    )

    return {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  //#endregion

  //#region dom application

  /** The sidebar's panel nav: a `<nav>` whose buttons carry registered labels. */
  function findPanelNav(doc, panels) {
    const labels = new Set(panels.map((panel) => panel.label))
    const candidates = Array.from(doc.querySelectorAll('nav'))
    for (const nav of candidates) {
      const buttons = Array.from(nav.querySelectorAll('button[aria-label]'))
      if (buttons.some((button) => labels.has(button.getAttribute('aria-label')))) return nav
    }
    // Fallback: the panel nav always contains the More launcher while any
    // `sidebar.panellist.actions` registration exists (this plugin registers one).
    for (const nav of candidates) {
      if (nav.querySelector('button[aria-haspopup="menu"]') !== null) return nav
    }
    return null
  }

  /** The panel row buttons inside the nav, excluding the More launcher. */
  function panelRowButtons(nav) {
    return Array.from(nav.querySelectorAll('button[aria-label]')).filter(
      (button) => !button.hasAttribute('aria-haspopup'),
    )
  }

  /** The nav child that actually participates in the flex layout for an element. */
  function flexItemOf(nav, element) {
    let node = element
    while (node !== null && node.parentElement !== nav) node = node.parentElement
    return node !== null && node.parentElement === nav ? node : null
  }

  /**
   * Match rendered rows to registry ids: the row's `aria-label` is the resolved
   * label, and labels are unique in practice. Duplicate labels (and a label that
   * could not be resolved) fall back to the registry order.
   */
  function matchRows(rows, panels) {
    const byLabel = new Map()
    for (const panel of panels) {
      if (!byLabel.has(panel.label)) byLabel.set(panel.label, panel)
    }
    const assigned = new Set()
    const ids = rows.map((row) => {
      const label = row.getAttribute('aria-label') ?? ''
      const panel = byLabel.get(label)
      if (panel !== undefined && !assigned.has(panel.id)) {
        assigned.add(panel.id)
        return panel.id
      }
      return null
    })
    const remaining = panels.filter((panel) => !assigned.has(panel.id))
    let cursor = 0
    for (let index = 0; index < ids.length; index += 1) {
      if (ids[index] !== null) continue
      while (cursor < remaining.length && assigned.has(remaining[cursor].id)) cursor += 1
      if (cursor < remaining.length) {
        ids[index] = remaining[cursor].id
        assigned.add(remaining[cursor].id)
        cursor += 1
      }
    }
    return ids
  }

  /** Mirror the saved choice onto the rendered nav. Idempotent. */
  function applyToNav(nav, panels, snapshot) {
    const mode = snapshot.nav === 'strip' ? 'strip' : 'list'
    if (mode === 'strip') nav.setAttribute('data-dsh-layout-nav', 'strip')
    else nav.removeAttribute('data-dsh-layout-nav')

    // An empty registry means the slots have not published yet (or were torn
    // down); touching the rows then would clear a correct application.
    if (panels.length === 0) return
    const rows = panelRowButtons(nav)
    if (rows.length === 0) return
    const ids = matchRows(rows, panels)
    const byId = new Map(panels.map((panel) => [panel.id, panel]))
    const order = effectiveOrder(panels, snapshot)
    const orderIndex = new Map(order.map((id, position) => [id, position]))

    rows.forEach((row, index) => {
      const item = flexItemOf(nav, row)
      if (item === null) return
      const id = ids[index]
      if (id === null || id === undefined) {
        item.style.removeProperty('display')
        item.style.removeProperty('order')
        row.removeAttribute('data-dsh-layout-id')
        return
      }
      row.setAttribute('data-dsh-layout-id', id)
      // In strip mode the label text is hidden by CSS; a native title keeps the
      // name discoverable on hover (the host's Tooltip is disabled while wide).
      if (mode === 'strip') {
        row.setAttribute('title', byId.get(id)?.label ?? '')
        row.setAttribute('data-dsh-layout-title', '1')
      } else if (row.getAttribute('data-dsh-layout-title') === '1') {
        row.removeAttribute('title')
        row.removeAttribute('data-dsh-layout-title')
      }
      const state = snapshot.states[id]
      if (state === 'hidden' || state === 'folded') {
        item.style.display = 'none'
        item.style.removeProperty('order')
      } else {
        item.style.removeProperty('display')
        item.style.order = String(orderIndex.get(id) ?? 1000 + index)
      }
    })

    // The More launcher is a wrapper around its button; keep it after every
    // reordered row regardless of the wrapper element.
    for (const child of Array.from(nav.children)) {
      const moreButton = child.matches?.('button[aria-haspopup]')
        ? child
        : child.querySelector?.('button[aria-haspopup]') ?? null
      if (moreButton === null) continue
      child.style.order = '100000'
      if (mode === 'strip') {
        const label = moreButton.getAttribute('aria-label')
        if (label !== null) {
          moreButton.setAttribute('title', label)
          moreButton.setAttribute('data-dsh-layout-title', '1')
        }
      } else if (moreButton.getAttribute('data-dsh-layout-title') === '1') {
        moreButton.removeAttribute('title')
        moreButton.removeAttribute('data-dsh-layout-title')
      }
    }
  }

  /** Every name a rendered entry exposes to the DOM (aria-label, title, text). */
  function childNamesOf(child) {
    const names = []
    for (const attribute of ['aria-label', 'title']) {
      const value = child.getAttribute?.(attribute)
      if (value !== undefined && value !== null && value !== '') names.push(String(value))
    }
    const text = String(child.textContent ?? '').trim()
    if (text !== '') names.push(text.slice(0, 64))
    return names
  }

  function childMatchesLabel(child, label) {
    return childNamesOf(child).some((name) => name === label)
  }

  /**
   * Map registered entries to their rendered roots. The sidebar renders one root
   * element per entry, so equal counts pair up positionally; otherwise match by
   * label (a portalled entry renders no root here, and stays unmapped).
   */
  function matchExtraChildren(children, entries) {
    const mapped = new Map()
    if (children.length === 0 || entries.length === 0) return mapped
    if (entries.length === children.length) {
      entries.forEach((entry, index) => mapped.set(entry.id, children[index]))
      return mapped
    }
    const used = new Set()
    for (const entry of entries) {
      const child = children.find(
        (candidate) => !used.has(candidate) && childMatchesLabel(candidate, entry.label),
      )
      if (child === undefined) continue
      used.add(child)
      mapped.set(entry.id, child)
    }
    return mapped
  }

  /**
   * Hide or restore the entries other plugins rendered into the sidebar's extra
   * slots.
   */
  function applyExtra(doc, extraSnapshot, snapshot) {
    for (const slot of EXTRA_SLOTS) {
      const anchor = doc.querySelector(`[data-slot="${slot.key}"]`)
      if (anchor === null) continue
      const children = Array.from(anchor.children)
      if (children.length === 0) continue
      const mapped = matchExtraChildren(children, extraSnapshot[slot.key] ?? [])
      for (const [id, child] of mapped) {
        child.setAttribute('data-dsh-layout-extra', `${slot.key}:${id}`)
        if (snapshot.extra?.[slot.key]?.[id] === 'hidden') child.style.display = 'none'
        else child.style.removeProperty('display')
      }
    }
  }

  function createApplier(store, panelsSource, extraSource) {
    let frame = 0
    let observer = null

    const apply = () => {
      const doc = typeof document === 'object' && document !== null ? document : null
      if (doc === null) return
      const snapshot = store.getSnapshot()
      applyExtra(doc, extraSource.getSnapshot(), snapshot)
      const panels = panelsSource.getSnapshot()
      const nav = findPanelNav(doc, panels)
      if (nav !== null) applyToNav(nav, panels, snapshot)
    }

    const schedule = () => {
      if (typeof requestAnimationFrame === 'function') {
        if (frame !== 0) return
        frame = requestAnimationFrame(() => {
          frame = 0
          apply()
        })
        return
      }
      apply()
    }

    const unsubscribeStore = store.subscribe(schedule)
    const unsubscribePanels = panelsSource.subscribe(schedule)
    const unsubscribeExtra = extraSource.subscribe(schedule)
    if (typeof document === 'object' && document !== null && typeof MutationObserver === 'function') {
      observer = new MutationObserver(schedule)
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label'],
      })
    }
    schedule()

    return () => {
      unsubscribeStore()
      unsubscribePanels()
      unsubscribeExtra()
      observer?.disconnect()
      if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
    }
  }

  /**
   * Live list of entries other plugins registered into the sidebar's extra slots.
   * The sidebar renders each entry as one direct child of its `[data-slot]` anchor
   * (display:contents), which is what makes a per-entry hide possible at all.
   */
  function readExtra(ctx) {
    const result = {}
    for (const slot of EXTRA_SLOTS) {
      let entries = []
      try {
        entries = ctx.slots.entriesOfSlot(slot.key)
      } catch {
        entries = []
      }
      const seen = new Set()
      const items = []
      for (const entry of entries) {
        const options = entry?.options ?? entry ?? {}
        const raw = options.id ?? options.key
        const id = raw === undefined || raw === null ? undefined : String(raw)
        if (id === undefined || id === '' || seen.has(id)) continue
        seen.add(id)
        let label
        try {
          label = resolveLabel(options.label)
        } catch {
          label = undefined
        }
        items.push({ id, label: label === undefined || label === null ? id : String(label) })
      }
      result[slot.key] = items
    }
    return result
  }

  function sameExtra(left, right) {
    for (const slot of EXTRA_SLOTS) {
      const a = left[slot.key] ?? []
      const b = right[slot.key] ?? []
      if (a.length !== b.length) return false
      for (let index = 0; index < a.length; index += 1) {
        if (a[index].id !== b[index].id || a[index].label !== b[index].label) return false
      }
    }
    return true
  }

  function createExtraSource(ctx) {
    let snapshot = Object.freeze(readExtra(ctx))
    const listeners = new Set()

    const sync = () => {
      const next = readExtra(ctx)
      if (sameExtra(snapshot, next)) return
      snapshot = Object.freeze(next)
      for (const listener of [...listeners]) listener()
    }

    for (const slot of EXTRA_SLOTS) {
      ctx.effect(
        () =>
          typeof ctx.slots.subscribe === 'function'
            ? ctx.slots.subscribe(slot.key, sync)
            : () => {},
        `dsh-layout: ${slot.key} entries`,
      )
    }
    ctx.effect(
      () => (typeof ctx.locale.subscribe === 'function' ? ctx.locale.subscribe(sync) : () => {}),
      'dsh-layout: extra entry labels',
    )

    return {
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  //#endregion

  //#region styles

  const CSS = `
  nav[data-dsh-layout-nav=strip]{flex-direction:row;flex-wrap:wrap;align-items:center;gap:6px}
  nav[data-dsh-layout-nav=strip]>div{flex:none}
  nav[data-dsh-layout-nav=strip] button[aria-label]{flex:none;width:36px;height:36px;min-height:36px;padding:0;margin:0;gap:0;justify-content:center}
  nav[data-dsh-layout-nav=strip] button[aria-label]>span:not([aria-hidden=true]){display:none}
  .dshl-page{box-sizing:border-box;flex:1 1 auto;min-height:0;overflow:auto;padding:36px 32px 48px;color:var(--dsw-alias-label-primary)}
  .dshl-inner{display:flex;flex-direction:column;gap:20px;max-width:720px;margin:0 auto}
  .dshl-head{display:flex;flex-direction:column;gap:6px}
  .dshl-title{margin:0;font-size:20px;font-weight:600;line-height:28px}
  .dshl-sub{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
  .dshl-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);overflow:hidden}
  .dshl-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
  .dshl-card-title{font-size:13px;font-weight:600}
  .dshl-card-hint{font-size:12px;color:var(--dsw-alias-label-secondary)}
  .dshl-list{list-style:none;margin:0;padding:0}
  .dshl-row{box-sizing:border-box;display:flex;align-items:center;gap:10px;min-height:52px;padding:10px 16px}
  .dshl-row+.dshl-row{border-top:1px solid var(--dsw-alias-border-l2)}
  .dshl-row[data-state=hidden] .dshl-name{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary));text-decoration:line-through}
  .dshl-row[data-state=folded] .dshl-name{color:var(--dsw-alias-label-secondary)}
  .dshl-grip{display:inline-flex;flex:none;color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-secondary));opacity:.7}
  .dshl-name{flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dshl-tag{flex:none;border:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;padding:0 6px}
  .dshl-seg{display:inline-flex;flex:none;overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm)}
  .dshl-seg-btn{border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:26px;padding:0 10px;cursor:pointer}
  .dshl-seg-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dshl-seg-btn.dshl-seg-on{background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary);font-weight:600}
  .dshl-seg-btn:focus-visible,.dshl-move-btn:focus-visible,.dshl-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
  .dshl-move{display:inline-flex;flex:none;gap:2px}
  .dshl-move-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
  .dshl-move-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
  .dshl-move-btn:disabled{opacity:.35;cursor:default}
  .dshl-empty{margin:0;padding:20px 16px;font-size:13px;color:var(--dsw-alias-label-secondary)}
  .dshl-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  .dshl-btn{height:30px;padding:0 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer}
  .dshl-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dshl-note{font-size:12px;color:var(--dsw-alias-label-secondary)}
  .dshl-note-inset{margin:0;padding:0 16px 14px;line-height:18px}
  .dshl-menu-group{padding:6px 10px 2px;font-size:11px;color:var(--dsw-alias-label-secondary)}
  .dshl-menu-item{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;text-align:left;cursor:pointer}
  .dshl-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
  .dshl-menu-glyph{display:inline-flex;flex:none;color:var(--dsw-alias-label-secondary)}
  .dshl-menu-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  @media (prefers-reduced-motion:reduce){.dshl-seg-btn,.dshl-move-btn,.dshl-btn,.dshl-menu-item{transition:none}}
  `

  function ensureStyles() {
    if (typeof document !== 'object' || document === null) return () => {}
    const selector = `style[data-plugin-css="${CSS_ID}"]`
    if (document.querySelector(selector) !== null) return () => {}
    const style = document.createElement('style')
    style.setAttribute('data-plugin-css', CSS_ID)
    style.textContent = CSS
    document.head.appendChild(style)
    return () => {
      style.remove()
    }
  }

  //#endregion

  //#region icons

  function iconProps(size) {
    return {
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true',
      focusable: 'false',
    }
  }

  function LayoutIcon({ size = 16 }) {
    return h(
      'svg',
      iconProps(size),
      h('rect', {
        x: 1.75,
        y: 2.75,
        width: 12.5,
        height: 10.5,
        rx: 2,
        stroke: 'currentColor',
        strokeWidth: 1.2,
      }),
      h('path', { d: 'M6.25 2.75v10.5', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
    )
  }

  function SlidersIcon({ size = 14 }) {
    return h(
      'svg',
      iconProps(size),
      h('path', {
        d: 'M2 5h6.25M12.5 5H14M2 11h2.25M8.5 11H14',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
      }),
      h('circle', { cx: 11, cy: 5, r: 1.5, stroke: 'currentColor', strokeWidth: 1.2 }),
      h('circle', { cx: 5, cy: 11, r: 1.5, stroke: 'currentColor', strokeWidth: 1.2 }),
    )
  }

  function GripIcon() {
    const dots = [
      [4.5, 3.5],
      [9.5, 3.5],
      [4.5, 7.5],
      [9.5, 7.5],
      [4.5, 11.5],
      [9.5, 11.5],
    ]
    return h(
      'svg',
      { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' },
      dots.map(([cx, cy], index) => h('circle', { key: index, cx, cy, r: 1.1 })),
    )
  }

  function ChevronIcon({ direction = 'down' }) {
    const d = direction === 'up' ? 'M3.5 9.5 8 5l4.5 4.5' : 'M3.5 6.5 8 11l4.5-4.5'
    return h(
      'svg',
      iconProps(14),
      h('path', {
        d,
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
    )
  }

  //#endregion

  //#region components

  function useStoreSnapshot(store) {
    return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  }


  function LayoutMoreMenu({ onOpen, onDismiss, store, panelsSource, openLayout, t }) {
    const snapshot = useStoreSnapshot(store)
    const panels = useSyncExternalStore(
      panelsSource.subscribe,
      panelsSource.getSnapshot,
      panelsSource.getSnapshot,
    )
    // Read the full registry rather than the `entries` prop: the sidebar excludes
    // Plugins from that prop, and a folded Plugins entry must stay reachable.
    const folded = panels.filter((panel) => snapshot.states[panel.id] === 'folded')
    return h(
      React.Fragment,
      null,
      folded.length > 0 ? h('div', { className: 'dshl-menu-group' }, t('more.folded', { count: folded.length })) : null,
      folded.map((entry) =>
        h(
          'button',
          {
            key: entry.id,
            type: 'button',
            role: 'menuitem',
            className: 'dshl-menu-item',
            onClick: () => {
              onDismiss?.()
              onOpen?.(entry.id)
            },
          },
          h('span', { className: 'dshl-menu-glyph' }, h(LayoutIcon, { size: 14 })),
          h('span', { className: 'dshl-menu-name' }, entry.label),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'dshl-menu-item',
          onClick: () => {
            onDismiss?.()
            openLayout()
          },
        },
        h('span', { className: 'dshl-menu-glyph' }, h(SlidersIcon, { size: 14 })),
        h('span', { className: 'dshl-menu-name' }, t('menu.open')),
      ),
    )
  }

  function LayoutRow({ panel, index, total, state, onState, onMove, t }) {
    const segments = [
      ['visible', 'state.visible'],
      ['folded', 'state.folded'],
      ['hidden', 'state.hidden'],
    ]
    return h(
      'li',
      { className: 'dshl-row', 'data-state': state },
      h('span', { className: 'dshl-grip', 'aria-hidden': 'true' }, h(GripIcon)),
      h('span', { className: 'dshl-name', title: panel.label }, panel.label),
      h(
        'div',
        { className: 'dshl-seg', role: 'group', 'aria-label': panel.label },
        segments.map(([value, key]) =>
          h(
            'button',
            {
              key: value,
              type: 'button',
              className: state === value ? 'dshl-seg-btn dshl-seg-on' : 'dshl-seg-btn',
              'aria-pressed': state === value,
              onClick: () => onState(value),
            },
            t(key),
          ),
        ),
      ),
      h(
        'div',
        { className: 'dshl-move' },
        h(
          'button',
          {
            type: 'button',
            className: 'dshl-move-btn',
            disabled: index === 0,
            'aria-label': t('move.up'),
            title: t('move.up'),
            onClick: () => onMove(-1),
          },
          h(ChevronIcon, { direction: 'up' }),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dshl-move-btn',
            disabled: index === total - 1,
            'aria-label': t('move.down'),
            title: t('move.down'),
            onClick: () => onMove(1),
          },
          h(ChevronIcon, { direction: 'down' }),
        ),
      ),
    )
  }

  function LayoutPage({ store, panelsSource, extraSource, t }) {
    const snapshot = useStoreSnapshot(store)
    const panels = useSyncExternalStore(
      panelsSource.subscribe,
      panelsSource.getSnapshot,
      panelsSource.getSnapshot,
    )
    const extra = useSyncExternalStore(
      extraSource.subscribe,
      extraSource.getSnapshot,
      extraSource.getSnapshot,
    )
    const order = effectiveOrder(panels, snapshot)
    const byId = new Map(panels.map((panel) => [panel.id, panel]))
    const rows = order.map((id) => byId.get(id)).filter((panel) => panel !== undefined)
    // Only list entries that actually rendered a root in this sidebar: some
    // plugins register here but portal their content elsewhere (dsh-recent), and
    // an entry with no node in the sidebar has nothing to hide.
    const doc = typeof document === 'object' && document !== null ? document : null
    const extraRows = []
    for (const slot of EXTRA_SLOTS) {
      const items = extra[slot.key] ?? []
      if (items.length === 0) continue
      if (doc === null) {
        for (const item of items) extraRows.push({ slot, item })
        continue
      }
      const anchor = doc.querySelector(`[data-slot="${slot.key}"]`)
      const children = anchor === null ? [] : Array.from(anchor.children)
      const mapped = matchExtraChildren(children, items)
      for (const item of items) {
        if (mapped.has(item.id)) extraRows.push({ slot, item })
      }
    }

    return h(
      'div',
      { className: 'dshl-page' },
      h(
        'div',
        { className: 'dshl-inner' },
        h(
          'header',
          { className: 'dshl-head' },
          h('h1', { className: 'dshl-title' }, t('page.title')),
          h('p', { className: 'dshl-sub' }, t('page.subtitle')),
        ),
        h(
          'section',
          { className: 'dshl-card' },
          h(
            'div',
            { className: 'dshl-card-head' },
            h('span', { className: 'dshl-card-title' }, t('nav.section')),
            h(
              'span',
              { className: 'dshl-card-hint' },
              snapshot.nav === 'strip' ? t('nav.strip') : t('nav.list'),
            ),
          ),
          h(
            'div',
            { className: 'dshl-row' },
            h('span', { className: 'dshl-name' }, t('nav.arrange')),
            h(
              'div',
              { className: 'dshl-seg', role: 'group', 'aria-label': t('nav.section') },
              h(
                'button',
                {
                  type: 'button',
                  className: snapshot.nav === 'strip' ? 'dshl-seg-btn' : 'dshl-seg-btn dshl-seg-on',
                  'aria-pressed': snapshot.nav !== 'strip',
                  onClick: () => store.setNav('list'),
                },
                t('nav.list'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: snapshot.nav === 'strip' ? 'dshl-seg-btn dshl-seg-on' : 'dshl-seg-btn',
                  'aria-pressed': snapshot.nav === 'strip',
                  onClick: () => store.setNav('strip'),
                },
                t('nav.strip'),
              ),
            ),
          ),
          h('p', { className: 'dshl-note dshl-note-inset' }, t('nav.hint')),
        ),
        h(
          'section',
          { className: 'dshl-card' },
          h(
            'div',
            { className: 'dshl-card-head' },
            h('span', { className: 'dshl-card-title' }, t('page.section')),
            h('span', { className: 'dshl-card-hint' }, t('page.count', { count: rows.length })),
          ),
          rows.length === 0
            ? h('p', { className: 'dshl-empty' }, t('page.empty'))
            : h(
                'ul',
                { className: 'dshl-list' },
                rows.map((panel, index) =>
                  h(LayoutRow, {
                    key: panel.id,
                    panel,
                    index,
                    total: rows.length,
                    state: snapshot.states[panel.id] ?? 'visible',
                    onState: (state) => store.setState(panel.id, state),
                    onMove: (delta) => store.move(panel.id, delta, panels),
                    t,
                  }),
                ),
              ),
        ),
        h(
          'section',
          { className: 'dshl-card' },
          h(
            'div',
            { className: 'dshl-card-head' },
            h('span', { className: 'dshl-card-title' }, t('extra.section')),
            extraRows.length > 0
              ? h('span', { className: 'dshl-card-hint' }, t('extra.count', { count: extraRows.length }))
              : null,
          ),
          extraRows.length === 0
            ? h('p', { className: 'dshl-empty' }, t('extra.empty'))
            : h(
                'ul',
                { className: 'dshl-list' },
                extraRows.map(({ slot, item }) => {
                  const hidden = snapshot.extra?.[slot.key]?.[item.id] === 'hidden'
                  return h(
                    'li',
                    {
                      key: `${slot.key}:${item.id}`,
                      className: 'dshl-row',
                      'data-state': hidden ? 'hidden' : 'visible',
                    },
                    h('span', { className: 'dshl-name' }, item.label),
                    h('span', { className: 'dshl-tag' }, t(slot.labelKey)),
                    h(
                      'div',
                      { className: 'dshl-seg' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: hidden ? 'dshl-seg-btn' : 'dshl-seg-btn dshl-seg-on',
                          'aria-pressed': !hidden,
                          onClick: () => store.setExtra(slot.key, item.id, null),
                        },
                        t('state.visible'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: hidden ? 'dshl-seg-btn dshl-seg-on' : 'dshl-seg-btn',
                          'aria-pressed': hidden,
                          onClick: () => store.setExtra(slot.key, item.id, 'hidden'),
                        },
                        t('state.hidden'),
                      ),
                    ),
                  )
                }),
              ),
          h('p', { className: 'dshl-note dshl-note-inset' }, t('extra.hint')),
        ),
        h(
          'div',
          { className: 'dshl-actions' },
          h('button', { type: 'button', className: 'dshl-btn', onClick: () => store.reset() }, t('page.reset')),
          h('span', { className: 'dshl-note' }, t('page.footHint')),
        ),
      ),
    )
  }

  //#endregion

  //#region plugin body

  /** Required client services (cordis fiber inject). */
  const pluginInject = ['slots', 'locale']

  /**
   * Browser plugin body: register locales and styles, seat the layout choice and
   * the live panel registry, mount the document-level applier, then register the
   * settings page and the two open entry points.
   */
  function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'dsh-layout: dictionaries')
    const t = ctx.locale.bind(NS)

    const store = createStore(safeStorage())
    const panelsSource = createPanelsSource(ctx)
    const extraSource = createExtraSource(ctx)

    const openLayout = () => {
      try {
        const layout = (typeof ctx.get === 'function' ? ctx.get('layout') : undefined) ?? ctx.layout
        layout?.selectPanel(PANEL_ID)
      } catch (error) {
        console.warn('[dsh-layout] opening the layout page failed:', error)
      }
    }

    ctx.effect(() => ensureStyles(), 'dsh-layout: styles')
    ctx.effect(() => createApplier(store, panelsSource, extraSource), 'dsh-layout: sidebar applier')

    ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ store, panelsSource, extraSource }),
        },
        LayoutPage,
      ),
    )

    ctx.slots.inject('sidebar.panellist.actions', () =>
      ctx.slots.register(
        {
          name: 'sidebar.panellist.actions',
          id: 'dsh-layout.more',
          order: 100,
          locale: NS,
          inject: () => ({ store, panelsSource, openLayout }),
        },
        LayoutMoreMenu,
      ),
    )
  }

  /** Internals exposed for tests and debugging. */
  const __internals = {
    NS,
    PANEL_ID,
    STORAGE_KEY,
    CSS_ID,
    STATES,
    EXTRA_SLOTS,
    normalizeConfig,
    effectiveOrder,
    createStore,
    readPanels,
    samePanels,
    findPanelNav,
    panelRowButtons,
    matchRows,
    applyToNav,
    readStored,
    writeStored,
    readExtra,
    sameExtra,
    createExtraSource,
    applyExtra,
    matchExtraChildren,
    childNamesOf,
    childMatchesLabel,
  }

  //#endregion
  module.exports = { inject: pluginInject, apply, __internals };
  return module.exports
} })
