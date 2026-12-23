#!/usr/bin/env python3
"""联网获取数据集：搜索公开数据集、查看文件清单、按 URL 下载，或下载数据集仓库/单文件。

支持的数据源：
- HuggingFace：hf://<owner>/<repo>[/<path>]；无代理时自动从 huggingface.co 回退到镜像 hf-mirror.com
- ModelScope（魔搭，国内直连）：ms://<namespace>/<name>[/<path>]；也支持 modelscope:// 前缀
- 数据集网页链接会自动归一：https://huggingface.co/datasets/<owner>/<repo>、https://hf-mirror.com/datasets/...、
  https://www.modelscope.cn/datasets/<namespace>/<name> 可直接作为 url 传入

用法：
  python fetch_dataset.py --mode search --query "sentiment analysis" [--limit 8] [--source auto|hf|hf-mirror|modelscope] [--proxy URL]
  python fetch_dataset.py --mode list --url hf://<owner>/<repo>[/<path>] [--proxy URL]
  python fetch_dataset.py --mode list --url ms://<namespace>/<name>[/<path>] [--proxy URL]
  python fetch_dataset.py --mode download --url https://... --dest data/raw/file.csv [--max-bytes 104857600] [--extract] [--proxy URL]
  python fetch_dataset.py --mode download --url hf://<owner>/<repo>[/<path>] --dest data/raw [--include "*.tar.gz,*.txt"] [--proxy URL]
  python fetch_dataset.py --mode download --url ms://<namespace>/<name>[/<path>] --dest data/raw [--include "*.tar.gz,*.txt"] [--proxy URL]

安全与隔离：
- ROOT = Path.cwd().resolve()（由 DSH 总线注入的可信 session 工作区/实验目录）；
  所有落盘目标必须经 canonical resolve 后仍在 ROOT 内，拒绝绝对路径与 .. 逃逸。
- 仅允许 http/https（以及 hf:// / ms:// 数据集源）；拒绝 userinfo、私网/回环/元数据地址（防 SSRF 触达本机 DSH 接口
  与同机其他租户服务）；重定向每一跳重新校验。
- 下载有大小上限、超时；解压支持 zip / tar(.gz/.bz2/.xz)，带 zip-slip 防护与数量/体积上限。
- 不写死任何数据集格式或 pipeline：下载只是把文件放进工作区，切分/评分仍由 agent 决定。
- --proxy 仅作用于本次 urllib opener，不修改全局环境，也不影响 DSH 其他联网；不传 proxy 时 HF 自动走镜像。
"""
import argparse
import fnmatch
import http.client
import io
import ipaddress
import json
import os
import shutil
import socket
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path.cwd().resolve()
HF_OFFICIAL = "https://huggingface.co"
HF_MIRROR = "https://hf-mirror.com"
HF_WEB_HOSTS = ("huggingface.co", "www.huggingface.co", "hf-mirror.com", "www.hf-mirror.com")
MS_BASE = "https://www.modelscope.cn"
MS_API = MS_BASE + "/api/v1"
MS_WEB_HOSTS = ("modelscope.cn", "www.modelscope.cn")
# 运行时状态：source=auto|hf|hf-mirror；base=已探明可用的 HF 端点（记住后后续请求直接复用）
_HF = {"source": "auto", "base": None}
DEFAULT_MAX_BYTES = 200 * 1024 * 1024
# 真实图像数据集单文件常见 1-3GB（如车牌 LMDB zip 1.3GB、图片 tar.gz 682MB），硬上限放宽到 16GB，
# 同时用磁盘剩余空间检查兜底，避免写满磁盘。
HARD_MAX_BYTES = 16 * 1024 * 1024 * 1024
DISK_SAFETY_MARGIN = 256 * 1024 * 1024
DEFAULT_TIMEOUT = 30
# 仓库下载：默认最多选 2000 个文件（真实数据集动辄几百上千个小文件），工具参数 max_files 可调，硬上限 20000。
DEFAULT_MAX_FILES = 2000
HARD_MAX_FILES = 20000
# 解压：文件数与解压后体积独立设限（真实图片压缩包常有上万张图、解压后上 GB），与下载预算 max_bytes 解耦。
MAX_EXTRACT_FILES = 50000
HARD_EXTRACT_BYTES = 16 * 1024 * 1024 * 1024
# 网络：HF / 代理偶发 TLS 断流（SSL UNEXPECTED_EOF）、读超时或 502，自动重试；
# 大文件（几百 MB ~ 数 GB）可能需要几十次断点续传，给足尝试次数并设总时长上限。
HTTP_RETRIES = 4
DOWNLOAD_ATTEMPTS = 60
DOWNLOAD_MAX_SECONDS = 30 * 60
DOWNLOAD_MIN_READ_TIMEOUT = 60
DOWNLOAD_PROGRESS_BYTES = 32 * 1024 * 1024
RETRYABLE_HTTP_CODES = (429, 500, 502, 503, 504)
ARCHIVE_SUFFIXES = (".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".zip", ".tar")


class FetchError(Exception):
    pass


def human_size(n):
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.1f}{unit}"
        n /= 1024
    return f"{n:.1f}GB"


def split_hf_spec(spec):
    """把 hf:// / ms:// 后面的 <owner>/<repo>[/<仓库内路径>] 拆成 (repo, subpath)。"""
    parts = [p for p in spec.strip("/").split("/") if p]
    return "/".join(parts[:2]), "/".join(parts[2:])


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


