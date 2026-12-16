# 运营指南 → 运营助手

0.3.4 起，运营助手可以用独立凭据读取本站整本运营手册，包括标为非公开的章节。仅供有权读取整本手册的内部助手使用；如果向不同权限的员工提供问答，助手也需要按其权限筛选检索结果。接口不提供员工资料、题库、答案、后台操作或附件下载授权。

1. 在服务器通过 Harvey 菜单 **11 → 123 → 2 更新**。不用重新导入数据包。
2. 在服务器运行 `bash /opt/tiktok-knowledge/install.sh --knowledge-key`，复制终端显示的专用密钥到运营助手的**服务端密钥配置**。首次执行启用，重复执行显示原密钥。轮换用 `--rotate-knowledge-key`，停用用 `--disable-knowledge-key`。这些操作会应用配置，可能短暂重启应用。不要粘贴密钥到对话或放入网址。
3. 有 OpenAPI 导入功能的助手，可以导入同目录的 `knowledge-api.openapi.yaml`，把示例服务地址替换成知识系统的实际 **HTTPS 域名**。选择 HTTP Bearer 认证，不使用后台账号。助手与知识系统同机时也可以通过回环地址 `http://127.0.0.1:8791` 调用。

每个请求都带 `Authorization: Bearer <专用密钥>`。例如，先把站点地址和密钥配置为助手环境变量 `KNOWLEDGE_BASE_URL`、`KNOWLEDGE_READ_TOKEN`，再测试：

```bash
curl --fail-with-body -sS -H "Authorization: Bearer $KNOWLEDGE_READ_TOKEN" "$KNOWLEDGE_BASE_URL/api/knowledge/version"
```

| GET 路径 | 用途与结果 |
| --- | --- |
| `/api/knowledge/version` | 返回 `version`，是手册内容游标（UUID），不是应用版本。不要比较大小或转换为日期。 |
| `/api/knowledge/catalog` | 返回同一版本的 `modules`（模块代码与名称）和按手册顺序排列的 `chapters`。目录包括稳定的章节 ID、编号、标题、模块、排序和可见性，不含正文。 |
| `/api/knowledge/chapters` | `?id=章节UUID` 精确读取；不传 `id` 则分页。正文 `html` 保留原手册表格、段落、图片引用。图片引用继续遵循原站权限。无正文的目录项返回空字符串。 |
| `/api/knowledge/updates?since=上次版本` | 返回 `changes`，每个变动章节仅出现一次。`upsert`＝按 ID 重取正文和目录字段；`delete`＝按 ID 删除本地副本。未变化返回空数组。 |

**首次同步**：取目录，用返回的 `version` 固定后续 `/chapters?version=…&limit=10` 的读取。按 `next_offset` 取下一页，为 `null` 表示结束。用这次完整结果替换本地索引，包括清掉已不存在的章节，成功后才保存版本。

**日常同步**：先读 `/version`，与本地相同可跳过。否则用本地已保存版本请求 `/updates?since=…`，固定响应中的目标 `version` 继续翻页和读取 `/chapters?id=…&version=…`。把所有新增、修改、移除操作一起提交后才推进本地版本。服务端支持重复读取；本地按章节 ID 覆盖即可重试。两种分页接口默认每页 10，`limit` 为 1–50；`offset>0` 必须同时传目标 `version`。

| 状态 | 如何处理 |
| --- | --- |
| `400` | 检查参数；`since` 必填，版本和章节 ID 必须是 UUID。 |
| `401` | 检查专用 Bearer 密钥。 |
| `404` | 指定的章节不存在。 |
| `405` | 此接口不支持写入。 |
| `409 version_changed` | 读取过程中手册又变化了。丢弃此次未提交内容，从原本地版本重试。 |
| `410 full_sync_required` | 原游标不属于当前手册历史，例如恢复了另一份备份。重新全量同步。 |
| `503` | `feed_disabled` 表示专用密钥未启用；`feed_unavailable` 表示暂时读不到数据，可稍后重试。 |

## 员工按权限实时查阅（0.4.0）

同站点内使用当前登录会话，`GET /api/knowledge/me` 获取本人可读目录，`GET /api/knowledge/me?id=章节UUID` 获取可读正文。未登录为 401，无权或不存在为 404；不接受用户 ID、等级或全量同步密钥作为身份。管理员会话能看整本。员工问答应在每次检索时以当前会话重新取可读范围，切换账号、停用、收回权限后不得复用之前的结果。响应禁止共享缓存；此入口不提供增量同步，不要把员工 Cookie 发给第三方。

原四个 Bearer 接口仍是整本同步，原始 is_public 标记不等于个人可读权限，特别是历史包的 M7/M8。单独升级知识系统不会自动修改外部助手的检索行为。
