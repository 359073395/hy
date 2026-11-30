import getpass
import json
import os
import secrets
import sys
import tempfile
import threading
import time
from datetime import timedelta
from functools import wraps
from pathlib import Path

from flask import Flask, abort, jsonify, redirect, render_template, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

import feishu

ROOT = Path(os.environ.get("TIKIVO_DATA", "/data"))
ROOT.mkdir(parents=True, exist_ok=True)
LOCK = threading.RLock()
CACHE_LOCK = threading.Lock()
CACHE = {}
attempts = {}


def read(name):
    path = ROOT / name
    return json.loads(path.read_text(encoding="utf8")) if path.exists() else {}


def write(name, obj):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf8", dir=ROOT, delete=False) as f:
        json.dump(obj, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, ROOT / name)


app = Flask(__name__)
app.config.update(SECRET_KEY=read("key.json").get("key"), SESSION_COOKIE_SECURE=True,
                  SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
                  PERMANENT_SESSION_LIFETIME=timedelta(hours=12), MAX_CONTENT_LENGTH=16384)


def user():
    name = session.get("username")
    account = read("accounts.json").get(name, {}) if name else {}
    return account if account and account["rev"] == session.get("rev") else {}


def protect(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        if not user():
            return (jsonify(error="请登录"), 401) if request.path.startswith("/api/") else redirect(url_for("login"))
        return fn(*args, **kwargs)
    return wrapped


@app.before_request
def check_form():
    if request.method == "POST" and (not session.get("csrf") or
            not secrets.compare_digest(session["csrf"], request.form.get("csrf", ""))):
        abort(403)


@app.context_processor
def context():
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(24)
    return dict(csrf=session["csrf"], admin=user().get("role") == "admin")


@app.after_request
def response_headers(response):
    response.headers.update({"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin", "Content-Security-Policy": "default-src 'self'; "
        "script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; "
        "base-uri 'none'; form-action 'self'"})
    return response


@app.get("/healthz")
def health():
    return jsonify(ok=bool(app.secret_key) and bool(read("accounts.json")))


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "GET":
        return render_template("login.html")
    addr = request.headers.get("X-Real-IP") or request.remote_addr
    now = time.monotonic()
    with LOCK:
        for k in list(attempts):
            if now - attempts[k][0] > 300:
                del attempts[k]
        start, count = attempts.get(addr, (now, 0))
        if count >= 12:
            return render_template("login.html", error="尝试过于频繁，请稍后再试"), 429
        attempts[addr] = (start, count + 1)
    name = request.form.get("name", "").strip()
    acct = read("accounts.json").get(name)
    if not acct or not check_password_hash(acct["password"], request.form.get("password", "")):
        return render_template("login.html", error="账号或密码错误"), 401
    with LOCK:
        attempts.pop(addr, None)
    session.clear()
    session.update(username=name, rev=acct["rev"])
    session.permanent = True
    return redirect(url_for("home"))


@app.post("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.get("/")
@protect
def home():
    return render_template("dashboard.html")


@app.route("/settings", methods=["GET", "POST"])
@protect
def settings():
    if user()["role"] != "admin":
        abort(403)
    cfg = read("feishu.json")
    if request.method == "POST":
        fields = {k: request.form.get(k, "").strip() for k in ("app_id", "secret", "sheet", "base", "profiles", "follows")}
        fields["secret"] = fields["secret"] or cfg.get("secret", "")
        try:
            if not fields["app_id"].startswith("cli_") or not fields["secret"]:
                raise ValueError("请填写应用 App ID 和 App Secret")
            if not fields["sheet"] and not fields["base"]:
                raise ValueError("请至少填写巡店工作表或达人多维表格")
            for key, kind in (("sheet", "sheets"), ("base", "base")):
                if fields[key]:
                    feishu.parse_link(fields[key], kind)
            if fields["base"] and any(not feishu.ID.fullmatch(fields[k]) or not fields[k].startswith("tbl") for k in ("profiles", "follows")):
                raise ValueError("请填写达人资料表和发样跟进表各自的 tbl 开头的数据表 ID")
            if fields["base"] and fields["profiles"] == fields["follows"]:
                raise ValueError("请分别选择达人资料表和发样跟进表")
        except ValueError as exc:
            return render_template("settings.html", cfg=fields, error=str(exc)), 400
        with CACHE_LOCK:
            write("feishu.json", fields)
            CACHE.clear()
        return redirect(url_for("home"))
    return render_template("settings.html", cfg=cfg)


@app.get("/api/dashboard")
@protect
def dashboard():
    with CACHE_LOCK:
        if CACHE.get("until", 0) > time.monotonic():
            return jsonify(CACHE["data"])
        try:
            result = feishu.snapshot(read("feishu.json"))
        except (ValueError, KeyError) as exc:
            return jsonify(error=str(exc) if isinstance(exc, ValueError) else "飞书未返回应用凭证"), 502
        CACHE.update(data=result, until=time.monotonic() + (10 if result["notices"] else 60))
    return jsonify(result)


def set_account(role):
    name = input("账号名称: ").strip()
    password = getpass.getpass("密码（至少 12 个字符）: ")
    if not name or len(name) > 80 or len(password) < 12 or password != getpass.getpass("再次输入密码: "):
        sys.exit("账号或密码无效，原设置保留")
    accounts = read("accounts.json")
    if name in accounts and accounts[name]["role"] != role:
        sys.exit("此账号已用于其他角色")
    if role == "admin":
        accounts = {k: v for k, v in accounts.items() if v["role"] != "admin"}
    accounts[name] = dict(password=generate_password_hash(password), role=role, rev=secrets.token_hex(16))
    write("accounts.json", accounts)
    print("账号已保存")


if __name__ == "__main__":
    if sys.argv[1:] == ["init"]:
        if not read("key.json"):
            write("key.json", {"key": secrets.token_hex(32)})
        if not read("accounts.json"):
            password = secrets.token_urlsafe(18)
            write("accounts.json", {"admin": dict(role="admin", password=generate_password_hash(password), rev=secrets.token_hex(16))})
            print("管理员账号 admin\n首次登录密码 " + password + "\n请保存密码，也可在菜单 4 重置。")
    elif sys.argv[1:] in (["admin"], ["viewer"]):
        set_account(sys.argv[1])
    else:
        if not app.secret_key or not read("accounts.json"):
            sys.exit("请先初始化管理员")
        from waitress import serve
        serve(app, host="0.0.0.0", port=8080, threads=8, max_request_body_size=16384,
              connection_limit=128, channel_timeout=60)