def _web_url_to_scheme(url):
    """把数据集网页链接归一成 hf:// / ms:// 源，返回 (kind, spec) 或 None。"""
    p = urllib.parse.urlsplit(url)
    host = (p.hostname or "").lower()
    segs = [s for s in p.path.split("/") if s]
    if len(segs) < 3 or segs[0] != "datasets":
        return None
    if host in HF_WEB_HOSTS:
        kind, rest = "hf", segs[3:]
        if rest and rest[0] in ("tree", "blob", "resolve") and len(rest) >= 2:
            rest = rest[2:]
    elif host in MS_WEB_HOSTS:
        kind, rest = "ms", segs[3:]
        if rest and rest[0] in ("file", "files") and len(rest) >= 2:
            rest = rest[2:]
    else:
        return None
    repo = "/".join(segs[1:3])
    sub = "/".join(rest)
    return kind, f"{repo}/{sub}" if sub else repo


def validate_url(url, allow_hf_scheme=False):
    if allow_hf_scheme and url.startswith("hf://"):
        rest = url[5:].strip("/")
        parts = [p for p in rest.split("/") if p]
        if len(parts) < 2 or any(c in rest for c in ("?", "#", "\\", "..")):
            raise FetchError("hf:// 格式应为 hf://<owner>/<repo> 或 hf://<owner>/<repo>/<仓库内文件路径>")
        return "hf", "/".join(parts)
    if allow_hf_scheme and url.startswith(("ms://", "modelscope://")):
        rest = url.split("://", 1)[1].strip("/")
        parts = [p for p in rest.split("/") if p]
        if len(parts) < 2 or any(c in rest for c in ("?", "#", "\\", "..")):
            raise FetchError("ms:// 格式应为 ms://<namespace>/<name> 或 ms://<namespace>/<name>/<仓库内文件路径>")
        return "ms", "/".join(parts)
    p = urllib.parse.urlsplit(url)
    if p.scheme not in ("http", "https") or not p.netloc or p.username or p.password:
        raise FetchError("仅支持不含凭据的 http/https URL（或 hf://<owner>/<repo>、ms://<namespace>/<name>）")
    if is_blocked_host(p.hostname):
        raise FetchError(f"拒绝访问本机/私网地址：{p.hostname}")
    if allow_hf_scheme:
        converted = _web_url_to_scheme(url)
        if converted:
            return converted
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


def _open_once(opener, url, timeout, headers=None):
    hdrs = {"User-Agent": "lightdl-fetch/1.0"}
    if headers:
        hdrs.update(headers)
    return opener.open(urllib.request.Request(url, headers=hdrs), timeout=timeout)


def _retryable(exc):
    """可重试的网络层错误：TLS 断流/连接被掐/超时/对端重置，以及 429/5xx。"""
    if isinstance(exc, urllib.error.HTTPError):
        return exc.code in RETRYABLE_HTTP_CODES
    return isinstance(exc, (urllib.error.URLError, OSError, http.client.HTTPException))


def _reason(exc):
    return getattr(exc, "reason", None) or exc


def http_get(opener, url, timeout, headers=None):
    validate_url(url)
    last = None
    for attempt in range(1, HTTP_RETRIES + 1):
        try:
            return _open_once(opener, url, timeout, headers)
        except urllib.error.HTTPError as e:
            if _retryable(e) and attempt < HTTP_RETRIES:
                last = e
                time.sleep(1.0 * attempt)
                continue
            raise FetchError(f"HTTP {e.code} {e.reason}: {url}")
        except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
            last = e
            if attempt < HTTP_RETRIES:
                time.sleep(1.0 * attempt)
                continue
    raise FetchError(
        f"网络请求失败：{_reason(last)}（{url}）。已自动重试 {HTTP_RETRIES} 次仍失败；"
        "若本机需要代理，请给 lightdl_fetch_dataset 传 proxy 参数，例如 http://127.0.0.1:11888"
    )


def hf_bases(source=None):
    """按 source 返回 HF 端点候选：auto=官方→镜像，hf=仅官方，hf-mirror=仅镜像。"""
    src = source or _HF["source"]
    if src == "hf":
        return [HF_OFFICIAL]
    if src == "hf-mirror":
        return [HF_MIRROR]
    return [HF_OFFICIAL, HF_MIRROR]


def hf_candidates():
    """优先已探明可用的端点，其余作为回退候选。"""
    bases = hf_bases()
    cur = _HF.get("base")
    if cur in bases:
        return [cur] + [b for b in bases if b != cur]
    return bases


def _net_failure(msg):
    """是否属于网络层失败（可切换端点/镜像重试）；4xx 业务错误不切换。"""
    if msg.startswith(("网络请求失败", "下载失败")):
        return True
    return any(msg.startswith(f"HTTP {c} ") for c in RETRYABLE_HTTP_CODES)


def hf_get(opener, path, timeout, headers=None):
    """GET 一个 HF API 路径（path 以 / 开头）：官方不可达/5xx 时自动切 hf-mirror.com 镜像，并记住可用端点。"""
    bases = hf_candidates()
    last = None
    for i, base in enumerate(bases):
        try:
            resp = http_get(opener, base + path, timeout, headers)
            _HF["base"] = base
            return resp
        except FetchError as e:
            last = e
            if _net_failure(str(e)):
                if i + 1 < len(bases):
                    continue
                if len(bases) > 1:
                    raise FetchError(
                        f"{e}（HF 官方与镜像 hf-mirror.com 均不可达；可传 proxy 参数，例如 http://127.0.0.1:11888）"
                    ) from e
            raise
    raise last


def hf_file_url(repo, path, base=None):
    base = base or _HF.get("base") or hf_bases()[0]
    return f"{base}/datasets/{repo}/resolve/main/{urllib.parse.quote(path)}"


