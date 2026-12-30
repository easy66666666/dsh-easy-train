#!/usr/bin/env python3
"""只读校验一个目录是否符合 LightDL 实验空间导入规范。

stdin  JSON: {"path": "/abs/path/to/experiment-space"}
stdout JSON: {
  "ok": true,             # 脚本自身执行成功（与 valid 区分）
  "path": "/resolved",
  "valid": true|false,    # 是否符合导入规范
  "level": "space-root" | "swanlog-subdir" | "parent-workspace" | "missing" | "not-lightdl",
  "checks": [{"id","label","pass","detail"}],
  "reasons": ["..."],
  "childCandidates": ["..."],
  "space": { ... }        # 仅 valid=true 时返回，与 scan_spaces.py 结构一致
}

判定规范与 scan_spaces.py 共用同一套函数（单一真相源），不另写一套匹配规则。
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scan_spaces import lightdl_marker, read_runs  # noqa: E402

SCAFFOLD = ('harness.py', 'program.md', 'journal/results.tsv', 'prepare.py')


def check(raw):
    checks = []
    reasons = []
    child_candidates = []

    def add(cid, label, passed, detail=''):
        checks.append({'id': cid, 'label': label, 'pass': bool(passed), 'detail': detail})
        if not passed and detail:
            reasons.append(detail)

    path_value = raw if isinstance(raw, str) else ''
    absolute = bool(path_value) and Path(path_value).is_absolute()
    add('absolute', '绝对路径', absolute,
        '' if absolute else '请输入绝对路径（以 / 开头），例如 /abs/path/to/experiment-space')

    if not absolute:
        return {
            'ok': True, 'path': '', 'valid': False, 'level': 'missing',
            'checks': checks, 'reasons': reasons, 'childCandidates': child_candidates,
            'space': None,
        }

    try:
        directory = Path(path_value).expanduser().resolve()
    except (OSError, ValueError) as exc:
        add('exists', '目录存在', False, f'路径无法解析：{exc}')
        return {
            'ok': True, 'path': path_value, 'valid': False, 'level': 'missing',
            'checks': checks, 'reasons': reasons, 'childCandidates': child_candidates,
        }

    is_dir = directory.is_dir()
    add('exists', '目录存在且可访问', is_dir,
        '' if is_dir else f'目录不存在或不可读：{directory}')
    if not is_dir:
        return {
            'ok': True, 'path': str(directory), 'valid': False, 'level': 'missing',
            'checks': checks, 'reasons': reasons, 'childCandidates': child_candidates,
            'space': None,
        }

    index_path = directory / 'swanlog' / 'runs.swanlab'
    parent_has_index = (directory.parent / 'swanlog' / 'runs.swanlab').is_file()

    # 层级判定：必须是「实验空间根目录」，即直接包含 swanlog/ 的这一级
    if directory.name == 'swanlog' or parent_has_index:
        level = 'swanlog-subdir'
        detail = '选中的是 swanlog 子目录，请导入它的上一级目录（实验空间根目录，含 config.json 与 swanlog/）'
    elif index_path.is_file():
        level = 'space-root'
        detail = ''
    else:
        try:
            for ent in sorted(directory.iterdir()):
                if ent.is_dir() and (ent / 'swanlog' / 'runs.swanlab').is_file():
                    child_candidates.append(str(ent))
        except OSError:
            pass
        if child_candidates:
            level = 'parent-workspace'
            detail = ('选中的是上级工作区/父目录，请导入其中具体的实验空间根目录，例如：'
                      + child_candidates[0])
        else:
            level = 'not-lightdl'
            detail = '该目录是上级工作区目录，请选中其中含 swanlog/runs.swanlab 的实验空间根目录'
    add('level', '导入层级：实验空间根目录', level == 'space-root', detail)

    has_index = index_path.is_file()
    add('index', '含 swanlog/runs.swanlab 索引', has_index,
        '' if has_index else '缺少 swanlog/runs.swanlab（需先在实验空间里跑至少一轮 lightdl_trial）')

    experiment_count = 0
    project_name = ''
    if has_index:
        project_name, experiments = read_runs(index_path)
        experiment_count = len(experiments)
        add('runs', '索引含至少 1 条 SwanLab 实验', experiment_count > 0,
            '' if experiment_count > 0 else 'swanlog/runs.swanlab 没有可读的实验记录，请确认索引文件未损坏')

    exp_id = None
    try:
        exp_id = lightdl_marker(directory)
    except OSError:
        exp_id = None
    add('scaffold', '符合 LightDL 实验空间规范', exp_id is not None,
        '' if exp_id is not None else
        '缺少 LightDL 脚手架痕迹：需有 config.json（含 exp_id）或 '
        + ' / '.join(SCAFFOLD) + ' 之一；普通 SwanLab 目录或其他项目目录不能导入')

    valid = all(c['pass'] for c in checks)
    space = None
    if valid:
        try:
            updated_at = index_path.stat().st_mtime
        except OSError:
            updated_at = 0
        space = {
            'cwd': str(directory),
            'root': str(directory.parent),
            'name': exp_id or project_name or directory.name,
            'expId': exp_id,
            'projectName': project_name,
            'swanlog': str(directory / 'swanlog'),
            'updatedAt': updated_at,
            'relativePath': directory.name,
            'experiments': experiments,
            'imported': True,
        }
    return {
        'ok': True, 'path': str(directory), 'valid': valid, 'level': level,
        'checks': checks, 'reasons': reasons, 'childCandidates': child_candidates,
        'experimentCount': experiment_count, 'space': space,
    }


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = {}
    try:
        result = check(payload.get('path'))
    except Exception as exc:
        result = {
            'ok': False, 'path': '', 'valid': False, 'level': 'missing',
            'checks': [], 'reasons': [f'校验脚本异常：{exc}'],
            'childCandidates': [], 'space': None,
        }
    print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
