#!/usr/bin/env bash
# Package permanent runtime base images (runtime:1 + postgres:17-alpine) once per architecture.
set -Eeuo pipefail
export LC_ALL=C
umask 022

die() { printf '%s\n' "$*" >&2; exit 1; }
runtime_tag='1'
architecture=''
output=''
work=''

while [ "$#" -gt 0 ]; do
    case "$1" in
        --runtime-tag) [ "$#" -ge 2 ] || die '--runtime-tag requires a value'; runtime_tag="$2"; shift 2 ;;
        --arch) [ "$#" -ge 2 ] || die '--arch requires a value'; architecture="$2"; shift 2 ;;
        --output) [ "$#" -ge 2 ] || die '--output requires a directory'; output="$2"; shift 2 ;;
        *) die "Unknown argument: $1" ;;
    esac
done

[[ "$architecture" == amd64 || "$architecture" == arm64 ]] || die '--arch must be amd64 or arm64'
[ -n "$output" ] && [[ "$output" != *$'\n'* ]] || die '--output requires a directory'
for tool in docker gzip split sha256sum mktemp; do
    command -v "$tool" >/dev/null || die "Missing command: $tool"
done

mkdir -p -- "$output"
output=$(cd -- "$output" && pwd -P)
[ "$output" != / ] || die 'The filesystem root cannot be the output directory'

runtime_image="ghcr.io/359073395/tiktok-knowledge-runtime:$runtime_tag"
db_image='postgres:17-alpine'
for image in "$runtime_image" "$db_image"; do
    platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image") || die "Base image must be loaded first: $image"
    [ "$platform" = "linux/$architecture" ] || die "Image platform mismatch for $image: $platform"
done

cleanup() {
    if [[ -n "$work" && "$work" == "$output"/.base-package.* && -d "$work" ]]; then
        rm -rf -- "$work"
    fi
}
trap cleanup EXIT

work=$(mktemp -d "$output/.base-package.XXXXXX")
package_split() (
    local stem="$1"
    shift
    cd -- "$work"
    docker save "$@" | gzip -6 | split -b 90M -d -a 3 - "$stem.tar.gz.part-"
    parts=("$stem.tar.gz.part-"[0-9][0-9][0-9])
    [ "${#parts[@]}" -gt 0 ] || die 'Docker did not produce any base archive parts'
    sha256sum "${parts[@]}" > "$stem.sha256"
    sha256sum --check "$stem.sha256"
    printf '%s bytes: %s\n' "$(cat "${parts[@]}" | wc -c)" "$stem"
)

package_split "tiktok-knowledge-base-v$runtime_tag-linux-$architecture-full" "$runtime_image" "$db_image"
package_split "tiktok-knowledge-base-v$runtime_tag-linux-$architecture-runtime" "$runtime_image"
mv -- "$work/"*.part-* "$output/"
mv -- "$work/"*.sha256 "$output/"
