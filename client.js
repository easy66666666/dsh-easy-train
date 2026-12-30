// LightDL SwanLab sidebar entry + main panel (browser half).
// Registered into the host's official slots:
//   - `sidebar.panellist` (list, root scope): fixed left-navigation row with icon + label
//   - `main` (keyed, root scope, key = 'lightdl-swanlab'): full main-column panel
//     with a left space/experiment tree and a right SwanLab dashboard (details/charts tabs).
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
    const IMPORT_API = '/dsh-easy-train/api/dashboard/import'

    const zh = {
      panel: 'SwanLab',
      title: 'SwanLab 训练看板',
      spaces: '空间 / 实验',
      search: '筛选空间或实验…',
      refreshList: '刷新列表',
      openExternal: '新窗口打开',
      refresh: '刷新看板',
      settings: '目录 / 端口',
      loading: '正在发现可用空间…',
      starting: '正在启动 SwanLab 看板，首次启动可能需要十几秒…',
      notRunning: '暂无可用实验空间',
      notRunningHint: '在当前会话里用 lightdl_setup_experiment 建实验并跑至少一轮 lightdl_trial，空间会自动出现在这里。',
      experimentDir: '实验目录（含 swanlog/）',
      customDirPlaceholder: '或输入实验目录绝对路径，如 /path/to/experiment',
      portLabel: '端口',
      start: '启动看板',
      recheck: '重新检测',
      startFailed: '看板启动失败',
      noExperiments: '尚无实验',
      noSpaces: '没有发现 LightDL 空间',
      reuseHint: '若端口已有运行中的看板服务，会直接复用该服务。修改实验目录请同时换一个未占用的端口。',
      autoStartHint: '提示：在会话中调用 lightdl_dashboard 或点击左侧「SwanLab」后启动，都可以打开同一个离线看板。',
      selectHint: '从左侧选择空间与实验，右侧显示 SwanLab 的详情、曲线等标签页。',
      importSpace: '导入空间',
      importTitle: '导入 LightDL 实验空间',
      importLevelHint: '请导入「实验空间根目录」：即 lightdl_setup_experiment 创建的那一级目录，它直接包含 config.json / harness.py / program.md / journal/results.tsv 与 swanlog/。不要选 swanlog 子目录，也不要选上层工作区目录。',
      importExample: '目录层级示例：\n<工作区>/\n  └─ <实验空间>/          ← 导入这一级\n       ├─ config.json（含 exp_id）\n       ├─ harness.py / program.md / journal/results.tsv\n       └─ swanlog/\n            └─ runs.swanlab   ← 不要选这一级',
      importPathLabel: '实验空间根目录（绝对路径）',
      importPathPlaceholder: '/abs/path/to/experiment-space',
      validate: '校验规范',
      validating: '校验中…',
      importConfirm: '确认导入',
      importing: '导入中…',
      validPass: '校验通过，可导入',
      validFail: '不符合规范，无法导入',
      experimentsCount: '个实验',
      cancel: '取消',
      close: '关闭',
      importedTag: '已导入',
      removeImport: '取消导入',
      importHint: '导入后跨会话可见，且仍受当前账号的工作区权限限制。',
      importAutoHint: '宿主登记工作区、历史/当前会话目录中的空间会自动出现，无需导入；导入只用于补自动发现不到的路径。',
      sourceAuto: '自动发现',
      sourceImported: '手动导入',
      currentSessionOnly: '仅看当前会话',
      allSpaces: '全部空间',
      currentSessionTag: '当前会话',
      sessionHint: '当前会话空间已置顶；切换「仅看当前会话」可只看它，其他空间仍可在全部空间里查看。',
      collapseSidebar: '收起左栏',
      expandSidebar: '展开左栏',
    }
    const en = {
      panel: 'SwanLab',
      title: 'SwanLab Training Dashboard',
      spaces: 'Spaces / Experiments',
      search: 'Filter spaces or experiments…',
      refreshList: 'Refresh list',
      openExternal: 'Open in new tab',
      refresh: 'Reload dashboard',
      settings: 'Folder / Port',
      loading: 'Discovering available spaces…',
      starting: 'Starting SwanLab dashboard; first launch may take ~15s…',
      notRunning: 'No experiment space available',
      notRunningHint: 'Create an experiment with lightdl_setup_experiment and run at least one lightdl_trial; it will appear here automatically.',
      experimentDir: 'Experiment folder (contains swanlog/)',
      customDirPlaceholder: 'Or enter absolute folder path, e.g. /path/to/experiment',
      portLabel: 'Port',
      start: 'Start dashboard',
      recheck: 'Check again',
      startFailed: 'Failed to start dashboard',
      noExperiments: 'No experiments yet',
      noSpaces: 'No LightDL space discovered',
      reuseHint: 'If a dashboard is already listening on the port, it is reused. Use a different port for another folder.',
      autoStartHint: 'Tip: you can also open this dashboard from the lightdl_dashboard tool or the left sidebar.',
      selectHint: 'Pick a space and experiment on the left; SwanLab details/charts tabs appear on the right.',
      importSpace: 'Import',
      importTitle: 'Import LightDL Experiment Space',
      importLevelHint: 'Import the experiment SPACE ROOT: the folder created by lightdl_setup_experiment that directly contains config.json / harness.py / program.md / journal/results.tsv and swanlog/. Do not select the swanlog subfolder or a parent workspace folder.',
      importExample: 'Folder hierarchy:\n<workspace>/\n  └─ <experiment-space>/      ← import this level\n       ├─ config.json (with exp_id)\n       ├─ harness.py / program.md / journal/results.tsv\n       └─ swanlog/\n            └─ runs.swanlab   ← do NOT select this level',
      importPathLabel: 'Experiment space root (absolute path)',
      importPathPlaceholder: '/abs/path/to/experiment-space',
      validate: 'Validate',
      validating: 'Validating…',
      importConfirm: 'Confirm import',
      importing: 'Importing…',
      validPass: 'Validation passed, ready to import',
      validFail: 'Invalid space, cannot import',
      experimentsCount: 'experiments',
      cancel: 'Cancel',
      close: 'Close',
      importedTag: 'Imported',
      removeImport: 'Remove import',
      importHint: 'Imported spaces stay visible across sessions and remain subject to your account workspace permissions.',
      importAutoHint: 'Spaces under registered host workspaces and session folders are discovered automatically; import only adds paths that auto-discovery misses.',
      sourceAuto: 'Auto-discovered',
      sourceImported: 'Manually imported',
      currentSessionOnly: 'Current session only',
      allSpaces: 'All spaces',
      currentSessionTag: 'Current session',
      sessionHint: 'Current-session spaces are pinned on top; toggle to show only them or all spaces.',
      collapseSidebar: 'Collapse sidebar',
      expandSidebar: 'Expand sidebar',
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
      '.lightdl-swan-columns{flex:1;min-height:0;display:flex;overflow:hidden}',
      '.lightdl-swan-sidebar{width:248px;flex:none;min-height:0;display:flex;flex-direction:column;border-right:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.18));background:var(--dsw-alias-bg-layer-1,#fafafa)}',
      '.lightdl-swan-sidebar.collapsed{width:32px;align-items:stretch;justify-content:center}',
      '.lightdl-swan-collapse-rail{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#999);font-size:15px;line-height:1;cursor:pointer;width:100%;display:flex;align-items:center;justify-content:center;font-family:inherit}',
      '.lightdl-swan-collapse-rail:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,#222)}',
      '.lightdl-swan-sidebar-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px 6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#666)}',
      '.lightdl-swan-collapse-inline{padding:1px 6px;font-size:12px;line-height:1.3;color:var(--dsw-alias-label-tertiary,#999);border-color:transparent}',
      '.lightdl-swan-collapse-inline:hover{color:var(--dsw-alias-label-primary,#222);border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.25))}',
      '.lightdl-swan-sidebar-search{padding:0 10px 8px}',
      '.lightdl-swan-sidebar-search input{width:100%;font-size:12px}',
      '.lightdl-swan-tree{flex:1;min-height:0;overflow:auto;padding:0 6px 10px}',
      '.lightdl-swan-space{margin-top:6px}',
      '.lightdl-swan-space-head{display:flex;align-items:center;gap:6px;width:100%;text-align:left;border:0;background:transparent;color:var(--dsw-alias-label-primary,#222);font-family:inherit;font-size:12px;font-weight:600;padding:5px 8px;border-radius:6px;cursor:pointer;min-width:0}',
      '.lightdl-swan-space-head:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}',
      '.lightdl-swan-space-head.active{background:var(--dsw-alias-interactive-bg-active,rgba(22,119,255,.1));color:var(--dsw-alias-brand-primary,#1677ff)}',
      '.lightdl-swan-space-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}',
      '.lightdl-swan-caret{font-size:10px;color:var(--dsw-alias-label-tertiary,#999);width:10px;flex:none}',
      '.lightdl-swan-exp-list{display:flex;flex-direction:column;gap:1px;padding:2px 0 2px 18px}',
      '.lightdl-swan-exp{display:flex;align-items:center;gap:6px;width:100%;text-align:left;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#555);font-family:inherit;font-size:12px;padding:4px 8px;border-radius:6px;cursor:pointer;min-width:0}',
      '.lightdl-swan-exp:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}',
      '.lightdl-swan-exp.active{background:var(--dsw-alias-interactive-bg-active,rgba(22,119,255,.12));color:var(--dsw-alias-brand-primary,#1677ff);font-weight:600}',
      '.lightdl-swan-exp-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}',
      '.lightdl-swan-empty{padding:14px 10px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#999)}',
      '.lightdl-swan-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}',
      '.lightdl-swan-body{position:relative;flex:1;min-height:0;display:flex}',
      '.lightdl-swan-iframe{border:0;width:100%;height:100%;flex:1;background:#fff}',
      '.lightdl-swan-state{margin:auto;max-width:560px;padding:28px 32px;display:flex;flex-direction:column;gap:12px;align-items:flex-start;background:var(--dsw-alias-bg-layer-1,#fafafa);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));border-radius:12px}',
      '.lightdl-swan-state-title{font-size:15px;font-weight:600;margin:0}',
      '.lightdl-swan-state-text{font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary,#555);margin:0}',
      '.lightdl-swan-error{max-height:180px;overflow:auto;width:100%;box-sizing:border-box;padding:10px;border-radius:6px;background:rgba(220,38,38,.08);color:var(--dsw-alias-state-error-primary,#dc2626);font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all;margin:0}',
      '.lightdl-swan-bar{width:100%;height:4px;border-radius:2px;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.15));position:relative}',
      '.lightdl-swan-bar::after{content:"";position:absolute;top:0;bottom:0;width:38%;border-radius:2px;background:var(--dsw-alias-brand-primary,#1677ff);animation:lightdl-swan-slide 1.2s ease-in-out infinite}',
      '@keyframes lightdl-swan-slide{0%{left:-38%}100%{left:100%}}',
      '.lightdl-swan-btn-mini{padding:2px 7px;font-size:11px;border-radius:5px}',
      '.lightdl-swan-space-row{display:flex;align-items:center;gap:2px}',
      '.lightdl-swan-space-row .lightdl-swan-space-head{flex:1;min-width:0}',
      '.lightdl-swan-tag{font-size:10px;font-weight:500;padding:1px 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-active,rgba(22,119,255,.1));color:var(--dsw-alias-brand-primary,#1677ff);flex:none}',
      '.lightdl-swan-icon-btn{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#999);font-size:14px;line-height:1;padding:2px 5px;border-radius:4px;cursor:pointer;flex:none}',
      '.lightdl-swan-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.lightdl-swan-modal{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;background:rgba(0,0,0,.36)}',
      '.lightdl-swan-modal-card{width:100%;max-width:620px;max-height:86vh;overflow:auto;box-sizing:border-box;display:flex;flex-direction:column;gap:12px;padding:18px 20px;border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#111);border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.2));box-shadow:0 12px 36px rgba(0,0,0,.18)}',
      '.lightdl-swan-modal-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.lightdl-swan-modal-title{font-size:15px;font-weight:600;margin:0}',
      '.lightdl-swan-modal-text{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary,#555);margin:0}',
      '.lightdl-swan-modal-pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.55;margin:0;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));color:var(--dsw-alias-label-secondary,#555);white-space:pre-wrap;overflow:auto}',
      '.lightdl-swan-modal-field{display:flex;flex-direction:column;gap:6px}',
      '.lightdl-swan-modal-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#222)}',
      '.lightdl-swan-checks{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08))}',
      '.lightdl-swan-check{display:flex;align-items:flex-start;gap:7px;font-size:12px;line-height:1.5}',
      '.lightdl-swan-check-pass{color:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.lightdl-swan-check-fail{color:var(--dsw-alias-state-error-primary,#dc2626)}',
      '.lightdl-swan-check-detail{color:var(--dsw-alias-label-secondary,#666);font-size:11px}',
      '.lightdl-swan-modal-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}',
      '.lightdl-swan-sidebar-filter{display:flex;align-items:center;gap:6px;padding:0 10px 8px;flex-wrap:wrap}',
      '.lightdl-swan-sidebar-filter .lightdl-swan-btn.active{background:var(--dsw-alias-interactive-bg-active,rgba(22,119,255,.1));border-color:var(--dsw-alias-brand-primary,#1677ff);color:var(--dsw-alias-brand-primary,#1677ff)}',
      '.lightdl-swan-sidebar-hint{font-size:10px;line-height:1.4;color:var(--dsw-alias-label-tertiary,#999);flex:1;min-width:110px}',
      '.lightdl-swan-tag-session{background:var(--dsw-alias-state-success-bg,rgba(22,163,74,.1));color:var(--dsw-alias-state-success-primary,#16a34a)}',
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
      const [spaces, setSpaces] = useState([])
      const [candidates, setCandidates] = useState([])
      const [selectedCwd, setSelectedCwd] = useState('')
      const [selectedExp, setSelectedExp] = useState('')
      const [customCwd, setCustomCwd] = useState('')
      const [filter, setFilter] = useState('')
      const [expanded, setExpanded] = useState({})
      const [errorMsg, setErrorMsg] = useState('')
      const [showSettings, setShowSettings] = useState(false)
      const [reloadKey, setReloadKey] = useState(0)
      const [showImport, setShowImport] = useState(false)
      const [importPath, setImportPath] = useState('')
      const [importResult, setImportResult] = useState(null)
      const [importValidating, setImportValidating] = useState(false)
      const [importBusy, setImportBusy] = useState(false)
      const [importError, setImportError] = useState('')
      const [imported, setImported] = useState([])
      const [onlySession, setOnlySession] = useState(false)
      const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
        try { return window.localStorage.getItem('lightdl-swan-sidebar-collapsed') === '1' } catch (_) { return false }
      })
      const toggleSidebar = useCallback(() => {
        setSidebarCollapsed(prev => {
          const next = !prev
          try { window.localStorage.setItem('lightdl-swan-sidebar-collapsed', next ? '1' : '0') } catch (_) {}
          return next
        })
      }, [])

      // P0-1：选中空间/实验后异步持久化到服务端（按用户隔离），刷新或换会话后自动恢复。
      const persistActive = useCallback((cwd, experimentId) => {
        if (!cwd) return
        fetch(IMPORT_API, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'active', cwd,
            experiment: experimentId === undefined || experimentId === null ? '' : String(experimentId),
          }),
        }).catch(() => {})
      }, [])

      const openSpace = useCallback(async (cwd, experimentId, notify) => {
        if (!cwd) return
        setPhase('starting')
        setErrorMsg('')
        try {
          const q = new URLSearchParams({ space: cwd })
          if (experimentId !== undefined && experimentId !== null && experimentId !== '') {
            q.set('experiment', String(experimentId))
          }
          const data = await readJson(await fetch(`${API_PATH}?${q.toString()}`, { credentials: 'same-origin' }))
          if (!data.ok) {
            setErrorMsg(String(data.error || ''))
            setPhase('error')
            return
          }
          const expStr = experimentId === undefined || experimentId === null ? '' : String(experimentId)
          setSelectedCwd(cwd)
          setSelectedExp(expStr)
          persistActive(cwd, expStr)
          setUrl(String(data.experimentUrl || data.url || ''))
          if (data.port) setPort(String(data.port))
          setReloadKey(k => k + 1)
          setPhase('ready')
        } catch (err) {
          setErrorMsg(String((err && err.message) || err))
          setPhase('error')
        }
      }, [persistActive])

      const loadSpaces = useCallback(async (autoOpen) => {
        setPhase(prev => (prev === 'ready' && !autoOpen ? prev : 'loading'))
        try {
          const data = await readJson(await fetch(API_PATH, { credentials: 'same-origin' }))
          if (Array.isArray(data.spaces)) {
            setSpaces(data.spaces)
            if (Array.isArray(data.candidates)) setCandidates(data.candidates)
            if (Array.isArray(data.imported)) setImported(data.imported)
            if (data.port) setPort(String(data.port))
            if (autoOpen && data.spaces.length > 0) {
              const saved = data.active && data.spaces.find(s => s.cwd === data.active.cwd)
              const target = saved || data.spaces[0]
              const firstExp = target.experiments && target.experiments[0]
              const exp = saved ? (data.active.experiment || '') : (firstExp && firstExp.id !== undefined ? firstExp.id : '')
              setExpanded({ [target.cwd]: true })
              await openSpace(target.cwd, exp)
              return
            }
            if (data.spaces.length === 0) setPhase('stopped')
            else if (phase !== 'ready') setPhase('stopped')
          } else if (!data.ok) {
            setErrorMsg(String(data.error || ''))
            setPhase('error')
          } else {
            setPhase('stopped')
          }
        } catch (err) {
          setErrorMsg(String((err && err.message) || err))
          setPhase('error')
        }
      }, [openSpace, phase])

      useEffect(() => {
        let alive = true
        ;(async () => {
          try {
            const data = await readJson(await fetch(API_PATH, { credentials: 'same-origin' }))
            if (!alive) return
            if (Array.isArray(data.spaces)) {
              setSpaces(data.spaces)
            }
            if (Array.isArray(data.candidates)) setCandidates(data.candidates)
            if (Array.isArray(data.imported)) setImported(data.imported)
            if (data.port) setPort(String(data.port))
            if (data.spaces && data.spaces.length > 0) {
              const saved = data.active && data.spaces.find(s => s.cwd === data.active.cwd)
              const target = saved || data.spaces[0]
              const firstExp = target.experiments && target.experiments[0]
              const exp = saved ? (data.active.experiment || '') : (firstExp && firstExp.id !== undefined && firstExp.id !== null ? String(firstExp.id) : '')
              setExpanded({ [target.cwd]: true })
              const q = new URLSearchParams({ space: target.cwd })
              if (exp !== '') q.set('experiment', exp)
              const opened = await readJson(await fetch(`${API_PATH}?${q.toString()}`, { credentials: 'same-origin' }))
              if (!alive) return
              if (opened.ok && (opened.experimentUrl || opened.url)) {
                setSelectedCwd(target.cwd)
                setSelectedExp(exp)
                if (!saved) persistActive(target.cwd, exp)
                setUrl(String(opened.experimentUrl || opened.url))
                if (opened.port) setPort(String(opened.port))
                setPhase('ready')
              } else {
                setPhase('stopped')
              }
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
      }, [persistActive])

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

      const validateImport = useCallback(async (value) => {
        const p = (value || '').trim()
        if (!p) { setImportResult(null); setImportError(''); return }
        setImportValidating(true)
        setImportError('')
        try {
          const data = await readJson(await fetch(`${IMPORT_API}?path=${encodeURIComponent(p)}`, { credentials: 'same-origin' }))
          setImportResult(data)
        } catch (err) {
          setImportResult({ ok: false, valid: false, checks: [], reasons: [String((err && err.message) || err)] })
        } finally {
          setImportValidating(false)
        }
      }, [])

      useEffect(() => {
        if (!showImport) return
        const p = importPath.trim()
        if (!p) { setImportResult(null); return }
        const timer = setTimeout(() => { validateImport(p) }, 350)
        return () => clearTimeout(timer)
      }, [showImport, importPath, validateImport])

      const commitImport = async () => {
        if (!importResult || !importResult.valid) return
        setImportBusy(true)
        setImportError('')
        try {
          const data = await readJson(await fetch(IMPORT_API, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: importPath.trim() }),
          }))
          if (!data.ok || !data.valid) {
            setImportResult(data)
            setImportError(String(data.error || (data.reasons && data.reasons.join('；')) || t('validFail')))
            return
          }
          const list = Array.isArray(data.spaces) ? data.spaces : []
          setSpaces(list)
          if (Array.isArray(data.imported)) setImported(data.imported)
          setShowImport(false)
          setImportPath('')
          setImportResult(null)
          const target = list.find(s => s.cwd === data.path)
          if (target) {
            setExpanded(prev => ({ ...prev, [target.cwd]: true }))
            const firstExp = target.experiments && target.experiments[0]
            await openSpace(target.cwd, firstExp && firstExp.id !== undefined ? firstExp.id : '')
          } else {
            await loadSpaces(false)
          }
        } catch (err) {
          setImportError(String((err && err.message) || err))
        } finally {
          setImportBusy(false)
        }
      }

      const removeImport = async (cwd) => {
        try {
          const data = await readJson(await fetch(IMPORT_API, {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: cwd }),
          }))
          if (!data.ok) { setErrorMsg(String(data.error || '')); setPhase('error'); return }
          if (Array.isArray(data.spaces)) setSpaces(data.spaces)
          if (Array.isArray(data.imported)) setImported(data.imported)
          if (selectedCwd === cwd && Array.isArray(data.spaces) && data.spaces.length > 0) {
            const first = data.spaces[0]
            const firstExp = first.experiments && first.experiments[0]
            await openSpace(first.cwd, firstExp && firstExp.id !== undefined ? firstExp.id : '')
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

      const kw = filter.trim().toLowerCase()
      // P1-5：当前会话空间置顶；P0-3：空间来源由后端标注，前端只做呈现。
      const orderedSpaces = [...spaces].sort((a, b) => {
        const sa = a.inSession ? 0 : 1
        const sb = b.inSession ? 0 : 1
        if (sa !== sb) return sa - sb
        return (b.updatedAt || 0) - (a.updatedAt || 0)
      })
      const visibleSpaces = onlySession ? orderedSpaces.filter(s => s.inSession) : orderedSpaces
      const tree = visibleSpaces.map(space => {
        const exps = Array.isArray(space.experiments) ? space.experiments : []
        const spaceHit = !kw || String(space.name || '').toLowerCase().includes(kw) || String(space.cwd || '').toLowerCase().includes(kw) || String(space.relativePath || '').toLowerCase().includes(kw)
        const visExps = kw && !spaceHit
          ? exps.filter(e => String(e.name || '').toLowerCase().includes(kw))
          : exps
        if (kw && !spaceHit && visExps.length === 0) return null
        const isOpen = kw ? true : (expanded[space.cwd] !== false)
        const spaceActive = selectedCwd === space.cwd && !selectedExp
        const isImported = imported.includes(space.cwd)
        return h('div', { className: 'lightdl-swan-space', key: space.cwd },
          h('div', { className: 'lightdl-swan-space-row' },
            h('button', {
              type: 'button',
              className: 'lightdl-swan-space-head' + (spaceActive ? ' active' : ''),
              title: `${space.cwd}\n${t(space.source === 'imported' ? 'sourceImported' : 'sourceAuto')}${space.inSession ? ' · ' + t('currentSessionTag') : ''}`,
              onClick: () => {
                setExpanded(prev => ({ ...prev, [space.cwd]: !isOpen }))
                openSpace(space.cwd, '')
              },
            },
              h('span', { className: 'lightdl-swan-caret' }, isOpen ? '▾' : '▸'),
              h('span', { className: 'lightdl-swan-space-name' }, space.name || space.cwd),
              isImported && h('span', { className: 'lightdl-swan-tag' }, t('importedTag')),
              space.inSession && h('span', { className: 'lightdl-swan-tag lightdl-swan-tag-session' }, t('currentSessionTag')),
            ),
            isImported && h('button', {
              type: 'button', className: 'lightdl-swan-icon-btn',
              title: t('removeImport'), onClick: () => removeImport(space.cwd),
            }, '×'),
          ),
          isOpen && h('div', { className: 'lightdl-swan-exp-list' },
            visExps.length === 0
              ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#999)', padding: '3px 8px' } }, t('noExperiments'))
              : visExps.map(exp => {
                const id = exp.id === undefined || exp.id === null ? '' : String(exp.id)
                const active = selectedCwd === space.cwd && selectedExp === id
                return h('button', {
                  type: 'button',
                  key: id || exp.runId || exp.name,
                  className: 'lightdl-swan-exp' + (active ? ' active' : ''),
                  title: `${space.name} / ${exp.name}`,
                  onClick: () => openSpace(space.cwd, id),
                },
                  h('span', { className: 'lightdl-swan-exp-name' }, exp.name || id),
                )
              }),
          ),
        )
      }).filter(Boolean)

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
              h('button', { type: 'button', className: 'lightdl-swan-btn', onClick: () => loadSpaces(true) }, t('recheck')),
            ),
            h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#999)' } }, t('autoStartHint')),
          ),
        )
      }

      const importModal = showImport ? h('div', { className: 'lightdl-swan-modal', onClick: () => setShowImport(false) },
        h('div', { className: 'lightdl-swan-modal-card', onClick: e => e.stopPropagation() },
          h('div', { className: 'lightdl-swan-modal-head' },
            h('h3', { className: 'lightdl-swan-modal-title' }, t('importTitle')),
            h('button', { type: 'button', className: 'lightdl-swan-icon-btn', title: t('close'), onClick: () => setShowImport(false) }, '×'),
          ),
          h('p', { className: 'lightdl-swan-modal-text' }, t('importLevelHint')),
          h('p', { className: 'lightdl-swan-modal-text' }, t('importAutoHint')),
          h('pre', { className: 'lightdl-swan-modal-pre' }, t('importExample')),
          h('div', { className: 'lightdl-swan-modal-field' },
            h('label', { className: 'lightdl-swan-modal-label' }, t('importPathLabel')),
            h('div', { style: { display: 'flex', gap: 8 } },
              h('input', {
                className: 'lightdl-swan-input', style: { flex: 1, minWidth: 0 },
                value: importPath, placeholder: t('importPathPlaceholder'),
                onChange: e => setImportPath(e.target.value),
                onKeyDown: e => { if (e.key === 'Enter' && importResult && importResult.valid) commitImport() },
              }),
              h('button', {
                type: 'button', className: 'lightdl-swan-btn',
                disabled: importValidating || !importPath.trim(),
                onClick: () => validateImport(importPath),
              }, importValidating ? t('validating') : t('validate')),
            ),
          ),
          importResult && Array.isArray(importResult.checks) && importResult.checks.length > 0 && h('div', { className: 'lightdl-swan-checks' },
            importResult.checks.map(c => h('div', { className: 'lightdl-swan-check', key: c.id },
              h('span', { className: c.pass ? 'lightdl-swan-check-pass' : 'lightdl-swan-check-fail' }, c.pass ? '✓' : '✕'),
              h('span', null,
                c.label,
                c.detail && h('span', { className: 'lightdl-swan-check-detail', style: { display: 'block' } }, c.detail),
              ),
            )),
          ),
          importResult && h('div', {
            className: importResult.valid ? 'lightdl-swan-modal-text' : 'lightdl-swan-error',
            style: importResult.valid ? { color: 'var(--dsw-alias-state-success-primary,#16a34a)', fontWeight: 600 } : {},
          }, importResult.valid
            ? `${t('validPass')}（${importResult.experimentCount || 0} ${t('experimentsCount')}）`
            : t('validFail')),
          importError && h('pre', { className: 'lightdl-swan-error' }, importError),
          h('p', { className: 'lightdl-swan-modal-text' }, t('importHint')),
          h('div', { className: 'lightdl-swan-modal-actions' },
            h('button', { type: 'button', className: 'lightdl-swan-btn', onClick: () => setShowImport(false) }, t('cancel')),
            h('button', {
              type: 'button', className: 'lightdl-swan-btn lightdl-swan-btn-primary',
              disabled: !importResult || !importResult.valid || importBusy || importValidating,
              onClick: commitImport,
            }, importBusy ? t('importing') : t('importConfirm')),
          ),
        ),
      ) : null

      return h('div', { className: 'lightdl-swan-panel' },
        h('style', null, cssText),
        h('div', { className: 'lightdl-swan-toolbar' },
          h('div', { className: 'lightdl-swan-title-wrap' },
            h('span', { className: 'lightdl-swan-dot', style: { background: dotColor } }),
            h('span', { className: 'lightdl-swan-title' }, t('title')),
            url && phase === 'ready' && h('span', { className: 'lightdl-swan-url' }, `${selectedCwd ? selectedCwd.split('/').pop() + ' / ' : ''}${selectedExp || 'SwanLab'} — ${url}`),
          ),
          h('div', { className: 'lightdl-swan-actions' },
            h('button', { type: 'button', className: 'lightdl-swan-btn', onClick: () => loadSpaces(true) }, t('refreshList')),
            h('button', { type: 'button', className: 'lightdl-swan-btn', onClick: () => setShowSettings(s => !s) }, t('settings')),
            h('button', {
              type: 'button', className: 'lightdl-swan-btn',
              onClick: () => { if (phase === 'ready') { setReloadKey(k => k + 1); loadSpaces(false) } else startDashboard() },
            }, t('refresh')),
            url && h('a', { className: 'lightdl-swan-btn', href: url, target: '_blank', rel: 'noopener noreferrer' }, t('openExternal')),
          ),
        ),
        showSettings && h('div', { className: 'lightdl-swan-settings' },
          dirPicker,
          h('button', { type: 'button', className: 'lightdl-swan-btn lightdl-swan-btn-primary', disabled: phase === 'starting', onClick: startDashboard }, t('start')),
        ),
        h('div', { className: 'lightdl-swan-columns' },
          h('div', { className: 'lightdl-swan-sidebar' + (sidebarCollapsed ? ' collapsed' : '') },
            sidebarCollapsed
              ? h('button', {
                  type: 'button', className: 'lightdl-swan-collapse-rail',
                  title: t('expandSidebar'), onClick: toggleSidebar,
                }, '›')
              : h(React.Fragment, null,
                h('div', { className: 'lightdl-swan-sidebar-head' },
                  h('span', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                    h('span', null, t('spaces')),
                    h('span', { style: { fontSize: 11, fontWeight: 400, color: 'var(--dsw-alias-label-tertiary,#999)' } }, String(spaces.length)),
                    h('button', {
                      type: 'button', className: 'lightdl-swan-btn lightdl-swan-btn-mini lightdl-swan-collapse-inline',
                      title: t('collapseSidebar'), 'aria-label': t('collapseSidebar'),
                      onClick: toggleSidebar,
                    }, '«'),
                  ),
                  h('button', {
                    type: 'button', className: 'lightdl-swan-btn lightdl-swan-btn-mini',
                    onClick: () => { setShowImport(true); setImportError('') },
                  }, '+ ' + t('importSpace')),
                ),
                h('div', { className: 'lightdl-swan-sidebar-filter' },
                  h('button', {
                    type: 'button',
                    className: 'lightdl-swan-btn lightdl-swan-btn-mini' + (onlySession ? ' active' : ''),
                    onClick: () => setOnlySession(v => !v),
                  }, onlySession ? t('allSpaces') : t('currentSessionOnly')),
                  h('span', { className: 'lightdl-swan-sidebar-hint' }, t('sessionHint')),
                ),
                h('div', { className: 'lightdl-swan-sidebar-search' },
                  h('input', {
                    className: 'lightdl-swan-input',
                    value: filter,
                    placeholder: t('search'),
                    onChange: e => setFilter(e.target.value),
                  }),
                ),
                h('div', { className: 'lightdl-swan-tree' },
                  tree.length > 0 ? tree : h('div', { className: 'lightdl-swan-empty' },
                    phase === 'loading' ? t('loading') : t('noSpaces'),
                  ),
                ),
              ),
          ),
          h('div', { className: 'lightdl-swan-main' }, h('div', { className: 'lightdl-swan-body' }, body)),
        ),
        importModal,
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