def hf_download_file(opener, repo, path, out, max_bytes, timeout):
    """下载 HF 仓库单文件；当前端点网络失败时自动切换另一端点（官方↔镜像）重试。"""
    bases = hf_candidates()
    last = None
    per_endpoint = max(6, DOWNLOAD_ATTEMPTS // max(1, len(bases)))
    for i, base in enumerate(bases):
        try:
            n, ctype = download_to(opener, hf_file_url(repo, path, base), out, max_bytes, timeout, attempts=per_endpoint)
            _HF["base"] = base
            return n, ctype
        except FetchError as e:
            last = e
            if _net_failure(str(e)):
                if i + 1 < len(bases):
                    continue
                if len(bases) > 1:
                    raise FetchError(
                        f"{e}（HF 官方与镜像 hf-mirror.com 均下载失败；可传 proxy 参数，例如 http://127.0.0.1:11888）"
                    ) from e
            raise
    raise last


def ms_get_json(opener, url, timeout):
    """ModelScope JSON 接口（国内可直连，无需代理）。"""
    with http_get(opener, url, timeout, headers={"Accept": "application/json"}) as resp:
        try:
            data = json.load(io.TextIOWrapper(resp, encoding="utf-8"))
        except ValueError as e:
            raise FetchError(f"ModelScope 接口返回非 JSON：{url}") from e
    if not isinstance(data, dict):
        raise FetchError(f"ModelScope 接口返回格式异常：{url}")
    return data


def safe_dest(rel):
    if not rel or os.path.isabs(rel):
        raise FetchError("dest 必须是相对当前工作区的相对路径")
    target = (ROOT / rel).resolve()
    if target != ROOT and ROOT not in target.parents:
        raise FetchError("dest 越出当前工作区，拒绝写入")
    return target


def looks_like_file_dest(dest):
    """dest 是否像文件路径（而不是目录）：不是已存在目录、不以 / 结尾、最后一段带扩展名。"""
    if not dest or dest.endswith("/"):
        return False
    p = ROOT / dest
    if p.is_dir():
        return False
    return "." in Path(dest).name


def check_disk_space(target_dir, needed):
    """落盘前检查磁盘剩余空间（留安全余量），避免下到一半写满磁盘。"""
    probe = target_dir if target_dir.exists() else target_dir.parent
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    try:
        free = shutil.disk_usage(probe).free
    except OSError:
        return
    if needed > free - DISK_SAFETY_MARGIN:
        raise FetchError(
            f"磁盘剩余空间不足：本次需要 {human_size(needed)}，目标磁盘剩余 {human_size(free)}"
            f"（保留 {human_size(DISK_SAFETY_MARGIN)} 余量）。请清理空间，或用 include 只挑需要的文件。"
        )


def guess_name(url, fallback="dataset.bin"):
    name = Path(urllib.parse.urlsplit(url).path).name
    return urllib.parse.unquote(name) or fallback


def _head_content_length(opener, url, timeout):
    """用 HEAD 探测远端文件总长度，用于判断 .part 是否已完整；失败返回 None。"""
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "lightdl-fetch/1.0"})
        with opener.open(req, timeout=timeout) as resp:
            clen = resp.headers.get("Content-Length")
            return int(clen) if clen and clen.isdigit() else None
    except (urllib.error.URLError, OSError, http.client.HTTPException):
        return None


