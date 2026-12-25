/* LightDL 离线看板左侧栏自适应宽度增强
 * - 默认宽度随视口/容器宽度缩放（约 18vw，夹在 164~224px 之间），比官方写死的 288px 更紧凑；
 * - 外层 .sidebar-container 宽度由 Vue 内联控制（展开 "width: 288px;" / 收起 "width: 0;"）：
 *   我们只在「展开」状态覆盖为目标宽度，收起时保持 0px 不动，折叠功能原样可用；
 * - 内层 .sidebar-content 宽度跟随 CSS 变量 --lightdl-open-w，收起动画期间不挤压重排文字；
 * - 右边缘支持拖拽调宽（160px ~ min(360px, 45vw)），localStorage 记忆；双击手柄恢复自适应；
 * - 宽度稳定后派发 window resize，让内部表格/图表按新主区宽度重算尺寸。
 */
(function () {
  var STORAGE_KEY = 'lightdl.swanlab.sidebarWidth';
  var MIN_W = 160;
  var MAX_W = 360;
  var HANDLE_ID = 'lightdl-sidebar-resizer';
  var currentOpenWidth = null;
  var dragging = false;
  var rafId = 0;
  var timerIds = [];

  function viewportW() {
    return window.innerWidth || document.documentElement.clientWidth || 1200;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function adaptiveWidth() {
    var vw = viewportW();
    if (vw < 768) return Math.round(clamp(vw * 0.72, 180, 250));
    return Math.round(clamp(vw * 0.18, 164, 224));
  }

  function maxAllowed() {
    return Math.max(MIN_W + 40, Math.min(MAX_W, Math.round(viewportW() * 0.45)));
  }

  function getSavedWidth() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      var n = raw ? parseInt(raw, 10) : NaN;
      return isFinite(n) && n >= MIN_W && n <= 600 ? n : null;
    } catch (_) {
      return null;
    }
  }

  function desiredWidth() {
    var saved = getSavedWidth();
    return Math.round(clamp(saved !== null ? saved : adaptiveWidth(), MIN_W, maxAllowed()));
  }

  function notifyLayoutResize() {
    timerIds.forEach(function (t) { clearTimeout(t); });
    timerIds = [];
    [30, 420].forEach(function (delay) {
      timerIds.push(setTimeout(function () {
        try { window.dispatchEvent(new Event('resize')); } catch (_) {}
      }, delay));
    });
  }

  function ensureHandle(sc) {
    var handle = document.getElementById(HANDLE_ID);
    if (handle && handle.parentNode === sc) return handle;
    if (!handle) {
      handle = document.createElement('div');
      handle.id = HANDLE_ID;
      handle.title = '拖动调整侧栏宽度，双击恢复自适应';
      handle.setAttribute('aria-hidden', 'true');
      bindHandle(handle, sc);
    }
    sc.appendChild(handle);
    return handle;
  }

  function bindHandle(handle, sc) {
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      var startX = e.clientX;
      var startW = currentOpenWidth || sc.getBoundingClientRect().width || desiredWidth();
      sc.classList.add('lightdl-resizing');
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}

      function onMove(ev) {
        if (!dragging) return;
        var w = Math.round(clamp(startW + (ev.clientX - startX), MIN_W, maxAllowed()));
        currentOpenWidth = w;
        document.documentElement.style.setProperty('--lightdl-open-w', w + 'px');
        sc.style.width = w + 'px';
      }

      function onUp() {
        if (!dragging) return;
        dragging = false;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        sc.classList.remove('lightdl-resizing');
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        try {
          if (currentOpenWidth) window.localStorage.setItem(STORAGE_KEY, String(currentOpenWidth));
        } catch (_) {}
        notifyLayoutResize();
      }

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    handle.addEventListener('dblclick', function (e) {
      e.preventDefault();
      try { window.localStorage.removeItem(STORAGE_KEY); } catch (_) {}
      syncSidebar();
      notifyLayoutResize();
    });
  }

  function syncSidebar() {
    if (dragging) return;
    var sc = document.querySelector('.sidebar-container');
    if (!sc) return;
    ensureHandle(sc);

    var cb = document.querySelector('.close-button');
    var isClosed = !!(
      (cb && cb.classList.contains('close-button-sidebar-close')) ||
      (sc.style.width === '0px' && cb && !cb.classList.contains('close-button-sidebar-open'))
    );

    var target = desiredWidth();
    currentOpenWidth = target;
    document.documentElement.style.setProperty('--lightdl-open-w', target + 'px');
    if (!isClosed) {
      var next = target + 'px';
      if (sc.style.width !== next) {
        sc.style.width = next;
        notifyLayoutResize();
      }
    }
  }

  function scheduleSync() {
    if (rafId) return;
    rafId = requestAnimationFrame(function () {
      rafId = 0;
      syncSidebar();
    });
  }

  function boot() {
    syncSidebar();
    var obs = new MutationObserver(scheduleSync);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(scheduleSync, 80);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
