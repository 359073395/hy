#!/usr/bin/env bash
# The market sources this file so domain setup can use Harvey's existing Nginx and TLS helpers.

tikivo_install_release() (
    set -eu
    local source="$1" release="$2" port="$3" previous="" stage
    command -v flock >/dev/null || { echo "缺少 flock（util-linux）"; return 1; }
    mkdir -p "$tikivo_dir"
    exec 9>"$tikivo_dir/.install.lock"
    flock -n 9 || { echo "已有安装或更新正在运行"; return 1; }
    if [ -f "$tikivo_dir/.env" ]; then
        previous=$(sed -n 's/^APP_RELEASE=//p' "$tikivo_dir/.env")
        port=$(sed -n 's/^APP_PORT=//p' "$tikivo_dir/.env")
    fi
    [[ "$port" =~ ^[0-9]{1,5}$ ]] && ((10#$port >= 1 && 10#$port <= 65535)) || { echo "端口无效"; return 1; }
    [ ! -L "$tikivo_dir/data" ] || return 1
    command install -d -m 0700 -o 10001 -g 10001 "$tikivo_dir/data"
    stage=$(mktemp -d "$tikivo_dir/.install.XXXXXX")
    trap 'rm -f -- "$stage/compose.yaml" "$stage/.env" "$stage/manager.sh"; rmdir -- "$stage"' EXIT
    docker build -t "tikivo-dashboard:$release" "$source" || return 1
    docker run --rm --network none --cap-drop ALL -v "$tikivo_dir/data:/data" "tikivo-dashboard:$release" python app.py init || return 1
    cp "$source/compose.yaml" "$stage/compose.yaml"
    cp "$source/manager.sh" "$stage/manager.sh"
    printf 'APP_PORT=%s\nAPP_RELEASE=%s\n' "$port" "$release" > "$stage/.env"
    if ! docker compose -p tikivo-dashboard --project-directory "$tikivo_dir" --env-file "$stage/.env" -f "$stage/compose.yaml" up -d --wait --wait-timeout 90; then
        if [ -n "$previous" ]; then
            docker compose -p tikivo-dashboard --project-directory "$tikivo_dir" --env-file "$tikivo_dir/.env" -f "$tikivo_dir/compose.yaml" up -d --wait
        else
            docker compose -p tikivo-dashboard --project-directory "$tikivo_dir" --env-file "$stage/.env" -f "$stage/compose.yaml" down
        fi
        return 1
    fi
    mv "$stage/compose.yaml" "$tikivo_dir/compose.yaml"
    mv "$stage/manager.sh" "$tikivo_dir/manager.sh"
    mv "$stage/.env" "$tikivo_dir/.env"
    echo "仪表盘已启动，请选 5 添加 HTTPS 域名。"
)

tikivo_domains() {
    local file
    for file in /home/web/conf.d/*.conf; do
        if [ -f "$file" ] && grep -Fxq '# Harvey app 125 - Tikivo' "$file"; then basename "$file" .conf; fi
    done
    return 0
}

tikivo_domain() (
    local action="$1" domain conf work previous="" port ipv6_http="" ipv6_tls=""
    if [ "$action" = add ]; then
        docker inspect -f '{{.State.Running}}' tikivo-dashboard 2>/dev/null | grep -qx true || { echo "请先安装并启动仪表盘"; return 1; }
        local yuming=""
        add_yuming
        domain=${yuming,,}
    else
        echo "已绑定的 Tikivo 域名"
        tikivo_domains
        read -r -p "要删除的域名（回车取消）: " domain
        [ -n "$domain" ] || return 0
        domain=${domain,,}
    fi
    [[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$ && ${#domain} -le 253 ]] || { echo "请输入已解析的完整域名"; return 1; }
    conf="/home/web/conf.d/$domain.conf"
    if [ -e "$conf" ]; then
        [ -f "$conf" ] && [ ! -L "$conf" ] && grep -Fxq '# Harvey app 125 - Tikivo' "$conf" || { echo "此域名已用于其他站点"; return 1; }
    elif [ "$action" = remove ]; then
        echo "此域名未绑定到 Tikivo"; return 1
    fi
    if [ "$action" = add ]; then
        nginx_install_status
        yuming="$domain"
        install_ssltls
        [ -s "/home/web/certs/${domain}_cert.pem" ] && [ -s "/home/web/certs/${domain}_key.pem" ] || { echo "证书申请失败，请检查域名解析和 80/443 端口"; return 1; }
    fi
    work=$(mktemp -d /home/web/conf.d/.tikivo.XXXXXX) || return 1
    trap 'rm -f -- "$work/saved" "$work/new"; rmdir -- "$work"' EXIT
    if [ -e "$conf" ]; then cp -p "$conf" "$work/saved" || return 1; previous=yes; fi
    if [ "$action" = remove ]; then
        rm -- "$conf" || return 1
    else
        port=$(sed -n 's/^APP_PORT=//p' "$tikivo_dir/.env")
        [[ "$port" =~ ^[0-9]{1,5}$ ]] || return 1
        if [ -s /proc/net/if_inet6 ] || grep -qs '\[::\]:443' /home/web/conf.d/*.conf; then
            ipv6_http="listen [::]:80;"; ipv6_tls="listen [::]:443 ssl;"
        fi
        cat > "$work/new" <<EOF
# Harvey app 125 - Tikivo
server {
    listen 80;
    $ipv6_http
    server_name $domain;
    return 301 https://$domain\$request_uri;
}
server {
    listen 443 ssl;
    $ipv6_tls
    server_name $domain;
    ssl_certificate /etc/nginx/certs/${domain}_cert.pem;
    ssl_certificate_key /etc/nginx/certs/${domain}_key.pem;
    location / {
        proxy_pass http://127.0.0.1:$port;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
}
EOF
        mv "$work/new" "$conf" || return 1
    fi
    if docker exec nginx nginx -t && docker exec nginx nginx -s reload; then
        if [ "$action" = remove ]; then echo "已删除 $domain 的仪表盘入口"; else echo "仪表盘地址 https://$domain/"; fi
        return 0
    fi
    if [ -n "$previous" ]; then mv "$work/saved" "$conf"; else rm -f -- "$conf"; fi
    docker exec nginx nginx -t && docker exec nginx nginx -s reload
    echo "域名变更未生效，已恢复原配置"; return 1
)