def download_to(opener, url, dest, max_bytes, timeout, attempts=None):
    """下载到 dest：网络抖动/读超时自动重试；已落盘的 .part 用 Range 断点续传，不必从头再来。
    大文件输出进度；本地写入失败与网络读失败分开处理；416 时先用 HEAD 核实 .part 是否已完整。"""
    limit = attempts or DOWNLOAD_ATTEMPTS
    if dest.is_dir():
        raise FetchError(
            f"目标路径是一个已存在的目录：{dest}；请把 dest 换成文件路径，或换一个目录名"
        )
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    ctype = ""
    last = None
    started = time.monotonic()
    # 大文件读流给更宽松的 socket 超时，避免慢速链路超过 30s 无数据就被判失败
    stream_timeout = max(timeout, DOWNLOAD_MIN_READ_TIMEOUT)
    for attempt in range(1, limit + 1):
        elapsed = time.monotonic() - started
        if elapsed > DOWNLOAD_MAX_SECONDS:
            hint = f"，已保留 .part（{human_size(tmp.stat().st_size)}）" if tmp.exists() else ""
            raise FetchError(
                f"下载总时长超过 {DOWNLOAD_MAX_SECONDS // 60} 分钟（尝试 {attempt - 1} 次，最后错误：{_reason(last)}）"
                f"（{url}）{hint}；再次调用会从断点续传，也可传 proxy 或 source=hf-mirror 换链路"
            )
        try:
            offset = tmp.stat().st_size if tmp.exists() else 0
            headers = {"Range": f"bytes={offset}-"} if offset > 0 else None
            with _open_once(opener, url, stream_timeout, headers) as resp:
                status = getattr(resp, "status", 200)
                ctype = resp.headers.get("Content-Type", "")
                clen = resp.headers.get("Content-Length")
                if status == 206 and offset > 0:
                    total = offset
                    mode = "ab"
                    expected = offset + int(clen) if clen and clen.isdigit() else None
                    if clen and clen.isdigit():
                        if total + int(clen) > max_bytes:
                            raise FetchError(
                                f"远程文件 {total + int(clen)} 字节（{human_size(total + int(clen))}）超过上限 "
                                f"max_bytes={max_bytes}（{human_size(max_bytes)}）；"
                                f"请把 max_bytes 调到至少 {total + int(clen)}（硬上限 {human_size(HARD_MAX_BYTES)}）"
                            )
                        check_disk_space(dest.parent, int(clen))
                else:
                    total = 0
                    mode = "wb"
                    expected = int(clen) if clen and clen.isdigit() else None
                    if clen and clen.isdigit():
                        if int(clen) > max_bytes:
                            raise FetchError(
                                f"远程文件 {int(clen)} 字节（{human_size(int(clen))}）超过上限 "
                                f"max_bytes={max_bytes}（{human_size(max_bytes)}）；"
                                f"请把 max_bytes 调到至少 {int(clen)}（硬上限 {human_size(HARD_MAX_BYTES)}）"
                            )
                        check_disk_space(dest.parent, int(clen))
                    if offset > 0:
                        print(f"  ... 服务端忽略 Range，从 0 重新下载（{human_size(offset)} 的 .part 已丢弃）", flush=True)
                if expected and expected > DOWNLOAD_PROGRESS_BYTES:
                    print(
                        f"  ... 开始下载 {human_size(expected)}"
                        + (f"（已从断点 {human_size(offset)} 续传）" if offset > 0 else ""),
                        flush=True,
                    )
                try:
                    f = open(tmp, mode)
                except OSError as e:
                    raise FetchError(f"无法打开 {tmp}：{e}（磁盘空间不足或无写权限）") from e
                next_report = total + DOWNLOAD_PROGRESS_BYTES
                with f:
                    while True:
                        # 注意：resp.read() 的网络/超时错误（socket.timeout 是 OSError 子类）
                        # 必须留给外层重试处理，不要当成"磁盘写失败"直接中止。
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > max_bytes:
                            raise FetchError(
                                f"下载超过上限 max_bytes={max_bytes}（{human_size(max_bytes)}），已中止；"
                                f"请把 max_bytes 调大（硬上限 {human_size(HARD_MAX_BYTES)}）"
                            )
                        try:
                            f.write(chunk)
                        except OSError as e:
                            raise FetchError(f"写入 {tmp} 失败：{e}（磁盘空间不足或无写权限）") from e
                        if expected and total >= next_report:
                            print(f"  ... {human_size(total)} / {human_size(expected)}", flush=True)
                            next_report = total + DOWNLOAD_PROGRESS_BYTES
            try:
                tmp.replace(dest)
            except OSError as e:
                raise FetchError(f"下载完成但无法写入目标 {dest}：{e}（目标是否为已存在目录或无写权限）") from e
            return total, ctype
        except FetchError:
            raise
        except urllib.error.HTTPError as e:
            if e.code == 416 and tmp.exists():
                # .part 可能已完整（上次 rename 失败）：先 HEAD 核实，完整就直接落地，避免重下几 GB
                remote_size = _head_content_length(opener, url, stream_timeout)
                local_size = tmp.stat().st_size if tmp.exists() else 0
                if remote_size is not None and local_size == remote_size:
                    if remote_size > max_bytes:
                        raise FetchError(
                            f"远程文件 {remote_size} 字节（{human_size(remote_size)}）超过上限 "
                            f"max_bytes={max_bytes}；请把 max_bytes 调到至少 {remote_size}"
                        )
                    try:
                        tmp.replace(dest)
                    except OSError as err:
                        raise FetchError(f"下载完成但无法写入目标 {dest}：{err}") from err
                    print(f"  ... 断点文件已完整（{human_size(local_size)}），直接落地", flush=True)
                    return local_size, ctype
                try:
                    tmp.unlink()
                except OSError:
                    pass
                last = e
                if attempt < limit:
                    time.sleep(min(2.0, 0.5 * attempt))
                    continue
                raise FetchError(f"HTTP 416 Range Not Satisfiable: {url}（已清理残留 .part 仍失败）")
            if _retryable(e) and attempt < limit:
                last = e
                time.sleep(min(2.0, 0.5 * attempt))
                continue
            raise FetchError(f"HTTP {e.code} {e.reason}: {url}")
        except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
            last = e
            if attempt < limit:
                time.sleep(min(2.0, 0.5 * attempt))
                continue
    hint = f"，已保留 .part（{human_size(tmp.stat().st_size)}）" if tmp.exists() else ""
    raise FetchError(
        f"下载失败：{_reason(last)}（{url}）。已自动重试 {limit} 次仍失败{hint}；"
        "再次调用会从断点续传；也可传 proxy 或 source=hf-mirror 换链路"
    )


