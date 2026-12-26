# BorrowedSpark 本地采集器

`collector/` 是 BorrowedSpark 的本地 Web 工作台。它负责发现兼容 API 的模型，把完整的 `questions/SPARK_GENERATION_BUNDLE.md` 一次发送给模型，显示完整 Markdown 结果，并在人工检查后写入 `sparks/`。

## 目录

- `server.py`：稳定启动入口（仅绑定 localhost）；
- `http_server.py`：HTTP 路由和静态文件响应；
- `config.py`：路径及运行参数；
- `providers.py`：提供方目录、API key 与模型服务目录信息；
- `questions.py`：标准问题集读取与解析；
- `storage.py`：SQLite 持久化；
- `archive.py`：档案索引、匹配、读取和写入；
- `upstream.py`：兼容 API 调用、模型发现和完整 bundle 生成；
- `app_logging.py`：本地调试日志，日志文件位于被 Git 忽略的 `collector/logs/`；
- `web/`：本地前端；
- `run.ps1`：PowerShell 启动脚本；
- `data/`：本机运行缓存，包含 SQLite 和自定义提供方配置，不属于档案。

问题和生成材料集中在仓库的 `questions/` 文件夹，并且只维护两份核心文件：

- `questions/QUESTION_SET.md`：唯一的原始问题来源；
- `questions/SPARK_GENERATION_BUNDLE.md`：可直接交给模型的完整输入，内含问题正文、生成规则和输出结构；
- `questions/README.md`：职责、使用顺序和维护规则。

采集运行时每个模型只调用一次 `/chat/completions`：请求的唯一 user message 是完整 bundle（前面只加本机已确认的归档元数据），返回值必须是从 `# Spark Entry Template` 开始、包含 Q001–Q007 和 `## Archival Note` 的完整 Markdown。保存时直接写入模型返回内容，不再把逐题回答重新拼接成另一份模板。后端不会在 Python、JavaScript 或前端页面中另存一套问题或 Markdown 模板。

## 运行、上限与失败提示

- 单次请求的 `max_tokens` 为 `16000`，请求超时为 `600` 秒；这是为了避免完整七题条目在较小上限下被截断。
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

“辅助”页面显示完整的本地日志行（包含异常堆栈）。日志按本地日期每日轮转为独立文件，保留最近 14 天并清理更早文件；不记录请求体或 API key。

`collector/data/` 中的 SQLite 运行记录和 `providers.json` 是本机缓存，不应提交。跨电脑同步的内容是代码、项目文档、`questions/` 下的规范材料和 `sparks/` 下的 Markdown。

## 工作边界

- “已归档”只表示在 `sparks/` 中找到保守的名称匹配，不证明版本完全相同；
- 生成回答后必须人工检查，再点击“保存为 spark”；
- 采集器不会自动改写既有 spark；采集页以状态表显示待采集、运行中、完成和失败，支持进度条、停止后续任务、查看结果和多选一键保存；生成结果先写入本机 SQLite 运行记录，人工检查并点击保存后才写入 `sparks/`；
- 新 spark 直接保存模型返回的完整 bundle 结果，回答原文保留在对应问题下；
- 当前标准问题集是 `questions/QUESTION_SET.md` 的 Version 1。

## 官方控制台与生成参数

内置厂商卡片显示可登录的 API 控制台入口。生成请求遵循各厂商 OpenAI 兼容接口约定：

- Kimi：`temperature`=1、`max_tokens`；[官方快速开始](https://platform.moonshot.cn/docs/guide/use-kimi-api-examples)
- DeepSeek：`temperature`=1（reasoner 不发送此字段）、`max_tokens`；[Chat Completion API](https://api-docs.deepseek.com/api/create-chat-completion)
- Qwen：不主动传 `temperature`，由上游按模型和思考模式使用默认值；`max_tokens`；[Chat Completions API](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions)
- GLM：不主动传 `temperature`，官方说明默认值依赖模型；`max_tokens`；[核心参数](https://docs.bigmodel.cn/cn/guide/start/concept-param)
- MiniMax：使用 `https://api.minimax.cn/v1`，`temperature`=1、`max_completion_tokens`；官方当前模型为 `MiniMax-M4`、`MiniMax-M4-Highspeed`、`MiniMax-M3.1-Flash`、`DeepSeek-Flash`、`MiniMax-M3`；[Chat Completions API](https://platform.minimax.cn/docs/api-reference/text-chat-openai)
- 腾讯混元：使用 `https://tokenhub.tencentmaas.com/v1`，不主动传 `temperature`，`max_tokens`；示例模型为 `hy4-flash`；[混元控制台](https://console.cloud.tencent.com/hunyuan/start)

温度与输出长度限制按厂商配置传递。控制台链接仅打开厂商页面，不会自动提交密钥或登录信息。

MiniMax 的 `/models` 结果可能仍包含已下线的 M2 系列。采集器按官方文档的当前模型清单过滤这些旧条目，因此旧队列中的 M2 模型不会被自动替换，运行时会保留失败记录并提示重新读取清单。
