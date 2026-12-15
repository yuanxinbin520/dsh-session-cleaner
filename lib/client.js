/**
 * dsh-session-cleaner — Client half.
 *
 * Hand-written Module Loader bundle (no build step): the file in package.json's
 * "./client" export is exactly what DSH loads.
 *
 *   sidebar.workspaces.session.menu.item  -> "移动到其他工作区…" / "彻底删除会话…"
 *   shell.overlay                         -> the frame-level confirmation dialog
 *   plugins.tab                           -> "配置开关" tab on the 插件 page (Sidebar → 插件)
 *   settings.section                      -> standalone "MCP 开关" page in Settings
 *
 * Order 500/600 places both rows after the shipped Pin(100)/Rename(200)/
 * Fork(300)/Archive(400), and `separatorBefore` opens a plugin group below them.
 */
// `id` MUST be this package's exact `name` from package.json, scope included:
// DSH indexes every boot-graph row by package name and looks the factory up
// under that key, so a mismatch makes the row re-execute this same bundle and
// aborts the whole web boot ("1 entry did not activate"). Guarded by
// test/verify-client-id.mjs.
window.__ModuleLoader__.load({
  id: '@beiwen/dsh-session-cleaner',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { useState, useEffect, useSyncExternalStore } = React
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const MenuItemButton = primitives.MenuItemButton
    const h = React.createElement

    const API = '/session-cleaner/api'

    // ------------------------------------------------------------ request store
    // The dialog lives in a frame-level `shell.overlay` entry, so it outlives
    // the menu row that opened it (the row unmounts as the menu closes).
    let current = null
    let token = 0
    const listeners = new Set()
    const subscribe = listener => { listeners.add(listener); return () => { listeners.delete(listener) } }
    const getSnapshot = () => current
    const openDialog = request => {
      token += 1
      current = { ...request, token }
      for (const listener of [...listeners]) { try { listener() } catch { /* ignore */ } }
    }
    const closeDialog = () => {
      current = null
      for (const listener of [...listeners]) { try { listener() } catch { /* ignore */ } }
    }

    // ------------------------------------------------------------ host calls
    let clientCtx = null
    const request = async (path, options) => {
      const response = await fetch(API + path, options)
      let payload
      try { payload = await response.json() }
      catch { throw new Error(`接口返回了非 JSON 响应（HTTP ${response.status}）`) }
      if (!payload || payload.ok !== true) {
        const error = new Error(payload?.error || `请求失败（HTTP ${response.status}）`)
        error.code = payload?.code
        throw error
      }
      return payload.result
    }
    const callApi = (path, body) => request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {})
    })
    const refreshLists = () => {
      try { clientCtx?.sessions?.refresh?.() } catch { /* ignore */ }
      try { clientCtx?.workspaces?.refresh?.() } catch { /* ignore */ }
    }

    // ------------------------------------------------------------ menu rows
    const useDismiss = useMenuOpenState => {
      const hook = typeof useMenuOpenState === 'function' ? useMenuOpenState : null
      if (hook === null) return () => {}
      const [, setMenuOpen] = hook()
      return () => { try { setMenuOpen(false) } catch { /* ignore */ } }
    }

    const MoveRow = ({ sessionId, displayTitle, useMenuOpenState }) => {
      const dismiss = useDismiss(useMenuOpenState)
      return h(MenuItemButton, {
        separatorBefore: true,
        onSelect: () => { dismiss(); openDialog({ kind: 'move', sessionId, displayTitle }) }
      }, '移动到其他工作区…')
    }

    const DeleteRow = ({ sessionId, displayTitle, useMenuOpenState }) => {
      const dismiss = useDismiss(useMenuOpenState)
      return h(MenuItemButton, {
        onSelect: () => { dismiss(); openDialog({ kind: 'delete', sessionId, displayTitle }) }
      }, '彻底删除会话…')
    }

    // ------------------------------------------------------------ dialog pieces
    const overlayStyle = {
      position: 'fixed', inset: 0, zIndex: 3000, display: 'flex',
      alignItems: 'center', justifyContent: 'center', background: 'rgba(0, 0, 0, 0.45)'
    }
    const panelStyle = {
      width: 'min(520px, calc(100vw - 48px))', maxHeight: 'calc(100vh - 96px)', overflow: 'auto',
      background: 'var(--dsw-alias-bg-overlay, #1f1f1f)', color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.12))', borderRadius: 12,
      padding: '18px 20px', boxShadow: '0 16px 48px rgba(0, 0, 0, 0.45)', fontSize: 13, lineHeight: 1.6
    }
    const buttonStyle = (variant, disabled) => ({
      height: 30, padding: '0 14px', borderRadius: 8, fontSize: 13, cursor: disabled ? 'default' : 'pointer',
      border: '1px solid ' + (variant === 'danger'
        ? 'var(--dsw-alias-state-error-primary, #e5534b)'
        : 'var(--dsw-alias-border-l1, rgba(255,255,255,.14))'),
      background: variant === 'danger'
        ? 'var(--dsw-alias-state-error-primary, #e5534b)'
        : 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.06))',
      color: variant === 'danger' ? '#fff' : 'var(--dsw-alias-label-primary)',
      opacity: disabled ? 0.55 : 1
    })
    const noteStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }
    const errorStyle = { color: 'var(--dsw-alias-state-error-primary, #e5534b)', fontSize: 12, whiteSpace: 'pre-wrap' }
    const listStyle = { margin: '8px 0 0', paddingLeft: 18, color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }
    const optionStyle = selected => ({
      display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, cursor: 'pointer',
      background: selected ? 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.08))' : 'transparent'
    })
    const footerStyle = { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }

    const Dialog = ({ dialog }) => {
      const [phase, setPhase] = useState('confirm')
      const [error, setError] = useState(null)
      const [result, setResult] = useState(null)
      const [workspaces, setWorkspaces] = useState(null)
      const [fromWorkspaceId, setFromWorkspaceId] = useState(null)
      const [targetId, setTargetId] = useState(null)
      const busy = phase === 'busy'
      const close = () => { if (!busy) closeDialog() }

      useEffect(() => {
        if (dialog.kind !== 'move') return undefined
        let alive = true
        request(`/workspaces?sessionId=${encodeURIComponent(dialog.sessionId)}`)
          .then(value => {
            if (!alive) return
            setWorkspaces(value?.workspaces ?? [])
            setFromWorkspaceId(value?.currentWorkspaceId ?? null)
          })
          .catch(caught => { if (alive) setError(caught.message) })
        return () => { alive = false }
      }, [dialog])

      useEffect(() => {
        const onKeyDown = event => { if (event.key === 'Escape') close() }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      })

      const runMove = async () => {
        if (targetId === null) return
        setPhase('busy'); setError(null)
        try {
          const value = await callApi('/move', { sessionId: dialog.sessionId, targetWorkspaceId: targetId })
          setResult(value)
          setPhase('done')
          refreshLists()
        } catch (caught) { setError(caught.message); setPhase('confirm') }
      }
      const runDelete = async () => {
        setPhase('busy'); setError(null)
        try {
          const value = await callApi('/delete', { sessionId: dialog.sessionId })
          setResult(value)
          setPhase('done')
          refreshLists()
        } catch (caught) { setError(caught.message); setPhase('confirm') }
      }

      const title = dialog.kind === 'delete' ? '彻底删除会话' : '移动到其他工作区'
      const body = []

      if (phase === 'done') {
        if (dialog.kind === 'delete') {
          body.push(h('p', { key: 'done', style: { margin: 0 } }, '会话已彻底删除。'))
          const removed = result?.artifactRemoved
          body.push(h('ul', { key: 'detail', style: listStyle },
            h('li', { key: 'log' }, removed ? `会话日志目录：${removed}` : '会话日志：磁盘上已无记录'),
            h('li', { key: 'gen' }, `日志代次：${result?.generationsRemoved?.length ?? 0} 个`),
            h('li', { key: 'ws' }, `已从 ${result?.detachedFromWorkspaces?.length ?? 0} 个工作区移除`),
            h('li', { key: 'flag' }, `归档标记：${result?.unarchived ? '已清理' : '无'}；收藏标记：${result?.unpinned ? '已清理' : '无'}`),
            h('li', { key: 'cache' },
              `投影缓存：${result?.projectionCache?.recordFiles?.length ?? 0} 个文件` +
              (result?.projectionCache?.aggregateRowPruned ? '，聚合记录 1 行' : ''))
          ))
          if (result?.warnings?.length) {
            body.push(h('p', { key: 'warn', style: errorStyle }, '警告：\n' + result.warnings.join('\n')))
          }
        } else if (result?.moved === false) {
          body.push(h('p', { key: 'done', style: { margin: 0 } }, result.message ?? '会话已属于目标工作区。'))
        } else {
          body.push(h('p', { key: 'done', style: { margin: 0 } }, `已移动到「${result?.toWorkspaceTitle ?? ''}」。`))
          body.push(h('p', { key: 'detail', style: noteStyle },
            `原路径：${result?.artifactFrom ?? ''}\n新路径：${result?.artifactTo ?? ''}`))
        }
        return h('div', { style: overlayStyle, onClick: close },
          h('div', { style: panelStyle, onClick: event => event.stopPropagation() },
            h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 10 } }, title),
            ...body,
            h('div', { style: footerStyle }, h('button', { type: 'button', style: buttonStyle('plain', false), onClick: close }, '完成'))
          ))
      }

      if (dialog.kind === 'delete') {
        body.push(h('p', { key: 'desc', style: { margin: 0 } },
          '将永久删除「', h('strong', { key: 't' }, dialog.displayTitle || dialog.sessionId), '」，此操作不可恢复。'))
        body.push(h('ul', { key: 'items', style: listStyle },
          h('li', { key: 'log' }, '会话日志文件（全部代次与临时文件）'),
          h('li', { key: 'ws' }, '工作区归属、归档与收藏标记'),
          h('li', { key: 'cache' }, '投影缓存等派生数据')
        ))
      } else {
        body.push(h('p', { key: 'desc', style: { margin: 0 } },
          '把「', h('strong', { key: 't' }, dialog.displayTitle || dialog.sessionId), '」移动到：'))
        if (workspaces === null && error === null) {
          body.push(h('p', { key: 'loading', style: noteStyle }, '正在读取工作区列表…'))
        } else if (workspaces !== null) {
          const options = workspaces.filter(workspace => workspace.id !== fromWorkspaceId)
          if (options.length === 0) {
            body.push(h('p', { key: 'empty', style: noteStyle }, '没有其他工作区可移动。'))
          } else {
            const rows = options.map(workspace => h('label', {
              key: workspace.id,
              style: optionStyle(targetId === workspace.id)
            },
            h('input', {
              type: 'radio',
              name: 'dsh-session-cleaner-target',
              checked: targetId === workspace.id,
              onChange: () => setTargetId(workspace.id)
            }),
            h('span', { key: 'label' }, workspace.title),
            h('span', { key: 'path', style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 } }, workspace.path)
            ))
            body.push(h('div', {
              key: 'options',
              style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }
            }, ...rows))
          }
        }
        body.push(h('p', { key: 'note', style: noteStyle },
          '移动会重写会话日志里的工作目录并迁移文件，历史记录保持不变。'))
      }

      if (error !== null) body.push(h('p', { key: 'error', style: errorStyle }, error))

      const confirmDisabled = busy || (dialog.kind === 'move' && targetId === null)
      return h('div', { style: overlayStyle, onClick: close },
        h('div', { style: panelStyle, onClick: event => event.stopPropagation() },
          h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 10 } }, title),
          ...body,
          h('div', { style: footerStyle },
            h('button', { type: 'button', style: buttonStyle('plain', busy), onClick: close }, '取消'),
            h('button', {
              type: 'button',
              style: buttonStyle(dialog.kind === 'delete' ? 'danger' : 'plain', confirmDisabled),
              disabled: confirmDisabled,
              onClick: dialog.kind === 'delete' ? runDelete : runMove
            }, busy ? '处理中…' : (dialog.kind === 'delete' ? '彻底删除' : '移动'))
          )
        ))
    }

    const DialogHost = () => {
      const dialog = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      if (dialog === null) return null
      return h(Dialog, { key: dialog.token, dialog })
    }

    // ------------------------------------------------------------ config switches
    // Two entries over the same switch store:
    //   设置 → 「MCP 开关」        a focused settings.section page with only MCP switches
    //   侧栏 → 插件 → 「配置开关」  the full plugins.tab page (add / edit / delete anything)
    // 0.3.0 replaced the old `settings.plugins.tab` under 设置 → 内置插件 with
    // `plugins.tab` for contributed tabs. Everything edited here is the user
    // patch layer, so both pages talk to the same same-origin route as the menu
    // rows do — no new transport, no client-side document.
    const SWITCHES_NS = 'config-switches'
    const MCP_SECTION_NS = 'mcp-switches'
    const isMcpSwitch = item => /(?:^|[^a-z0-9])mcp(?:[^a-z0-9]|$)/i.test([
      item.id, item.name,
      ...(Array.isArray(item.rows) ? item.rows : []),
      item.insert
    ].filter(Boolean).join('\n'))

    const badgeStyle = enabled => ({
      fontSize: 11, lineHeight: '18px', padding: '0 8px', borderRadius: 999, whiteSpace: 'nowrap',
      background: enabled
        ? 'var(--dsw-alias-state-success-primary, #2ea043)'
        : 'var(--dsw-alias-bg-layer-3, rgba(255,255,255,.12))',
      color: enabled ? '#fff' : 'var(--dsw-alias-label-secondary)'
    })
    const cardRowStyle = {
      border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.1))',
      borderRadius: 10, padding: '10px 12px', marginTop: 8
    }
    const linkStyle = {
      padding: 0, border: 'none', background: 'transparent', fontSize: 11, cursor: 'pointer',
      color: 'var(--dsw-alias-brand-primary, #4d9fff)'
    }
    const inputStyle = {
      width: '100%', boxSizing: 'border-box', padding: '6px 8px', borderRadius: 8, fontSize: 12,
      background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.06))',
      color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,.14))'
    }
    const preStyle = {
      margin: '6px 0 0', padding: 8, borderRadius: 8, fontSize: 11, overflow: 'auto', maxHeight: 240,
      background: 'var(--dsw-alias-bg-layer-3, rgba(255,255,255,.06))',
      color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre'
    }

    const SwitchRow = ({ item, busy, onToggle, onRemove, onUpdate }) => {
      const [open, setOpen] = useState(false)
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState({ name: item.name, description: item.description ?? '', insert: item.insert })
      const [saving, setSaving] = useState(false)
      const [editError, setEditError] = useState(null)
      const startEdit = () => {
        setDraft({ name: item.name, description: item.description ?? '', insert: item.insert })
        setEditError(null)
        setEditing(true)
      }
      const saveEdit = async () => {
        setSaving(true); setEditError(null)
        try {
          await onUpdate(item, {
            name: draft.name.trim(),
            description: draft.description.trim(),
            insert: draft.insert.replace(/\r\n/g, '\n')
          })
          setEditing(false)
        } catch (caught) { setEditError(caught.message) } finally { setSaving(false) }
      }
      return h('div', { style: cardRowStyle },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, item.name),
            item.description ? h('div', { style: { ...noteStyle, marginTop: 2 } }, item.description) : null),
          h('span', { style: badgeStyle(item.enabled) }, item.enabled ? '已开启' : '已关闭'),
          h('button', {
            type: 'button',
            style: buttonStyle('plain', busy),
            disabled: busy,
            onClick: () => onToggle(item)
          }, busy ? '处理中…' : (item.enabled ? '关闭' : '开启'))),
        h('div', { style: { display: 'flex', gap: 12, marginTop: 6 } },
          h('button', { type: 'button', style: linkStyle, onClick: () => setOpen(!open) }, open ? '收起片段' : '查看片段'),
          h('button', { type: 'button', style: linkStyle, onClick: editing ? () => setEditing(false) : startEdit }, editing ? '取消编辑' : '编辑'),
          h('button', { type: 'button', style: linkStyle, onClick: () => onRemove(item) }, '删除')),
        editing
          ? h('div', { style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 } },
              h('label', { style: { fontSize: 12 } }, '名称',
                h('input', {
                  style: { ...inputStyle, marginTop: 4 },
                  value: draft.name,
                  onChange: event => setDraft({ ...draft, name: event.target.value })
                })),
              h('label', { style: { fontSize: 12 } }, '说明（可留空）',
                h('input', {
                  style: { ...inputStyle, marginTop: 4 },
                  value: draft.description,
                  onChange: event => setDraft({ ...draft, description: event.target.value })
                })),
              h('label', { style: { fontSize: 12 } }, '片段（YAML 列表项；每段必须有 id）',
                h('textarea', {
                  style: { ...inputStyle, marginTop: 4, minHeight: 120, fontFamily: 'ui-monospace, monospace' },
                  value: draft.insert,
                  onChange: event => setDraft({ ...draft, insert: event.target.value })
                })),
              editError !== null ? h('p', { key: 'edit-error', style: errorStyle }, editError) : null,
              h('div', { key: 'edit-save' },
                h('button', {
                  type: 'button',
                  style: buttonStyle('plain', saving),
                  disabled: saving,
                  onClick: saveEdit
                }, saving ? '保存中…' : '保存并热加载')))
          : null,
        open && !editing ? h('pre', { style: preStyle }, item.insert) : null,
        Array.isArray(item.rows) && item.rows.length > 0
          ? h('div', { style: { ...noteStyle, marginTop: 6 } }, `开关行：${item.rows.join('、')}`)
          : null)
    }

    const SwitchesCard = ({ mcpOnly = false } = {}) => {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [busyId, setBusyId] = useState(null)
      const [adding, setAdding] = useState(false)
      const [form, setForm] = useState({ name: '', id: '', description: '', insert: '' })
      const [formError, setFormError] = useState(null)

      const load = () => {
        request('/switches')
          .then(value => { setData(value); setError(null) })
          .catch(caught => setError(caught.message))
      }
      useEffect(() => { load() }, [])

      const toggle = async item => {
        setBusyId(item.id); setError(null)
        try {
          await callApi('/switches/toggle', { id: item.id, enabled: !item.enabled })
          load()
        } catch (caught) { setError(caught.message) } finally { setBusyId(null) }
      }
      const remove = async item => {
        if (typeof window !== 'undefined' && !window.confirm(`删除开关「${item.name}」？它会从补丁文件里移除对应片段。`)) return
        setBusyId(item.id); setError(null)
        try {
          await callApi('/switches/remove', { id: item.id })
          load()
        } catch (caught) { setError(caught.message) } finally { setBusyId(null) }
      }
      const update = async (item, patch) => {
        setBusyId(item.id); setError(null)
        try {
          await callApi('/switches/update', { id: item.id, ...patch })
          load()
        } catch (caught) { setError(caught.message); throw caught } finally { setBusyId(null) }
      }
      const save = async () => {
        setFormError(null)
        try {
          await callApi('/switches/add', {
            id: form.id.trim(),
            name: form.name.trim(),
            description: form.description.trim(),
            insert: form.insert.replace(/\r\n/g, '\n')
          })
          setForm({ name: '', id: '', description: '', insert: '' })
          setAdding(false)
          load()
        } catch (caught) { setFormError(caught.message) }
      }

      const switches = (data?.switches ?? []).filter(item => !mcpOnly || isMcpSwitch(item))
      const body = []
      body.push(h('div', { key: 'intro', style: { fontSize: 12, lineHeight: 1.6 } },
        mcpOnly
          ? '这里只列出 MCP 相关的配置开关。开启或关闭后会热重载，约 1 秒内生效，不用重启。'
          : '每个开关是一段写进 profile 补丁层（cordis.patch.yml）的配置片段；切换后会热重载，约 1 秒内生效，不用重启。'))
      if (data !== null && !mcpOnly) {
        body.push(h('div', { key: 'target', style: { ...noteStyle, marginTop: 4 } },
          `profile：${data.profile}　文件：${data.patchPath}`))
      }
      if (error !== null) body.push(h('p', { key: 'error', style: errorStyle }, error))
      if (data === null && error === null) {
        body.push(h('p', { key: 'loading', style: noteStyle }, '正在读取开关…'))
      }
      for (const item of switches) {
        body.push(h(SwitchRow, {
          key: item.id,
          item,
          busy: busyId === item.id,
          onToggle: toggle,
          onRemove: remove,
          onUpdate: update
        }))
      }
      if (data !== null && switches.length === 0) {
        body.push(h('p', { key: 'empty', style: noteStyle },
          mcpOnly ? '还没有 MCP 相关的开关。可在「插件 → 配置开关」中新增。' : '还没有开关。'))
      }
      if (!mcpOnly) {
        body.push(h('div', { key: 'actions', style: { marginTop: 12 } },
          h('button', {
            type: 'button',
            style: buttonStyle('plain', false),
            onClick: () => { setAdding(!adding); setFormError(null) }
          }, adding ? '取消新增' : '新增开关')))
      }
      if (!mcpOnly && adding) {
        body.push(h('div', { key: 'form', style: { marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 } },
          h('label', { style: { fontSize: 12 } }, '名称',
            h('input', {
              style: { ...inputStyle, marginTop: 4 },
              value: form.name,
              placeholder: '例如：DBX MCP 工具',
              onChange: event => setForm({ ...form, name: event.target.value })
            })),
          h('label', { style: { fontSize: 12 } }, 'id（可留空，自动生成；小写字母、数字、连字符）',
            h('input', {
              style: { ...inputStyle, marginTop: 4 },
              value: form.id,
              placeholder: 'mcp-dbx',
              onChange: event => setForm({ ...form, id: event.target.value })
            })),
          h('label', { style: { fontSize: 12 } }, '说明（可留空）',
            h('input', {
              style: { ...inputStyle, marginTop: 4 },
              value: form.description,
              onChange: event => setForm({ ...form, description: event.target.value })
            })),
          h('label', { style: { fontSize: 12 } }, '片段（YAML 列表项，第一行以 "- " 开头，续行缩进；每段必须有 id）',
            h('textarea', {
              style: { ...inputStyle, marginTop: 4, minHeight: 120, fontFamily: 'ui-monospace, monospace' },
              value: form.insert,
              placeholder: '- id: my-plugin\n  name: "@scope/my-plugin"',
              onChange: event => setForm({ ...form, insert: event.target.value })
            })),
          formError !== null ? h('p', { key: 'form-error', style: errorStyle }, formError) : null,
          h('div', { key: 'save' },
            h('button', { type: 'button', style: buttonStyle('plain', false), onClick: save }, '保存并热加载'))))
      }
      return h('div', null, ...body)
    }

    // The Settings shell renders a section next to a shared 824×800 page layout;
    // mirror its title treatment (18px/28px, weight 500) so this page sits beside
    // the built-in sections naturally. SwitchRow keeps its own content contract.
    const settingsSectionStyle = {
      display: 'flex', flexDirection: 'column', gap: 28, width: '100%', minWidth: 0, padding: '8px 0',
      color: 'var(--dsw-alias-label-primary)'
    }
    const settingsTitleStyle = { margin: '0 0 -4px', fontSize: 18, lineHeight: '28px', fontWeight: 500 }
    const McpSettingsSection = () => h('div', { style: settingsSectionStyle },
      h('h2', { key: 'title', style: settingsTitleStyle }, 'MCP 开关'),
      h(SwitchesCard, { key: 'switches', mcpOnly: true }))

    // ------------------------------------------------------------ plugin
    const apply = ctx => {
      clientCtx = ctx
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.menu.item',
        id: 'session-cleaner.move',
        order: 500
      }, MoveRow))
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.menu.item',
        id: 'session-cleaner.delete',
        order: 600
      }, DeleteRow))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'session-cleaner.dialog',
        order: 1000
      }, DialogHost))
      // 0.3.0 removed 设置 → 内置插件 and its `settings.plugins.tab` slot. The
      // Plugins page (Sidebar → 插件) now declares `plugins.tab` for contributed
      // tabs after its own 「已安装」 tab; the page draws the tab chrome and mounts
      // the selected entry. Same id/order/label, new slot name.
      ctx.slots.inject('plugins.tab', () => ctx.slots.register({
        name: 'plugins.tab',
        id: SWITCHES_NS,
        order: 70,
        label: () => '配置开关',
        inject: () => ({})
      }, SwitchesCard))
      // A standalone Settings section: 设置 → 「MCP 开关」. The shell projects
      // every settings.section entry into its left navigation (label may be a
      // locale-following thunk); order 80 keeps it after the built-in sections.
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: MCP_SECTION_NS,
        order: 80,
        label: () => 'MCP 开关'
      }, McpSettingsSection))
    }

    exports.apply = apply
    exports.inject = ['slots', 'sessions', 'workspaces']
    return module.exports
  }
})
