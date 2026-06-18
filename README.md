# Chem Knowledge RAG QA

化学工程语料问答系统。项目默认以前端模拟数据运行，便于在没有向量库、Neo4j、LLM token 的环境中直接演示；真实 RAG 后端可选开启，用于连接 Qdrant、Neo4j 和大模型网关完成证据召回与流式回答。

## 功能概览

- 前端问答界面：React + Vite + Ant Design。
- 证据面板：展示三元组、思维链、原文片段、局部知识图和召回轨迹。
- 混合检索：BM25、向量语义、Neo4j 图谱路径加权融合。
- 证据驱动回答：后端先组装 Evidence，再将三元组、思维链和原文证据写入 RAG Prompt。
- 默认模拟演示：无需 token、无需后端、无需数据库即可启动前端。

## 默认演示模式

仓库默认配置不包含任何真实 token 或数据库密码：

- `src/services/api.ts` 中 `DEFAULT_CONFIG.backendUrl` 默认为空。
- `DEFAULT_CONFIG.token` 默认为空。
- 前端会使用 `src/mockData.ts` 中的模拟三元组、思维链和原文片段。

启动前端：

```bash
npm install
npm run dev
```

浏览器打开 Vite 输出的本地地址即可体验模拟问答。

## 真实 RAG 后端

真实后端依赖：

- FastAPI
- Qdrant 本地持久化存储
- Neo4j
- LLM / embedding / rerank 网关

安装后端依赖：

```bash
pip install -r backend/requirements.txt
```

复制环境变量模板：

```bash
copy .env.example .env
```

按需设置：

```text
UNI_API_BASE=https://uni-api.cstcloud.cn/v1
UNI_API_TOKEN=your_token_here
NEO4J_URI=bolt://localhost:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=your_password_here
```

也可以直接在当前终端设置环境变量。注意：本项目后端 HTTP 客户端使用 `trust_env=False`，会绕开 Clash / 系统代理环境变量，避免 uni-api 请求被代理干扰。

启动后端：

```bash
python -m backend.server
```

然后在前端设置页中把本地 RAG 后端地址填为：

```text
http://localhost:8000
```

## 数据结构

公开仓库不提交全量语料和构建产物。真实 RAG 后端需要的数据结构见 [data/README.md](data/README.md)。

核心数据分为四类：

| 数据 | 用途 | 典型路径 |
| --- | --- | --- |
| 原文片段 | 构建 `chem_passages`，用于原文证据召回 | `data/cleaned_text_blocks.jsonl` 或 `data/import_tables_*/kg_evidence.csv` |
| 三元组 | 构建 `chem_triples`，并导入 Neo4j | `data/import_tables_*/kg_edges.csv` |
| 图谱节点 | 导入 Neo4j 实体节点 | `data/import_tables_*/kg_nodes.csv` |
| 思维链 | 构建 `chem_chains`，用于推理链召回 | `data/reasoning_chains_clean_chain_level_*.jsonl` |

### 三元组示例

```json
{
  "edge_id": "E001",
  "source_node_id": "N001",
  "target_node_id": "N002",
  "source_name": "Cu2O-CB",
  "predicate": "has_performance",
  "target_name": "higher catalytic activity",
  "confidence_avg": 0.92,
  "example_evidence_quote": "...",
  "dois_json": "[\"10.xxxx/example\"]"
}
```

### 思维链示例

```json
{
  "id": "C001",
  "question": "CHA-ZIF morphology 如何影响 CO2 体积吸附容量？",
  "chain_of_thought": [
    {"step": 1, "thought": "形貌会影响堆积密度。", "based_on": ["T1"]},
    {"step": 2, "thought": "堆积密度进一步影响体积吸附容量。", "based_on": ["T2"]}
  ],
  "final_conclusion": "形貌通过改变堆积密度影响体积 CO2 吸附容量。"
}
```

### 原文片段示例

```json
{
  "source_block_id": "paper001::12",
  "doi": "10.xxxx/example",
  "paper_title": "Example paper",
  "section": "Results and discussion",
  "page_num": 5,
  "text": "Original evidence passage..."
}
```

## 建库命令

导入 Neo4j：

```bash
python -m backend.etl.load_neo4j
```

构建 Qdrant 向量库和 BM25 索引：

```bash
python -m backend.etl.build_vector_index --target all
```

小规模联动构建：

```bash
python -m backend.etl.build_vector_index --target all --reset --reinit-store --small-linked-sources 100
```

## 隐私与上传说明

仓库不应提交：

- `.env`、真实 API token、Neo4j 密码、MongoDB 连接串。
- `backend/.qdrant/`、`backend/.bm25/`、`backend/.checkpoints/`。
- `node_modules/`、`dist/`、`__pycache__/`。
- 全量语料、PDF、视频、临时报告和包含本地绝对路径的中间文件。

已提供 `.gitignore` 来排除这些内容。公开上传前建议再运行：

```bash
rg -n "token|TOKEN|password|PASSWORD|mongodb|Bearer|API_KEY|SECRET" .
```

## GitHub 上传

如果这是第一次创建仓库：

```bash
git init
git add .
git commit -m "Initial public release"
git branch -M main
git remote add origin https://github.com/<your-name>/<your-repo>.git
git push -u origin main
```

如果需要上传大体量真实语料，请使用 Git LFS，并确认语料授权和 LFS 配额：

```bash
git lfs install
git lfs track "data/**/*.csv"
git lfs track "data/**/*.jsonl"
git add .gitattributes
```

默认推荐不上传全量语料，只上传源码、模拟数据和数据结构说明。
