#!/usr/bin/env python3
"""把一次发版的 macOS 安装包传到阿里云 OSS —— 国内自动更新的主源。

客户端侧对应 `src-tauri/src/updater.rs` 的 `OSS_BASE`：先 GET `latest.json` 查版本，
再按 manifest 里的 url 下载；OSS 拿不到时自动落回 GitHub Releases（兜底，永远在）。

用法（CI 由 .github/workflows/release.yml 自动调；本地补传同一条命令）：

    ALIYUN_OSS_AK=... ALIYUN_OSS_SK=... python3 tools/release/upload-oss.py v2.1.2

    # 先看要传什么、不真传
    python3 tools/release/upload-oss.py v2.1.2 --dry-run

上传顺序（**不能乱**，客户端按「先见包、后见 manifest」被服务）：
    1. releases/{tag}/nemo-full-arm64.zip          主资产（只传 nemo 这一份）
    2. releases/{tag}/nemo-full-arm64.zip.sha256   校验清单（幂等重传）
    3. latest.json                                  最后写 —— 这一笔落地前，客户端看不到新版本

旧名兼容副本（moyutai-full-arm64.zip / kaitai-full-arm64.zip）只留在 GitHub Release，
不往 OSS 传：它们只服务还没升级的旧客户端（旧客户端也还不认识 OSS）。

环境变量：
    ALIYUN_OSS_AK / ALIYUN_OSS_SK   RAM 用户（自定义策略只授这个桶的 Get/Put/List）的密钥，
                                    只在 GitHub Actions Secrets 里存，别写进任何文件
    OSS_BUCKET                      默认 xiaochouyu-nemo
    OSS_ENDPOINT                    默认 https://oss-cn-shanghai.aliyuncs.com
    OSS_BASE_URL                    默认 https://{bucket}.{endpoint 主机名}

全部幂等覆盖：重跑同一 tag 不会产生新对象，只会把同名的盖一遍（发版失败重试安全）。
"""

import argparse
import datetime
import hashlib
import json
import os
import re
import sys
from pathlib import Path

DEFAULT_BUCKET = "xiaochouyu-nemo"
DEFAULT_ENDPOINT = "https://oss-cn-shanghai.aliyuncs.com"
REPO = "XiaoluD/Nemo"
ASSET = "nemo-full-arm64.zip"

# 一年：releases/{tag}/ 下的对象内容永不改变（tag 不可变），让浏览器 / 代理放心缓存
IMMUTABLE = "public, max-age=31536000, immutable"


def die(msg):
    print(f"upload-oss: {msg}", file=sys.stderr)
    raise SystemExit(1)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def endpoint_host(endpoint: str) -> str:
    return endpoint.split("://", 1)[-1].rstrip("/")


