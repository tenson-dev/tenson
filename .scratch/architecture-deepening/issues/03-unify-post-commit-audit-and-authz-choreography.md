# 03: 统一提交后 Audit Log 与 Authorization Snapshot 编排

**What to build:** 统一所有涉及 **User**、**Role**、**Department** 与在线 **Session** 的写事务提交后编排，确保全仓写路径严格按「PostgreSQL 提交 → 同步记录 **Audit Log** Diff → 失效 Redis **Authorization Snapshot** 与推送 SSE 撤销」顺序执行，在事务提交前准确捕获受影响 **User** 集合消除级联删除陷阱，并剥离泄漏在授权事务接口中的组织树咨询锁细节。

**Blocked by:** 01: 收口 Session 生命周期与治理集群, 02: 将 User 与 Role 反越权治理收口至授权模块

**Status:** ready-for-agent

- [ ] 从授权事务选项中移除 **Department** 组织树咨询锁开关，将事务级咨询锁收归 **Department** 模块内部获取
- [ ] 按 **Role** 或 **Department** 子树登记 **Authorization Snapshot** 失效时，在数据库事务提交前基于同一活跃事务查询捕获受影响 **User** ID 集合，消除提交后额外查库及外键级联删除、组织树移动前/后路径顺序引起的漏刷风险
- [ ] 全部 **User**、**Role**、**Department** 与在线 **Session** 强退写路径统一使用单一提交后编排顺序：PostgreSQL 提交后先同步记录 **Audit Log** Diff，再执行 Redis **Authorization Snapshot** 失效与 SSE 撤销推送，消除事务外可变快照闭包与提交后冗余重查
- [ ] 移除未登记任何快照失效或提交后副作用的空转授权事务封装调用（回归普通数据库事务或单条原子语句）
- [ ] 新增集成测试验证提交后即使 Redis 缓存失效步骤报错，已提交的 **Audit Log** Diff 仍已完成记录且不会丢失，同时验证部门删除/移动与角色调整后的 **Authorization Snapshot** 失效与既有审计集成测试全绿；全仓 `pnpm check` 通过
