#!/bin/sh
# Installs Obsidian, TeamTypeV and its Obsidian plugin on a Mac, and a launcher on the desktop.
# Usage: curl -fsSL https://raw.githubusercontent.com/SichangHe/teamtypev-obsidian/main/mac-setup/setup.sh | sh
# TEAMTYPEV_FILES=DIR takes the downloads from DIR instead, if they are there.
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
umask 077

obsidian_min=1.16.2
bin="$HOME/.local/bin"
plugin="$HOME/Library/Application Support/TeamTypeV/obsidian-plugin"
own_obsidian="$HOME/Applications/Obsidian.app"
# Settings and list of folders of an Obsidian that this script installed, apart from those of any other Obsidian.
own_data="$HOME/Library/Application Support/TeamTypeV/obsidian"
launcher="$HOME/Desktop/开始协作.command"
launcher_mark='# TeamTypeV launcher'

told=
desktop_denied="无法把“开始协作”放到桌面。请按说明允许“终端”使用“桌面”文件夹，再运行一次安装命令。"
die() { echo "安装停止。$*" >&2; told=1; exit 1; }

# fetch URL SHA256 FILE
fetch() {
  local_file="${TEAMTYPEV_FILES:-/nonexistent}/${1##*/}"
  if [ -f "$local_file" ]; then
    cp "$local_file" "$3"
  else
    curl -fL --retry 3 --progress-bar "$1" -o "$3" || die "下载失败。请检查网络，再运行一次安装命令。"
  fi
  echo "$2  $3" | shasum -a 256 -c - >/dev/null 2>&1 || die "下载的文件校验失败，请联系小助手。"
}

# obsidian_version APP DATA: the newest version that the app or an update it downloaded into DATA has.
obsidian_version() {
  {
    defaults read "$1/Contents/Info" CFBundleShortVersionString || true
    ls "$2" | sed -n 's/^obsidian-\([0-9.]*\)\.asar$/\1/p'
  } 2>/dev/null | sort -V | tail -n 1
}

# Whether version $2 is $1 or newer.
at_least() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]; }

cleanup() {
  [ "$1" -eq 0 ] || [ -n "$told" ] || echo "安装停止。请把上面最后几行发给小助手。" >&2
  [ ! -d "$tmp/mount/Obsidian.app" ] || hdiutil detach "$tmp/mount" -quiet || return
  rm -rf "$tmp"
}

# A function, so that a download that breaks off runs nothing.
main() {
  [ "$(uname -s)" = Darwin ] || die "请在 Mac 上运行。"
  if [ -e "$launcher" ] || [ -L "$launcher" ]; then
    [ ! -f "$launcher" ] || head -c 1 "$launcher" >/dev/null 2>&1 || die "$desktop_denied"
    grep -qxF "$launcher_mark" "$launcher" || die "桌面上已有另一个“开始协作”文件，请先给它改名。"
  fi
  tmp=$(mktemp -d)
  trap 'cleanup $?' EXIT
  trap 'exit 1' INT TERM HUP

  # The launcher opens the user's own Obsidian if there is one, otherwise the one for all users.
  need_obsidian=
  data="$HOME/Library/Application Support/obsidian"
  if [ -e "$own_obsidian" ]; then
    [ ! -d "$own_data" ] || data=$own_data
    version=$(obsidian_version "$own_obsidian" "$data")
    at_least "$obsidian_min" "$version" ||
      die "你的 Obsidian 是 ${version:-未知} 版，协作需要 $obsidian_min 或更新的版本。请在“访达”里按 ⇧⌘G，输入 ~/Applications，按回车，把里面的 Obsidian 移到废纸篓（笔记会保留），再运行一次安装命令。"
  elif [ ! -d /Applications/Obsidian.app ] || ! at_least "$obsidian_min" "$(obsidian_version /Applications/Obsidian.app "$data")"; then
    need_obsidian=1
  fi

  echo "正在准备 TeamTypeV……"
  fetch https://github.com/SichangHe/TeamTypeV/releases/download/mac-6c30458/teamtypev-universal-apple-darwin-6c30458.tar.gz \
    43f11d5311338b01397b490af377f90b25f95795b32b69583837998f79cd5826 "$tmp/teamtypev.tar.gz"
  tar -xzf "$tmp/teamtypev.tar.gz" -C "$tmp" teamtypev
  "$tmp/teamtypev" --version || die "TeamTypeV 无法在这台 Mac 上运行，请联系小助手。"
  fetch https://github.com/SichangHe/teamtypev-obsidian/releases/download/0.2.3/teamtypev-obsidian.zip \
    15070c3de381a4db9c22f2cf543fdc9188dc9f43692124d92daa02e98a1cdba2 "$tmp/plugin.zip"
  unzip -q "$tmp/plugin.zip" -d "$tmp/plugin"

  if [ -n "$need_obsidian" ]; then
    echo "正在下载 Obsidian，请稍候……"
    fetch https://github.com/obsidianmd/obsidian-releases/releases/download/v1.16.2/Obsidian-1.16.2.dmg \
      fbe15c03e21526a54c8a770de4abbb3fa8b9771bdb8db5a6084c6b0ec50ec81c "$tmp/Obsidian.dmg"
    mkdir "$tmp/mount"
    hdiutil attach "$tmp/Obsidian.dmg" -nobrowse -readonly -quiet -mountpoint "$tmp/mount" || die "无法打开 Obsidian 安装包。"
    ditto "$tmp/mount/Obsidian.app" "$tmp/Obsidian.app"
    mkdir -p "${own_obsidian%/*}" "$own_data"
    mv "$tmp/Obsidian.app" "$own_obsidian"
  fi

  mkdir -p "$bin" "${plugin%/*}" "$HOME/Desktop"
  # Replaced, not overwritten, so that a running one keeps its file.
  mv -f "$tmp/teamtypev" "$bin/teamtypev"
  rm -rf "$plugin"
  mv "$tmp/plugin/teamtypev" "$plugin"
  write_launcher >"$tmp/launcher"
  chmod 700 "$tmp/launcher"
  mv -f "$tmp/launcher" "$launcher" || die "$desktop_denied"
  echo "安装完成。请双击桌面上的“开始协作”。"
}