def plan(tag: str, dist: Path, bucket: str, endpoint: str, base_url: str):
    """校验本地资产并算出要写的三个对象。任何一项不对就地退出，不碰网络。"""
    if not re.fullmatch(r"v\d+\.\d+(\.\d+)?([-.+][0-9A-Za-z.-]+)?", tag):
        die(f"tag 格式不对：{tag!r}（要形如 v2.1.2）")
    version = tag[1:]

    zip_path = dist / ASSET
    sha_path = dist / f"{ASSET}.sha256"
    for p in (zip_path, sha_path):
        if not p.is_file():
            die(f"找不到 {p} —— 先在仓库根目录跑完 scripts/package-macos.sh {version}")
    if zip_path.stat().st_size < 1024 * 1024:
        die(f"{zip_path} 只有 {zip_path.stat().st_size} 字节，不像是完整安装包")

    want = sha_path.read_text(encoding="utf-8").split()[0].strip().lower()
    have = sha256_file(zip_path)
    if want != have:
        die(f"{sha_path.name}（{want[:16]}…）与 zip 实际 sha256（{have[:16]}…）不一致，拒绝上传")

    size = zip_path.stat().st_size
    prefix = f"releases/{tag}"
    base = base_url.rstrip("/")
    manifest = {
        "tag": tag,
        "version": version,
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sha256": have,
        "size": size,
        "url": f"{base}/{prefix}/{ASSET}",
        # 兜底源写全：客户端自己也知道 GitHub 地址（updater.rs 里写死），这里写出来是给
        # 别的读取方（curl / 脚本 / 以后换端）一个完整视角
        "mirrors": [f"https://github.com/{REPO}/releases/download/{tag}/{ASSET}"],
    }
    return {
        "version": version,
        "zip_path": zip_path,
        "sha_path": sha_path,
        "sha256": have,
        "size": size,
        "rows": [
            (f"{prefix}/{ASSET}", zip_path, {"Content-Type": "application/zip", "Cache-Control": IMMUTABLE}),
            (f"{prefix}/{ASSET}.sha256", sha_path, {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": IMMUTABLE}),
            (
                "latest.json",
                json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
                {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache"},
            ),
        ],
        "manifest": manifest,
        "base": base,
    }


def main():
    ap = argparse.ArgumentParser(description="上传一次发版的安装包到阿里云 OSS（国内更新主源）")
    ap.add_argument("tag", help="形如 v2.1.2")
    ap.add_argument("--dist", default=str(Path(__file__).resolve().parents[2] / "dist"), help="资产目录（默认仓库根 dist/）")
    ap.add_argument("--bucket", default=os.environ.get("OSS_BUCKET", DEFAULT_BUCKET))
    ap.add_argument("--endpoint", default=os.environ.get("OSS_ENDPOINT", DEFAULT_ENDPOINT))
    ap.add_argument("--base-url", default=os.environ.get("OSS_BASE_URL", ""))
    ap.add_argument("--dry-run", action="store_true", help="只校验本地资产并打印计划，不连 OSS")
    args = ap.parse_args()

    base_url = args.base_url or f"https://{args.bucket}.{endpoint_host(args.endpoint)}"
    p = plan(args.tag, Path(args.dist), args.bucket, args.endpoint, base_url)

    print(f"bucket   : {args.bucket} @ {args.endpoint}")
    print(f"base url : {p['base']}")
    print(f"tag      : {args.tag} (version {p['version']})")
    print(f"asset    : {p['zip_path'].name} · {p['size']} B · sha256 {p['sha256']}")
    for key, payload, _ in p["rows"]:
        shape = f"{len(payload)} B" if isinstance(payload, bytes) else f"{len(payload.read_bytes())} B"
        print(f"  -> {key} ({shape})")

    if args.dry_run:
        print("dry-run：未连接 OSS")
        return

    ak = os.environ.get("ALIYUN_OSS_AK", "").strip()
    sk = os.environ.get("ALIYUN_OSS_SK", "").strip()
    if not ak or not sk:
        # 这里故意失败而不是静默跳过：latest.json 不更新，已升级的客户端会永远显示「已是最新」
        die(
            "缺少 ALIYUN_OSS_AK / ALIYUN_OSS_SK（GitHub 仓库 Settings → Secrets and variables → Actions）。"
            "不更新 latest.json 的发布会让已升级客户端看不到新版本，故拒绝继续。"
        )
    try:
        import oss2
    except ImportError:
        die("缺少 oss2：python3 -m pip install 'oss2==2.19.1'")

    bucket = oss2.Bucket(oss2.Auth(ak, sk), args.endpoint, args.bucket)

    # 顺序固定：包 → .sha256 → latest.json；每一步传完就 HEAD 核对字节数
    for key, payload, headers in p["rows"]:
        if isinstance(payload, bytes):
            bucket.put_object(key, payload, headers=headers)
            want = len(payload)
        else:
            bucket.put_object_from_file(key, str(payload), headers=headers)
            want = payload.stat().st_size
        got = bucket.head_object(key).content_length
        if got != want:
            die(f"{key} 上传后大小不符：本地 {want} B，OSS 上 {got} B")
        print(f"OK  {key}  {got} B")

    # 回读 latest.json，确认线上读到的就是刚写的这份
    remote = json.loads(bucket.get_object("latest.json").read().decode("utf-8"))
    if remote != p["manifest"]:
        die(f"回读 latest.json 与刚写入的不一致：{remote}")
    print(f"完成：客户端查版本将看到 {p['manifest']['tag']} → {p['manifest']['url']}")
    print(f"约计：一次更新下载 ≈ {p['size'] / 1048576:.1f} MB ≈ {p['size'] / 1048576 * 0.5 / 1024:.3f} 元（OSS 下行 0.5 元/GB）")


if __name__ == "__main__":
    main()
