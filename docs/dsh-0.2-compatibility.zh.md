# DSH 0.2 团队兼容修复

验证环境为官方 DSH **0.2.2-rc.5** 与 Together **0.1.5** 源码基线。本 fork 分支保存兼容修复，尚未发布新的 npm 版本。

Client 保留 Together 原有模型选择器，加入插件自有的团队控件，不重复声明具有唯一 owner 的原生 `conversation.input.model.options` 子插槽。团队服务可选且独立注入。

Host 每个外部回合通过公开接口解析一次 DSH 工具准入集合，共享工具清单和会话绑定执行使用相同的 Agent、捕获的原生模型选择及准入。当前 DSH 拒绝在已准入步骤之外执行条件工具；原桥接遗漏该集合，导致任务工具出现在清单中，执行时却报 `unknown tool`。

请求携带会话和回合标识，在分发前校验，并固定使用同一个响应目录。释放准入前等待已受理请求结算。静态普通工具保留原有执行语义；四项团队任务工具要求受管的 `--handoff` / `--session` 连接，全局 `--sessions-root` 无法证明调用方归属，因此明确拒绝这些工具。

## 验证

- 纯控制器和回合租约模块的局部 strict 类型检查通过。
- Client、Host 与零依赖 MCP 产物已构建并完成语法检查。
- 20 项原生/桥接/MCP 行为测试、18 项隔离安装恢复测试通过，独立审核者已复跑。
- 安装重启后，主会话任务 list/create/get/edit/delete 成功，临时任务已删除；已有成员读取任务列表成功，没有权限拒绝。
- 以上属于限定离线检查与人工运行结果。完整项目类型检查、完整 Vitest、模型路由验收，以及额外键盘焦点和模型选择交互尚未验证。

## 源码构建与使用

上游开发方式要求插件位于 DSH 源码工作区的 `plugins/dsh-together`。`tsconfig.json` 继承 `../../tsconfig.base.json`，开发依赖链接 DSH 包，Vitest 配置引用 `../../vitest.shared.ts`。

请使用这一工作区布局，按 `AGENTS.md` 运行完整检查及 `node scripts/build.mjs`。本分支不替换这些链接，也不复制整套 DSH SDK；未声称独立 clone 后不准备工作区即可直接 `pnpm install && pnpm build`。

`lib/` 和 `node_modules/` 仍是生成物并被忽略。构建完成后，**Plugins > Add plugin** 选择已构建的包根目录，不能直接选择缺少产物的源码目录。本分支不发布发行版，也不会自动更新已有安装。本机备份和包含机器路径的验证脚本不入库。
