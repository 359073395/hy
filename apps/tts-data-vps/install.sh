#!/usr/bin/env bash
# TTS DATA 运营中心部署脚本（兼容 Harvey 一键脚本 11 应用 #126）。
# 数据目录 ./data 与管理员账号、设备审批、历史汇总、违规品牌词、安装包及绑定域名在更新与卸载后均完整保留。
set -Eeuo pipefail
umask 077

APP_DIR="${APP_DIR:-/opt/tts-data-vps}"
APP_PORT="${APP_PORT:-8767}"
HY_REF="${HY_REF:-main}"
REPOSITORY="359073395/hy"
WORK_DIR=""
SNAPSHOT=""
RESTORE_ON_EXIT=0
RECREATE_OLD=0
RELEASE_VERSION='1.0.8'
RELEASE_BUILD='2026123103'
PACKAGE_SHA256='b96867de3bd5b22e4176a172c3685b2b1193ad0dfe726a8e26d8fee039775407'
COMPOSE_SHA256='449c300611c946b55ee849a54decf38ff8c583fe7fc60f8704988e1497c45a2a'

die() { printf '%s\n' "$*" >&2; exit 1; }

env_value() {
    [ -f "$APP_DIR/.env" ] || return 0
    sed -n "s/^${1}=//p" "$APP_DIR/.env" | tail -n 1
}

set_env_value() {
    local key="$1" value="$2" temporary
    temporary=$(mktemp "$APP_DIR/.env.XXXXXX")
    ENV_KEY="$key" ENV_VAL="$value" python3 - "$APP_DIR/.env" "$temporary" <<'PY'
import os, sys
src, dst = sys.argv[1], sys.argv[2]
key, val = os.environ["ENV_KEY"], os.environ["ENV_VAL"]
lines = []
if os.path.exists(src):
    with open(src, "r", encoding="utf-8") as f:
        lines = f.readlines()
out, found = [], False
for ln in lines:
    if ln.startswith(key + "="):
        if not found:
            out.append(f"{key}={val}\n")
            found = True
    else:
        out.append(ln)
if not found:
    if out and not out[-1].endswith("\n"):
        out[-1] += "\n"
    out.append(f"{key}={val}\n")
with open(dst, "w", encoding="utf-8", newline="\n") as f:
    f.writelines(out)
PY
    chmod 600 "$temporary"
    mv -f "$temporary" "$APP_DIR/.env"
}

compose() {
    docker compose --project-name tts-data-vps --project-directory "$APP_DIR" \
        --env-file "$APP_DIR/.env" -f "$APP_DIR/compose.yaml" "$@"
}

