# 本机自动压缩单包交付

本机变体只构建一个 `dsh-harness-together` 包。保留原 bundle patch 全部字节，再追加五个完整 preset 覆盖，仅在隔离 preset 中使用 `dsh-harness-together/compaction-ownership`；没有 Host 全局压缩服务，也没有第二个本地安装包。复用既有后端 fork、来源 SHA256、MIT license、资源和自动策略行为，不改算法。

构建与验收入口为 `local-compaction/scripts/{build,check}.mjs`，来源与本机约束见 `local-compaction/README.md`。stage 目录 `local-compaction/artifacts/together/` 仅供检查和打包，不支持 `link:` 或裸目录安装；`file:` 目录安装未验证，不推荐。未来获授权的部署窗口只通过官方 `plugin_manager` 或 Plugins 入口，以 `file:<绝对路径>/together-automatic-compaction.tgz` 安装 `local-compaction/artifacts/` 中的单个 Together 归档。根通用 manifest/patch/build 保持原状。构建使用显式文件白名单，逐字节保留其余安装基线，包括 Client/MCP/权限。完整清单记录真实文件、目录与 SHA256；Python tarfile 校验真实归档，保留 AppleDouble 字节，拒绝原八项损坏样本及缺目录/多目录两项样本。

Host 和后端共享包内相对校验器/pins；官方模块 URL 仍固定本机 DSH 0.3.0-rc.2，以共享模块实例并拒绝漂移。Host 还保留原第三方绝对路径：`/Users/tim/.dsh/profiles/desktop/node_modules/dsh-harness-together/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs`、`/Users/tim/.dsh/profiles/desktop/node_modules/dsh-harness-together/node_modules/@modelcontextprotocol/sdk/dist/cjs/server/streamableHttp.js` 和 `/Users/tim/.dsh/profiles/desktop/node_modules/vscode-jsonrpc/node.js`。这三条路径不受官方 runtime pins 校验。离线集成通过真实包 exports 和 Loader 导入，真正挂载 Host 与权限插件，保留五个完整 preset 挂载/revision 回退与原自动/手动/错误/取消检查。整个包复制到新路径后在独立进程重跑，拒绝旧伴随目录模块加载及校验器读取。不相关执行能力使用无操作 fixture，脚本模型使用 deepseek-v4.1-flash 且不发网络请求。

stage 与迁移测试复用未改动的旧 profile/node_modules，不能证明替换安装后的依赖布局。tgz 安装仅在当前 profile 的版本冲突与 hoist 布局不变时预计保留这三条第三方路径；真实安装及后续 hoist 变化未验证。部署时须在加载前逐项核对 `local-compaction/artifacts/build-manifest.json` 的 `dependencies` 中三条第三方路径存在且可解析；失败则中止激活并回退，按新布局重建和审核。

未安装、激活、HMR、结束 session、调用真实模型、修改上游/profile 或安装依赖。中英文 metadata/图标视觉渲染、真实安装/模型、通用 build、全量类型检查与 Vitest 未验证。应用升级或搬迁后须重建和审核。未来部署须在获授权窗口协调移除历史独立后端覆盖层，旧两包产物保留作历史证据；现有 Agent 继续保留原 preset revision。
