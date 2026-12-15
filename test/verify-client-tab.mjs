/**
 * Slot-registration guard for the client bundle.
 *
 * 0.2.4 targets DSH >= 0.3.0-rc.2. The switch UI has one entry point:
 *
 *   - one `settings.section` contribution (id mcp-switches, order 80, label
 *     MCP 开关) for the MCP-only page in Settings.
 *
 * The old 插件 → 配置开关 `plugins.tab` entry is pinned as absent. This also
 * keeps the MCP classifier, manifest wiring, and session-menu / overlay
 * registrations verified.
 *
 * It executes the real bundle inside a `vm` context with a `__ModuleLoader__`
 * shim, so a broken factory (bad require, missing export) fails here instead of
 * after a desktop restart.
 *
 *   node test/verify-client-tab.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

let failed = 0
const check = (label, ok, detail) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `  — ${detail}`}`)
  if (!ok) failed += 1
}

// --- minimal platform module faces the bundle touches at module scope -------
const reactStub = {
  // Enough of createElement to inspect the rendered element tree without a DOM.
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
  useState: () => [undefined, () => {}],
  useEffect: () => {},
  useSyncExternalStore: () => null,
  Fragment: 'Fragment'
}
const primitivesStub = { MenuItemButton: () => null }

let loaded = null
const sandbox = {
  window: {
    __ModuleLoader__: {
      load: registration => { loaded = registration }
    }
  },
  fetch: () => Promise.reject(new Error('no network in this test')),
  console
}
vm.createContext(sandbox)
// Surface the otherwise module-private classifier to this test only.
if (!source.includes('exports.apply = apply')) throw new Error('cannot instrument lib/client.js')
const instrumented = source.replace('exports.apply = apply', 'exports.__isMcpSwitch = isMcpSwitch\n    exports.apply = apply')
vm.runInContext(instrumented, sandbox, { filename: 'lib/client.js' })

check('bundle registers itself with __ModuleLoader__', loaded !== null)
check('bundle id is the package name', loaded?.id === pkg.name, `id=${JSON.stringify(loaded?.id)}`)

const exported = loaded.factory(specifier => {
  if (specifier === 'react') return reactStub
  if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
  throw new Error(`unexpected require(${JSON.stringify(specifier)})`)
})

check('factory exports apply()', typeof exported.apply === 'function')
check('factory declares client services', Array.isArray(exported.inject) && exported.inject.includes('slots'))

// --- drive apply() against a slot registry double ---------------------------
const registrations = []
const ctx = {
  slots: {
    inject: (name, callback) => {
      // DSH calls the injected callback once the slot is declared; run it now.
      const result = callback()
      return () => { try { result?.() } catch { /* ignore */ } }
    },
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    }
  },
  sessions: { refresh: () => {} },
  workspaces: { refresh: () => {} }
}
exported.apply(ctx)

const of = name => registrations.filter(entry => entry.options.name === name)

check('no longer registers a plugins.tab page', of('plugins.tab').length === 0, `found ${of('plugins.tab').length}`)

const sections = of('settings.section')
check('registers exactly one settings.section page', sections.length === 1, `found ${sections.length}`)
check('settings section id is stable ("mcp-switches")', sections[0]?.options.id === 'mcp-switches', `id=${JSON.stringify(sections[0]?.options.id)}`)
check('settings section sorts after the built-in sections (order 80)', sections[0]?.options.order === 80, `order=${sections[0]?.options.order}`)

const sectionLabel = sections[0]?.options.label
const sectionText = typeof sectionLabel === 'function' ? sectionLabel() : sectionLabel
check('settings section label is MCP 开关', sectionText === 'MCP 开关', `label=${JSON.stringify(sectionText)}`)
check('settings section renders a component', typeof sections[0]?.component === 'function')

const tree = sections[0]?.component?.()
const titleNode = tree?.props?.children?.[0]
const bodyNode = tree?.props?.children?.[1]
check('settings section renders its own h2 title', titleNode?.type === 'h2' && titleNode.props.children[0] === 'MCP 开关')
check('settings section renders SwitchesCard directly', typeof bodyNode?.type === 'function' && bodyNode.props.key === 'switches')

const isMcp = exported.__isMcpSwitch
check('MCP classifier accepts the default DBX switch',
  isMcp?.({ id: 'mcp-dbx', name: 'DBX MCP 工具', rows: ['mcp-dbx-global'], insert: '- id: mcp-dbx-global\n  name: "@deepseek-ai/dsh-mcp-client"' }) === true)
check('MCP classifier accepts underscore ids and Chinese names',
  isMcp?.({ id: 'mcp_dbx', name: 'dbx', rows: [], insert: '- id: mcp_dbx' }) === true &&
  isMcp?.({ id: 'x', name: 'MCP 服务', rows: [], insert: '- id: x' }) === true)
check('MCP classifier rejects unrelated switches',
  isMcp?.({ id: 'theme', name: '主题', rows: ['theme-dark'], insert: '- id: theme-dark\n  name: "@scope/theme"' }) === false &&
  isMcp?.({ id: 'notmcpx', name: 'Notmcpx 扩展', rows: ['notmcpx'], insert: '- id: notmcpx' }) === false)

check('session menu rows still registered', of('sidebar.workspaces.session.menu.item').length === 2,
  `found ${of('sidebar.workspaces.session.menu.item').length}`)
check('confirmation dialog still registered', of('shell.overlay').length === 1)
check('no stale 0.1.x settings card registration', of('settings.plugin.item').length === 0)
check('no removed 0.2.x settings.plugins.tab registration', of('settings.plugins.tab').length === 0)
check('registers exactly four slot contributions total', registrations.length === 4, `found ${registrations.length}`)

const inject = pkg.dsh?.client?.inject ?? []
check('client inject declares the slots and settings packages only',
  ['@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-settings']
    .every(name => inject.includes(name)) && !inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'), `inject=${JSON.stringify(inject)}`)
const provides = pkg.dshhub?.capabilities?.provides ?? []
check('manifest provides settings.section and drops all plugin-tab slots',
  provides.includes('slot:settings.section') && !provides.includes('slot:plugins.tab') && !provides.includes('slot:settings.plugins.tab'),
  `provides=${JSON.stringify(provides)}`)
check('compatibility floor is DSH 0.3.0-rc.2', pkg.dsh?.compatibility?.dsh === '>=0.3.0-rc.2', `dsh=${pkg.dsh?.compatibility?.dsh}`)

console.log(failed === 0 ? '\nclient tab registration OK' : `\n${failed} check(s) failed`)
if (failed > 0) process.exit(1)
