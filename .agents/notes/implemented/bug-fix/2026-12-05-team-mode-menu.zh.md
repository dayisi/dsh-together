# Together 模型菜单中的可选团队控件

日期：2026-12-05。基线：Together 0.1.7，提交 `008b61a949ee9ee7e5ef45217ea53d705ac66171`。这是独立的 UI 设计提议，不包含另一项条件工具准入修复，也不会单独使后台团队工具变为可执行。

Together 持有 `conversation.input.model`。重复声明原生 `conversation.input.model.options` 子槽会与其唯一持有者冲突。因此保留原模型注册，增加插件自有的团队行。独立可选的 `remote` / `remote.agentTeams` 注入提供 `setEnabled(sessionId, enabled)`；该服务出现或撤销不会注销模型选择器。原生 `agentTeam`、`modelSelection` 投影仍是状态依据，不单独持久化团队模式，也不乐观改写投影。

控制器拒绝子会话及不可用、锁定的上下文，将每次请求绑定到发起会话，并在保存期间阻止重复请求。关闭存在 `lastUsed` 的模式时，先关闭模型菜单，再显示确认。确认、请求状态、错误、重试及 Toast 均位于条件菜单 portal 外。服务撤销会使在途结果失效，并保留重试能力。相同错误会获得新的序号；旧 Toast 完成事件无法清除较新的错误。

已静态核对 DSH 0.2.2-rc.5 的公开 Modal 契约（`dsh-web-frontend/dist/assets/index-Ciz7DZxv.js`，导出 `Modal:db`，定义约 offset 791884；焦点 helper 约 766306）。该组件没有用于禁用恢复的 `restoreFocus` / `returnFocus` 参数。原生清理可能恢复仍连接的先前活动元素。插件自身的焦点返回检查覆盖发起会话、子会话状态、触发器身份、连接及禁用状态，但无法禁用原生恢复。跨会话焦点及实际浮层行为仍需真实 UI 验收；没有添加猜测参数或 DOM 拦截。

此前基于 0.1.5 的 v3 有人工可见性证据，该历史证据不代表本次 0.1.7 整合已经通过验证。新检查显式读取本工作树：17 项共享控制器断言、纯控制器 strict 检查、AST／文案／输入检查，以及采用原 0.1.7 esbuild 参数的离线 Client 构建。全部 20 个已有 `settings.plugin.*` 键值（每语言 10 个）、设置页、版本 define、Host JS／map、权限预设和 MCP 载荷必须与未修改的 0.1.7 基线一致。现有选择器渲染 fixture 仅补新 hook 所需属性，保留原断言。

纯类型 `@deepseek-ai/dsh-agent-team/client` 导入需要 Team 包的类型扩展。因此仅增加开发依赖及对应 lock importer：`link:../../packages/team/agent-team`，路径依据 DSH 0.2.2-rc.5 实际包 manifest 的 `repository.directory`。没有新增 runtime peer 或安装依赖。此项修改后仅复跑元数据／结构／配对检查；六个 Client 源码及此前已验证的 Client 载荷保持不变，没有重建或重复 17 项断言。

有界离线验证器位于仓库外的 `pr-0.1.7-validation/team-control`；仓库内 Vitest 包装复用相同控制器断言。不宣称完整宿主工作区 Vitest 或完整 UI 类型检查通过：外部基础 tsconfig、共享 Vitest 配置及完整宿主测试依赖不可用。声明开发依赖并不等于补齐该宿主工作区。纯类型导入会被 esbuild 擦除，构建成功不能代替完整 UI 类型检查。本次没有新基线浏览器／实时模型测试，也没有安装、profile、权限、运行依赖、Host／runtime 或原生 DSH 改动。
