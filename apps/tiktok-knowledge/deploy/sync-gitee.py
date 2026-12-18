#!/usr/bin/env python3
"""Sync main/tag and upload the ~8 MB pure-JS app bundle to Gitee Releases."""
import argparse
import json
import os
import pathlib
import subprocess
import urllib.error
import urllib.request


def api_request(method, url, token, payload=None):
    headers = {"User-Agent": "tiktok-knowledge-sync"}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json;charset=UTF-8"
    sep = "&" if "?" in url else "?"
    req = urllib.request.Request(f"{url}{sep}access_token={token}", data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read()
        return json.loads(raw.decode("utf-8")) if raw else None


def upload_asset(repo, release_id, token, file_path):
    boundary = "----TikTokKnowledgeSyncBoundary7MA4YWxkTrZu0gW"
    name = file_path.name
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{name}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n"
    ).encode("utf-8") + file_path.read_bytes() + f"\r\n--{boundary}--\r\n".encode("utf-8")
    req = urllib.request.Request(
        f"https://gitee.com/api/v5/repos/{repo}/releases/{release_id}/attach_files?access_token={token}",
        data=body,
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "User-Agent": "tiktok-knowledge-sync",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle-dir", required=True)
    parser.add_argument("--repo", default="hy91/hy")
    args = parser.parse_args()

    token = os.environ.get("GITEE_TOKEN", "").strip()
    if not token:
        raise SystemExit("GITEE_TOKEN is required")

    app_dir = pathlib.Path(__file__).resolve().parents[1]
    version = (app_dir / "VERSION").read_text(encoding="utf-8").strip()
    tag = f"tiktok-knowledge-v{version}"
    notes = (app_dir / "RELEASE.md").read_text(encoding="utf-8") if (app_dir / "RELEASE.md").exists() else tag

    remote = f"https://oauth2:{token}@gitee.com/{args.repo}.git"
    subprocess.run(["git", "push", remote, "HEAD:refs/heads/main", "--force"], check=True)
    subprocess.run(["git", "tag", "-f", tag], check=True)
    subprocess.run(["git", "push", remote, f"refs/tags/{tag}", "--force"], check=True)

    releases = api_request("GET", f"https://gitee.com/api/v5/repos/{args.repo}/releases?per_page=100", token)
    existing = next((r for r in releases if r.get("tag_name") == tag), None)
    if existing is None:
        existing = api_request(
            "POST",
            f"https://gitee.com/api/v5/repos/{args.repo}/releases",
            token,
            {"tag_name": tag, "name": f"TikTok 知识系统 {version}", "body": notes, "target_commitish": "main"},
        )
    release_id = existing["id"]
    existing_assets = {a["name"]: a["id"] for a in existing.get("assets", [])}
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