def extract_archive(path, target_dir):
    target_dir.mkdir(parents=True, exist_ok=True)
    count = 0
    total = 0
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as zf:
            infos = [i for i in zf.infolist() if not i.is_dir()]
            declared = sum(i.file_size for i in infos)
            if len(infos) > MAX_EXTRACT_FILES:
                raise FetchError(f"压缩包文件数 {len(infos)} 超过上限 {MAX_EXTRACT_FILES}")
            if declared > HARD_EXTRACT_BYTES:
                raise FetchError(f"解压后体积 {human_size(declared)} 超过上限 {human_size(HARD_EXTRACT_BYTES)}")
            check_disk_space(target_dir, declared)
            for info in infos:
                count += 1
                out = (target_dir / info.filename).resolve()
                if target_dir.resolve() not in out.parents:
                    raise FetchError(f"压缩包包含逃逸路径：{info.filename}")
                total += info.file_size
                out.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, open(out, "wb") as dst:
                    while True:
                        chunk = src.read(256 * 1024)
                        if not chunk:
                            break
                        dst.write(chunk)
    elif tarfile.is_tarfile(path):
        with tarfile.open(path) as tf:
            members = [m for m in tf.getmembers() if m.isfile()]
            declared = sum(m.size for m in members)
            if len(members) > MAX_EXTRACT_FILES:
                raise FetchError(f"压缩包文件数 {len(members)} 超过上限 {MAX_EXTRACT_FILES}")
            if declared > HARD_EXTRACT_BYTES:
                raise FetchError(f"解压后体积 {human_size(declared)} 超过上限 {human_size(HARD_EXTRACT_BYTES)}")
            check_disk_space(target_dir, declared)
            for member in members:
                count += 1
                out = (target_dir / member.name).resolve()
                if target_dir.resolve() not in out.parents:
                    raise FetchError(f"压缩包包含逃逸路径：{member.name}")
                total += member.size
                src = tf.extractfile(member)
                if src is None:
                    continue
                out.parent.mkdir(parents=True, exist_ok=True)
                with src, open(out, "wb") as dst:
                    while True:
                        chunk = src.read(256 * 1024)
                        if not chunk:
                            break
                        dst.write(chunk)
    else:
        raise FetchError("仅支持自动解压 .zip / .tar / .tar.gz / .tgz / .tar.bz2 / .tar.xz")
    return count, total


def _hf_search(opener, query, limit, timeout):
    qs = urllib.parse.urlencode({"search": query, "limit": limit, "sort": "downloads", "direction": "-1"})
    with hf_get(opener, f"/api/datasets?{qs}", timeout) as resp:
        data = json.load(io.TextIOWrapper(resp, encoding="utf-8"))
    if not isinstance(data, list):
        raise FetchError("搜索接口返回格式异常")
    return data


def _ms_search(opener, query, limit, timeout):
    qs = urllib.parse.urlencode({"PageSize": limit, "PageNumber": 1, "Query": query})
    data = ms_get_json(opener, f"{MS_API}/dolphin/datasets?{qs}", timeout)
    if data.get("Code") != 200:
        raise FetchError(f"ModelScope 搜索接口返回错误：{data.get('Message') or data.get('Code')}")
    rows = data.get("Data")
    if not isinstance(rows, list):
        raise FetchError("ModelScope 搜索接口返回格式异常")
    return rows


def _shorten_candidates(query):
    """多词/整句搜索 0 命中时，从尾部逐个去词重试；多词查询最多缩到 2 个词，
    避免缩成单个泛词（如 chinese）召回一堆完全不相关的数据集。"""
    words = query.split()
    if len(words) <= 2:
        return [query]
    return [query] + [" ".join(words[:n]) for n in range(len(words) - 1, 1, -1)]


def _search_hf_section(opener, query, limit, timeout, source):
    data = []
    used = query
    err = None
    for cand in _shorten_candidates(query):
        try:
            data = _hf_search(opener, cand, limit, timeout)
        except FetchError as e:
            if source == "auto":
                err = e
                break
            raise
        if data:
            used = cand
            break
    if err is not None:
        return [f"[HF] 搜索失败：{err}"], 0
    via = "（已走镜像 hf-mirror.com）" if _HF.get("base") == HF_MIRROR else ""
    if data and used != query:
        lines = [
            f"[HF] SEARCH query={used} count={len(data)}{via}"
            f"（原关键词 \"{query}\" 命中 0 条，已自动缩短关键词；HF 搜索按仓库名子串匹配，词越多越难命中）"
        ]
    elif not data:
        lines = [
            f"[HF] SEARCH query={query} count=0{via}"
            "（HF 搜索按仓库名子串匹配：词太多或中文整句通常搜不到，换更短/更通用的英文词，如 license plate、chinese license）"
        ]
    else:
        lines = [f"[HF] SEARCH query={query} count={len(data)}{via}"]
    lines.append("  可用 hf://<owner>/<repo> 下载整个数据集，或 hf://<owner>/<repo>/<文件路径> 下单个文件：")
    for row in data:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        lines.append(f"  {row['id']}  downloads={row.get('downloads', 0)}")
    return lines, len(data)


def _search_ms_section(opener, query, limit, timeout, source):
    data = []
    used = query
    err = None
    for cand in _shorten_candidates(query):
        try:
            data = _ms_search(opener, cand, limit, timeout)
        except FetchError as e:
            if source == "auto":
                err = e
                break
            raise
        if data:
            used = cand
            break
    if err is not None:
        return [f"[MODELSCOPE] 搜索失败：{err}"], 0
    if data and used != query:
        lines = [
            f"[MODELSCOPE] SEARCH query={used} count={len(data)}"
            f"（原关键词 \"{query}\" 命中 0 条，已自动缩短关键词）"
        ]
    elif not data:
        lines = [
            f"[MODELSCOPE] SEARCH query={query} count=0"
            "（换更短的关键词重试，中英文均可，如 车牌识别 / license plate / mnist）"
        ]
    else:
        lines = [f"[MODELSCOPE] SEARCH query={query} count={len(data)}"]
    lines.append("  可用 ms://<namespace>/<name> 下载整个数据集，或 ms://<namespace>/<name>/<文件路径> 下单个文件：")
    for row in data:
        if not isinstance(row, dict) or not row.get("Namespace") or not row.get("Name"):
            continue
        meta = []
        if row.get("Downloads") is not None:
            meta.append(f"downloads={row.get('Downloads')}")
        if row.get("StorageSize"):
            meta.append(f"size={human_size(row.get('StorageSize'))}")
        label = row.get("ChineseName") or ""
        gated = ""
        if row.get("Visibility") not in (None, 5):
            gated = "  [未公开/需登录授权，匿名不可下载]"
        lines.append(
            f"  ms://{row['Namespace']}/{row['Name']}  {' '.join(meta)}"
            f"{('  ' + label) if label else ''}{gated}"
        )
    return lines, len(data)


