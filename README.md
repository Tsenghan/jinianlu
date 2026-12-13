# 纪年录 (Jinianlu) · 科研成果资产与年鉴系统

**纪年录**是一款面向高校课题组、科研院所、企业研发中心与独立学者的**自托管（Self-Hosted）多成员科研成果资产管理、证明材料归档、统计分析与规范文本调用系统**。

采用温暖克制的学术期刊编辑部设计风格，零外部数据库依赖、零浏览器 `localStorage` 缓存，所有结构化台账、证明材料原件与自动备份统一持久化在宿主机挂载目录中，支持 Docker 宿主机目录直挂开箱部署及 AI Agent（OpenAPI 3.1）自动化读写。

---

## 核心特性

- **六大标准成果分类与无歧义字段体系**
  - 覆盖**承担项目、学术论文、专利、荣誉奖励、标准与软著、其他成果（专著 / 教材 / 咨询报告 / 成果评价 / 开源数据集）**六大类别，针对不同高校、院所与企业研发口径预设分级与专有属性。
- **档案成员与外部作者分离**
  - 区分**档案成员**（参与个人视角、统计分析、牵头经费核算、别名高亮）与**外部作者**（仅保留姓名、署名次序与角色，不建档、不计入统计），既保证作者列表真实完整，又不会把外部合作者塞满成员名录。
  - 支持成员英文/简写**别名**、**批量粘贴作者**、**手动合并成员**，移除成员时自动将其署名转为外部作者而不破坏原有排名。
- **严谨科研经费与荣誉统计口径**
  - **牵头经费核算原则**：项目经费无论在总览、团队统计或分人统计矩阵中，均严格**仅统计主持 / 牵头项目经费**，杜绝多人参与同一项目导致的经费重复虚增。
  - **集体荣誉一键剥离**：支持标记集体奖项并在台账与统计页一键开启「排除集体荣誉」，无缝适配个人职称评审与团队年度汇报两种口径。
- **录入提效与数据安全**
  - 支持 **DOI 一键补全**（Crossref）、保存前**重复检测**、JSON / **BibTeX / CSV 三步预览导入**、批量修改与删除。
  - 内置**自动备份与一键恢复**（破坏性操作前自动快照，默认保留 30 份）、**30 天回收站与撤销**、损坏文件自动保护与恢复、多标签页/Agent 并发冲突检测与 SSE 实时刷新。
- **证明材料附件库与批量 ZIP 打包**
  - 每条成果可上传立项合同、结题证书、检索报告、专利证书、获奖红头文件等原件（支持 PDF / 图片在线预览与单文件上传进度），并可按筛选或勾选结果一键流式打包下载规范命名的 ZIP 证明材料合集。
- **规范引用与 Word / WPS 富文本调用引擎**
  - 一键生成 **GB/T 7714-2015 参考文献、个人简历/申报书分类清单、年度述职段落、BibTeX、Excel CSV**；支持指定任意成员姓名及别名**自动加粗并添加下划线**，支持一键复制富文本或直接**下载 Word（`.doc`）**。
- **AI Agent 友好接口与零锁定迁移**
  - 内置 `/api/v1/*` RESTful API 与 `/api/v1/openapi.json`（OpenAPI 3.1 规范），外部 AI Agent 或脚本可直接检索、录入成果、上传附件与调取格式化文本。
  - 支持随时导出标准 **JSON 快照、PostgreSQL / SQLite 建表与迁移 SQL 脚本、Markdown 编年册与 CSV 台账**，数据 100% 自主可控。

---

## 快速开始（Docker 宿主机目录挂载部署）

默认采用**宿主机目录直接挂载（Bind Mount）**，不使用 Docker 命名卷；所有数据文件、附件原件与自动备份都直接保存在宿主机可见目录中，容器升级、重建或跨机迁移均零风险。

### 方式一：Docker Compose（推荐）

