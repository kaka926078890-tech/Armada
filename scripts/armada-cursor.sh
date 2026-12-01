#!/bin/bash
# 打开工作区。不要加调试口参数：Cursor 3.32 生产包见到该参数会立刻退出。
# 日常派发走扩展的 composer 命令，不依赖 9222。已有 Cursor 时，open 在现有实例里打开文件夹。
#
# 用法: armada-cursor.sh [workspace 路径 ...]

if ! ls /Applications/Cursor.app/Contents/MacOS/Cursor >/dev/null 2>&1; then
  echo "找不到 Cursor.app" >&2
  exit 1
fi

# 不要 open -n/-na：第二个 Cursor 会抢同一 profile，和更新器/残进程互杀成重启死循环。
exec open -a "Cursor" "$@"
