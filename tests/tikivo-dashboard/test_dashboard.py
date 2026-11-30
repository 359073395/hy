import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ["TIKIVO_DATA"] = tempfile.mkdtemp()
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps/tikivo-dashboard"))
import app
import feishu

class DashboardTest(unittest.TestCase):
    def setUp(self):
        app.app.config.update(TESTING=True, SECRET_KEY="test-key")
        app.write("accounts.json", {"tester": {"role": "admin","rev": "1","password": app.generate_password_hash("test-password")}})
        self.client = app.app.test_client()

    def test_login_and_admin(self):
        self.assertEqual(self.client.get("/").status_code, 302)
        self.assertEqual(self.client.get("/api/dashboard").status_code, 401)
        self.client.get("/login")
        with self.client.session_transaction() as s:
            csrf = s["csrf"]
        self.assertEqual(self.client.post("/login", data={"name":"tester", "password":"test-password", "csrf":csrf}).status_code, 302)
        self.assertIn("仪表盘", self.client.get("/").get_data(as_text=True))
        self.assertIn("尚未连接", self.client.get("/api/dashboard").json["notices"][0])
        self.assertEqual(self.client.post("/settings", data={}).status_code, 403)
        self.assertIn("App Secret", self.client.get("/settings").get_data(as_text=True))
        users = app.read("accounts.json")
        users["tester"]["role"] = "viewer"
        app.write("accounts.json", users)
        self.assertEqual(self.client.get("/settings").status_code, 403)
        self.assertEqual(self.client.get("/api/dashboard").status_code, 200)

    def test_cloud_sources(self):
        calls = []
        def reply(path, token="", body=None):
            calls.append(path)
            if path.startswith("auth/"):
                return dict(tenant_access_token="fixture")
            if "sheets/query" in path:
                return {"data":{"sheets":[{"sheet_id":"tab1","grid_properties":{"row_count":8,"column_count":5}}]}}
            if "/values/" in path:
                matrix = [[], [], ["示例店"], ["时间","消耗","ROI","单量","ROI设置"],
                          ["2025/1/3",8,2,1,3], ["2025/1/4",0,0,0,3], ["2025/1/5",None,None,None,3]]
                return {"data":{"valueRange":{"values":matrix}}}
            if "/tblPeople/" in path:
                return {"data":{"items":[{"record_id":"p1","fields":{"TikTok账号":[{"text":"@sample"}]}}]}}
            if "page_token=" in path:
                return {"data":{"items":[{"record_id":"f2","fields":{"店铺":"示例店","TikTok账号":"sample","视频条数":"0"}}]}}
            return {"data":{"items":[{"record_id":"f1","fields":{"店铺":"示例店","TikTok账号":"sample","视频条数":"2","视频链接":"sample"}}],"has_more":True,"page_token":"next"}}
        cfg = dict(app_id="cli_fixture", secret="test", sheet="https://example.feishu.cn/sheets/token?sheet=tab1",
                   base="https://example.feishu.cn/base/example", profiles="tblPeople", follows="tblFollow")
        with patch.object(feishu, "request", side_effect=reply):
            result = feishu.snapshot(cfg)
        self.assertEqual(result["notices"], [])
        self.assertEqual(len(result["ads"]), 2)
        self.assertEqual(result["ads"][1]["orders"], 0)
        self.assertEqual(result["crm"]["all"]["videos"], 2)
        self.assertEqual(result["crm"]["byShop"]["示例店"]["profiles"], 1)
        self.assertTrue(any("page_token=next" in path for path in calls))

if __name__ == "__main__":
    unittest.main()
