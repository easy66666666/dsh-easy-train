// LightDL SwanLab sidebar entry + main panel (browser half).
// Registered into the host's official slots:
//   - `sidebar.panellist` (list, root scope): fixed left-navigation row with icon + label
//   - `main` (keyed, root scope, key = 'lightdl-swanlab'): full main-column panel embedding the SwanLab page
// Constraints from DSH UI practices:
//   - only require baseline React modules; never require other Harness client packages
//   - theme with --dsw-alias-* tokens; locale via ctx.locale + slot `locale` option (t prop)
//   - all resources registered in apply() via ctx.effect / ctx.slots.inject (auto-disposed on unload)

window.__ModuleLoader__.load({
  id: '@easy66666666/dsh-easy-train',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const NS = 'lightdlSwanlab'
    const PANEL_KEY = 'lightdl-swanlab'
    const API_PATH = '/dsh-easy-train/api/dashboard'

    const zh = {
      panel: 'SwanLab',
      title: 'SwanLab 训练看板',
      openExternal: '新窗口打开',
      refresh: '刷新看板',
      settings: '目录 / 端口',
      loading: '正在检测本地 SwanLab 看板…',
      starting: '正在启动 SwanLab 看板，首次启动可能需要十几秒…',
      notRunning: '本地看板尚未运行',
      notRunningHint: '选择一个包含 swanlog/ 的实验目录后点击启动；也可以先在会话里完成一轮 lightdl_trial 训练。',
      experimentDir: '实验目录（含 swanlog/）',
      customDirPlaceholder: '或输入实验目录绝对路径，如 /path/to/experiment',
      portLabel: '端口',
      start: '启动看板',
      recheck: '重新检测',
      startFailed: '看板启动失败',
      reuseHint: '若端口已有运行中的看板服务，会直接复用该服务。修改实验目录请同时换一个未占用的端口。',
      autoStartHint: '提示：在会话中调用 lightdl_dashboard 或点击左侧「SwanLab」后启动，都可以打开同一个离线看板。',
    }
    const en = {
      panel: 'SwanLab',
      title: 'SwanLab Training Dashboard',
      openExternal: 'Open in new tab',
      refresh: 'Reload dashboard',
      settings: 'Folder / Port',
      loading: 'Checking local SwanLab dashboard…',
      starting: 'Starting SwanLab dashboard; first launch may take ~15s…',
      notRunning: 'Local dashboard is not running',
      notRunningHint: 'Pick an experiment folder containing swanlog/ and start it, or run a lightdl_trial first.',
      experimentDir: 'Experiment folder (contains swanlog/)',
      customDirPlaceholder: 'Or enter absolute folder path, e.g. /path/to/experiment',
      portLabel: 'Port',
      start: 'Start dashboard',
      recheck: 'Check again',
      startFailed: 'Failed to start dashboard',
      reuseHint: 'If a dashboard is already listening on the port, it is reused. Use a different port for another folder.',
      autoStartHint: 'Tip: you can also open this dashboard from the lightdl_dashboard tool or the left sidebar.',
    }

    function SwanLabIcon(props) {
      const size = (props && props.size) || 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block' },
      },
      h('path', { d: 'M3.5 3.5v17h17' }),
      h('path', { d: 'M7.5 14.5l3.5-4 3 2.5 4.5-6' }))
    }

    const cssText = [
      '.lightdl-swan-panel{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#111)}',
      '.lightdl-swan-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));background:var(--dsw-alias-bg-layer-1,#fafafa);flex:none;min-height:44px;box-sizing:border-box}',
      '.lightdl-swan-title-wrap{display:flex;align-items:center;gap:8px;min-width:0}',
      '.lightdl-swan-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#111);white-space:nowrap}',
      '.lightdl-swan-url{font-size:12px;color:var(--dsw-alias-label-tertiary,#888);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.lightdl-swan-actions{display:flex;align-items:center;gap:6px;flex:none}',
      '.lightdl-swan-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25));background:var(--dsw-alias-button-tool-bar-fill,transparent);color:var(--dsw-alias-label-primary,#222);font-size:12px;line-height:1.4;padding:4px 10px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;text-decoration:none;font-family:inherit}',
      '.lightdl-swan-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}',
      '.lightdl-swan-btn:disabled{opacity:.55;cursor:default}',
      '.lightdl-swan-btn-primary{background:var(--dsw-alias-button-primary-fill,#1677ff);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}',
      '.lightdl-swan-btn-primary:hover{background:var(--dsw-alias-button-primary-hover,#0958d9)}',
      '.lightdl-swan-dot{width:7px;height:7px;border-radius:50%;flex:none}',
      '.lightdl-swan-settings{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));background:var(--dsw-alias-bg-base,#fff);flex:none}',
      '.lightdl-swan-select,.lightdl-swan-input{font-family:inherit;font-size:12px;color:var(--dsw-alias-label-primary,#222);background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));border-radius:6px;padding:5px 8px;box-sizing:border-box}',
      '.lightdl-swan-select{min-width:240px;max-width:420px}',
      '.lightdl-swan-input-dir{flex:1;min-width:220px}',
      '.lightdl-swan-input-port{width:78px}',
      '.lightdl-swan-body{position:relative;flex:1;min-height:0;display:flex}',
      '.lightdl-swan-iframe{border:0;width:100%;height:100%;flex:1;background:#fff}',
      '.lightdl-swan-state{margin:auto;max-width:560px;padding:28px 32px;display:flex;flex-direction:column;gap:12px;align-items:flex-start;background:var(--dsw-alias-bg-layer-1,#fafafa);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:12px}',
      '.lightdl-swan-state-title{font-size:15px;font-weight:600;margin:0}',
      '.lightdl-swan-state-text{font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary,#555);margin:0}',
      '.lightdl-swan-error{max-height:180px;overflow:auto;width:100%;box-sizing:border-box;padding:10px;border-radius:6px;background:rgba(220,38,38,.08);color:var(--dsw-alias-state-error-primary,#dc2626);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all;margin:0}',
      '.lightdl-swan-bar{width:100%;height:4px;border-radius:2px;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.15));position:relative}',
      '.lightdl-swan-bar::after{content:"";position:absolute;top:0;bottom:0;width:38%;border-radius:2px;background:var(--dsw-alias-brand-primary,#1677ff);animation:lightdl-swan-slide 1.2s ease-in-out infinite}',
      '@keyframes lightdl-swan-slide{0%{left:-38%}100%{left:100%}}',
    ].join('\n')

    async function readJson(res) {
      const text = await res.text()
      try { return JSON.parse(text) } catch (_) { return { ok: false, error: text || ('HTTP ' + res.status) } }
    }

    function SwanLabPanel(props) {
      const t = props.t
      const [phase, setPhase] = useState('loading') // loading | ready | stopped | starting | error
      const [url, setUrl] = useState('')
      const [port, setPort] = useState('5092')
      const [candidates, setCandidates] = useState([])
      const [selectedCwd, setSelectedCwd] = useState('')
      const [customCwd, setCustomCwd] = useState('')
      const [errorMsg, setErrorMsg] = useState('')
      const [showSettings, setShowSettings] = useState(false)
      const [reloadKey, setReloadKey] = useState(0)

      const checkStatus = useCallback(async () => {
        setPhase(prev => (prev === 'ready' ? prev : 'loading'))
        try {
          const data = await readJson(await fetch(API_PATH, { credentials: 'same-origin' }))
          if (Array.isArray(data.candidates)) {
            setCandidates(data.candidates)
            setSelectedCwd(prev => prev || (data.candidates[0] && data.candidates[0].cwd) || '')
          }
          if (data.port) setPort(String(data.port))
          if (data.running && data.url) {
            setUrl(data.url)
            setErrorMsg('')
            setPhase('ready')
          } else {
            setPhase(prev => (prev === 'ready' && url ? 'ready' : 'stopped'))
          }
        } catch (err) {
          setPhase('error')
          setErrorMsg(String((err && err.message) || err))
        }
      }, [])

      useEffect(() => {
        let alive = true
        ;(async () => {
          try {
            const data = await readJson(await fetch(API_PATH, { credentials: 'same-origin' }))
            if (!alive) return
            if (Array.isArray(data.candidates)) {
              setCandidates(data.candidates)
              if (data.candidates.length > 0) setSelectedCwd(data.candidates[0].cwd)
            }
            if (data.port) setPort(String(data.port))
            if (data.running && data.url) {
              setUrl(data.url)
              setPhase('ready')
            } else {
              setPhase('stopped')
            }
          } catch (err) {
            if (!alive) return
            setPhase('error')
            setErrorMsg(String((err && err.message) || err))
          }
        })()
        return () => { alive = false }
      }, [])

      const startDashboard = async () => {
        setPhase('starting')
        setErrorMsg('')
        try {
          const chosen = (customCwd || '').trim() || selectedCwd || ''
          const portNum = Number(port) || 5092
          const data = await readJson(await fetch(API_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cwd: chosen || undefined, port: portNum }),
          }))
          if (data.ok && data.url) {
            setUrl(data.url)
            setReloadKey(k => k + 1)
            setShowSettings(false)
            setPhase('ready')
          } else {
            setErrorMsg(data.error || String(data.message || ''))
            setPhase('error')
          }
        } catch (err) {
          setErrorMsg(String((err && err.message) || err))
          setPhase('error')
        }
      }

      const dotColor = phase === 'ready'
        ? 'var(--dsw-alias-state-success-primary,#16a34a)'
        : (phase === 'error' ? 'var(--dsw-alias-state-error-primary,#dc2626)' : 'var(--dsw-alias-state-warn-primary,#d97706)')

      const dirPicker = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, width: '100%' } },
        candidates.length > 0 && h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#666)' } }, t('experimentDir')),
          h('select', {
            className: 'lightdl-swan-select', value: selectedCwd,
            onChange: e => setSelectedCwd(e.target.value),
          }, candidates.map(c => h('option', { key: c.cwd, value: c.cwd }, c.cwd))),
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('input', {
            className: 'lightdl-swan-input lightdl-swan-input-dir',
            value: customCwd,
            placeholder: t('customDirPlaceholder'),
            onChange: e => setCustomCwd(e.target.value),
          }),
          h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#666)' } }, t('portLabel')),
          h('input', {
            className: 'lightdl-swan-input lightdl-swan-input-port',
            value: port, inputMode: 'numeric',
            onChange: e => setPort(e.target.value.replace(/[^0-9]/g, '')),
          }),
        ),
        h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#999)' } }, t('reuseHint')),
      )

      let body
      if (phase === 'ready' && url) {
        body = h('iframe', {
          key: url + '#' + reloadKey,
          className: 'lightdl-swan-iframe',
          src: url,
          title: t('title'),
          allow: 'clipboard-read; clipboard-write; fullscreen',
        })
      } else if (phase === 'starting' || phase === 'loading') {
        body = h('div', { style: { display: 'flex', flex: 1, minHeight: 0 } },
          h('div', { className: 'lightdl-swan-state' },
            h('h3', { className: 'lightdl-swan-state-title' }, t('title')),
            h('p', { className: 'lightdl-swan-state-text' }, phase === 'starting' ? t('starting') : t('loading')),
            h('div', { className: 'lightdl-swan-bar' }),
          ),
        )
      } else {
        body = h('div', { style: { display: 'flex', flex: 1, minHeight: 0, padding: 20, boxSizing: 'border-box', overflow: 'auto' } },
          h('div', { className: 'lightdl-swan-state' },
            h('h3', { className: 'lightdl-swan-state-title' }, phase === 'error' ? t('startFailed') : t('notRunning')),
            h('p', { className: 'lightdl-swan-state-text' }, t('notRunningHint')),
            dirPicker,
            errorMsg && h('pre', { className: 'lightdl-swan-error' }, errorMsg),
            h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'button', className: 'lightdl-swan-btn lightdl-swan-btn-primary', onClick: startDashboard }, t('start')),
              h('button', { type: 'button', className: 'lightdl-swan-btn', onClick: checkStatus }, t('recheck')),
            ),
            h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#999)' } }, t('autoStartHint')),
          ),
        )
      }

      return h('div', { className: 'lightdl-swan-panel' },
        h('style', null, cssText),
        h('div', { className: 'lightdl-swan-toolbar' },
          h('div', { className: 'lightdl-swan-title-wrap' },
            h('span', { className: 'lightdl-swan-dot', style: { background: dotColor } }),
            h('span', { className: 'lightdl-swan-title' }, t('title')),
            url && phase === 'ready' && h('span', { className: 'lightdl-swan-url' }, url),
          ),
          h('div', { className: 'lightdl-swan-actions' },
            h('button', { type: 'button', className: 'lightdl-swan-btn', onClick: () => setShowSettings(s => !s) }, t('settings')),
            h('button', {
              type: 'button', className: 'lightdl-swan-btn',
              onClick: () => { if (phase === 'ready') { setReloadKey(k => k + 1); checkStatus() } else startDashboard() },
            }, t('refresh')),
            url && h('a', { className: 'lightdl-swan-btn', href: url, target: '_blank', rel: 'noopener noreferrer' }, t('openExternal')),
          ),
        ),
        showSettings && h('div', { className: 'lightdl-swan-settings' },
          dirPicker,
          h('button', { type: 'button', className: 'lightdl-swan-btn lightdl-swan-btn-primary', disabled: phase === 'starting', onClick: startDashboard }, t('start')),
        ),
        h('div', { className: 'lightdl-swan-body' }, body),
      )
    }

    function registerLocale(ctx) {
      // 每次激活生成新的字典对象引用：旧 fiber 稍后 dispose 时按引用相等判断，
      // 不会误删新 fiber 的字典（zh/en 本身在 factory 闭包内复用）。
      const dicts = { zh: { ...zh }, en: { ...en } }
      try {
        return ctx.locale.register(NS, dicts)
      } catch (err) {
        if (!/already has locale/.test(String(err && err.message))) throw err
        // 重装 / HMR 时序下旧 fiber 的字典可能尚未 dispose；LocaleRuntime.register
        // 对同名 namespace + 同语言是非幂等的，会抛错并让整条客户端同步失败。
        // 这里只清理本插件独占 namespace 的残留条目再注册；旧 fiber 的 dispose
        // 按 entries 引用相等判断，不会误删这次注册的新字典。
        const bucket = ctx.locale.dicts && ctx.locale.dicts.get(NS)
        if (bucket) for (const key of Array.from(bucket.keys())) bucket.delete(key)
        return ctx.locale.register(NS, dicts)
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => registerLocale(ctx), 'dsh-easy-train: swanlab dictionaries')
        const t = ctx.locale.bind(NS)

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_KEY,
          locale: NS,
        }, SwanLabPanel))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_KEY,
          order: 20,
          locale: NS,
          label: () => t('panel'),
        }, SwanLabIcon))
      },
    }
  },
})
