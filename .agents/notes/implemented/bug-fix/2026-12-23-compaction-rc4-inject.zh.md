# Agent Note：压缩引擎的服务列表跟随宿主版本

Status: implemented

[English](2026-12-23-compaction-rc4-inject.md) | 中文

## 问题

DSH 0.3.0-rc.4 的 `BasicCompactionEngine` 声明 `static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']`，并在构造函数里用 `ctx.sessionProjections.register(...)` 注册投影。`NativeHandoffCompaction` 仍写死 `static override inject = ['tokenMeter']`，`runtime.ts` 的两个隔离作用域也只注入 `['tokenMeter']`（native handoff）和 `['tokenMeter', 'sessions']`（手动 notes/minimal）。Cordis 只提供已注入的服务，两个引擎因此都构造失败，`nativeCompaction` / `manualCompaction` 一直是 `undefined`。

从外部 Harness 回合返回原生 DSH 时，请求还没发出就抛 `native handoff: the tokenMeter service is required`；`/hcompact notes` 与 `/hcompact minimal` 则提示笔记和精简模式需要工作区和会话存储。Together 的 `/hcompact auto` 与 `/hcompact summary` 走 DSH 自带的引擎，不受影响。

## 决定

不写死某一个版本的服务名，而是跟随宿主的引擎：`NativeHandoffCompaction.inject` 展开 `BasicCompactionEngine.inject`，`ctx.isolate('compaction')` 的两个作用域也注入同一份列表。rc.4 上是上面的四项；受支持的最旧压缩包 0.2.2-rc.5 的宿主列表是 `['llm', 'tokenMeter', 'sessions']`，这样旧宿主不会被要求提供它没有的服务。

## 影响

rc.4 上 Together 自建的两个引擎都能构造，拿到的服务与官方引擎一致。返回原生 DSH 的 handoff 重新能走 pre-step，`/hcompact notes` / `/hcompact minimal` 能真正写入 checkpoint。压缩策略和会话格式没有变化。

## 验证

- DSH 0.3.0-rc.4 Desktop + Together v0.1.22，注入 rc.4 的四个服务（最终用展开写法解析结果相同），一次性会话：先走外部 Claude 回合，再 `/harness dsh` 并发送普通消息，正常返回。该 pre-step 写入的会话状态（移除 `lastRunHarness`、设置 `handoffRequired`）对应 returning-native 路径；若 `nativeCompaction` 不存在，同一路径会在请求前抛 tokenMeter 错误。当时历史低于 8192 token 预算，所以这次走 no-op 分支，没有替换历史。
- DSH 路由下 `/hcompact notes` 产生 `compaction/start` → `compaction/summary` → checkpoint `user/message` → `compaction/end`，`command/done` 为「DSH · notes：已压缩 12 条历史。」；`/hcompact minimal` 同样完成，压缩 1 条（「已压缩 1 条历史。」）。这两条走 `manualCompaction`。
- rc.4 引擎的 `static inject` 与 `sessionProjections.register` 调用已从已安装的 `@deepseek-ai/dsh-compaction-basic/lib/index.js` 核对。
- 现有 `tests/native-handoff.spec.ts` 在这里跑不起来：夹具从 `@deepseek-ai/dsh-session` 导入具体类 `Session` 和默认导出的 `SessionStore`，发布的 rc.4 包已不再导出它们。这属于测试夹具与 API 的漂移，与本改动无关，也没有纳入本改动。
