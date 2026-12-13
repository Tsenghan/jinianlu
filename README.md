# 纪年录 (Jinianlu) · 科研成果资产与年鉴系统

**纪年录**是一款面向高校课题组、科研院所、企业研发中心与独立学者的**自托管（Self-Hosted）多成员科研成果资产管理、证明材料归档、统计分析与规范文本调用系统**。

采用温暖克制的学术期刊编辑部设计风格，零外部数据库依赖、零浏览器 `localStorage` 缓存，所有结构化台账与证书/合同/论文附件统一持久化在本地 `./data` 目录中，支持一行 Docker 命令开箱部署及 AI Agent（OpenAPI 3.1）自动化读写。

---

## 核心特性

- **六大标准成果分类与无歧义字段体系**
  - 覆盖**承担项目、学术论文、专利、荣誉奖励、标准与软著、其他成果（专著 / 教材 / 咨询报告 / 成果评价 / 开源数据集）**六大类别，针对不同高校、院所与企业研发口径预设分级与专有属性。
- **多成员协同归属与视角秒切**
  - 一条成果可关联多位成员及各自署名次序、角色与通讯标记；顶部可随时在「全部成员」与任意个人视角间切换，自动联动总览、台账、统计与引用文本。
- **严谨科研经费与荣誉统计口径**
  - **牵头经费核算原则**：项目经费无论在总览、团队统计或分人统计矩阵中，均严格**仅统计主持 / 牵头项目经费**，杜绝多人参与同一项目导致的经费重复虚增。
  - **集体荣誉一键剥离**：支持标记集体奖项并在台账与统计页一键开启「排除集体荣誉」，无缝适配个人职称评审与团队年度汇报两种口径。
- **证明材料附件库与批量 ZIP 打包**
  - 每条成果可上传立项合同、结题证书、检索报告、专利证书、获奖红头文件等原件（支持 PDF / 图片在线预览），并可按筛选或勾选结果一键流式打包下载规范命名的 ZIP 证明材料合集。
- **规范引用与 Word / WPS 富文本调用引擎**
  - 一键生成 **GB/T 7714-2015 参考文献、个人简历/申报书分类清单、年度述职段落、BibTeX、Excel CSV**；支持指定任意成员姓名**自动加粗并添加下划线**，一键复制宋体 / Times New Roman 富文本直接粘贴至 Word / WPS / 飞书。
- **AI Agent 友好接口与零锁定迁移**
  - 内置 `/api/v1/*` RESTful API 与 `/api/v1/openapi.json`（OpenAPI 3.1 规范），外部 AI Agent 或脚本可直接检索、录入成果、上传附件与调取格式化文本。
  - 支持随时导出标准 **JSON 快照、PostgreSQL / SQLite 建表与迁移 SQL 脚本、Markdown 编年册与 CSV 台账**，数据 100% 自主可控。

---

## 快速开始（Docker 推荐部署）

确保服务器或本地电脑已安装 Docker 与 Docker Compose：

```bash
git clone <your-repo-url> jinianlu
cd jinianlu
docker compose up -d --build
```

启动后浏览器访问：**`http://localhost:3000`**

> **提示**：首次启动默认载入内置虚构演示数据（4 位示例成员、10 项跨学科示例成果）。体验完毕后，点击顶部 **「成员名录 → 档案室设置 → 清空全部数据（初始化空白库）」** 即可一键清空并开始录入真实团队档案；也可在 `docker-compose.yml` 中开启 `JINIANLU_INIT_EMPTY=1` 直接以空白库启动。

---

## 本地 Node.js 源码运行（开发模式）

环境要求：**Node.js 20+**（推荐 Node.js 22 LTS）

```bash
npm install
npm run dev
```

访问 `http://localhost:3000`。生产环境构建与运行：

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
| `DATA_DIR` | `./data`（容器内 `/app/data`） | JSON 数据文件与附件原件持久化目录 |
| `JINIANLU_INIT_EMPTY` | 未设置 | 设为 `1` 时，首次启动若无数据文件则直接创建空白档案室 |
| `JINIANLU_API_TOKEN` | 未设置（内网免密） | **公网 / 云服务器部署强烈建议配置**。设置高强度口令后：<br>1. 浏览器访问会自动弹出访问口令验证界面（基于 `HttpOnly` 签名会话，零浏览器存储，支持附件直链预览）；<br>2. 外部 AI Agent 与脚本调用 `/api/v1/*` 需携带请求头 `Authorization: Bearer <JINIANLU_API_TOKEN>`。 |

---

## 数据持久化、备份与云迁移

所有业务数据均存储在宿主机挂载的 `./data` 目录下（该目录已默认加入 `.gitignore`，防止个人或团队真实数据误提交至代码仓库）：

```text
data/
├── archive-store.json    # 档案室配置、成员名录与全部结构化成果数据（原子写入防损坏）
└── attachments/          # 上传的证书、合同书、论文 PDF 等证明材料原件
```

- **日常备份 / 跨服务器迁移**：只需备份或将整个 `./data` 文件夹复制到新服务器对应目录，重新执行 `docker compose up -d` 即可完整恢复所有台账与附件原件。
- **导入既有 JSON 快照**：也可在网页端「调用与接口 → 迁移导出」中随时导出或导入 JSON 快照文件。

---

## AI Agent / REST API 速览

服务启动后可在网页端 **「调用与接口 → Agent 接口」** 查看完整接口表与实时示例，或直接访问 `/api/v1/openapi.json` 获取 OpenAPI 3.1 描述文件。

```bash
# 1. 健康检查与资产统计
curl -s "http://localhost:3000/api/v1/health"

# 2. 按成员、类别、年份区间检索成果
curl -s "http://localhost:3000/api/v1/achievements?member=林致远&category=paper&year_from=2024"

# 3. 直接调取指定成员的 GB/T 7714 引用纯文本
curl -s "http://localhost:3000/api/v1/invoke?member=林致远&format=gbt7714&raw=1"

# 4. 自动录入新成果（authors 逗号分隔姓名会自动匹配或创建成员档案）
curl -X POST "http://localhost:3000/api/v1/achievements" \
  -H "Content-Type: application/json" \
  -d '{
    "category": "patent",
    "title": "一种面向异构边缘节点的多模态协同推理方法与系统",
    "date": "2026-03-15",
    "organization": "星海高等研究院",
    "code": "CN119800101A",
    "status": "实审中",
    "authors": "林致远, 苏清禾, 陈砚秋",
    "tags": ["边缘智能", "多模态推理"],
    "detail": { "patent_type": "发明专利", "apply_no": "CN202610200101.8" }
  }'
```

*(若配置了 `JINIANLU_API_TOKEN`，请在上述 `curl` 请求中添加 `-H "Authorization: Bearer <你的口令>"`。)*

---

## 技术栈

- **前端**：React 19 · TypeScript · Vite · Tailwind CSS v4 · Recharts · Lucide Icons
- **后端**：Node.js · Express · 原生流式 ZIP 打包（`node:zlib`）与原子文件存储（`node:fs`）
- **部署**：Docker · Docker Compose（`node:22-alpine` 轻量单容器一体化交付）

---

## 开源许可

本项目基于 [MIT License](./LICENSE) 开源。
