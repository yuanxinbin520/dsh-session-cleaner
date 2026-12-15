/**
 * Slot-registration guard for the client bundle.
 *
 * 0.2.3 targets DSH >= 0.3.0-rc.2, which removed 设置 → 内置插件 together with
 * the old `settings.plugins.tab` / `settings.plugin.item` slots. The switch UI
 * now has two entry points over the same store:
 *
 *   - one `plugins.tab` contribution (id config-switches, order 70, label
 *     配置开关) for the full manager on the 插件 page;
 *   - one `settings.section` contribution (id mcp-switches, order 80, label
 *     MCP 开关) for the MCP-only page in Settings.
 *
 * This pins both registrations, the MCP classifier and the manifest wiring,
 * and keeps the original session-menu / overlay registrations untouched.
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
const tabs = of('plugins.tab')

check('registers exactly one plugins.tab page', tabs.length === 1, `found ${tabs.length}`)
check('page id is stable ("config-switches")', tabs[0]?.options.id === 'config-switches', `id=${JSON.stringify(tabs[0]?.options.id)}`)
check('page sorts after the shipped inventory (order >= 10)', tabs[0]?.options.order >= 10, `order=${tabs[0]?.options.order}`)

const label = tabs[0]?.options.label
const text = typeof label === 'function' ? label() : label
check('tab label is the localized page name', text === '配置开关', `label=${JSON.stringify(text)}`)
check('page renders a component', typeof tabs[0]?.component === 'function')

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
check('settings section reuses SwitchesCard in MCP-only mode', typeof bodyNode?.type === 'function' && bodyNode.props.mcpOnly === true)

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
check('registers exactly five slot contributions total', registrations.length === 5, `found ${registrations.length}`)

const inject = pkg.dsh?.client?.inject ?? []
check('client inject declares the slots, settings and plugin-manager packages',
  ['@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-settings', '@deepseek-ai/dsh-client-ui-plugin-manager']
    .every(name => inject.includes(name)), `inject=${JSON.stringify(inject)}`)
const provides = pkg.dshhub?.capabilities?.provides ?? []
check('manifest provides the new slots and drops the removed one',
  provides.includes('slot:plugins.tab') && provides.includes('slot:settings.section') && !provides.includes('slot:settings.plugins.tab'),
  `provides=${JSON.stringify(provides)}`)
check('compatibility floor is DSH 0.3.0-rc.2', pkg.dsh?.compatibility?.dsh === '>=0.3.0-rc.2', `dsh=${pkg.dsh?.compatibility?.dsh}`)

console.log(failed === 0 ? '\nclient tab registration OK' : `\n${failed} check(s) failed`)
if (failed > 0) process.exit(1)