def search_datasets(opener, query, limit, timeout, source="auto"):
    """搜索数据集：auto 同时查 HF（官方→镜像）与 ModelScope；多词/中文 0 命中自动缩短关键词。"""
    blocks = []
    counts = []
    if source in ("auto", "hf", "hf-mirror"):
        lines, n = _search_hf_section(opener, query, limit, timeout, source)
        blocks.extend(lines)
        counts.append(f"hf={n}")
    if source in ("auto", "modelscope"):
        lines, n = _search_ms_section(opener, query, limit, timeout, source)
        blocks.extend(lines)
        counts.append(f"modelscope={n}")
    head = f"SEARCH query={query} " + " ".join(counts)
    hint = (
        "提示：无代理时 hf:// 自动走 hf-mirror.com 镜像；ModelScope 国内可直连且支持中文搜索（ms://）。"
        "搜索结果标注 [未公开] 的 ModelScope 数据集匿名无法下载。"
    )
    return "\n".join([head, *blocks, hint])


def archive_folder(target):
    """压缩包解压目标目录：<dest>/<去掉压缩后缀的名字>_extracted。"""
    name = target.name
    for suffix in ARCHIVE_SUFFIXES:
        if name.lower().endswith(suffix):
            return target.parent / (name[: -len(suffix)] + "_extracted")
    return target.parent / (target.stem + "_extracted")


def is_archive_name(name):
    return name.lower().endswith(ARCHIVE_SUFFIXES)


def fetch_hf_tree(opener, repo, timeout):
    """取 HF 数据集仓库的完整文件清单（含 LFS 文件的真实大小）；官方不可达自动走镜像。"""
    path = f"/api/datasets/{repo}/tree/main?recursive=true&expand=false"
    try:
        with hf_get(opener, path, timeout) as resp:
            tree = json.load(io.TextIOWrapper(resp, encoding="utf-8"))
    except FetchError as e:
        msg = str(e)
        if "HTTP 404" in msg:
            raise FetchError(
                f"HuggingFace 数据集仓库不存在：{repo}（HTTP 404）。"
                "hf:// 只认 HuggingFace 的 <owner>/<repo>，不要填 Kaggle 或其他站点名；"
                "可先用 mode=search 查可用的 HF 仓库 id，非 HF 数据集请用 https:// 直链或 ms://（ModelScope）。"
            )
        if "HTTP 401" in msg or "HTTP 403" in msg:
            raise FetchError(
                f"HuggingFace 仓库不可访问：{repo}（{msg.split(':')[0]}，可能是私有/受限仓库）。"
                "改用公开数据集，或改用 https:// 直链下载。"
            )
        raise
    if not isinstance(tree, list):
        raise FetchError(f"仓库 {repo} 的文件清单格式异常")
    return [x for x in tree if isinstance(x, dict) and x.get("type") == "file" and x.get("path")]


def fetch_ms_tree(opener, dataset, timeout):
    """取 ModelScope 数据集仓库的完整文件清单（递归+自动翻页），返回与 HF 同构的 [{'path','size'}]。"""
    ns, name = dataset.split("/")
    base = f"{MS_API}/datasets/{ns}/{name}/repo/tree"
    files = []
    page = 1
    while True:
        qs = urllib.parse.urlencode(
            {"Revision": "master", "Recursive": "True", "PageSize": 1000, "PageNumber": page}
        )
        try:
            data = ms_get_json(opener, f"{base}?{qs}", timeout)
        except FetchError as e:
            msg = str(e)
            if "HTTP 404" in msg:
                raise FetchError(
                    f"ModelScope 数据集不存在或未公开：{dataset}（HTTP 404）。"
                    "ms:// 只认 ModelScope 的 <namespace>/<name>（可先用 mode=search 搜索，中文关键词更有效）；"
                    "私有/受限数据集匿名无法读取；非 ModelScope 数据集请用 https:// 直链。"
                ) from e
            if "HTTP 401" in msg or "HTTP 403" in msg:
                raise FetchError(
                    f"ModelScope 数据集未公开或需要登录授权，匿名无法读取：{dataset}（{msg.split(':')[0]}）。"
                    "请改用公开数据集（搜索结果显示 [未公开] 的匿名不可下载），或 https:// 直链。"
                ) from e
            raise
        code = data.get("Code")
        if code != 200:
            msg = str(data.get("Message") or "")
            if "not found" in msg.lower() or "不存在" in msg:
                raise FetchError(
                    f"ModelScope 数据集不存在或未公开：{dataset}（{msg}）。"
                    "ms:// 只认 ModelScope 的 <namespace>/<name>（可先用 mode=search 搜索，中文关键词更有效）；"
                    "私有/受限数据集匿名无法读取；非 ModelScope 数据集请用 https:// 直链。"
                )
            if "无权" in msg or "权限" in msg or "private" in msg.lower():
                raise FetchError(
                    f"ModelScope 数据集未公开或需要登录授权，匿名无法读取：{dataset}（{msg}）。"
                    "请改用公开数据集（搜索结果显示 [未公开] 的匿名不可下载），或 https:// 直链。"
                )
            raise FetchError(f"ModelScope 接口返回错误：{msg or code}（数据集 {dataset}）")
        payload = data.get("Data") or {}
        batch = payload.get("Files") or []
        total = payload.get("TotalCount")
        files.extend(batch)
        if not batch:
            break
        if isinstance(total, int) and len(files) >= total:
            break
        if len(batch) < 1000 or page >= 100:
            break
        page += 1
    return [
        {"path": f["Path"], "size": f.get("Size") or 0}
        for f in files
        if isinstance(f, dict) and f.get("Type") == "blob" and f.get("Path")
    ]


