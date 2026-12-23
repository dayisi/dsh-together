# 使用注册表的宿主如何准入外部回合工具

状态：已实现

[English](2026-12-23-external-tool-admission.md) | 中文

DSH 0.3 在切换 Harness 后可以继续使用同一注册表。搜索插件在 `getAll` 中隐藏的定义不会进入外部回合快照；在 `get` 中隐藏的定义即使有静态 MCP 声明也无法执行。

`togetherHost.isExternalToolTurn(agent)` 从捕获快照前到处理完已接收的请求，按活动回合中的 Agent 实例判断归属。搜索插件可以只为该 Agent 暂停发现过滤。Together 仍用同一份宿主快照列出和执行工具。绑定会话的 MCP 服务在列出和转发时都检查本轮清单中的会话查询原名，并在可用性变化时通知客户端。
