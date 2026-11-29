/**
 * Client half of dsh-wayland-control: a Settings section with the one
 * switch that lets the agent touch this desktop. The host stores the state;
 * the MCP server refuses every tool call while it is off.
 */
window.__ModuleLoader__.load({
  id: 'dsh-wayland-control',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const API = '/wayland-control/gate'

    const S = {
      root: { maxWidth: 620, display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13, color: 'var(--dsw-alias-label-primary)' },
      card: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 },
      title: { fontSize: 13, fontWeight: 600 },
      hint: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' },
      row: { display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between' },
      left: { display: 'flex', flexDirection: 'column', gap: 4 },
      label: { fontSize: 14, fontWeight: 600 },
      balance: { fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--dsw-alias-label-tertiary)' },
      switch: {
        position: 'relative', flex: '0 0 auto', width: 48, height: 28, borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l2)', cursor: 'pointer', padding: 0,
        background: 'var(--dsw-alias-bg-layer-3)', transition: 'background .15s ease',
      },
      switchOn: { background: 'var(--dsw-alias-state-business-primary, #3964fe)', borderColor: 'var(--dsw-alias-state-business-primary, #3964fe)' },
      knob: {
        position: 'absolute', top: 3, left: 3, width: 20, height: 20, borderRadius: '50%',
        background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.35)', transition: 'transform .15s ease',
      },
      knobOn: { transform: 'translateX(20px)' },
      status: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 },
      dot: { width: 7, height: 7, borderRadius: '50%', background: 'var(--dsw-alias-label-tertiary)' },
      dotOn: { background: 'var(--dsw-alias-state-business-primary, #3964fe)' },
      err: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #f85149)' },
    }

    function Panel() {
      const [state, setState] = React.useState({ loading: true, enabled: false, error: null })
      const [busy, setBusy] = React.useState(false)

      React.useEffect(() => {
        let alive = true
        fetch(API, { headers: { Accept: 'application/json' }, cache: 'no-store' })
          .then((r) => r.json())
          .then((j) => { if (alive) setState({ loading: false, enabled: j && j.enabled === true, error: null }) })
          .catch((e) => { if (alive) setState({ loading: false, enabled: false, error: String((e && e.message) || e) }) })
        return () => { alive = false }
      }, [])

      async function toggle() {
        if (busy) return
        const next = !state.enabled
        setBusy(true)
        try {
          const r = await fetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ enabled: next }),
          })
          const j = await r.json()
          if (!j || j.ok !== true) throw new Error((j && j.error) || 'request failed')
          setState({ loading: false, enabled: j.enabled === true, error: null })
        } catch (e) {
          setState((s) => Object.assign({}, s, { error: String((e && e.message) || e) }))
        } finally {
          setBusy(false)
        }
      }

      const enabled = state.enabled
      return h('div', { style: S.root },
        h('div', { style: S.card },
          h('div', { style: S.row },
            h('div', { style: S.left },
              h('div', { style: S.balance }, '电脑控制'),
              h('div', { style: S.label }, '允许 Agent 控制这台电脑'),
              h('div', { style: S.hint }, '打开后，Agent 才能截图、移动鼠标、点击、输入文字和启动程序；关闭时所有桌面工具都会被拒绝。')
            ),
            h('button', {
              type: 'button',
              role: 'switch',
              'aria-checked': enabled ? 'true' : 'false',
              'aria-label': '允许 Agent 控制这台电脑',
              disabled: busy || state.loading,
              onClick: toggle,
              style: Object.assign({}, S.switch, enabled ? S.switchOn : null, busy || state.loading ? { opacity: 0.6, cursor: 'default' } : null),
            }, h('span', { style: Object.assign({}, S.knob, enabled ? S.knobOn : null) }))
          ),
          h('div', { style: S.status },
            h('span', { style: Object.assign({}, S.dot, enabled ? S.dotOn : null) }),
            h('span', null, state.loading ? '读取中…' : (enabled ? '已开启' : '已关闭'))
          ),
          state.error ? h('div', { style: S.err }, '状态读取出错：' + state.error) : null,
          h('div', { style: S.hint }, '每次 DSH 启动都会自动回到「已关闭」，需要时再打开。')
        ),
        h('div', { style: S.hint },
          '对应工具：mcp__desktop__screenshot / click / type_text / launch_app 等。桌面控制只在本机运行，开关关闭时不会执行任何操作。'
        )
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'desktop-control', order: 28, label: '桌面控制' },
          () => h(Panel, {})
        ))
      },
    }
  },
})
