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

die() { printf '%s\n' "$*" >&2; exit 1; }

env_value() {
    [ -f "$APP_DIR/.env" ] || return 0
    sed -n "s/^${1}=//p" "$APP_DIR/.env" | tail -n 1
}

set_env_value() {
    local key="$1" value="$2" temporary
    temporary=$(mktemp "$APP_DIR/.env.XXXXXX")
    awk -v key="$key" -v value="$value" '
        BEGIN { found = 0 }
        index($0, key "=") == 1 { if (!found) print key "=" value; found = 1; next }
        { print }
        END { if (!found) print key "=" value }
    ' "$APP_DIR/.env" > "$temporary"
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
    if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
        rm -rf -- "$WORK_DIR"
    fi
}

require_runtime() {
    [ "$(id -u)" -eq 0 ] || die "请使用 root 运行安装器。"
    for tool in docker curl openssl python3 tar; do
        command -v "$tool" >/dev/null || die "缺少 $tool，请先安装 Docker Compose、curl、openssl、tar 和 python3。"
    done
    docker compose version >/dev/null || die "需要 Docker Compose v2。"
    docker info >/dev/null 2>&1 || die "Docker 服务未运行。"
    mkdir -p "$APP_DIR" "$APP_DIR/data" "$APP_DIR/backups"
    APP_DIR=$(cd "$APP_DIR" && pwd -P)
    trap cleanup EXIT
}

prompt_initial_secret() {
    local cur_sec input_sec
    cur_sec="${TTS_VPS_SECRET:-$(env_value TTS_VPS_SECRET)}"
    if [ -n "$cur_sec" ]; then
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
    local local_dir
    local_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

    WORK_DIR=$(mktemp -d)
    if [ -f "$local_dir/tts-data-vps.tar.gz" ] && [ -f "$local_dir/compose.yaml" ]; then
        cp -f "$local_dir/compose.yaml" "$APP_DIR/compose.yaml"
        [ -f "$local_dir/install.sh" ] && cp -f "$local_dir/install.sh" "$APP_DIR/install.sh" && chmod +x "$APP_DIR/install.sh" || true
        [ -f "$local_dir/VERSION" ] && cp -f "$local_dir/VERSION" "$APP_DIR/VERSION" || true
        rm -rf "$APP_DIR/app_src"
        mkdir -p "$APP_DIR/app_src"
        tar -xzf "$local_dir/tts-data-vps.tar.gz" -C "$APP_DIR/app_src"
        return 0
    fi

    download_with_proxy "apps/tts-data-vps/compose.yaml" "$WORK_DIR/compose.yaml" 60 || die "下载 compose.yaml 失败"
    download_with_proxy "apps/tts-data-vps/tts-data-vps.tar.gz" "$WORK_DIR/app.tar.gz" 180 || die "下载服务端包失败"
    download_with_proxy "apps/tts-data-vps/VERSION" "$WORK_DIR/VERSION" 30 || printf '%s\n' "1.0.0" > "$WORK_DIR/VERSION"

    cp -f "$WORK_DIR/compose.yaml" "$APP_DIR/compose.yaml"
    cp -f "$WORK_DIR/VERSION" "$APP_DIR/VERSION"
    if [ "${BASH_SOURCE[0]}" != "$APP_DIR/install.sh" ]; then
        cp -f "${BASH_SOURCE[0]}" "$APP_DIR/install.sh" && chmod +x "$APP_DIR/install.sh" || true
    fi
    rm -rf "$APP_DIR/app_src"
    mkdir -p "$APP_DIR/app_src"
    tar -xzf "$WORK_DIR/app.tar.gz" -C "$APP_DIR/app_src"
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

wait_healthy() {
    local i
    for i in $(seq 1 30); do
        if docker inspect --format '{{.State.Health.Status}}' tts-data-vps 2>/dev/null | grep -q '^healthy$'; then
            return 0
        fi
        sleep 2
    done
    return 1
}

deploy() {
    local is_update=0
    [ -f "$APP_DIR/.env" ] && is_update=1
    touch "$APP_DIR/.env"
    chmod 600 "$APP_DIR/.env"

    if [ -z "$(env_value APP_PORT)" ]; then
        set_env_value "APP_PORT" "$APP_PORT"
    fi
    if [ -z "$(env_value TTS_VPS_AUTO_APPROVE)" ]; then
        set_env_value "TTS_VPS_AUTO_APPROVE" "0"
    fi
    prompt_initial_secret
    prompt_admin_credentials 0
    fetch_app_bundle

    local ver
    ver="$(head -n 1 "$APP_DIR/VERSION" 2>/dev/null || echo '1.0.0')"
    set_env_value "APP_VERSION" "$ver"

    echo "==> 正在构建并启动 TTS DATA 运营中心容器..."
    compose build --pull
    compose up -d --remove-orphans
    wait_healthy || die "服务启动超时，请检查: docker logs tts-data-vps"
    sync_admin_into_container "--if-empty"

    docker image prune -f >/dev/null 2>&1 || true

    echo ""
    if [ "$is_update" -eq 1 ]; then
        echo "✅ TTS DATA 运营中心已更新至 v$ver（全部账号、店铺数据、违规与域名均已保留）！"
    else
        echo "✅ TTS DATA 运营中心安装成功！"
    fi
    echo "   超级管理员账号 : $(env_value TTS_VPS_ADMIN_USER)"
    echo "   共享接入密钥   : $(env_value TTS_VPS_SECRET)"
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
    read -r -e -p "输入新接入密钥（至少12位，回车自动生成）[${cur}]: " inp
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
        --install|--update) deploy ;;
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