write_launcher() {
  echo '#!/bin/sh'
  echo "$launcher_mark"
  cat <<'LAUNCH'
# Shares or joins a folder in ~/协作文件夹, puts the Obsidian plugin into it and opens Obsidian.
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
umask 077
unset RUST_LOG
base="$HOME/协作文件夹"
plugin="$HOME/Library/Application Support/TeamTypeV/obsidian-plugin"
teamtypev="$HOME/.local/bin/teamtypev"
sync_wait_s=120

die() { echo "$*"; exit 1; }

# Whether Obsidian's settings, with the plugin, and its trash stay on this Mac.
is_private() {
  for rules in .gitignore .ignore .teamtypevignore; do
    [ ! -f "$rules" ] || ! grep -q '^!' "$rules" || return 1
  done
  [ -f .gitignore ] && tr -d '\r' <.gitignore | grep -qxE '/?\.obsidian/?' && tr -d '\r' <.gitignore | grep -qxE '/?\.trash/?'
}

# In Chinese, unless another language was chosen in Obsidian. If it is open already, it comes to the front.
open_obsidian() {
  set -- -AppleLanguages '(zh-Hans)'
  app="$HOME/Applications/Obsidian.app"
  own_data="$HOME/Library/Application Support/TeamTypeV/obsidian"
  if [ ! -d "$app" ]; then
    app=/Applications/Obsidian.app
  elif [ -d "$own_data" ]; then
    set -- "$@" "--user-data-dir=$own_data"
  fi
  open -n -a "$app" --args "$@" || echo "无法打开 Obsidian，请联系小助手。"
}

put_plugin() {
  dest=.obsidian/plugins/teamtypev
  mkdir -p "$dest"
  cp "$plugin/main.js" "$plugin/manifest.json" "$plugin/styles.css" "$dest/"
  # Obsidian asks before it runs a plugin in a folder that is new to it.
  [ -e .obsidian/community-plugins.json ] || echo '["teamtypev"]' >.obsidian/community-plugins.json
  echo
  echo "协作文件夹准备好了。现在可以在 Obsidian 中打开：${dir##*/}"
  echo
  open_obsidian
}

mkdir -p "$base"
cd "$base"
echo "1 发起新协作    2 用加入码加入    3 继续之前的协作"
printf "请输入数字并按回车："
read -r choice
case "$choice" in
  1 | 2)
    if [ "$choice" = 2 ]; then
      printf "请粘贴对方给你的加入码并按回车："
      read -r code
      code=${code#teamtypev join }
      case "$code" in '' | -* | *[[:space:]]*) die "加入码无效。请重新双击“开始协作”。" ;; esac
    fi
    n=1
    while ! mkdir "协作$n" 2>/dev/null; do
      [ -e "协作$n" ] || die "无法新建文件夹，请联系小助手。"
      n=$((n + 1))
    done
    dir="$base/协作$n"
    cd "$dir"
    # With this folder there, teamtypev does not ask whether to use the directory.
    mkdir .teamtypev
    if [ "$choice" = 1 ]; then
      printf '.obsidian/\n.trash/\n' >.gitignore
      set -- share
    else
      set -- join "$code"
    fi
    ;;
  3)
    set --
    for dir in */; do
      dir=${dir%/}
      [ -d "$dir/.teamtypev" ] || continue
      set -- "$@" "$dir"
      echo "$#  $dir"
    done
    [ "$#" -gt 0 ] || die "还没有协作过。请重新双击“开始协作”，选 1 或 2。"
    printf "请输入文件夹前面的数字并按回车："
    read -r n
    case "$n" in '' | *[!0-9]* | 0*) die "没有这个数字。请重新双击“开始协作”。" ;; esac
    [ "$n" -le "$#" ] || die "没有这个数字。请重新双击“开始协作”。"
    shift "$((n - 1))"
    dir="$base/$1"
    cd "$dir"
    ! "$teamtypev" client </dev/null >/dev/null 2>&1 || die "这个文件夹已经在协作了。请用之前打开的那个窗口。"
    if [ -f .teamtypev/joined ]; then
      set -- join
    elif [ -f .gitignore ]; then
      set -- share
    else
      die "上次没有加入成功。请重新双击“开始协作”，选 2，用新的加入码。"
    fi
    # A joiner whose rules have not arrived yet connects to get them.
    is_private || { [ "$1" = join ] && [ ! -e .obsidian ]; } ||
      die "继续会把你的 Obsidian 设置发给对方，所以停止了。请联系小助手。"
    ;;
  *) die "请重新双击“开始协作”，输入 1、2 或 3。" ;;