def ms_file_url(dataset, path, revision="master"):
    ns, name = dataset.split("/")
    qs = urllib.parse.urlencode({"Revision": revision, "FilePath": path}, safe="/")
    return f"{MS_API}/datasets/{ns}/{name}/repo?{qs}"


def select_repo_files(files, subpath, include):
    """按 subpath（仓库内文件或目录前缀）和 include（逗号分隔 glob）挑文件，返回 [(entry, 落盘相对路径)]。"""
    if subpath:
        exact = [f for f in files if f["path"] == subpath]
        if exact:
            return [(f, Path(f["path"]).name) for f in exact]
        prefix = subpath.rstrip("/") + "/"
        scoped = [f for f in files if f["path"].startswith(prefix)]
        if not scoped:
            raise FetchError(
                f"仓库里没有路径 {subpath}（仓库共 {len(files)} 个文件）；可先用 mode=list 查看完整清单"
            )
        base = prefix
    else:
        scoped = files
        base = ""
    patterns = [p.strip() for p in (include or "").split(",") if p.strip()]
    if patterns:
        scoped = [f for f in scoped if any(fnmatch.fnmatch(f["path"], p) for p in patterns)]
        if not scoped:
            raise FetchError(f"include={include} 没有匹配到任何文件；可先用 mode=list 查看完整清单")
    return [(f, f["path"][len(base):] if base else f["path"]) for f in scoped]


def _list_repo_lines(scheme, repo, files, subpath, max_rows):
    if subpath:
        prefix = subpath.rstrip("/") + "/"
        files = [f for f in files if f["path"] == subpath or f["path"].startswith(prefix)]
    files.sort(key=lambda f: f["path"])
    total = sum((f.get("size") or 0) for f in files)
    endpoint = f" endpoint={_HF['base']}" if scheme == "hf" and _HF.get("base") else ""
    lines = [f"LIST repo={scheme}://{repo} files={len(files)} total_bytes={total} ({human_size(total)}){endpoint}"]
    for f in files[:max_rows]:
        lines.append(f"  {(f.get('size') or 0):>12}  {f['path']}")
    if len(files) > max_rows:
        lines.append(f"  ... 还有 {len(files) - max_rows} 个文件未列出")
    lines.append(
        f"下载单个文件: mode=download url=\"{scheme}://{repo}/<文件路径>\" dest=data/raw extract=true；"
        f"整仓: {scheme}://{repo}（可加 include=\"*.tar.gz,*.txt\"）；"
        f"文件超过默认 200MB 时把 max_bytes 调到至少该文件字节数（硬上限 {human_size(HARD_MAX_BYTES)}）"
    )
    return "\n".join(lines)


def list_target(opener, url, timeout, max_rows=200):
    """只看清单不下载：hf:// / ms:// 仓库列文件与大小；https 直链用 HEAD 看大小。"""
    kind, value = validate_url(url, allow_hf_scheme=True)
    if kind in ("hf", "ms"):
        repo, subpath = split_hf_spec(value)
        if kind == "hf":
            files = fetch_hf_tree(opener, repo, timeout)
        else:
            files = fetch_ms_tree(opener, repo, timeout)
        return _list_repo_lines(kind, repo, files, subpath, max_rows)
    last = None
    for attempt in range(1, HTTP_RETRIES + 1):
        req = urllib.request.Request(value, method="HEAD", headers={"User-Agent": "lightdl-fetch/1.0"})
        try:
            with opener.open(req, timeout=timeout) as resp:
                clen = resp.headers.get("Content-Length")
                ctype = resp.headers.get("Content-Type", "")
            break
        except urllib.error.HTTPError as e:
            if _retryable(e) and attempt < HTTP_RETRIES:
                last = e
                time.sleep(1.0 * attempt)
                continue
            raise FetchError(f"HTTP {e.code} {e.reason}: {value}")
        except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
            last = e
            if attempt < HTTP_RETRIES:
                time.sleep(1.0 * attempt)
                continue
    else:
        raise FetchError(
            f"网络请求失败：{_reason(last)}（{value}）。已自动重试 {HTTP_RETRIES} 次仍失败；"
            "若本机需要代理，请传 proxy 参数，例如 http://127.0.0.1:11888"
        )
    size = (
        f"{clen} 字节（{human_size(int(clen))}）"
        if clen and clen.isdigit()
        else "未知（服务端未返回 Content-Length）"
    )
    return f"LIST url={value}\n  content-type={ctype}\n  content-length={size}"


