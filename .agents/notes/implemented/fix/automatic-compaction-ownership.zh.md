# 自动压缩的上下文归属

本地 `@local/dsh-compaction-ownership` bundle 以当前安装的官方 DSH 0.3.0-rc.2 Basic 后端为来源，仅修改自动调度。在 pressure、model-switch 和 overflow recovery 可以 prune 或开始压缩事务之前，派发 `dsh-lab/compaction/automatic-policy`。手动压缩、配置默认值、摘要和 surface 校验沿用官方实现。

Together 以原始 pre-step payload 为 WeakMap 键缓存准备结果的 Promise。自身 pre-step 和 policy 读取同一份冻结路由，保留继承选择、plan 协调及外部历史推断。外部步骤跳过自动压缩；返回原生的步骤跳过自动压缩，继续既有显式交接。overflow 仅按当前 Agent 的最新路由和精确 signal 判断；未知路由或 signal 不匹配时走官方恢复路径，没有真实重试依据时保留原请求错误。

后端公开 `dsh-lab/v1` 协议和不可变 scope 能力对象，其 active getter 在 scope 释放后失效。Together 通过公开 registry API 与实际 Agent preset 后端比对，再记录精确 Agent、Session、signal 和能力。官方旧 preset 或能力失效时仍保留既有 LLM 守卫。官方 Web 的 Host 没有 compaction 服务；本实现不设置全局开关，不读取 Host 私有字段。

bundle 完整覆盖五个内置 preset 声明，保留子配置、isolate 组、disabled 表达式和顺序。已有 Agent 保留原 preset revision；移除 bundle 层后，新 Agent 恢复官方声明。安装及回退另择获授权窗口；本次不部署、不重组、不停止运行中的 session。

证据与入口位于 dsh-lab 的 `compaction-ownership/scripts/{build,check}.mjs`；官方来源/载荷 SHA256 见 `sources/provenance.json`，模块固定值见 `runtime-pins.json`，结果和清单见 `artifacts/`。测试使用真实官方 Context、Session、Loader、AgentPresetRegistry、监听器和离线脚本模型。无关 Host 执行服务使用无操作 fixture；不执行工具、子进程或联网模型。未验证视觉渲染和运行实例安装。

本机限制：绝对模块 URL 和运行时校验器限定当前机器的 0.3.0-rc.2 安装及当前 dsh-lab 路径。来源/模块 hash 或版本不匹配时拒载；升级或迁移前须重建、重跑验收并审核。Together 归档逐字节保留已安装的 Client、MCP、权限及其他资源，仅 Host JS/map 和本配对 note 发生变化。
