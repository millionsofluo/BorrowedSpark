# BorrowedSpark Questions and Generation

This directory contains the Version 1 question set and the single bundle used
to generate spark entries.

本目录包含 Version 1 问题集，以及生成 spark 条目时使用的唯一 bundle。

## Files

| File | Purpose |
| --- | --- |
| [`QUESTION_SET.md`](QUESTION_SET.md) | Canonical source for the Q001–Q007 question text in English and Chinese. |
| [`SPARK_GENERATION_BUNDLE.md`](SPARK_GENERATION_BUNDLE.md) | Complete standalone input for a target AI. It contains the generation requirements, the question text, metadata defaults, and the output structure. |

| 文件 | 用途 |
| --- | --- |
| [`QUESTION_SET.md`](QUESTION_SET.md) | Q001–Q007 中英文问题原文的唯一来源。 |
| [`SPARK_GENERATION_BUNDLE.md`](SPARK_GENERATION_BUNDLE.md) | 提供给目标 AI 的完整独立输入，包含生成要求、问题正文、元数据默认值和输出结构。 |

## Usage

1. Keep the question wording in `QUESTION_SET.md` stable when collecting comparable responses.
2. Give `SPARK_GENERATION_BUNDLE.md` to the target AI as one complete input.
3. The target AI returns one complete Markdown entry beginning with `# Spark Entry Template`.
4. Check the metadata and all seven responses before saving the result under `sparks/YYYY/`.

1. 收集可比较的回答时，保持 `QUESTION_SET.md` 中的问题原文稳定。
2. 将 `SPARK_GENERATION_BUNDLE.md` 作为一份完整输入提供给目标 AI。
3. 目标 AI 返回一份从 `# Spark Entry Template` 开始的完整 Markdown 条目。
4. 保存到 `sparks/YYYY/` 前，检查元数据和七个回答。

## Maintenance

- Maintain question wording in `QUESTION_SET.md`.
- Maintain generation instructions and output structure in `SPARK_GENERATION_BUNDLE.md`.
- Keep the question copy embedded in the bundle synchronized with `QUESTION_SET.md`.
- Unknown metadata is written as `[unknown]`.
- Do not modify existing spark records unless a specific correction is requested.

- 问题原文维护在 `QUESTION_SET.md`。
- 生成要求和输出结构只维护在 `SPARK_GENERATION_BUNDLE.md`。
- bundle 中嵌入的问题必须与 `QUESTION_SET.md` 保持同步。
- 未知元数据填写 `[unknown]`。
- 除非明确要求修正，否则不要修改既有 spark 记录。

The local collector is documented in [`collector/README.md`](../collector/README.md).

本地采集器说明见 [`collector/README.md`](../collector/README.md)。
