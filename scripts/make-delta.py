#!/usr/bin/env python3
"""生成 MovieSMX Android 增量更新补丁（SMXDIF01）。

用法：
    python scripts/make-delta.py <old.apk> <new.apk> <out.patch>

依赖：
    python -m pip install bsdiff4

说明：
    - 用 bsdiff4 做字节级差分，再把原来的 bzip2 三块流转成 Android 标准库能直接解的 zlib 流。
    - 补丁格式 SMXDIF01 是给 App 内 Bspatch.java 用的，不依赖 bzip2 / 第三方库。
    - 补丁必须配合对应版本的已安装 APK 使用；合成后会校验签名和版本号，失败自动回退完整包。
"""

from __future__ import annotations

import bz2
import hashlib
import os
import struct
import sys
import zlib

MAGIC = b"SMXDIF01"
BSDIFF_MAGIC = b"BSDIFF40"


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(1024 * 1024)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(f"用法: {argv[0]} <old.apk> <new.apk> <out.patch>", file=sys.stderr)
        return 2
    old_path, new_path, out_path = argv[1], argv[2], argv[3]
    if not os.path.isfile(old_path) or not os.path.isfile(new_path):
        print("找不到输入 APK", file=sys.stderr)
        return 2
    try:
        import bsdiff4  # type: ignore
    except Exception as e:
        print("缺少 bsdiff4，请先执行: python -m pip install bsdiff4", file=sys.stderr)
        return 2

    with open(old_path, "rb") as f:
        old_data = f.read()
    with open(new_path, "rb") as f:
        new_data = f.read()
    if not old_data or not new_data:
        print("输入 APK 为空", file=sys.stderr)
        return 2

    print(f"读取完成：old={len(old_data)} new={len(new_data)}")
    print("正在做字节级差分（大文件约 15–30 秒）…")
    raw_patch = bsdiff4.diff(old_data, new_data)
    if raw_patch[:8] != BSDIFF_MAGIC:
        print("bsdiff4 返回格式异常", file=sys.stderr)
        return 1
    ctrl_len, diff_len, new_size = struct.unpack("<qqq", raw_patch[8:32])
    if new_size != len(new_data):
        print(f"bsdiff 新文件大小不一致: {new_size} != {len(new_data)}", file=sys.stderr)
        return 1

    off = 32
    ctrl_bz = raw_patch[off : off + ctrl_len]
    off += ctrl_len
    diff_bz = raw_patch[off : off + diff_len]
    off += diff_len
    extra_bz = raw_patch[off:]

    ctrl_raw = bz2.decompress(ctrl_bz)
    diff_raw = bz2.decompress(diff_bz)
    extra_raw = bz2.decompress(extra_bz)

    ctrl_z = zlib.compress(ctrl_raw, 9)
    diff_z = zlib.compress(diff_raw, 9)
    extra_z = zlib.compress(extra_raw, 9)

    header = MAGIC + struct.pack(
        "<QQQQQQQQ",
        len(old_data),
        len(new_data),
        len(ctrl_raw),
        len(diff_raw),
        len(extra_raw),
        len(ctrl_z),
        len(diff_z),
        len(extra_z),
    )
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(header)
        f.write(ctrl_z)
        f.write(diff_z)
        f.write(extra_z)

    patch_size = os.path.getsize(out_path)
    ratio = patch_size * 100.0 / max(1, len(new_data))
    print(f"补丁已生成：{out_path}")
    print(f"  补丁大小：{patch_size} bytes ({patch_size / 1048576:.2f} MB)，占完整包 {ratio:.1f}%")
    print(f"  old sha256：{sha256_file(old_path)}")
    print(f"  new sha256：{sha256_file(new_path)}")
    print(f"  patch sha256：{sha256_file(out_path)}")
    print(f"  new version size：{len(new_data)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))