# 一键安装与维护

运营助手接入：升级后运行 `bash /opt/tiktok-knowledge/install.sh --knowledge-key` 启用独立只读密钥。参见[运营助手接入与同步协议](KNOWLEDGE-API.md)及 [OpenAPI 文件](knowledge-api.openapi.yaml)。

在 Harvey 主菜单进入 **11 应用系统 → 123 TikTok 知识系统**。应用菜单提供安装、更新、卸载、超级管理员账号、域名、状态和日志操作。

首次安装会拉取发布镜像、提示设置超级管理员用户名和密码，随后启动网站、PostgreSQL 和内部数据接口。安装完成显示网站地址和 `/admin/login` 后台登录地址。使用刚设置的账号登录，在管理后台导入私有知识包，再新增或批量导入员工。安装目录为 `/opt/tiktok-knowledge`，默认端口为 `8791`。

如果 GHCR 拉取失败，安装器会按服务器架构下载 GitHub Release 中的 amd64 或 arm64 镜像包，校验 SHA256 后导入 Docker。

## 国内服务器安装

国内入口使用 [Gitee 仓库](https://gitee.com/hy91/hy)。以 root 执行：

```bash
curl -fL --retry 3 --connect-timeout 15 https://gitee.com/hy91/hy/raw/main/cn/harvey.sh -o /root/hy-cn.sh && bash /root/hy-cn.sh
```

进入 **11 应用系统 → 123 TikTok 知识系统 → 1 安装**。国内版会从 Gitee 解析并固定提交 SHA，下载安装文件，然后从同仓库发行版下载当前架构的完整镜像分卷。安装包包括应用、PostgreSQL 17 和 PostgREST，逐卷验证 SHA256 后导入 Docker。这个安装路径不拉取 GHCR 或 Docker Hub；服务器仍需能访问 Gitee 及其下载域名，首次安装 Docker 和系统依赖也需要可用的系统软件源。

安装成功后，来源记录在本机 `.env` 中。菜单 **2 更新** 或 `bash /opt/tiktok-knowledge/install.sh --update` 会沿用该来源，保留现有人员、知识、考核、域名和凭据。下载失败时会显示失败文件及来源，尚未完成的安装包不会启动部署。

国内版升级时优先使用应用小包。首次从旧安装器切换时，请从国内主菜单进入 **11 → 123 → 2**，以获取新版安装器。安装器核对架构、目标配置、运行中的数据库和接口服务及本机镜像 ID；符合条件时只取 `-app` 包，不重复下载 PostgreSQL 和 PostgREST。三个目标镜像均已存在时跳过下载。仅修改手册正文、题库或素材时直接在后台导入知识包即可。

如果服务未运行、依赖不匹配或旧发行版没有小包清单，安装器改用 `-full` 包。已下载的清单格式异常、缺卷或校验失败时停止，不切换至其他包。所有分卷校验通过后直接传入 Docker，导入后立即移除下载的临时分卷，再执行更新前备份。仍需预留 Docker 导入、新旧镜像和数据库备份所需的磁盘空间。

需要更新 PostgreSQL 17 的补丁版本或重新载入依赖时，在已使用新版国内安装器的服务器上运行 `TIKTOK_FULL_UPDATE=1 bash /opt/tiktok-knowledge/install.sh --update`。日常小包更新不会刷新同名数据库镜像。

主脚本的下载和自身更新也使用 Gitee。HY 中其他第三方软件有各自的仓库、镜像和安装依赖，不能仅靠同步 HY 仓库解决它们的全部网络问题。

独立运行安装器时可显式选择来源：

```bash
TIKTOK_SOURCE=gitee bash /opt/tiktok-knowledge/install.sh --update
```

这条维护命令需要已经具备 Gitee 支持的新版安装器。旧版请先通过上面的国内入口进入菜单更新。`TIKTOK_GITEE_REPOSITORY` 默认 `hy91/hy`；`TIKTOK_BUNDLE_BASE` 默认 `https://gitee.com/hy91/hy/releases/download`，也可指向自己提供相同发行版目录结构的 HTTPS 下载站。

若安装包由其他电脑下载后上传到服务器，可设置 `TIKTOK_BUNDLE_DIR=/root/tiktok-package`，目录内需包含该架构的 `.sha256` 清单及全部 `.part-000` 等分卷。安装器仍会通过所选仓库下载源码配置，因此此参数不是完全断网安装。

### 维护国内发行版

Git 仓库同步不包含镜像安装包。发布应用后，运行 GitHub Actions 的 **TikTok offline packages** 工作流，每个架构（amd64、arm64）分别生成 `-full` 和 `-app` 两套分卷。将两套分卷及校验清单上传到 Gitee 的 `tiktok-knowledge-v版本号` 发行版，保持文件名不变，每套先传分卷再传清单。每卷最大 90 MiB，发布前检查仓库附件剩余容量；下载源只有在所有分卷上传并验证后才可用于新安装。若本次升级必须更新数据库或接口镜像，只发布完整包。勾选 `preview` 可仅构建并验证当前分支，不上传产物。

工作流只读取发布镜像，不包含服务器 `.env`、员工、令牌或知识库业务数据。以后更新需要同时同步源码并发布对应版本安装包。分卷工具为 `deploy/package-offline.sh`，需在对应架构的 Docker 环境中先载入三个镜像后使用。

## 域名访问

将域名解析到服务器后，在应用菜单选择 **5 添加域名访问**。脚本复用现有 Nginx 和证书功能，并同步网站的访问地址配置。已用于其他网站的域名会被拒绝覆盖。选择 **6 删除域名访问** 时只操作与此应用关联的反向代理配置。

## 更新与数据

选择 **2 更新** 会使用对应版本的发布镜像。更新前自动保存数据库及配置到 `backups/latest-pre-update`，成功后保留这一份更新前恢复包。新应用健康检查失败会尝试恢复旧应用镜像和旧配置。

从 0.1.0 升级时，数据库会增量增加用户名和密码字段。首次启用账号密码登录会提示创建一个新的超级管理员。人员、原始和自定义令牌、权限、考核及知识内容继续从原数据库读取，域名和端口使用原安装配置。已有密码管理员时，正常更新直接使用现有账号。

应用的数据目录分别为 `data` 和 `postgres`。更新保留这些目录，菜单 **3 卸载** 也会保留全部数据和配置，随后重新安装可以继续使用。

更新前恢复包包含数据库和配置。完整迁移到另一台服务器还需要复制 `data` 中的图片、视频及知识资源。备份文件和 `.env` 含私有数据，应存放在自己的安全位置。

应用初始化后，人员权限、账号密码和知识内容均以数据库为准。员工可以继续在网站首页使用访问令牌登录。

迁入原系统时，在知识库管理中导入私有知识包，其中包含章节、题库、正文图片和带货闭环。在成员管理中导入人员包，保留原访问令牌。通过知识管理页的数据统计及前台正文、题库和闭环逐项核对导入结果。

超级管理员可访问全部模块。已授权但缺少章节的模块显示待导入状态，并提供知识管理入口。知识管理页支持编辑保存带货闭环。

员工修改自定义令牌后，认证、后台和导出数据在同一事务内同步。成员管理页每30秒自动刷新，返回页面时也会同步，并提供“刷新成员数据”按钮和同步时间。正在编辑表单时自动刷新会等待，以便完成当前输入。

超级管理员可在成员旁点击“修改密令”，选择原始密令或自定义密令，输入并确认新值后保存。原始密令修改后旧原始密令失效，自定义密令修改后原始密令继续可用。成员身份、访问等级、启停状态和考核记录沿用已有数据。操作日志记录修改人、目标成员和密令类型。

## 超级管理员账号

应用菜单 **4 设置/重置超级管理员账号** 会列出超级管理员，可选择一个账号重设用户名与密码，也可选择 **0 新增超级管理员**。用户名支持3到64个字母、数字、下划线、点或短横线，统一使用小写，密码支持8到128个字符。

重置操作针对明确选中的超级管理员，并撤销该账号的旧会话。密码经过带随机盐的 scrypt 散列后保存。菜单显示后台地址和已配置的用户名，密码由设置者保管。

```bash
bash /opt/tiktok-knowledge/install.sh --admin-account
```

直接使用旧版安装器的用户应先运行最新版 Harvey 主脚本，再选择 **11 → 123 → 2 更新**。管理员账号设置失败时，安装器会给出重试提示，可以随后从菜单4继续设置。

自动化安装可通过 `ADMIN_SETUP_FILE` 指定权限600的 JSON 文件，内容为 `{"action":"create","username":"admin","password":"自行设置的密码"}`。安装器通过标准输入将凭据交给应用。无交互终端且未提供设置文件时，安装结束会提示运行 `--admin-account` 完成配置。该设置文件由调用者在使用后处理。

## 导出与完整备份

超级管理员在「管理后台 → 数据与备份」可以导出人员、考核记录、题库、章节与历史、素材清单、审计日志和全部数据库表。人员与考核记录提供 CSV 和 JSON，其他数据提供 JSON。

“下载完整备份”生成 `.tar.gz` 文件，包含 PostgreSQL 数据库、图片、视频和正文资源。数据库中包括人员访问令牌、权限、考试答卷、题目快照和正文历史。备份生成期间，写操作会等待数据库快照和附件归档完成。

完整备份用于恢复应用数据。目标服务器的 `.env`、域名、端口和数据库连接配置继续由该服务器的安装配置提供。迁移时先在目标服务器安装同版本或更高版本应用，再上传完整备份并运行恢复命令。恢复完成后使用备份时的管理员账号或令牌登录，也可从菜单4设置后台账号。

```bash
bash /opt/tiktok-knowledge/install.sh --restore /root/tiktok-knowledge-backup.tar.gz
```

恢复需要 Python 3。安装器先校验归档路径、数据库格式、应用版本和每个文件的 SHA256，再暂停应用与内部数据接口，保存一份 `backups/latest-pre-restore` 恢复前备份，随后恢复数据库及附件。健康检查失败时会尝试回滚到恢复前的数据。恢复前备份也包含当时的部署配置。

## 命令行维护

```bash
bash /opt/tiktok-knowledge/install.sh --update
bash /opt/tiktok-knowledge/install.sh --admin-account
bash /opt/tiktok-knowledge/install.sh --status
bash /opt/tiktok-knowledge/install.sh --logs
bash /opt/tiktok-knowledge/install.sh --set-domain https://learn.example.com
bash /opt/tiktok-knowledge/install.sh --restore /root/tiktok-knowledge-backup.tar.gz
bash /opt/tiktok-knowledge/install.sh --uninstall
```

`--set-domain` 更新应用的站点配置，域名解析和 HTTPS 反代由菜单中的域名操作完成。需要固定源代码版本时，在安装或更新命令后追加 `--ref <40位提交SHA>`。对应的 `VERSION` 必须已有同版本发布镜像。

开发者可以用 `APP_DIR`、`APP_PORT`、`SITE_URL` 和 `TIKTOK_IMAGE` 环境变量指定初始部署参数。已有安装会继续使用 `.env` 中的端口、访问地址和凭据。