validate_origin() {
    [[ "$1" =~ ^https?://([a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?|\[[0-9a-fA-F:]+\])(:[0-9]{1,5})?$ ]]
}

cleanup() {
    local rc=$?
    trap - EXIT
    if [ "$RESTORE_ON_EXIT" = 1 ]; then
        echo "❌ 未通过升级验收，正在恢复原程序与配置。备份：$SNAPSHOT" >&2
        restore_program || echo "⚠️ 恢复未完成，请检查容器及备份。数据库未进行回写。" >&2
        rc=1
    fi
    if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
        rm -rf -- "$WORK_DIR"
    fi
    exit "$rc"
}

require_runtime() {
    [ "$(id -u)" -eq 0 ] || die "请使用 root 运行安装器。"
    for tool in docker curl openssl python3 tar; do
        command -v "$tool" >/dev/null || die "缺少 $tool，请先安装 Docker Compose、curl、openssl、tar 和 python3。"
    done
    docker compose version >/dev/null || die "需要 Docker Compose v2。"
    docker info >/dev/null 2>&1 || die "Docker 服务未运行。"
    [[ "$APP_DIR" = /* && "$APP_DIR" != / ]] || die "无效的安装目录。"
    mkdir -p "$APP_DIR"
    APP_DIR=$(cd "$APP_DIR" && pwd -P)
    [ "$APP_DIR" != / ] || die "无效的安装目录。"
    trap cleanup EXIT
}

prompt_initial_secret() {
    local cur_sec input_sec
    cur_sec="${TTS_VPS_SECRET:-$(env_value TTS_VPS_SECRET)}"
    if [ -n "$cur_sec" ]; then
        set_env_value "TTS_VPS_SECRET" "$cur_sec"
        return 0
    fi
    cur_sec="$(openssl rand -base64 32 | tr -dc 'A-Za-z0-9_-' | head -c 36)"
    if [ -t 0 ]; then
        read -r -e -p "请输入中心共享接入密钥（客户端直连凭据，回车使用随机强密钥）[${cur_sec}]: " input_sec
        if [ -n "${input_sec:-}" ]; then
            [ "${#input_sec}" -ge 12 ] || die "共享接入密钥至少需要 12 个字符"
            cur_sec="$input_sec"
        fi
    else
        echo "⚠️ 非交互部署已自动生成中心共享接入密钥 TTS_VPS_SECRET: $cur_sec"
    fi
    set_env_value "TTS_VPS_SECRET" "$cur_sec"
}

prompt_admin_credentials() {
    local force_prompt="${1:-0}"
    local cur_user cur_pass input_user input_pass p2
    cur_user="${TTS_VPS_ADMIN_USER:-$(env_value TTS_VPS_ADMIN_USER)}"
    cur_pass="${TTS_VPS_ADMIN_PASS:-$(env_value TTS_VPS_ADMIN_PASS)}"

    if [ "$force_prompt" = "0" ] && [ -n "$cur_pass" ]; then
        set_env_value "TTS_VPS_ADMIN_USER" "${cur_user:-LHW}"
        set_env_value "TTS_VPS_ADMIN_PASS" "$cur_pass"
        return 0
    fi

    if [ -t 0 ]; then
        echo ""
        echo "------------------------------------------------------------"
        echo "🔐 配置 TTS DATA 运营中心 超级管理员账号与密码"
        echo "------------------------------------------------------------"
        read -r -e -p "请输入超级管理员账号 [${cur_user:-LHW}]: " input_user
        cur_user="${input_user:-${cur_user:-LHW}}"
        while true; do
            read -r -s -p "请设置超级管理员密码 (至少 4 位): " input_pass
            echo ""
            if [ "${#input_pass}" -lt 4 ]; then
                echo "❌ 密码至少 4 位，请重新输入。"
                continue
            fi
            read -r -s -p "请再次确认密码: " p2
            echo ""
            if [ "$input_pass" = "$p2" ]; then
                cur_pass="$input_pass"
                break
            fi
            echo "❌ 两次密码不一致，请重新输入。"
        done
    else
        cur_user="${cur_user:-LHW}"
        if [ -z "$cur_pass" ]; then
            cur_pass="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)"
            echo "⚠️ 非交互部署已自动生成超级管理员密码: $cur_pass"
        fi
    fi

    set_env_value "TTS_VPS_ADMIN_USER" "$cur_user"
    set_env_value "TTS_VPS_ADMIN_PASS" "$cur_pass"
}

download_with_proxy() {
    local rel_path="$1" out_path="$2" max_t="${3:-60}"
    local source repository proxy raw_url proxy_url gitee_url
    source="${TTSVPS_SOURCE:-$(env_value TTSVPS_SOURCE)}"
    source="${source:-github}"
    repository="${TTSVPS_GITEE_REPOSITORY:-$(env_value TTSVPS_GITEE_REPOSITORY)}"
    repository="${repository:-hy91/hy}"
    proxy="${GH_PROXY:-https://}"
    [[ "$proxy" == */ ]] || proxy="${proxy}/"
    raw_url="https://raw.githubusercontent.com/$REPOSITORY/$HY_REF/$rel_path"
    proxy_url="${proxy}raw.githubusercontent.com/$REPOSITORY/$HY_REF/$rel_path"

    if [ "$source" = gitee ]; then
        gitee_url="https://gitee.com/$repository/raw/$HY_REF/$rel_path"
        if curl -fsSL --retry 2 --connect-timeout 10 --max-time "$max_t" "$gitee_url" -o "$out_path"; then
            return 0
        fi
    fi
    if [ "$proxy" != "https://" ] && curl -fsSL --retry 3 --connect-timeout 12 --max-time "$max_t" "$proxy_url" -o "$out_path"; then
        return 0
    fi
    curl -fsSL --retry 3 --connect-timeout 15 --max-time "$max_t" "$raw_url" -o "$out_path"
}

fetch_app_bundle() {
    local local_dir name
    local_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
    WORK_DIR=$(mktemp -d "$APP_DIR/.stage.XXXXXXXX")
    cp "${BASH_SOURCE[0]}" "$WORK_DIR/install.sh"
    chmod 700 "$WORK_DIR/install.sh"
    if [ "$local_dir" != "$APP_DIR" ] && [ -f "$local_dir/tts-data-vps.tar.gz" ]; then
        for name in compose.yaml tts-data-vps.tar.gz VERSION; do
            cp "$local_dir/$name" "$WORK_DIR/$name"
        done
    else
        for name in VERSION compose.yaml tts-data-vps.tar.gz; do
            download_with_proxy "apps/tts-data-vps/$name" "$WORK_DIR/$name" 180 || die "下载 $name 失败，尚未切换。"
        done
    fi
    python3 - "$WORK_DIR" "$RELEASE_VERSION" "$RELEASE_BUILD" "$PACKAGE_SHA256" "$COMPOSE_SHA256" <<'PY'
import hashlib, pathlib, re, sys, tarfile
root = pathlib.Path(sys.argv[1])
version, build, package_sha, compose_sha = sys.argv[2:]
if (root / "VERSION").read_text().strip() != version:
    sys.exit("下载源版本与安装器不一致，尚未切换。")
for name, digest in (("tts-data-vps.tar.gz", package_sha), ("compose.yaml", compose_sha)):
    if hashlib.sha256((root / name).read_bytes()).hexdigest() != digest:
        sys.exit(name + " 校验失败，可能是旧缓存或下载损坏，尚未切换。")
with tarfile.open(root / "tts-data-vps.tar.gz", "r:gz") as archive:
    db = archive.extractfile("server/db.py").read().decode()
    if not (re.search(r"^APP_VERSION\s*=\s*['\"]" + re.escape(version) + r"['\"]\s*$", db, re.M)
            and re.search(r"^APP_BUILD\s*=\s*" + build + r"\s*$", db, re.M)):
        sys.exit("服务端包的版本或构建号不匹配，尚未切换。")
    for member in archive:
        path = pathlib.PurePosixPath(member.name)
        if not member.isfile() or path.is_absolute() or ".." in path.parts:
            sys.exit("服务端包路径异常。")
        target = root / "app_src" / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(archive.extractfile(member).read())
PY
}

sync_admin_into_container() {
    local if_empty="${1:-}"
    local user pwd
    user="$(env_value TTS_VPS_ADMIN_USER)"
    pwd="$(env_value TTS_VPS_ADMIN_PASS)"
    [ -n "$pwd" ] || return 0
    if [ "$if_empty" = "--if-empty" ]; then
        compose exec -T app python3 -B -m server.cli --data-dir /data set-admin --if-empty --username "${user:-LHW}" --password "$pwd" >/dev/null
    else
        compose exec -T app python3 -B -m server.cli --data-dir /data set-admin --username "${user:-LHW}" --password "$pwd" >/dev/null
    fi
}

running_release() {
    docker exec tts-data-vps python3 -c '
import json, urllib.request, re
data = json.load(urllib.request.urlopen("http://127.0.0.1:8767/healthz", timeout=5))
v, b = data.get("version", "0.0.0"), data.get("build", 0)
if data.get("ok") is not True or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", str(v)) or type(b) is not int or b < 0:
    raise SystemExit(1)
print(v, b)'
}

preflight_update() {
    local mounted current
    [ -s "$APP_DIR/.env" ] && [ -s "$APP_DIR/compose.yaml" ] && [ -s "$APP_DIR/data/central.sqlite3" ] ||
        die "未找到原配置或数据库，停止更新。请核对安装目录：$APP_DIR"
    [ -n "$(env_value TTS_VPS_SECRET)" ] || die "原接入密钥缺失，停止更新，不会自动重置。"
    mounted=$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "bind")}}{{.Source}}{{end}}{{end}}' tts-data-vps)
    [ "$mounted" = "$APP_DIR/data" ] || die "当前服务的数据卷与安装目录不一致，停止更新。"
    current=$(running_release) || die "原容器未能正常响应，请先检查服务状态。"
    python3 - "$current" "$RELEASE_VERSION" "$RELEASE_BUILD" "$(env_value APP_VERSION)" "$(env_value APP_BUILD)" <<'PY'
