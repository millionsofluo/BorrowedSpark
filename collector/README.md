# BorrowedSpark 本地采集器

`collector/` 是 BorrowedSpark 的本地 Web 工作台。它负责发现兼容 API 的模型，把完整的 `questions/SPARK_GENERATION_BUNDLE.md` 一次发送给模型，显示完整 Markdown 结果，并在人工检查后写入 `sparks/`。

## 目录

- `server.py`：仅绑定 localhost 的 Python 服务；
- `web/`：本地前端；
- `run.ps1`：PowerShell 启动脚本；
- `data/`：本机运行缓存，包含 SQLite 和自定义提供方配置，不属于档案。

问题和生成材料集中在仓库的 `questions/` 文件夹，并且只维护两份核心文件：

- `questions/QUESTION_SET.md`：唯一的原始问题来源；
- `questions/SPARK_GENERATION_BUNDLE.md`：可直接交给模型的完整输入，内含问题正文、生成规则和输出结构；
- `questions/README.md`：职责、使用顺序和维护规则。

采集运行时每个模型只调用一次 `/chat/completions`：请求的唯一 user message 是完整 bundle（前面只加本机已确认的归档元数据），返回值必须是从 `# Spark Entry Template` 开始、包含 Q001–Q007 和 `## Archival Note` 的完整 Markdown。保存时直接写入模型返回内容，不再把逐题回答重新拼接成另一份模板。后端不会在 Python、JavaScript 或前端页面中另存一套问题或 Markdown 模板。

## 运行、上限与失败提示

- 单次请求的 `max_tokens` 为 `16000`，请求超时为 `180` 秒；这是为了避免完整七题条目在较小上限下被截断。
- 如果上游返回 `finish_reason=length`（或等价的 token-limit 原因），界面会明确显示“达到输出上限”和上限值；不会把截断文本当作成功结果。
- 连接失败、HTTP 错误、超时、空响应、缺少 Q001–Q007、缺少 `## Archival Note`、未填充占位符和保存失败都会显示大致原因。
- 失败运行仍写入本机 SQLite 运行记录，界面可查看失败原因和运行记录 ID；成功结果必须人工检查后再点“保存为 spark”。
- API key 只在本机服务中使用，不会写进模型返回或归档 Markdown。

## 启动

在仓库根目录运行：

```powershell
.\collector\run.ps1
```

或者：

```powershell
python .\collector\server.py
```

然后打开 <http://127.0.0.1:8765/>。服务只允许绑定 `127.0.0.1`、`localhost` 或 `::1`。

## 密钥与本机数据

API key 只在浏览器中发送给本机服务。明确点击保存后，才写入根目录被 Git 忽略的 `.env.local`。页面只显示掩码，不把 key 写入 spark。

`collector/data/` 中的 SQLite 运行记录和 `providers.json` 是本机缓存，不应提交。跨电脑同步的内容是代码、项目文档、`questions/` 下的规范材料和 `sparks/` 下的 Markdown。

## 工作边界

- “已归档”只表示在 `sparks/` 中找到保守的名称匹配，不证明版本完全相同；
- 生成回答后必须人工检查，再点击“保存为 spark”；
- 采集器不会自动改写既有 spark；
- 新 spark 直接保存模型返回的完整 bundle 结果，回答原文保留在对应问题下；
- 当前标准问题集是 `questions/QUESTION_SET.md` 的 Version 1。
