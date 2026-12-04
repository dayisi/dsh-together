# Together 模型菜单内的独立团队控件

日期：2026-12-04。已安装到官方 DSH 0.2.2-rc.5；用户已确认 Together 选择器和团队控件可见，并开启了团队开关。

旧候选重复声明原生 conversation.input.model.options child。child 的 owner 唯一，因此旧候选可能激活失败并导致模型菜单消失。本版从固定健康基线开始，保留原模型注册，使用插件自有团队控件，不声明或渲染原生 options child。

可选 Remote agentTeams 服务独立注入，维护可订阅能力和撤销状态，仅团队控件依赖它。绑定会话的控制器位于条件模型菜单之外，持有确认和请求状态，防止重复保存，丢弃过时结果，保留失败以便重试。模式值仍由 projection 提供。两种子会话分类均隐藏控件。Modal 文案和取消自动获焦按安装版原生确认组件接线，Toast 使用已确认原生 props 并按序号清理。不修改 Host、权限、依赖或会话配置。

离线核验覆盖真实纯控制器、该模块的 strict 类型检查、Client 编译与语法、注册和生命周期的 AST 结构、允许的构建输入、Host 实际依赖解析及隔离原子安装/回退保护。Client 已实际安装，用户已确认菜单与开关；配合条件工具修复，重启后主会话任务 list/create/get/edit/delete 及已有成员的 list 已通过。完整项目 tsc/Vitest、实际模型与 effort 选择、关闭确认交互及跨会话键盘焦点仍未验证。已核实安装版前端 bundle：native Modal 使用共享焦点 trap，首次优先 data-modal-autofocus；顶层 overlay 清理时恢复仍连接的先前 activeElement 或前个 overlay。公开 props 没有关闭恢复的参数。保留原生 Modal 与自有 session/trigger guard，不猜参数、不接管 DOM。