import re, sys
current, version, build, recorded, saved = sys.argv[1:]
def parts(v): return tuple(map(int, v.split(".")))
for v, b in (current.split(), (recorded or "0.0.0", saved or "0")):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", v) or not b.isdigit():
        sys.exit("原版本记录异常，请核对后再更新。")
    if parts(v) > parts(version) or int(b) > int(build):
        sys.exit("检测到更高版本或构建，拒绝降级。")
PY
    if [ "$current" = "$RELEASE_VERSION $RELEASE_BUILD" ]; then
        echo "✅ 已是 v$RELEASE_VERSION，构建 $RELEASE_BUILD（容器实测）。"
        exit 0
    fi
}

snapshot_current() {
    local name
    SNAPSHOT=$(mktemp -d "$APP_DIR/upgrade-$(date +%Y%m%d-%H%M%S)-XXXXXXXX")
    for name in .env compose.yaml VERSION install.sh app_src; do
        if [ -e "$APP_DIR/$name" ]; then cp -a "$APP_DIR/$name" "$SNAPSHOT/$name"; fi
    done
    python3 - "$APP_DIR/data/central.sqlite3" "$SNAPSHOT/central.sqlite3" <<'PY'
import pathlib, sqlite3, sys, time
from contextlib import closing
deadline = time.monotonic() + 180
def limit(*args):
    if time.monotonic() > deadline:
        sys.exit("数据库备份超时，尚未切换。")
uri = pathlib.Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
with closing(sqlite3.connect(uri, uri=True)) as src, closing(sqlite3.connect(sys.argv[2])) as dst:
    src.backup(dst, pages=1024, progress=limit)
    if dst.execute("PRAGMA quick_check").fetchall() != [("ok",)] or not dst.execute("SELECT 1 FROM users LIMIT 1").fetchone():
        sys.exit("数据库快照校验失败或成员为空，尚未切换。")
PY
    echo "已核验数据库快照并保留原配置和程序：$SNAPSHOT"
}

