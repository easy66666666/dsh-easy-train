#!/usr/bin/env python3
"""幂等给离线 swanboard 看板套上接近在线 swanlab.cn 的浅色主题 + 指标说明卡片。

swanboard 的前端资源装在 uv venv 的 site-packages 里，且 resp_static 中间件对非 /api、
非 /assets 的请求每次都重新读 template/index.html，因此：
  1. 把 assets/swanboard-theme/lightdl-theme.css 拷进 swanboard/template/assets/；
  2. 在 template/index.html 的官方 CSS 之后插入一行 <link>；
  3. 把 chart-*.js 里硬编码的 10 色调色板替换成在线版的协调色；
  4. 注入 lightdl-overview.js + lightdl-metric-defs.js：把概览的「摘要」对齐在线版
     的「指标」，并新增「指标说明」卡片，指标口径读实验目录的 metrics.json。

以上都不改前端业务逻辑，且每次调用 lightdl_dashboard 都会自动校验/补齐，
即使用户执行过 `uv sync` 重建 venv 也能恢复。失败只打印提示，不阻断看板启动。
"""
import json
import re
import shutil
from pathlib import Path

THEME_DIR = Path(__file__).resolve().parent.parent / "assets" / "swanboard-theme"
THEME_CSS = THEME_DIR / "lightdl-theme.css"
OVERVIEW_JS = THEME_DIR / "lightdl-overview.js"
SIDEBAR_JS = THEME_DIR / "lightdl-sidebar.js"
LINK_MARKER = "/assets/lightdl-theme.css"
LINK_TAG = '<link rel="stylesheet" crossorigin href="/assets/lightdl-theme.css">'
SCRIPT_MARKER = "/assets/lightdl-overview.js"
SIDEBAR_SCRIPT_MARKER = "/assets/lightdl-sidebar.js"
SIDEBAR_SCRIPT_TAG = '<script src="/assets/lightdl-sidebar.js"></script>'
DEFS_MARKER = "/assets/lightdl-metric-defs.js"
SCRIPT_TAGS = (
    '<script src="/assets/lightdl-metric-defs.js"></script>\n'
    '  <script src="/assets/lightdl-overview.js"></script>\n'
    f'  {SIDEBAR_SCRIPT_TAG}'
)

# 在线版 swanlab.cn 的 --chart-1..5（#e76e50/#2a9d90/#274754/#e8c468/#f4a462）
# 加 5 个协调色填满 swanboard 的 10 色硬编码数组。
OLD_PALETTE = 'Hp=["#5B8FF9","#5AD8A6","#5D7092","#F6BD16","#6F5EF9","#6DC8EC","#945FB9","#FF9845","#1E9493","#FF99C3"]'
NEW_PALETTE = 'Hp=["#e76e50","#2a9d90","#274754","#e8c468","#f4a462","#5b8ff9","#7c6ee6","#d96b9b","#3f8f5b","#c9854a"]'


def _template_dir():
    try:
        import swanboard
        from swanboard import settings
        return Path(settings.TEMPLATE_PATH)
    except Exception:
        try:
            import swanboard
            return Path(swanboard.__file__).resolve().parent / "template"
        except Exception:
            return None


def load_metric_defs(swanlog=None):
    """收集指标口径说明。优先级：swanlog/metric_defs.json > 实验目录/metrics.json > cwd/metrics.json。

    metrics.json 格式：{"指标键": "这个指标是怎么算的", ..., "_note": "可选补充说明"}。
    """
    candidates = []
    if swanlog:
        swanlog = Path(swanlog)
        candidates.extend([swanlog / "metric_defs.json", swanlog.parent / "metrics.json"])
    candidates.append(Path.cwd() / "metrics.json")

    defs = {}
    note = ""
    for p in candidates:
        try:
            if not p.is_file():
                continue
            data = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                continue
            if isinstance(data.get("_note"), str):
                note = data["_note"]
            for k, v in data.items():
                if k != "_note" and isinstance(v, str):
                    defs[k] = v
        except Exception:
            continue
    if note:
        defs["_note"] = note
    return defs


