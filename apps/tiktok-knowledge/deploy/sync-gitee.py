#!/usr/bin/env python3
"""Sync main/tag and upload release assets to Gitee Releases."""
import argparse
import json
import os
import pathlib
import subprocess
import time
import urllib.error
import urllib.request


def scrub(text, token):
    return str(text).replace(token, "[REDACTED]") if token else str(text)


def api_request(method, url, token, payload=None):
    headers = {"User-Agent": "tiktok-knowledge-sync"}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json;charset=UTF-8"
    sep = "&" if "?" in url else "?"
    req = urllib.request.Request(f"{url}{sep}access_token={token}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            return json.loads(raw.decode("utf-8")) if raw else None
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gitee API {method} {url} failed with HTTP {exc.code}: {scrub(body, token)}") from None


def upload_asset(repo, release_id, token, file_path):
    boundary = "----TikTokKnowledgeSyncBoundary7MA4YWxkTrZu0gW"
    name = file_path.name
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{name}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n"
    ).encode("utf-8") + file_path.read_bytes() + f"\r\n--{boundary}--\r\n".encode("utf-8")
    url = f"https://gitee.com/api/v5/repos/{repo}/releases/{release_id}/attach_files"
    for attempt in range(1, 4):
        req = urllib.request.Request(
            f"{url}?access_token={token}",
            data=body,
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "User-Agent": "tiktok-knowledge-sync",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError) as exc:
            detail = exc.read().decode("utf-8", errors="replace") if isinstance(exc, urllib.error.HTTPError) else str(exc)
            if attempt == 3:
                raise RuntimeError(f"Upload {name} failed after 3 attempts: {scrub(detail, token)}") from None
            print(f"Retrying upload of {name} (attempt {attempt}/3 failed: {scrub(detail, token)})")
            time.sleep(attempt * 3)


def push_git(remote, refspec, token):
    try:
        subprocess.run(["git", "push", remote, refspec, "--force"], check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(f"git push {refspec} failed: {scrub(exc.output or exc, token)}") from None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle-dir", required=True)
    parser.add_argument("--repo", default="hy91/hy")
    parser.add_argument("--tag", default="")
    parser.add_argument("--name", default="")
    parser.add_argument("--notes", default="")
    parser.add_argument("--skip-branch", action="store_true")
    args = parser.parse_args()

    token = os.environ.get("GITEE_TOKEN", "").strip()
    if not token:
        raise SystemExit("GITEE_TOKEN is required")

    app_dir = pathlib.Path(__file__).resolve().parents[1]
    version = (app_dir / "VERSION").read_text(encoding="utf-8").strip()
    tag = args.tag.strip() or f"tiktok-knowledge-v{version}"
    name = args.name.strip() or f"TikTok 知识系统 {version}"
    notes = args.notes.strip() or ((app_dir / "RELEASE.md").read_text(encoding="utf-8") if (app_dir / "RELEASE.md").exists() else tag)

    remote = f"https://oauth2:{token}@gitee.com/{args.repo}.git"
    if not args.skip_branch:
        push_git(remote, "HEAD:refs/heads/main", token)
    subprocess.run(["git", "tag", "-f", tag], check=True)
    push_git(remote, f"refs/tags/{tag}", token)

    releases = api_request("GET", f"https://gitee.com/api/v5/repos/{args.repo}/releases?per_page=100", token)
    existing = next((r for r in releases if r.get("tag_name") == tag), None)
    if existing is None:
        existing = api_request(
            "POST",
            f"https://gitee.com/api/v5/repos/{args.repo}/releases",
            token,
            {"tag_name": tag, "name": name, "body": notes, "target_commitish": "main"},
        )
    release_id = existing["id"]
    attach_files = api_request(
        "GET",
        f"https://gitee.com/api/v5/repos/{args.repo}/releases/{release_id}/attach_files",
        token,
    ) or []
    existing_assets = {
        a["name"]: a["id"]
        for a in attach_files
        if isinstance(a, dict) and a.get("name") and a.get("id") is not None
    }
    for file_path in sorted(pathlib.Path(args.bundle_dir).iterdir()):
        if not file_path.is_file():
            continue
        if file_path.name in existing_assets:
            api_request(
                "DELETE",
                f"https://gitee.com/api/v5/repos/{args.repo}/releases/{release_id}/attach_files/{existing_assets[file_path.name]}",
                token,
            )
        upload_asset(args.repo, release_id, token, file_path)
        print(f"Uploaded {file_path.name} to Gitee release {tag}")


if __name__ == "__main__":
    main()