prepare_rollback() {
    local old_id="$1" tag="tts-data-vps:${SNAPSHOT##*/}" context="$WORK_DIR/rollback-src"
    local probe smoke expected actual dir
    # An active container may outlive its local image. Never use the on-disk
    # app_src as proof of what is running, or commit runtime secrets to an image.
    probe='import hashlib, json, pathlib
files = {}
for name in ("server", "web", "tools"):
    root = pathlib.Path(name)
    if not root.is_dir() or root.is_symlink():
        raise SystemExit("Missing application directory: " + name)
    for path in root.rglob("*"):
        if path.is_symlink():
            raise SystemExit("Unexpected application symlink")
        if path.is_file() and "__pycache__" not in path.parts:
            files[path.as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
for required in ("server/app.py", "server/db.py", "web/index.html"):
    if required not in files:
        raise SystemExit("Missing file: " + required)
print(hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest())'
    expected=$(docker exec tts-data-vps python3 -c "$probe") ||
        die "无法核验原容器程序，尚未切换。"
    [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || die "原容器程序指纹无效，尚未切换。"
    if ! docker image tag "$old_id" "$tag" 2>"$SNAPSHOT/image-tag.log"; then
        echo "==> 无法直接保留旧镜像，正在从运行中的容器重建回滚镜像..."
        mkdir "$context"
        cp "$WORK_DIR/app_src/Dockerfile" "$context/Dockerfile"
        for dir in server web tools; do
            docker cp "tts-data-vps:/app/$dir" "$context/$dir" ||
                die "无法提取原程序 $dir，尚未切换。"
        done
        docker build --tag "$tag" "$context" || die "回滚镜像重建失败，尚未切换。"
    fi
    smoke='import secrets, tempfile, threading, urllib.request
from server.app import VpsServer
with tempfile.TemporaryDirectory() as tmp, VpsServer(pathlib.Path(tmp), secrets.token_hex(24), host="127.0.0.1", port=0) as srv:
    threading.Thread(target=srv.handle_request, daemon=True).start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{srv.server_port}/healthz", timeout=5) as response:
        if json.load(response).get("ok") is not True:
            raise SystemExit("Rollback service is unhealthy")'
    actual=$(docker run --rm --pull=never --network none --entrypoint python3 "$tag" -B -c "$probe"$'\n'"$smoke") ||
        die "回滚镜像试运行失败，尚未切换。"
    [ "$actual" = "$expected" ] || die "回滚镜像与原容器程序不一致，尚未切换。"
    printf '%s\n' "$old_id" > "$SNAPSHOT/original-image-id"
    docker image inspect --format '{{.Id}}' "$tag" > "$SNAPSHOT/image-id"
    printf '%s\n' "$expected" > "$SNAPSHOT/app.sha256"
    printf 'services:\n  app:\n    image: %s\n' "$tag" > "$SNAPSHOT/rollback.yaml"
    echo "已核验回滚镜像与原容器程序一致：$tag"
}

restore_program() {
    local name
    mkdir "$SNAPSHOT/failed" || return 1
    for name in .env compose.yaml VERSION install.sh app_src; do
        if [ -e "$APP_DIR/$name" ]; then mv "$APP_DIR/$name" "$SNAPSHOT/failed/$name" || return 1; fi
        if [ -e "$SNAPSHOT/$name" ]; then cp -a "$SNAPSHOT/$name" "$APP_DIR/$name" || return 1; fi
    done
    if [ "$RECREATE_OLD" = 1 ]; then
        compose -f "$SNAPSHOT/rollback.yaml" up -d --no-build --pull never --no-deps --force-recreate app || return 1
        wait_healthy || return 1
        running_release >/dev/null || return 1
    fi
    echo "已恢复原程序和配置。数据库未回写。"
}

wait_healthy() {
    local i
    for ((i=0; i<30; i++)); do
        if docker inspect --format '{{.State.Health.Status}}' tts-data-vps 2>/dev/null | grep -q '^healthy$'; then
            return 0
        fi
        sleep 2
    done
    return 1
}

prepare_install_env() {
    local APP_DIR="$WORK_DIR"
    [ -n "$(env_value APP_PORT)" ] || set_env_value "APP_PORT" "$APP_PORT"
    [ -n "$(env_value TTS_VPS_AUTO_APPROVE)" ] || set_env_value "TTS_VPS_AUTO_APPROVE" "0"
    prompt_initial_secret
    prompt_admin_credentials 0
}

deploy() {
    local is_update=0 name actual old_image="" tag="tts-data-vps:$RELEASE_VERSION-b$RELEASE_BUILD"
    if command -v flock >/dev/null; then
        exec 9>"$APP_DIR/.deploy.lock"
        flock -n 9 || die "另一项安装或更新正在运行。"
    fi
    unset APP_VERSION APP_BUILD
    if [ "$1" = --update ] || [ -s "$APP_DIR/data/central.sqlite3" ]; then
        is_update=1
        unset APP_PORT APP_BIND_IP TTS_VPS_SECRET TTS_VPS_ADMIN_USER TTS_VPS_ADMIN_PASS TTS_VPS_AUTO_APPROVE
        if [ "$1" = --install ] && ! docker inspect tts-data-vps >/dev/null 2>&1; then
            [ -s "$APP_DIR/.env" ] && [ -n "$(env_value TTS_VPS_SECRET)" ] || die "旧数据缺少原配置，停止重装。"
        else
            preflight_update
            old_image=$(docker inspect --format '{{.Image}}' tts-data-vps)
        fi
    elif docker inspect tts-data-vps >/dev/null 2>&1; then
        die "已有同名容器，但安装目录没有原数据库，请检查路径。"
    fi
    echo "==> 目标 v$RELEASE_VERSION，构建 $RELEASE_BUILD。正在校验发布包..."
    fetch_app_bundle
    if [ -f "$APP_DIR/.env" ]; then cp "$APP_DIR/.env" "$WORK_DIR/.env"; fi
    touch "$WORK_DIR/.env"
    chmod 600 "$WORK_DIR/.env"
    if [ "$is_update" -eq 0 ]; then
        prepare_install_env
    fi
    APP_DIR="$WORK_DIR" set_env_value APP_VERSION "$RELEASE_VERSION"
    APP_DIR="$WORK_DIR" set_env_value APP_BUILD "$RELEASE_BUILD"
    APP_DIR="$WORK_DIR" compose config -q
    echo "==> 构建镜像 $tag ..."
    APP_DIR="$WORK_DIR" compose build app
    docker image inspect "$tag" >/dev/null
    if [ "$is_update" -eq 1 ]; then
        snapshot_current
        if [ -n "$old_image" ]; then
            prepare_rollback "$old_image"
        fi
        RESTORE_ON_EXIT=1
    fi
    mkdir -p "$APP_DIR/data" "$APP_DIR/backups"
    if [ -e "$APP_DIR/app_src" ]; then mv "$APP_DIR/app_src" "$WORK_DIR/previous_src"; fi
    for name in app_src compose.yaml VERSION install.sh .env; do
        mv -f "$WORK_DIR/$name" "$APP_DIR/$name"
    done
    if [ -n "$old_image" ]; then RECREATE_OLD=1; fi
    compose up -d --no-build --pull never --no-deps --force-recreate app
    wait_healthy || die "服务启动超时，请检查: docker logs tts-data-vps"
    actual=$(running_release) || die "容器健康接口无法读取。"
    [ "$actual" = "$RELEASE_VERSION $RELEASE_BUILD" ] || die "容器实际版本与目标不符：$actual，拒绝报成功。"
    if [ "$is_update" -eq 0 ]; then sync_admin_into_container "--if-empty"; fi
    RESTORE_ON_EXIT=0
    echo ""
    if [ "$is_update" -eq 1 ]; then
        echo "✅ TTS DATA 运营中心已更新至 v$RELEASE_VERSION，构建 $RELEASE_BUILD（容器实测通过）。"
    else
        echo "✅ TTS DATA 运营中心安装成功：v$RELEASE_VERSION，构建 $RELEASE_BUILD（容器实测通过）。"
        echo "   超级管理员账号 : $(env_value TTS_VPS_ADMIN_USER)"
        echo "   共享接入密钥   : $(env_value TTS_VPS_SECRET)"
    fi
}

manage_admin_account() {
    [ -f "$APP_DIR/.env" ] && [ -f "$APP_DIR/compose.yaml" ] || die "请先安装应用。"
    prompt_admin_credentials 1
    sync_admin_into_container
    echo "✅ 超级管理员 [$(env_value TTS_VPS_ADMIN_USER)] 密码已实时更新并生效！"
}

rotate_secret() {
    [ -f "$APP_DIR/.env" ] && [ -f "$APP_DIR/compose.yaml" ] || die "请先安装应用。"
    local cur inp
    cur="$(openssl rand -base64 32 | tr -dc 'A-Za-z0-9_-' | head -c 36)"
    echo "当前共享接入密钥: $(env_value TTS_VPS_SECRET)"
    read -r -e -p "输入新接入密钥（至少12位，回车自动生成）[${cur}]: " inp || inp=""
    cur="${inp:-$cur}"
    [ "${#cur}" -ge 12 ] || die "密钥至少需要 12 个字符"
    set_env_value "TTS_VPS_SECRET" "$cur"
    compose up -d --force-recreate
    wait_healthy || die "重启超时"
    echo "✅ 共享接入密钥已更换为: $cur"
}

toggle_auto_approve() {
    [ -f "$APP_DIR/.env" ] && [ -f "$APP_DIR/compose.yaml" ] || die "请先安装应用。"
    local cur nxt="1"
    cur="$(env_value TTS_VPS_AUTO_APPROVE)"
    [ "$cur" = "1" ] && nxt="0"
    set_env_value "TTS_VPS_AUTO_APPROVE" "$nxt"
    compose exec -T app python3 -B -m server.cli --data-dir /data set-auto-approve --value "$nxt" >/dev/null
    echo "✅ 新设备接入模式已切换为：$([ "$nxt" = "1" ] && echo "自动通过" || echo "管理员手动审批(推荐)")"
}

backup_db() {
    [ -f "$APP_DIR/compose.yaml" ] || die "尚未安装。"
    compose exec -T app python3 -B -m server.cli --data-dir /data backup --out-dir /backups
}

set_origin() {
    local origin="$1"
    [ -f "$APP_DIR/.env" ] && [ -f "$APP_DIR/compose.yaml" ] || die "请先安装应用。"
    if [ -n "$origin" ]; then
        validate_origin "$origin" || die "域名地址格式无效：$origin"
    fi
    set_env_value "SITE_URL" "$origin"
    echo "✅ 主访问地址已记录为: ${origin:-<已清除>}"
}

main() {
    local ACTION="${1:---install}"
    [ "$#" -eq 0 ] || shift
    local origin=""
    if [ "$ACTION" = --set-domain ]; then
        [ "$#" -gt 0 ] || die "用法：--set-domain https://你的域名"
        origin="$1"; shift
    fi
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --ref) [ "$#" -ge 2 ] || die "--ref 缺少参数"; HY_REF="$2"; shift 2 ;;
            *) die "未知参数：$1" ;;
        esac
    done
    require_runtime
    case "$ACTION" in
        --install|--update) deploy "$ACTION" ;;
        --admin-account) manage_admin_account ;;
        --rotate-secret) rotate_secret ;;
        --toggle-auto-approve) toggle_auto_approve ;;
        --backup) backup_db ;;
        --stats) [ -f "$APP_DIR/compose.yaml" ] || die "尚未安装。"; compose exec -T app python3 -B -m server.cli --data-dir /data stats ;;
        --set-domain) set_origin "$origin" ;;
        --clear-domain) set_origin '' ;;
        --status) [ -f "$APP_DIR/compose.yaml" ] || die "尚未安装。"; compose ps ;;
        --logs) [ -f "$APP_DIR/compose.yaml" ] || die "尚未安装。"; compose logs --tail 100 -f app ;;
        --uninstall)
            [ -f "$APP_DIR/compose.yaml" ] || die "尚未安装。"
            compose down
            printf '应用容器已卸载。全部数据与绑定记录完整保留在 %s/data，重装可恢复。\n' "$APP_DIR"
            ;;
        *) die "支持 --install、--update、--uninstall、--admin-account、--rotate-secret、--toggle-auto-approve、--backup、--stats、--set-domain、--clear-domain、--status、--logs" ;;
    esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
