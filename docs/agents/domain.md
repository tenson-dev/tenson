# 领域文档约定

定义 Agent 在探索代码库时如何消费领域文档。本仓库采用**单上下文（single-context）**布局（根目录 `GLOSSARY.md` 与 `docs/adr/`）。

## 探索代码前先读

- 根目录 **`GLOSSARY.md`**；若根目录存在 **`GLOSSARY-MAP.md`**，则按主题阅读其指向的各上下文 `GLOSSARY.md`。
- **`docs/adr/`**：阅读触及当前工作区域的 ADR；多上下文仓库中同步检查 `src/<context>/docs/adr/`。

若上述文件不存在，**静默继续**，不报告缺失，也不主动提议预先补建；相关文档在术语或架构决策真正落定后由 `/domain-modeling`（经 `/grill-with-docs` 或 `/improve-codebase-architecture`）按需创建。

## 目录结构

单上下文仓库（本仓库采用）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-standalone-api-and-admin-boundary.md
│   └── 0002-openapi-static-codegen-over-rpc.md
└── src/
```

多上下文仓库（根目录存在 `GLOSSARY-MAP.md`）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← 系统级决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← 上下文级决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 严格使用词汇表术语

在工单标题、重构方案、问题假设、测试名称或代码注释中提及领域概念时，使用 `GLOSSARY.md` 定义的标准术语，避免漂移到词汇表明确排除的同义词。

若所需概念不在词汇表中，视作明确信号：要么重新审视是否引入了项目未使用的自造词，要么记录缺口交由 `/domain-modeling` 补齐。

## 显式标出 ADR 冲突

若方案与既有 ADR 存在冲突，禁止静默覆盖，必须显式说明：

> _与 ADR-XXXX（<决策标题>）冲突，但值得重新讨论，原因是……_