def download_repo(opener, source, spec, dest, max_bytes, timeout, extract, include=None, max_files=DEFAULT_MAX_FILES):
    """下载 hf:// 或 ms:// 数据集仓库（整仓/子目录/单文件），支持 include 过滤与压缩包解压。"""
    repo, subpath = split_hf_spec(spec)
    scheme = "hf" if source == "hf" else "ms"
    if source == "hf":
        files = fetch_hf_tree(opener, repo, timeout)
    else:
        files = fetch_ms_tree(opener, repo, timeout)
    if not files:
        raise FetchError(f"仓库 {scheme}://{repo} 没有可下载文件")
    selected = select_repo_files(files, subpath, include)
    if len(selected) > max_files:
        raise FetchError(
            f"选中文件数 {len(selected)} 超过上限 max_files={max_files}；请用 include 收窄、"
            f"调大 max_files（硬上限 {HARD_MAX_FILES}），或用 {scheme}://{repo}/<文件路径> 下单个文件"
        )
    file_dest = None
    if looks_like_file_dest(dest):
        if len(selected) > 1:
            raise FetchError(
                f"dest={dest} 看起来是文件路径，但选中了 {len(selected)} 个文件；"
                "多文件下载请把 dest 设为目录（如 data/raw），单文件下载才可用文件路径"
            )
        file_dest = safe_dest(dest)
    total_size = sum((f.get("size") or 0) for f, _ in selected)
    if total_size > max_bytes:
        biggest, _ = max(selected, key=lambda pair: pair[0].get("size") or 0)
        raise FetchError(
            f"选中 {len(selected)} 个文件共 {total_size} 字节（{human_size(total_size)}），"
            f"超过上限 max_bytes={max_bytes}（{human_size(max_bytes)}）；最大的是 {biggest['path']}"
            f"（{human_size(biggest.get('size') or 0)}）。"
            f"请把 max_bytes 调到至少 {total_size}（硬上限 {human_size(HARD_MAX_BYTES)}）；"
            f"也可先用 mode=list 看清单，用 include=\"*.tar.gz,*.txt\" 只挑需要的，"
            f"或用 {scheme}://{repo}/<文件路径> 下单个文件"
        )
    check_disk_space(safe_dest(dest).parent if file_dest is None else file_dest.parent, total_size)
    total = 0
    downloaded = []
    for item, rel in selected:
        out = file_dest if file_dest is not None else safe_dest(str(Path(dest) / rel))
        if source == "hf":
            n, _ = hf_download_file(opener, repo, item["path"], out, max_bytes, timeout)
        else:
            n, _ = download_to(opener, ms_file_url(repo, item["path"]), out, max_bytes, timeout)
        total += n
        downloaded.append(out)
        print(f"  saved {rel} ({n} bytes)")
    if extract:
        for out in downloaded:
            if not is_archive_name(out.name):
                continue
            folder = archive_folder(out)
            count, size = extract_archive(out, folder)
            print(f"EXTRACTED dir={folder} files={count} bytes={size}")
    endpoint = f" endpoint={_HF['base']}" if source == "hf" and _HF.get("base") else ""
    print(f"DOWNLOADED repo={scheme}://{repo} files={len(selected)} bytes={total} dest={dest}{endpoint}")
    return 0


def check_source(source, kind):
    """校验 --source 与 URL 源是否匹配。"""
    if kind == "hf" and source == "modelscope":
        raise FetchError("source=modelscope 只能配 ms:// 或 ModelScope 网页链接；hf:// 请用 source=auto/hf/hf-mirror")
    if kind == "ms" and source in ("hf", "hf-mirror"):
        raise FetchError("source=hf/hf-mirror 只能配 hf:// 或 HuggingFace 网页链接；ms:// 请用 source=auto/modelscope")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["search", "download", "list"], required=True)
    ap.add_argument("--query", default="")
    ap.add_argument("--url", default="")
    ap.add_argument("--dest", default="data/raw")
    ap.add_argument("--proxy", default="")
    ap.add_argument("--source", choices=["auto", "hf", "hf-mirror", "modelscope"], default="auto",
                    help="数据源：auto（HF 官方→镜像 + ModelScope）/ hf / hf-mirror / modelscope")
    ap.add_argument("--limit", type=int, default=8)
    ap.add_argument("--include", default="")
    ap.add_argument("--max-files", type=int, default=DEFAULT_MAX_FILES)
    ap.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    ap.add_argument("--extract", action="store_true")
    ap.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT)
    args = ap.parse_args()

    _HF["source"] = args.source if args.source in ("auto", "hf", "hf-mirror") else "auto"
    try:
        if args.mode == "search":
            if not args.query.strip():
                raise FetchError("search 模式需要 --query")
            opener = build_opener(args.proxy, args.timeout)
            print(search_datasets(opener, args.query.strip(), max(1, min(args.limit, 20)), args.timeout, args.source))
            return 0

        if not args.url.strip():
            raise FetchError(f"{args.mode} 模式需要 --url")
        opener = build_opener(args.proxy, args.timeout)
        if args.mode == "list":
            kind, _ = validate_url(args.url.strip(), allow_hf_scheme=True)
            check_source(args.source, kind)
            print(list_target(opener, args.url.strip(), args.timeout))
            return 0

        max_bytes = max(1, min(args.max_bytes, HARD_MAX_BYTES))
        max_files = max(1, min(args.max_files, HARD_MAX_FILES))
        kind, value = validate_url(args.url, allow_hf_scheme=True)
        target = safe_dest(args.dest)
        if kind == "hf":
            check_source(args.source, kind)
            return download_repo(opener, "hf", value, args.dest, max_bytes, args.timeout, args.extract,
                                 args.include, max_files)
        if kind == "ms":
            check_source(args.source, kind)
            return download_repo(opener, "ms", value, args.dest, max_bytes, args.timeout, args.extract,
                                 args.include, max_files)

        if target.is_dir() or args.dest.endswith("/"):
            target = target / guess_name(args.url)
        n, ctype = download_to(opener, value, target, max_bytes, args.timeout)
        print(f"DOWNLOADED path={args.dest} bytes={n} content-type={ctype}")
        if args.extract:
            folder = archive_folder(target)
            count, total = extract_archive(target, folder)
            print(f"EXTRACTED dir={folder} files={count} bytes={total}")
        return 0
    except FetchError as e:
        raise SystemExit(str(e))


if __name__ == "__main__":
    main()