esac

echo "这次的文件夹：${dir##*/}。协作时请不要关闭这个窗口。结束时按 Control+C。"
if [ "$1" = share ]; then
  echo "等出现 teamtypev join 后，把它后面的加入码私发给对方。每个码只能用一次。以前加入过的人不需要新码。"
else
  echo "正在连接对方，有时要等一分钟。出现 Could not connect 时请继续等，出现 Connected to peer 就连上了。"
fi
if is_private; then
  put_plugin
else
  (
    until [ -f .teamtypev/joined ] && is_private; do
      kill -0 "$$" 2>/dev/null || exit
      sync_wait_s=$((sync_wait_s - 1))
      if [ "$sync_wait_s" -eq 0 ]; then
        echo "等了两分钟，还没有准备好。请先不要在 Obsidian 中打开这个文件夹。"
        [ ! -f .teamtypev/joined ] || echo "已经连上对方。请对方在 Obsidian 中按 ⌘P，运行 TeamTypeV: Keep my settings and deleted notes private。"
        echo "还是不行就联系小助手。"
      fi
      sleep 1
    done
    put_plugin
  ) &
fi

# Runs teamtypev until it ends by itself or by Control+C, which it gets as well. When this window is closed,
# it gets that same signal instead of a hangup, which could make it lose track of the last words typed.
run_teamtypev() {
  (trap '' HUP; exec "$teamtypev" "$@") &
  pid=$!
  while :; do
    status=0
    wait "$pid" || status=$?
    kill -0 "$pid" 2>/dev/null || return "$status"
  done
}

pid=
stopped=
trap 'stopped=1' INT
trap 'stopped=1; trap "" HUP; [ -z "$pid" ] || kill -INT "$pid" 2>/dev/null' HUP TERM
until run_teamtypev "$@"; do
  [ -z "$stopped" ] || break
  echo
  if [ "$1" = share ]; then
    die "出错了。请把上面几行发给小助手，先遮住加入码。"
  elif [ ! -f .teamtypev/joined ]; then
    cd "$base"
    # Nothing arrived, so only what this run made is in it.
    rm -rf "$dir/.teamtypev"
    rmdir "$dir" 2>/dev/null || true
    die "没有加入成功。加入码可能输错了，或者已经用过。请对方把窗口里最新的加入码发给你，再双击“开始协作”，选 2。"
  fi
  echo "还没连上对方。请对方也双击“开始协作”，选 3。这里会自动重试；要停止，请按 Control+C。"
  sleep 5 || true
  [ -z "$stopped" ] || break
done
echo "协作结束了，可以关闭这个窗口。"
LAUNCH
}

main
