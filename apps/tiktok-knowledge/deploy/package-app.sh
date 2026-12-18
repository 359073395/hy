#!/usr/bin/env bash
# Package architecture-independent Next.js standalone application bundle (~8 MB).
set -Eeuo pipefail
export LC_ALL=C
umask 022

die() { printf '%s\n' "$*" >&2; exit 1; }
app_dir=$(cd -- "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
version=$(tr -d '\r\n' < "$app_dir/VERSION")
output=''
work=''

while [ "$#" -gt 0 ]; do
    case "$1" in
        --version) [ "$#" -ge 2 ] || die '--version requires a value'; version="$2"; shift 2 ;;
        --output) [ "$#" -ge 2 ] || die '--output requires a directory'; output="$2"; shift 2 ;;
        *) die "Unknown argument: $1" ;;
    esac
done

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][a-zA-Z0-9.-]+)?$ ]] || die 'Invalid application version'
[ -n "$output" ] && [[ "$output" != *$'\n'* ]] || die '--output requires a directory'
for dir in .next/standalone .next/static public deploy; do
    [ -d "$app_dir/$dir" ] || die "Missing build artifact directory: $app_dir/$dir"
done
[ -f "$app_dir/.next/standalone/server.js" ] || die 'Missing .next/standalone/server.js'

mkdir -p -- "$output"
output=$(cd -- "$output" && pwd -P)
[ "$output" != / ] || die 'The filesystem root cannot be the output directory'

cleanup() {
    if [[ -n "$work" && "$work" == "$output"/.app-package.* && -d "$work" ]]; then
        rm -rf -- "$work"
    fi
}
trap cleanup EXIT

work=$(mktemp -d "$output/.app-package.XXXXXX")
stage="$work/bundle"
mkdir -p "$stage/.next" "$stage/deploy" "$stage/data"
cp -a "$app_dir/.next/standalone/." "$stage/"
cp -a "$app_dir/.next/static" "$stage/.next/static"
cp -a "$app_dir/public" "$stage/public"
cp -a "$app_dir/deploy/migrations" "$stage/deploy/migrations"
cp -a "$app_dir/deploy/admin-account.cjs" "$app_dir/deploy/password.cjs" "$stage/deploy/"
printf '%s\n' "$version" > "$stage/VERSION"

# Strip optional sharp packages if present and verify zero native binaries so the tarball is arch-independent.
find "$stage" -type d \( -name 'sharp' -o -name 'sharp-*' -o -name '@img' \) -prune -exec rm -rf -- {} +
native=$(find "$stage" -type f \( -name '*.node' -o -name '*.so' -o -name '*.so.*' -o -name '*.dll' -o -name '*.exe' \) | head -n 5 || true)
[ -z "$native" ] || die "Native binaries found in app bundle: $native"

archive="tiktok-knowledge-app-$version.tar.gz"
manifest="tiktok-knowledge-app-$version.sha256"
(
    cd "$stage"
    tar --numeric-owner -czf "$work/$archive" .
)
(
    cd "$work"
    sha256sum "$archive" > "$manifest"
    sha256sum --check "$manifest"
)
mv -- "$work/$archive" "$work/$manifest" "$output/"
printf 'Packaged %s (%s bytes)\n' "$archive" "$(wc -c < "$output/$archive" | tr -d ' ')"
