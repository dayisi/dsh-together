# 本机单包构建与离线验收

本目录不是独立插件包，不含可单独安装的根 manifest。它保存后端局部 fork、原始官方来源、license、资源及构建/检查脚本。算法和 Together 策略复用此前已审核版本，来源 SHA256 见 `sources/provenance.json`；`snapshot.mjs` 仅用于有意更新来源，正常构建不会重新采样掩盖漂移。

构建和固定 A–D 命令在仓库根执行：

```sh
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' local-compaction/scripts/build.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' --expose-internals local-compaction/scripts/check.mjs '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh' '.'
git diff --check
git -C /Users/tim/projects/dsh-lab diff --check
```

构建要求本机应用、已安装 Together 基线 `/Users/tim/.dsh/profiles/desktop/node_modules/dsh-harness-together` 和现有 esbuild `/Users/tim/projects/work_log/.handoff/together-team-fix/build-tools/runtime/node_modules/esbuild/lib/main.js`。不安装依赖、不联网、不写 profile、不操作正在运行的应用。拒绝来源漂移、未知 preset 覆盖或后端匹配异常。

stage 目录 `artifacts/together/` 仅供检查和打包，不支持 `link:` 或裸目录安装；`file:` 目录安装未验证，不推荐。唯一推荐的安装单位是 `artifacts/together-automatic-compaction.tgz`：未来获授权的部署窗口只通过官方 `plugin_manager` 或 Plugins 入口，以 `file:<绝对路径>/together-automatic-compaction.tgz` 安装一个 Together 包。包名仍为 `dsh-harness-together`，含 Host、permission、Client/MCP 与后端子路径。包内 `runtime/verify-runtime.mjs` 与 `runtime/runtime-pins.json` 为 Host/后端共享；不依赖历史伴随目录。根源码的通用 manifest、patch 和 build 不生成此变体。

`artifacts/build-manifest.json` 记录显式允许改动集合、其余基线字节、完整文件 SHA256、目录集合及归档 SHA256。B 对实际归档逐成员校验，拒绝八个原负向样本及缺目录/多目录两个新样本。B 复用15组真实官方 Context、Session、Loader、Registry、自动监听器和脚本模型场景，另验同包 Host/permission 真正挂载。迁移时整个包复制到临时路径，独立进程拒绝旧伴随目录模块加载与同步/异步文件读取，再重跑真实场景；测试临时 session 与作用域在退出时释放，不读用户会话历史或执行实际工具/联网模型。

本机限制：当前 DSH 0.3.0-rc.2 与官方应用绝对路径仍被固定，以共享官方模块实例；应用移动或升级要重建、验收、审核。包内相对校验器随包移动，但 Host 仍使用原第三方 Claude SDK、MCP SDK 和 vscode-jsonrpc 的本机绝对路径。stage 与迁移测试复用未改动的旧 profile/node_modules，不能证明替换安装后的依赖布局。tgz 安装仅在当前 profile 的版本冲突与 hoist 布局不变时预计保留三条路径；真实安装和后续 hoist 变化未验证，这些第三方路径不受官方 runtime pins 校验。部署时须在加载前逐项核对 `artifacts/build-manifest.json` 的 `dependencies` 中三条第三方路径存在且可解析；失败则中止激活并回退，按新布局重建和审核。真实安装、HMR、视觉渲染、联网模型和通用类型检查/Vitest未验证。产物和大清单忽略、不提交；小型验收回执在本目录保存。未来部署需协调移除旧独立后端覆盖层，当前不部署；回退由部署负责人恢复旧 Together 包和覆盖配置，现有 Agent revision 按官方生命周期保留。
