#!/usr/bin/env python3
"""联网获取数据集：搜索公开数据集、按 URL 下载，或下载 HuggingFace 数据集仓库。

用法：
  python fetch_dataset.py --mode search --query "sentiment analysis" [--limit 8] [--proxy URL]
  python fetch_dataset.py --mode download --url https://... --dest data/raw/file.csv [--max-bytes 104857600] [--extract] [--proxy URL]
  python fetch_dataset.py --mode download --url hf://<repo-id> --dest data/raw [--proxy URL]

安全与隔离：
- ROOT = Path.cwd().resolve()（由 DSH 总线注入的可信 session 工作区/实验目录）；
  所有落盘目标必须经 canonical resolve 后仍在 ROOT 内，拒绝绝对路径与 .. 逃逸。
- 仅允许 http/https；拒绝 userinfo、私网/回环/元数据地址（防 SSRF 触达本机 DSH 接口
  与同机其他租户服务）；重定向每一跳重新校验。
- 下载有大小上限、超时；解压支持 zip / tar(.gz/.bz2/.xz)，带 zip-slip 防护与数量/体积上限。
- 不写死任何数据集格式或 pipeline：下载只是把文件放进工作区，切分/评分仍由 agent 决定。
- --proxy 仅作用于本次 urllib opener，不修改全局环境，也不影响 DSH 其他联网。
"""
import argparse
import io
import ipaddress
import json
import os
import socket
import sys
import tarfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path.cwd().resolve()
HF_API = "https://huggingface.co/api/datasets"
DEFAULT_MAX_BYTES = 200 * 1024 * 1024
HARD_MAX_BYTES = 1024 * 1024 * 1024
DEFAULT_TIMEOUT = 30
MAX_FILES = 200


class FetchError(Exception):
    pass


def is_blocked_host(host):
    """拒绝本机/私网/链路本地/保留地址，避免 SSRF 打到 DSH 或同机租户服务。"""
    if not host:
        return True
    low = host.lower()
    if low in ("localhost", "localhost.localdomain") or low.endswith(".localhost") or low.endswith(".local"):
        return True
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        # 解析失败由后续请求报网络错误，不在此处误判
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast
                or ip.is_reserved or ip.is_unspecified):
            return True
    return False


def validate_url(url, allow_hf_scheme=False):
    if allow_hf_scheme and url.startswith("hf://"):
        repo = url[5:].strip("/")
        if not repo or "/" not in repo or any(c in repo for c in ("?", "#", "\\", "..")):
            raise FetchError("hf:// 仓库格式应为 hf://<owner>/<repo>")
        return "hf", repo
    p = urllib.parse.urlsplit(url)
    if p.scheme not in ("http", "https") or not p.netloc or p.username or p.password:
        raise FetchError("仅支持不含凭据的 http/https URL（或 hf://<owner>/<repo>）")
    if is_blocked_host(p.hostname):
        raise FetchError(f"拒绝访问本机/私网地址：{p.hostname}")
    return "url", url


def build_opener(proxy, timeout):
    handlers = []
    if proxy:
        pp = urllib.parse.urlsplit(proxy)
        if pp.scheme not in ("http", "https") or not pp.netloc or pp.username or pp.password:
            raise FetchError("--proxy 应为不含凭据的 http(s)://host:port")
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))

    class SafeRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            validate_url(urllib.parse.urljoin(req.full_url, newurl))
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    handlers.append(SafeRedirect())
    return urllib.request.build_opener(*handlers)


def http_get(opener, url, timeout):
    validate_url(url)
    try:
        return opener.open(urllib.request.Request(url, headers={"User-Agent": "lightdl-fetch/1.0"}), timeout=timeout)
    except urllib.error.HTTPError as e:
        raise FetchError(f"HTTP {e.code} {e.reason}: {url}")
    except urllib.error.URLError as e:
        raise FetchError(
            f"网络请求失败：{e.reason}（{url}）。"
            "若本机需要代理，请给 lightdl_fetch_dataset 传 proxy 参数，例如 http://127.0.0.1:11888"
        )


def safe_dest(rel):
    if not rel or os.path.isabs(rel):
        raise FetchError("dest 必须是相对当前工作区的相对路径")
    target = (ROOT / rel).resolve()
    if target != ROOT and ROOT not in target.parents:
        raise FetchError("dest 越出当前工作区，拒绝写入")
    return target


def guess_name(url, fallback="dataset.bin"):
    name = Path(urllib.parse.urlsplit(url).path).name
    return urllib.parse.unquote(name) or fallback


def download_to(opener, url, dest, max_bytes, timeout):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    total = 0
    with http_get(opener, url, timeout) as resp:
        ctype = resp.headers.get("Content-Type", "")
        clen = resp.headers.get("Content-Length")
        if clen and clen.isdigit() and int(clen) > max_bytes:
            raise FetchError(f"远程文件 {int(clen)} 字节超过上限 {max_bytes}；可调大 max_bytes")
        with open(tmp, "wb") as f:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise FetchError(f"下载超过上限 {max_bytes} 字节，已中止")
                f.write(chunk)
    tmp.replace(dest)
    return total, ctype


