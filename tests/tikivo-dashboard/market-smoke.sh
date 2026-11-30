#!/usr/bin/env bash
# Isolated Linux CI runner only. Exercise the actual menu with Docker and HTTPS.
set -euo pipefail
repo=$(pwd)
[[ "$(id -u)" = 0 && "${GITHUB_ACTIONS:-}" = true ]] || { echo "Requires an isolated GitHub Actions runner"; exit 1; }
app="$repo/apps/tikivo-dashboard"
python3 "$app/package.py" --check
git diff --exit-code -- harvey.sh cn/harvey.sh
bash -n "$app/manager.sh"
for entry in harvey.sh cn/harvey.sh; do
    bash -n "$entry"
    grep -q '11) linux_panel' "$entry"
    grep -q '125. .*Tikivo 经营仪表盘' "$entry"
done
mkdir -p /home/web/{conf.d,certs} "$HOME/apps/.git"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=tikivo.test -addext subjectAltName=DNS:tikivo.test -keyout /home/web/certs/tikivo.test_key.pem -out /home/web/certs/tikivo.test_cert.pem 2>/dev/null
docker run -d --name nginx --network host -v /home/web/conf.d:/etc/nginx/conf.d:ro -v /home/web/certs:/etc/nginx/certs:ro nginx:stable-alpine
hy_raw_base="file://$repo"
# Skip the unrelated third-party catalogue, base installation, terminal pauses and public ACME in CI.
timeout(){ :; }; install(){ :; }; clear(){ :; }; break_end(){ :; }; install_docker(){ docker info >/dev/null; }
add_yuming(){ read -r yuming; }; nginx_install_status(){ docker inspect nginx >/dev/null; }; install_ssltls(){ :; }
harvey(){ exit 0; }
source <(sed -n '/^add_app_id() {/,/^}/p' "$repo/harvey.sh")
source <(sed -n '/^linux_panel() {/,/^linux_work() {/ { /^linux_work() {/!p; }' "$repo/harvey.sh")
market() (
    set +u   # Harvey's interactive globals are optional.
    set +e
    linux_panel 125
)
market <<< $'1\n\n5\ntikivo.test\n7\n0\n0' > /tmp/tikivo-market-test.log 2>&1
if ! grep -qx 125 /home/docker/appno.txt || ! grep -q '健康 healthy' /tmp/tikivo-market-test.log; then
    sed -E '/首次登录密码/d' /tmp/tikivo-market-test.log | sed '/^应用市场$/,$d'
    docker ps -a
    docker logs --tail 25 tikivo-dashboard 2>/dev/null || true
    exit 1
fi
https=(--noproxy '*' --resolve tikivo.test:443:127.0.0.1 --cacert /home/web/certs/tikivo.test_cert.pem)
curl -fsS --retry 5 --retry-connrefused "${https[@]}" https://tikivo.test/login | grep -q '登录工作台'
test "$(curl -sS "${https[@]}" -o /dev/null -w '%{http_code}' https://tikivo.test/api/dashboard)" = 401
test "$(curl -sS "${https[@]}" -o /dev/null -w '%{http_code}' https://tikivo.test/)" = 302
# Check the original login over HTTPS on both sides of the update.
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
sed -n 's/^首次登录密码 //p' /tmp/tikivo-market-test.log | tr -d '\r\n' > "$work/password"
test -s "$work/password"
verify_login() {
    local csrf code
    curl -fsS "${https[@]}" -c "$work/cookies" https://tikivo.test/login > "$work/login"
    csrf=$(sed -n 's/.*name="csrf" value="\([^"]*\)".*/\1/p' "$work/login")
    test -n "$csrf"
    code=$(curl -sS "${https[@]}" -b "$work/cookies" -c "$work/cookies" -o /dev/null -w '%{http_code}' \
        --data-urlencode "name=admin" --data-urlencode "password@$work/password" --data-urlencode "csrf=$csrf" https://tikivo.test/login)
    test "$code" = 302
    curl -fsS "${https[@]}" -b "$work/cookies" https://tikivo.test/api/dashboard | python3 -c 'import json,sys; assert "ads" in json.load(sys.stdin)'
}
verify_login
key_before=$(sha256sum /opt/tikivo-dashboard/data/key.json)
market <<< $'2\n0\n0' > /tmp/tikivo-update-test.log 2>&1
verify_login
market <<< $'6\ntikivo.test\n0\n0' > /tmp/tikivo-domain-remove-test.log 2>&1
test "$key_before" = "$(sha256sum /opt/tikivo-dashboard/data/key.json)"
test ! -e /home/web/conf.d/tikivo.test.conf
market <<< $'3\ny\n0\n0' > /tmp/tikivo-remove-test.log 2>&1
test -s /opt/tikivo-dashboard/data/accounts.json
! docker inspect tikivo-dashboard >/dev/null 2>&1
! grep -qx 125 /home/docker/appno.txt
