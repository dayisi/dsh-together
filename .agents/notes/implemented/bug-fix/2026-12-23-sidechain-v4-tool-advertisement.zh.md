# Agent Note：为投影出的 Codex sidechain 工具调用补广告和结果

Status: implemented

[English](2026-12-23-sidechain-v4-tool-advertisement.md) | 中文

## 问题

外部子代理的 rollout 会被投影进一个 DSH 子 Session。Claude 的转录把每次工具调用放在一条 assistant 消息里，由其中的 tool-call 块为调用「广告」；Codex 的 rollout 行彼此独立，投影器只写了 `tool/call` 行，没有任何 assistant/message 的 tool-call 块来广告它。如果 Codex 线程在记录结果前就停下，它的 step 还会带着这个未完成的调用关闭。

DSH v4 会话格式要求每个 `tool/call` 都能在同一 step 里找到 id 相同的 assistant/message tool-call 块，并且 step 不能在还有已开始调用没有结果时关闭。严格恢复会拒绝这样的 Codex 子会话日志，投影出的子 Session 因而无法重新打开。

## 决定

在 `ChildState.advertisedIds` 里记录已被 assistant/message 广告过的原生 id。`writeToolCall` 处理一个还没有广告的 id（Codex 路径）时，先写一条匹配的 assistant/message tool-call 块，沿用同一个带前缀的 id、名字和参数。子代理关闭时，为所有已开始却没有结果的调用写 `isError` 的 tool/result（`Codex did not report a tool result.`）。Claude 原有的缺结果兜底改为共用新的 `closeUnreportedCalls` 辅助函数；Claude 路径仍然经由自己的 assistant 消息完成广告，行为不变。

## 影响

Codex sidechain 的每个 `tool/call` 都有对应广告，step 也只在全部已开始调用都有结果后才关闭。被截断、被中断或断连的 Codex rollout 会得到一条明确的错误结果，而不是一个无法读取的子 Session。Claude 的投影行为不变；子会话日志以外的事件和格式没有变化。

## 验证

`tests/sidechain.spec.ts` 现将两个重放用例改用严格恢复打开，断言 assistant/message 块广告的调用 id 与随后的 `tool/call` 相同，并新增 `closes a call whose rollout ends without a result and keeps the log valid`，用一条在结果前截断的 rollout 覆盖缺结果的情形。

在本机用 DSH 0.3.0-rc.4 的包运行：`tests/sidechain.spec.ts` 15/15 通过。把 `src/sidechain.ts` 重置为 v0.1.22、只保留这些测试时，12 个通过、3 个失败（两个严格恢复用例和新增的截断 rollout 用例）。运行时使用了一个仅测试用的适配器来构造 rc.4 的 `Session`，因为发布的 rc.4 `dsh-session` 包只把该类作为类型导出（`Session` 移到了 `dsh-session-store`）；该适配器没有纳入本改动。本环境没有做真实 Codex 子代理的重放。
