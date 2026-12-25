# 分诊标签映射

工程技能使用五类标准分诊角色，下表定义它们在本仓库 GitHub Issues（`tenson-dev/tenson`）中的实际标签字符串。

| 技能标准角色      | 本仓库实际标签    | 含义                            |
| :---------------- | :---------------- | :------------------------------ |
| `needs-triage`    | `needs-triage`    | 待维护者评估该工单              |
| `needs-info`      | `needs-info`      | 等待提报人补充信息              |
| `ready-for-agent` | `ready-for-agent` | 规格完整，可交由 Agent 自主执行 |
| `ready-for-human` | `ready-for-human` | 需要人工实现或决策              |
| `wontfix`         | `wontfix`         | 明确不予处理                    |

当技能要求应用某分诊角色（例如“标记为可自主执行”）时，使用上表「本仓库实际标签」列对应的字符串。若未来切换追踪体系或调整标签命名，仅需修改该列映射。