def _write_if_changed(dst, content, changed, name):
    if not dst.is_file() or dst.read_bytes() != content:
        dst.write_bytes(content)
        changed.append(name)


def ensure_theme_patch(swanlog=None, verbose=False):
    """应用主题 + 指标说明补丁。返回改动列表，空列表表示已是最新。"""
    changed = []
    tmpl = _template_dir()
    if tmpl is None or not tmpl.is_dir():
        return ["swanboard 模板目录未找到，跳过主题补丁"]

    assets = tmpl / "assets"
    index = tmpl / "index.html"
    if not assets.is_dir() or not index.is_file():
        return ["swanboard 模板不完整，跳过主题补丁"]

    try:
        # 1) 主题 CSS
        if THEME_CSS.is_file():
            _write_if_changed(assets / "lightdl-theme.css", THEME_CSS.read_bytes(), changed, "lightdl-theme.css")

        # 2) 概览指标说明 JS + 指标口径数据
        if OVERVIEW_JS.is_file():
            _write_if_changed(assets / "lightdl-overview.js", OVERVIEW_JS.read_bytes(), changed, "lightdl-overview.js")
        if SIDEBAR_JS.is_file():
            _write_if_changed(assets / "lightdl-sidebar.js", SIDEBAR_JS.read_bytes(), changed, "lightdl-sidebar.js")
        defs = load_metric_defs(swanlog)
        defs_js = ("window.LIGHTDL_METRIC_DEFS = "
                   + json.dumps(defs, ensure_ascii=False, indent=2) + ";\n").encode("utf-8")
        _write_if_changed(assets / "lightdl-metric-defs.js", defs_js, changed, "lightdl-metric-defs.js")

        # 3) index.html 注入 link/script（放在官方 CSS 之后，权重更高）
        orig_html = index.read_text(encoding="utf-8")
        html = orig_html
        if LINK_MARKER not in html:
            if "</head>" in html:
                html = html.replace("</head>", f"  {LINK_TAG}\n  </head>", 1)
            else:
                html = html + "\n" + LINK_TAG + "\n"
        if SCRIPT_MARKER not in html:
            if "</body>" in html:
                html = html.replace("</body>", f"  {SCRIPT_TAGS}\n  </body>", 1)
            else:
                html = html + "\n" + SCRIPT_TAGS + "\n"
        elif SIDEBAR_SCRIPT_MARKER not in html:
            # 老环境已经注入过 metric-defs/overview 时，单独补入侧栏自适应脚本
            overview_tag = '<script src="/assets/lightdl-overview.js"></script>'
            if overview_tag in html:
                html = html.replace(overview_tag, overview_tag + "\n  " + SIDEBAR_SCRIPT_TAG, 1)
            elif "</body>" in html:
                html = html.replace("</body>", f"  {SIDEBAR_SCRIPT_TAG}\n  </body>", 1)
        if html != orig_html:
            index.write_text(html, encoding="utf-8")
            changed.append("index.html")

        # 4) 图表配色（swanboard 版本不同文件名可能不同，逐个匹配 chart-*.js）
        for chart_js in sorted(assets.glob("chart-*.js")):
            js = chart_js.read_text(encoding="utf-8", errors="replace")
            if OLD_PALETTE in js:
                chart_js.write_text(js.replace(OLD_PALETTE, NEW_PALETTE, 1), encoding="utf-8")
                changed.append(chart_js.name)
                break
    except Exception as e:
        changed.append(f"主题补丁出错（不影响看板）：{e}")

    if verbose and changed:
        print("[lightdl theme] 已应用：" + "、".join(changed))
    return changed


if __name__ == "__main__":
    print(ensure_theme_patch(verbose=True) or "主题已是最新")
