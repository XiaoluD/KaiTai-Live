#!/usr/bin/env python3
"""阿里云 OSS 更新源运维：回滚 latest.json、清理某个 tag 的对象。

只做两类操作（都需要 ALIYUN_OSS_AK / ALIYUN_OSS_SK，本地不要放密钥，走 GitHub Actions 的
`oss-admin` 工作流，见 .github/workflows/oss-admin.yml）：

    --latest v2.1.4                把 latest.json 改回指向该 tag。校验值 / 大小直接读 OSS 上
                                    已存在的 releases/{tag}/nemo-full-arm64.zip(.sha256)，
                                    不重新上传包。用于撤掉误发的测试版 / 坏包，让客户端回到
                                    上一个正式版。
    --delete-prefix releases/v2.1.5/   删掉该前缀下所有对象（只允许 releases/ 下）。

顺序固定：先改 latest.json（客户端不再指向要删的 tag），再删对象；删完回读 latest.json 确认。

    python3 tools/release/oss-admin.py --latest v2.1.4 --delete-prefix releases/v2.1.5/
    python3 tools/release/oss-admin.py --latest v2.1.4 --dry-run
"""

import argparse
import datetime
import json
import os
import re
import sys

DEFAULT_BUCKET = "xiaochouyu-nemo"
DEFAULT_ENDPOINT = "https://oss-cn-shanghai.aliyuncs.com"
ASSET = "nemo-full-arm64.zip"
TAG_RE = re.compile(r"v\d+\.\d+(\.\d+)?([-.+][0-9A-Za-z.-]+)?")


def die(msg):
    print(f"oss-admin: {msg}", file=sys.stderr)
    raise SystemExit(1)


def endpoint_host(endpoint: str) -> str:
    return endpoint.split("://", 1)[-1].rstrip("/")


def manifest_for_tag(bucket, tag: str, base_url: str) -> dict:
    """按 OSS 上已有的对象拼 latest.json（不信任任何输入参数里的 sha）。"""
    prefix = f"releases/{tag}"
    zip_key = f"{prefix}/{ASSET}"
    sha_key = f"{prefix}/{ASSET}.sha256"
    if not bucket.object_exists(zip_key):
        die(f"OSS 上没有 {zip_key}，不能把 latest.json 指向 {tag}")
    if not bucket.object_exists(sha_key):
        die(f"OSS 上没有 {sha_key}，缺少校验清单，拒绝写 latest.json")
    sha = bucket.get_object(sha_key).read().decode("utf-8").split()[0].strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        die(f"{sha_key} 内容不是 64 位 sha256：{sha!r}")
    size = bucket.head_object(zip_key).content_length
    return {
        "tag": tag,
        "version": tag[1:],
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sha256": sha,
        "size": size,
        "url": f"{base_url}/{prefix}/{ASSET}",
        "mirrors": [],
    }


def delete_prefix(bucket, prefix: str) -> int:
    if not prefix.startswith("releases/") or ".." in prefix or not prefix.endswith("/"):
        die(f"只允许删除 releases/ 下的目录前缀（形如 releases/v2.1.5/），收到 {prefix!r}")
    keys = []
    marker = ""
    while True:
        res = bucket.list_objects(prefix=prefix, marker=marker, max_keys=1000)
        keys.extend(o.key for o in res.object_list)
        if not res.is_truncated:
            break
        marker = res.next_marker
    for i in range(0, len(keys), 100):
        batch = keys[i : i + 100]
        result = bucket.batch_delete_objects(batch)
        deleted = set(result.deleted_keys)
        missing = [k for k in batch if k not in deleted]
        if missing:
            die(f"以下对象删除失败：{missing}")
    return len(keys)


def main():
    ap = argparse.ArgumentParser(description="阿里云 OSS 更新源运维（回滚 latest.json / 清理 tag 对象）")
    ap.add_argument("--latest", metavar="TAG", default="", help="把 latest.json 指回这个 tag，如 v2.1.4")
    ap.add_argument("--delete-prefix", default="", help="删除该前缀下所有对象，如 releases/v2.1.5/")
    ap.add_argument("--bucket", default=os.environ.get("OSS_BUCKET", DEFAULT_BUCKET))
    ap.add_argument("--endpoint", default=os.environ.get("OSS_ENDPOINT", DEFAULT_ENDPOINT))
    ap.add_argument("--base-url", default=os.environ.get("OSS_BASE_URL", ""))
    ap.add_argument("--dry-run", action="store_true", help="只打印要做的事，不连 OSS")
    args = ap.parse_args()

    if not args.latest and not args.delete_prefix:
        die("至少给出 --latest 或 --delete-prefix 之一")
    if args.latest and not TAG_RE.fullmatch(args.latest):
        die(f"tag 格式不对：{args.latest!r}")
    if args.delete_prefix and args.latest and args.delete_prefix == f"releases/{args.latest}/":
        die("不能一边把 latest.json 指向某个 tag、一边删掉它的对象")

    base_url = args.base_url or f"https://{args.bucket}.{endpoint_host(args.endpoint)}"
    print(f"bucket   : {args.bucket} @ {args.endpoint}")
    print(f"base url : {base_url}")
    if args.latest:
        print(f"将会把 latest.json 指向 {args.latest}")
    if args.delete_prefix:
        print(f"将会删除 {args.delete_prefix} 下所有对象")
    if args.dry_run:
        print("dry-run：未连接 OSS")
        return

    ak = os.environ.get("ALIYUN_OSS_AK", "").strip()
    sk = os.environ.get("ALIYUN_OSS_SK", "").strip()
    if not ak or not sk:
        die("缺少 ALIYUN_OSS_AK / ALIYUN_OSS_SK（走 GitHub Actions 的 oss-admin 工作流）")
    try:
        import oss2
    except ImportError:
        die("缺少 oss2：python3 -m pip install 'oss2==2.19.1'")

    bucket = oss2.Bucket(oss2.Auth(ak, sk), args.endpoint, args.bucket)

    # 1) 先改 manifest：让客户端不再指向要删的 tag（删对象是后一步）
    if args.latest:
        manifest = manifest_for_tag(bucket, args.latest, base_url)
        body = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
        bucket.put_object(
            "latest.json", body, headers={"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache"}
        )
        remote = json.loads(bucket.get_object("latest.json").read().decode("utf-8"))
        if remote != manifest:
            die(f"回读 latest.json 与刚写入的不一致：{remote}")
        print(f"OK  latest.json → {manifest['tag']} ({manifest['size']} B, sha256 {manifest['sha256']})")

    # 2) 删对象
    if args.delete_prefix:
        n = delete_prefix(bucket, args.delete_prefix)
        print(f"OK  已删除 {args.delete_prefix} 下 {n} 个对象")
        left = bucket.list_objects(prefix=args.delete_prefix, max_keys=10).object_list
        if left:
            die(f"删除后仍有残留：{[o.key for o in left]}")

    # 3) 回读确认
    remote = json.loads(bucket.get_object("latest.json").read().decode("utf-8"))
    print(f"完成：latest.json 当前指向 {remote.get('tag')} → {remote.get('url')}")


if __name__ == "__main__":
    main()