def extract_archive(path, target_dir, max_bytes):
    target_dir.mkdir(parents=True, exist_ok=True)
    count = 0
    total = 0
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                count += 1
                if count > MAX_FILES:
                    raise FetchError(f"压缩包文件数超过上限 {MAX_FILES}")
                out = (target_dir / info.filename).resolve()
                if target_dir.resolve() not in out.parents:
                    raise FetchError(f"压缩包包含逃逸路径：{info.filename}")
                total += info.file_size
                if total > max_bytes:
                    raise FetchError(f"解压后体积超过上限 {max_bytes}")
                with zf.open(info) as src, open(out, "wb") as dst:
                    while True:
                        chunk = src.read(256 * 1024)
                        if not chunk:
                            break
                        dst.write(chunk)
    elif tarfile.is_tarfile(path):
        with tarfile.open(path) as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                count += 1
                if count > MAX_FILES:
                    raise FetchError(f"压缩包文件数超过上限 {MAX_FILES}")
                out = (target_dir / member.name).resolve()
                if target_dir.resolve() not in out.parents:
                    raise FetchError(f"压缩包包含逃逸路径：{member.name}")
                total += member.size
                if total > max_bytes:
                    raise FetchError(f"解压后体积超过上限 {max_bytes}")
                src = tf.extractfile(member)
                if src is None:
                    continue
                with src, open(out, "wb") as dst:
                    while True:
                        chunk = src.read(256 * 1024)
                        if not chunk:
                            break
                        dst.write(chunk)
    else:
        raise FetchError("仅支持自动解压 .zip / .tar / .tar.gz / .tgz / .tar.bz2 / .tar.xz")
    return count, total


def search_datasets(opener, query, limit, timeout):
    qs = urllib.parse.urlencode({"search": query, "limit": limit, "sort": "downloads", "direction": "-1"})
    with http_get(opener, f"{HF_API}?{qs}", timeout) as resp:
        data = json.load(io.TextIOWrapper(resp, encoding="utf-8"))
    if not isinstance(data, list):
        raise FetchError("搜索接口返回格式异常")
    lines = [f"SEARCH query={query} count={len(data)}", "可用 hf://<id> 下载整个数据集，或按 URL 下载单个文件："]
    for row in data:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        lines.append(f"  {row['id']}  downloads={row.get('downloads', 0)}")
    return "\n".join(lines)


def download_hf_repo(opener, repo, dest, max_bytes, timeout, extract):
    url = f"{HF_API}/{repo}/tree/main?recursive=true&expand=false"
    with http_get(opener, url, timeout) as resp:
        tree = json.load(io.TextIOWrapper(resp, encoding="utf-8"))
    files = [x for x in tree if isinstance(x, dict) and x.get("type") == "file" and x.get("path")]
    if not files:
        raise FetchError(f"仓库 {repo} 没有可下载文件")
    if len(files) > MAX_FILES:
        raise FetchError(f"仓库文件数 {len(files)} 超过上限 {MAX_FILES}，请改用单文件 URL 下载")
    total = 0
    for item in files:
        rel = item["path"]
        out = safe_dest(str(Path(dest) / rel))
        size = item.get("size") or 0
        if size > max_bytes:
            raise FetchError(f"文件 {rel} 超过上限 {max_bytes} 字节")
        furl = f"https://huggingface.co/datasets/{repo}/resolve/main/{urllib.parse.quote(rel)}"
        n, _ = download_to(opener, furl, out, max_bytes, timeout)
        total += n
        print(f"  saved {rel} ({n} bytes)")
    print(f"DOWNLOADED repo=hf://{repo} files={len(files)} bytes={total} dir={dest}")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["search", "download"], required=True)
    ap.add_argument("--query", default="")
    ap.add_argument("--url", default="")
    ap.add_argument("--dest", default="data/raw")
    ap.add_argument("--proxy", default="")
    ap.add_argument("--limit", type=int, default=8)
    ap.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    ap.add_argument("--extract", action="store_true")
    ap.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    args = ap.parse_args()

    try:
        if args.mode == "search":
            if not args.query.strip():
                raise FetchError("search 模式需要 --query")
            opener = build_opener(args.proxy, args.timeout)
            print(search_datasets(opener, args.query.strip(), max(1, min(args.limit, 20)), args.timeout))
            return 0

        if not args.url.strip():
            raise FetchError("download 模式需要 --url")
        max_bytes = max(1, min(args.max_bytes, HARD_MAX_BYTES))
        kind, value = validate_url(args.url, allow_hf_scheme=True)
        opener = build_opener(args.proxy, args.timeout)
        target = safe_dest(args.dest)
        if kind == "hf":
            return download_hf_repo(opener, value, args.dest, max_bytes, args.timeout, args.extract)

        if target.is_dir() or args.dest.endswith("/"):
            target = target / guess_name(args.url)
        n, ctype = download_to(opener, value, target, max_bytes, args.timeout)
        print(f"DOWNLOADED path={args.dest} bytes={n} content-type={ctype}")
        if args.extract:
            folder = target.parent / (target.stem + "_extracted")
            count, total = extract_archive(target, folder, max_bytes)
            print(f"EXTRACTED dir={folder} files={count} bytes={total}")
        return 0
    except FetchError as e:
        raise SystemExit(str(e))


if __name__ == "__main__":
    main()
