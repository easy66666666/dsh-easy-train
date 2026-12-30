#!/usr/bin/env python3
"""只读扫描用户有权限的工作目录，发现使用 LightDL 的实验空间及其 SwanLab 实验列表。

stdin  JSON: {"roots": ["/abs/workspace", ...], "exact_roots": ["/abs/space", ...], "max_dirs": 2500, "max_depth": 5, "max_spaces": 60}
stdout JSON: {"spaces": [ {cwd, root, name, swanlog, expId, projectName, updatedAt, experiments:[...]} ]}

判定「用了当前插件的空间」：目录中同时存在 swanlog/runs.swanlab（SwanLab 看板索引）
与 LightDL 脚手架痕迹（config.json 的 exp_id / harness.py / program.md / journal/results.tsv）。
roots 做有界 BFS 自动发现；exact_roots 只单点判定，不递归扫子树（用于精确命中手动导入路径），
并预先记入 seen 防止 BFS 展开已导入空间的子目录。
权限过滤由调用方（DSH 服务端）在传入 roots 前完成；本脚本只做只读扫描，不写任何文件。
"""
import json
import sqlite3
import sys
from collections import deque
from pathlib import Path

SKIP_DIRS = {
    'node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache',
    'dist', 'build', '.tox', '.pytest_cache', '.mypy_cache', '.ruff_cache',
    'site-packages', 'Library', 'Applications', 'System', 'Volumes',
}


def _table_columns(con, table):
    try:
        return {row[1] for row in con.execute(f'PRAGMA table_info("{table}")')}
    except sqlite3.Error:
        return set()


def read_runs(index_path):
    """读 runs.swanlab 里的 project / experiment，返回项目名与实验列表。"""
    project_name = ''
    experiments = []
    try:
        con = sqlite3.connect(f'file:{index_path}?mode=ro', uri=True)
        cols = _table_columns(con, 'experiment')
        if cols:
            fields = [c for c in ('id', 'run_id', 'name', 'status', 'sort', 'create_time', 'update_time') if c in cols]
            order = 'sort' if 'sort' in cols else ('id' if 'id' in cols else 'name')
            for row in con.execute(f'SELECT {", ".join(f"\"{c}\"" for c in fields)} FROM experiment ORDER BY {order}'):
                rec = dict(zip(fields, row))
                experiments.append({
                    'id': rec.get('id'),
                    'name': str(rec.get('name') or rec.get('run_id') or ''),
                    'runId': str(rec.get('run_id') or ''),
                    'status': rec.get('status'),
                    'createTime': rec.get('create_time'),
                })
        pcols = _table_columns(con, 'project')
        if pcols and 'name' in pcols:
            row = con.execute('SELECT name FROM project LIMIT 1').fetchone()
            if row:
                project_name = str(row[0] or '')
        con.close()
    except Exception:
        return '', []
    return project_name, experiments


def lightdl_marker(directory):
    """识别 LightDL 空间：SwanLab 索引 + 至少一项 LightDL 脚手架痕迹。"""
    if not (directory / 'swanlog' / 'runs.swanlab').is_file():
        return None
    cfg = directory / 'config.json'
    if cfg.is_file():
        try:
            data = json.loads(cfg.read_text(encoding='utf-8', errors='replace'))
            if isinstance(data, dict) and data.get('exp_id'):
                return str(data['exp_id'])
        except Exception:
            pass
    for marker in ('harness.py', 'program.md', 'journal/results.tsv', 'prepare.py'):
        if (directory / marker).exists():
            return directory.name
    return None


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = {}
    roots = payload.get('roots') or []
    exact_roots = payload.get('exact_roots') or []
    max_dirs = min(max(int(payload.get('max_dirs') or 2500), 100), 8000)
    max_depth = min(max(int(payload.get('max_depth') or 5), 0), 8)
    max_spaces = min(max(int(payload.get('max_spaces') or 60), 1), 200)

    queue = deque()
    seen = set()
    found = {}
    visited = 0

    def record(directory, root):
        try:
            exp_id = lightdl_marker(directory)
        except OSError:
            exp_id = None
        if exp_id is None:
            return
        key = str(directory)
        if key in found:
            return
        project_name, experiments = read_runs(directory / 'swanlog' / 'runs.swanlab')
        try:
            updated_at = (directory / 'swanlog' / 'runs.swanlab').stat().st_mtime
        except OSError:
            updated_at = 0
        found[key] = {
            'cwd': key,
            'root': root,
            'name': exp_id or project_name or directory.name,
            'expId': exp_id,
            'projectName': project_name,
            'swanlog': str(directory / 'swanlog'),
            'updatedAt': updated_at,
            'experiments': experiments,
        }

    # 手动导入的实验空间精确命中：只读空间根目录本身，不递归扫其子目录。
    # 同时记入 seen，避免 BFS 从上层工作区进入该空间后再次展开它的子树。
    for raw in exact_roots:
        if not isinstance(raw, str) or not raw:
            continue
        p = Path(raw)
        if not p.is_absolute():
            continue
        resolved = str(p.resolve())
        if resolved in seen:
            continue
        seen.add(resolved)
        visited += 1
        record(p, str(p.parent))

    for raw in roots:
        if not isinstance(raw, str) or not raw:
            continue
        p = Path(raw)
        if not p.is_absolute():
            continue
        resolved = str(p.resolve())
        if resolved in seen:
            continue
        seen.add(resolved)
        queue.append((p, resolved, 0))

    while queue and visited < max_dirs and len(found) < max_spaces * 3:
        directory, root, depth = queue.popleft()
        visited += 1
        record(directory, root)
        if depth >= max_depth:
            continue
        try:
            entries = list(directory.iterdir())
        except OSError:
            continue
        for ent in entries:
            if ent.name in SKIP_DIRS or ent.name.startswith('.'):
                continue
            try:
                if not ent.is_dir() or ent.is_symlink():
                    continue
                child = str(ent.resolve())
            except OSError:
                continue
            if child in seen:
                continue
            seen.add(child)
            queue.append((ent, root, depth + 1))

    spaces = sorted(found.values(), key=lambda s: (-s['updatedAt'], s['cwd']))[:max_spaces]
    # 空间名与所属工作区的相对路径一起给前端展示，重名时也能区分
    for s in spaces:
        try:
            rel = Path(s['cwd']).relative_to(s['root']).as_posix()
        except ValueError:
            rel = Path(s['cwd']).name
        s['relativePath'] = rel
    print(json.dumps({'spaces': spaces, 'visited': visited}, ensure_ascii=False))


if __name__ == '__main__':
    main()