确保服务器或本地电脑已安装 Docker 与 Docker Compose：

```bash
git clone https://github.com/Tsenghan/jinianlu.git
cd jinianlu
docker compose up -d --build
```

默认将当前目录下的 `./data` 挂载到容器内 `/app/data`。如需挂载到宿主机其他绝对路径（例如 `/srv/jinianlu/data`），只需在 `.env` 中配置或通过环境变量传入：

```bash
JINIANLU_DATA_DIR=/srv/jinianlu/data docker compose up -d --build
```

### 方式二：直接使用 `docker run` 挂载宿主机目录

```bash
docker build -t jinianlu:latest .
docker run -d \
  --name jinianlu \
  --restart unless-stopped \
  -p 3000:3000 \
  -v /srv/jinianlu/data:/app/data \
  jinianlu:latest
```

### 方式三：群晖 NAS（Container Manager）直接拉取预构建镜像

本仓库已配置 GitHub Actions（[docker-publish.yml](./.github/workflows/docker-publish.yml)），每次推送到 `main` 分支或打 `v*` 标签时，会自动构建 `linux/amd64` + `linux/arm64` 双架构镜像并推送至 **GHCR**（`ghcr.io/tsenghan/jinianlu:latest`）；若在 GitHub 仓库的 `Settings → Secrets and variables → Actions` 中配置了 `DOCKERHUB_USERNAME` 与 `DOCKERHUB_TOKEN`，也会同步推送到 **Docker Hub**（`<你的DockerHub用户名>/jinianlu:latest`）。

群晖部署步骤：
1. 在 File Station 中创建目录：`/volume1/docker/jinianlu/data`；
2. 打开 **Container Manager → 项目 → 新增**，将 [docker-compose.synology.yml](./docker-compose.synology.yml) 的内容粘贴进去（若使用 Docker Hub 镜像，将 `image` 改为 `<你的DockerHub用户名>/jinianlu:latest`）；
3. 启动项目后访问 `http://<群晖IP>:3000` 即可。

> 容器内置启动脚本会自动初始化挂载目录及子目录（`attachments/`、`backups/`）并处理宿主机目录权限，同时在 `docker stop` 时等待写队列落盘后优雅退出。

启动后浏览器访问：**`http://localhost:3000`**

> **提示**：首次启动默认载入内置虚构演示数据（4 位示例成员、10 项跨学科示例成果）。体验完毕后，点击顶部 **「成员名录 → 档案室设置 → 清空全部数据（初始化空白库）」** 即可一键清空并开始录入真实团队档案；也可设置环境变量 `JINIANLU_INIT_EMPTY=1` 直接以空白库启动。

---

## 本地 Node.js 源码运行（开发模式）

环境要求：**Node.js 20+**（推荐 Node.js 22 LTS）

```bash
git clone https://github.com/Tsenghan/jinianlu.git
cd jinianlu
npm install
npm run dev
```

访问 `http://127.0.0.1:3000`。生产环境构建与运行：

```bash
npm run build
NODE_ENV=production npm run start
```

---

## 环境变量与公网安全配置

