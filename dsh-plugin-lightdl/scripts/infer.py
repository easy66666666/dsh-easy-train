#!/usr/bin/env python3
"""推理工具：模型训练好后，用它做单条 / 批量 / 交互推理。

它不认识模型类型、不认识数据格式——只提供"加载 predict 接口 + 跑推理"的壳。
权重从 artifacts/ 读（环境变量 ARTIFACTS_DIR，副本或当前目录），
具体怎么加载模型、怎么预处理/后处理，全在 agent 写的 predict.py 或 train.py 里。

三种模式（并列，不是流程）：
  单条    python3 infer.py --input '{"text": "..."}'
  批量    python3 infer.py --input-file in.jsonl --output-file out.jsonl
  交互    python3 infer.py            （无参数，逐行读 stdin，逐行输出）

接口约定（agent 实现其一即可）：
  predict.py 暴露 predict(row) -> 结果；没有则用 train.py 的 predict(row)。
  row 是 dict（JSONL 每行 json.loads 后）或 str（纯文本模式 --line-format raw）。

--line-format：
  json  每行是 JSON 对象 → dict 传给 predict（默认）
  raw   每行是纯文本 → str 传给 predict

输出：批量/交互模式每行一个 JSON {"input": ..., "output": ...}（raw 模式 output 直接是原值）。

用法（在实验目录里跑）：
  python3 infer.py --input '{"text":"咳嗽发热"}'
  python3 infer.py --input-file data/valid/prompts.jsonl --output-file predictions.jsonl
  python3 infer.py --module predict.py        # 指定用哪个文件里的 predict

注意：本工具不写死任何模型/格式。若你的推理需要特殊加载（LLM adapter、自定义 tokenizer），
在你自己的 predict.py 里写，本工具只负责调用它。也可以不用本工具，自己写推理脚本。
"""

import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path

# 实验根 = 当前工作目录（插件 spawn 时设为实验目录，产物都在工作区内）。
ROOT = Path.cwd().resolve()


def load_predict(module_name):
    """加载 predict(row)：优先指定文件，其次 predict.py，最后 train.py。"""
    candidates = [module_name] if module_name else ["predict.py", "train.py"]
    for name in candidates:
        p = Path(name)
        if not p.is_absolute():
            p = ROOT / p
        if not p.exists():
            continue
        spec = importlib.util.spec_from_file_location("_infer_target", p)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        if hasattr(mod, "predict"):
            return mod.predict
    raise SystemExit(
        "找不到 predict(row)：请在 predict.py 或 train.py 里暴露 predict(row)，"
        "或用 --module 指定文件")


def parse_row(line, line_format):
    if line_format == "json":
        return json.loads(line)
    return line


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", help="单条输入（字符串；json 模式需是 JSON 对象字符串）")
    ap.add_argument("--input-file", help="批量输入文件（逐行）")
    ap.add_argument("--output-file", help="批量输出文件（默认 stdout）")
    ap.add_argument("--module", help="指定含 predict(row) 的文件，默认 predict.py/train.py")
    ap.add_argument("--line-format", choices=["json", "raw"], default="json")
    args = ap.parse_args()

    predict = load_predict(args.module)

    # 产物目录可见性：和评分副本一致的约定
    os.environ.setdefault("ARTIFACTS_DIR", str(ROOT / "artifacts"))

    out_f = open(args.output_file, "w", encoding="utf-8") if args.output_file else sys.stdout

    try:
        if args.input is not None:
            row = parse_row(args.input, args.line_format)
            emit(predict(row), row, args.line_format, out_f)
        elif args.input_file:
            p = Path(args.input_file)
            if not p.exists():
                raise SystemExit(f"输入文件不存在：{p}")
            for line in p.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                row = parse_row(line, args.line_format)
                emit(predict(row), row, args.line_format, out_f)
        else:
            # 交互：逐行读 stdin
            for line in sys.stdin:
                if not line.strip():
                    continue
                row = parse_row(line.rstrip("\n"), args.line_format)
                emit(predict(row), row, args.line_format, out_f)
    finally:
        if out_f is not sys.stdout:
            out_f.close()


def emit(out, inp, line_format, stream):
    if line_format == "json":
        stream.write(json.dumps({"input": inp, "output": out}, ensure_ascii=False) + "\n")
    else:
        stream.write((json.dumps(out, ensure_ascii=False)
                      if not isinstance(out, str) else out) + "\n")


if __name__ == "__main__":
    main()
