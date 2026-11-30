"""Read aggregate dashboard facts from the connected Sheets and Base."""
import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import Request, urlopen

from patrol import parse_ads_report

CST = timezone(timedelta(hours=8))
API = "https://open.feishu.cn/open-apis/"
ID = re.compile(r"[A-Za-z0-9_-]{2,128}\Z")


def request(path, token="", body=None):
    headers = {"Content-Type": "application/json; charset=utf-8"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = Request(API + path, headers=headers, data=json.dumps(body).encode() if body is not None else None)
    try:
        with urlopen(req, timeout=12) as res:
            obj = json.load(res)
    except (HTTPError, URLError, TimeoutError, ValueError) as err:
        raise ValueError("飞书请求失败，请检查网络和应用的文档阅读权限") from err
    if obj.get("code") != 0:
        raise ValueError(f"飞书返回 {obj.get('code')}，请核对链接、应用权限和文档授权")
    return obj


def parse_link(value, kind):
    url = urlsplit(value.strip())
    parts = url.path.strip("/").split("/")
    if (url.scheme != "https" or not (url.hostname or "").endswith((".feishu.cn", ".larksuite.com"))
            or len(parts) != 2 or parts[0] not in (kind, "wiki") or not ID.fullmatch(parts[1])):
        raise ValueError("请粘贴飞书文档的完整链接")
    return parts, parse_qs(url.query)


def resource(value, kind, token):
    (typ, key), query = parse_link(value, kind)
    if typ == "wiki":
        node = request("wiki/v2/spaces/get_node?" + urlencode({"token": key}), token)["data"]["node"]
        if node["obj_type"] != {"sheets": "sheet", "base": "bitable"}[kind]:
            raise ValueError("知识库链接指向的文档类型不匹配")
        key = node["obj_token"]
    return quote(key, safe=""), query


def col_name(n):
    result = ""
    while n:
        n, digit = divmod(n-1, 26)
        result = chr(65+digit) + result
    return result


def ads(cfg, token):
    sheet, query = resource(cfg["sheet"], "sheets", token)
    tab = query.get("sheet", [""])[0]
    tabs = request(f"sheets/v3/spreadsheets/{sheet}/sheets/query", token)["data"]["sheets"]
    selected = next((t for t in tabs if t["sheet_id"] == tab), None)
    if not selected and not tab and len(tabs) == 1:
        selected = tabs[0]
    if not selected:
        raise ValueError("请打开巡店广告工作表，复制包含 sheet 参数的地址")
    grid = selected["grid_properties"]
    rows, cols = grid["row_count"], grid["column_count"]
    if rows > 5000 or cols > 500:
        raise ValueError("巡店工作表超出支持范围（5000 行、500 列）")
    matrix = []
    for start in range(1, rows+1, 300):
        end = min(start+299, rows)
        rng = f"{selected['sheet_id']}!A{start}:{col_name(cols)}{end}"
        path = f"sheets/v2/spreadsheets/{sheet}/values/{quote(rng)}?valueRenderOption=ToString&dateTimeRenderOption=FormattedString"
        values = request(path, token)["data"]["valueRange"].get("values") or []
        matrix.extend(values)
        matrix.extend([[] for _ in range(end-start+1-len(values))])
    parsed = parse_ads_report(matrix)
    return parsed["stores"], [dict(shop=r["store"], day=r["date"], cost=r["cost_usd"],
                                     roi=r["roi"], orders=r["orders"], roi_setting=r["roi_setting"])
                               for r in parsed["rows"] if r["reported"]]


def records(base, table, token, field_names):
    result = {}
    page = ""
    seen = set()
    while True:
        qs = {"page_size": 500}
        if page:
            qs["page_token"] = page
        path = f"bitable/v1/apps/{base}/tables/{table}/records/search?" + urlencode(qs)
        data = request(path, token, {"field_names": field_names})["data"]
        for item in data.get("items") or []:
            result[item["record_id"]] = item.get("fields") or {}
        if not data.get("has_more"):
            return list(result.values())
        page = data.get("page_token")
        if not page or page in seen:
            raise ValueError("飞书分页未完成，请重试")
        seen.add(page)


def text(value):
    if isinstance(value, list):
        return "".join(text(v) for v in value).strip()
    if isinstance(value, dict):
        return text(value.get("text") or value.get("link"))
    return "" if value is None else str(value).strip()


def handle(row):
    return text(row.get("TikTok账号")).lstrip("@").casefold()


def crm(cfg, token, today):
    base, _ = resource(cfg["base"], "base", token)
    profiles = records(base, cfg["profiles"], token, ["TikTok账号", "达人名称"])
    follows = records(base, cfg["follows"], token, ["店铺", "TikTok账号", "视频条数", "首条视频发布日期", "视频链接"])
    profiles = [r for r in profiles if handle(r) or text(r.get("达人名称"))]
    follows = [r for r in follows if any(text(v) for v in r.values())]
    def stats(rows, count):
        counts = [int(v) for r in rows if re.fullmatch(r"[0-9]{1,9}", v := text(r.get("视频条数")))]
        published = sum(bool(text(r.get("首条视频发布日期")) or text(r.get("视频链接"))) for r in rows)
        return dict(profiles=count, followups=len(rows), videos=sum(counts) if counts else None,
                    counted=len(counts), published=published)
    by_shop = {}
    handles = {handle(r) for r in profiles if handle(r)}
    for name in {text(r.get("店铺")) for r in follows} - {""}:
        subset = [r for r in follows if text(r.get("店铺")) == name]
        by_shop[name] = stats(subset, len({handle(r) for r in subset} & handles))
    return dict(asof=today, all=stats(follows, len(profiles)), byShop=by_shop, empty=stats([], 0))


def snapshot(cfg):
    today = datetime.now(CST).date().isoformat()
    result = dict(today=today, ads=[], shops=[], crm=None, notices=[])
    if not cfg.get("app_id") or not cfg.get("secret"):
        result["notices"].append("尚未连接飞书，请由管理员打开「飞书连接」。")
        return result
    token = request("auth/v3/tenant_access_token/internal", body={
        "app_id": cfg["app_id"], "app_secret": cfg["secret"]})["tenant_access_token"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = {}
        if cfg.get("sheet"):
            pending["广告"] = pool.submit(ads, cfg, token)
        else:
            result["notices"].append("尚未连接巡店广告工作表。")
        if all(cfg.get(k) for k in ("base", "profiles", "follows")):
            pending["达人"] = pool.submit(crm, cfg, token, today)
        else:
            result["notices"].append("尚未连接达人资料和发样跟进表。")
        for label, job in pending.items():
            try:
                value = job.result()
                if label == "广告":
                    result["shops"], result["ads"] = value
                else:
                    result["crm"] = value
            except (ValueError, KeyError, TypeError) as exc:
                msg = str(exc) if isinstance(exc, ValueError) else "表结构与预期不符"
                result["notices"].append(f"{label}数据未读取。{msg}")
    result["adShops"] = result["shops"]
    result["shops"] = sorted(set(result["shops"]) | set((result["crm"] or {}).get("byShop", {})))
    return result