可通过 `.env` 文件或 `docker-compose.yml` 中的 `environment` 配置以下参数：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3000` | Web 界面与 `/api/v1/*` 服务监听端口 |
| `HOST` | 未设口令时 `127.0.0.1`，设口令或容器内 `0.0.0.0` | 服务监听地址 |
| `DATA_DIR` | `./data`（容器内 `/app/data`） | 数据文件、附件原件与自动备份持久化目录 |
| `JINIANLU_DATA_DIR` | `./data` | 仅用于 `docker-compose.yml`：指定宿主机挂载目录路径（Bind Mount） |
| `JINIANLU_INIT_EMPTY` | 未设置 | 设为 `1` 时，首次启动若无数据文件则直接创建空白档案室 |
| `JINIANLU_API_TOKEN` | 未设置（内网免密） | **公网 / 云服务器部署强烈建议配置**。设置高强度口令后：<br>1. 浏览器访问自动弹出访问口令验证界面（基于 `HttpOnly` 随机签名会话，零浏览器存储，支持登出吊销与登录限流）；<br>2. 外部 AI Agent 与脚本调用 `/api/v1/*` 需携带请求头 `Authorization: Bearer <JINIANLU_API_TOKEN>`。 |
| `JINIANLU_BACKUP_KEEP` | `30` | 自动备份快照保留份数 |
| `JINIANLU_TRUSTED_ORIGINS` | 未设置 | 反向代理部署时允许的跨站 Origin（逗号分隔） |
| `JINIANLU_DISABLE_DEMO_RESET` | 未设置 | 设为 `1` 时禁用「载入演示数据」接口 |

---

## 数据持久化、备份与云迁移

所有业务数据均存储在宿主机挂载目录下（默认 `./data`，已加入 `.gitignore` 防止误提交）：

```text
<宿主机数据目录>/
├── archive-store.json    # 档案室配置、成员名录、全部成果与回收站（fsync 原子写入）
├── attachments/          # 上传的证书、合同书、论文 PDF 等证明材料原件
└── backups/              # 每日及破坏性操作前自动生成的历史快照（默认保留 30 份）
```

- **日常备份 / 跨服务器迁移**：只需备份或将整个宿主机数据目录复制到新服务器对应路径，重新挂载启动容器即可完整恢复所有台账、附件原件与备份历史。
- **网页端恢复与导入**：可在 **「成员名录 → 档案室设置」** 中管理回收站与一键恢复历史备份，或在 **「调用与接口 → 迁移导出」** 中导入导出 JSON / BibTeX / CSV / SQL / Markdown。

---

## AI Agent / REST API 速览

服务启动后可在网页端 **「调用与接口 → Agent 接口」** 查看完整接口表与实时示例，或直接访问 `/api/v1/openapi.json` 获取 OpenAPI 3.1 描述文件。

```bash
# 1. 健康检查与资产统计（含挂载目录与备份计数）
curl -s "http://localhost:3000/api/v1/health"

# 2. 按成员、类别、年份区间检索成果
curl -s "http://localhost:3000/api/v1/achievements?member=林致远&category=paper&year_from=2024"

# 3. 直接调取指定成员的 GB/T 7714 引用纯文本
curl -s "http://localhost:3000/api/v1/invoke?member=林致远&format=gbt7714&raw=1"

# 4. 自动录入新成果（匹配档案成员/别名自动关联，其余自动记为外部作者；需自动建档可加 "create_members": true）
curl -X POST "http://localhost:3000/api/v1/achievements" \
  -H "Content-Type: application/json" \
  -d '{
    "category": "patent",
    "title": "一种面向异构边缘节点的多模态协同推理方法与系统",
    "date": "2026-03-15",
    "organization": "星海高等研究院",
    "code": "CN119800101A",
    "status": "实审中",
    "authors": "林致远, 苏清禾, 外部合作者甲",
    "tags": ["边缘智能", "多模态推理"],
    "detail": { "patent_type": "发明专利", "apply_no": "CN202610200101.8" }
  }'
```

*(若配置了 `JINIANLU_API_TOKEN`，请在上述 `curl` 请求中添加 `-H "Authorization: Bearer <你的口令>"`。)*

---

## 技术栈

- **前端**：React 19 · TypeScript · Vite · Tailwind CSS v4 · Recharts · Lucide Icons
- **后端**：Node.js · Express · 原生流式 ZIP 打包（`node:zlib`）、SSE 实时推送与 `fsync` 原子文件存储（`node:fs`）
- **部署**：Docker · Docker Compose（`node:22-alpine` 单容器 + 宿主机目录 Bind Mount）

---

## 开源许可

本项目基于 [MIT License](./LICENSE) 开源。
