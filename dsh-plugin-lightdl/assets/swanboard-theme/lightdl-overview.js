/* LightDL 离线看板概览增强：把「摘要」对齐在线版的「指标」卡片，并补一张「指标说明」卡片。
 * 指标含义来自实验目录的 metrics.json（由 dashboard.py 注入 window.LIGHTDL_METRIC_DEFS）。
 * 仅做 DOM 增强，不改动 swanboard 原有逻辑。
 */
(function () {
  var DEFS = window.LIGHTDL_METRIC_DEFS || {};
  var NOTE = DEFS._note || "";
  var APPLIED = false;

  function el(tag, cls, text, scopeAttr) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (scopeAttr) n.setAttribute(scopeAttr, "");
    return n;
  }

  function findCard(title) {
    var ps = document.querySelectorAll("p");
    for (var i = 0; i < ps.length; i++) {
      if (ps[i].textContent.trim() === title) {
        var card = ps[i].closest(".table");
        if (card) return card;
      }
    }
    return null;
  }

  function makeDocCard() {
    var wrap = el("div", "pt-4 lightdl-metric-doc-card");
    wrap.id = "lightdl-metric-docs";
    wrap.style.gridColumn = "1 / -1";

    var card = el("div", "table", null, "data-v-7df30f46");
    card.setAttribute("table-border", "");

    var header = el("div", "flex items-center justify-between border-b py-2 px-4 bg-higher rounded-t-lg", null, "data-v-7df30f46");
    header.appendChild(el("p", "pr-10 font-semibold", "指标说明", "data-v-7df30f46"));
    card.appendChild(header);

    var body = el("div", "w-full", null, "data-v-7df30f46");
    var line = el("div", "line bg-higher border-b", null, "data-v-7df30f46");
    line.appendChild(el("div", "header-item", "指标", "data-v-7df30f46"));
    line.appendChild(el("div", "header-item", "计算说明", "data-v-7df30f46"));
    body.appendChild(line);

    var scroll = el("div", "max-h-[500px] overflow-y-auto", null, "data-v-7df30f46");
    var keys = Object.keys(DEFS).filter(function (k) { return k !== "_note"; });
    if (!keys.length) {
      var empty = el("div", "data-line", null, "data-v-7df30f46");
      var c = el("div", "body-item", "（实验目录下未找到 metrics.json，暂无指标说明）", "data-v-7df30f46");
      c.style.gridColumn = "1 / -1";
      empty.appendChild(c);
      scroll.appendChild(empty);
    } else {
      keys.forEach(function (k) {
        var row = el("div", "data-line", null, "data-v-7df30f46");
        var kd = el("div", "body-item lightdl-metric-key", k, "data-v-7df30f46");
        kd.title = DEFS[k];
        var vd = el("div", "body-item lightdl-metric-desc", DEFS[k], "data-v-7df30f46");
        row.appendChild(kd);
        row.appendChild(vd);
        scroll.appendChild(row);
      });
    }
    body.appendChild(scroll);
    card.appendChild(body);
    wrap.appendChild(card);

    if (NOTE) {
      var tip = el("div", "lightdl-metric-note", NOTE);
      wrap.appendChild(tip);
    }
    return wrap;
  }

  function apply() {
    if (APPLIED) return;
    var summary = findCard("摘要");
    if (!summary) return;

    // 在线版把这一栏叫「指标」
    var title = summary.querySelector("p");
    if (title && title.textContent.trim() === "摘要") title.textContent = "指标";

    // 给摘要表里的指标名挂 tooltip，方便直接悬停看口径
    var rows = summary.querySelectorAll(".data-line");
    for (var i = 0; i < rows.length; i++) {
      var key = rows[i].querySelector(".body-item");
      if (!key) continue;
      var name = key.textContent.trim();
      if (DEFS[name]) {
        key.title = DEFS[name];
        key.classList.add("lightdl-metric-key");
      }
    }

    var grid = summary.closest(".grid");
    if (grid && !document.getElementById("lightdl-metric-docs")) {
      grid.appendChild(makeDocCard());
    }
    APPLIED = true;
  }

  function boot() {
    if (APPLIED) return;
    apply();
    if (APPLIED) return;
    var obs = new MutationObserver(function () {
      apply();
      if (APPLIED) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(function () { obs.disconnect(); }, 15000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
