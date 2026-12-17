# Codex 与 DeepSeek Harness 协同

Codex 全局 Skill 把获准使用外部模型的独立工程任务派给 Harness Desktop。插件通过原生 Agent、Standard 预设和 Session Controller 工作。Desktop 与 TUI 继续使用现有 `DSH_HOME` 和 Harness 的 JSONL 持久化。项目只记录任务元数据、有限摘要、原生运行事件及诊断。

```mermaid
flowchart LR
    C[Codex 全局 Skill] --> Q[本机私有请求目录]
    Q --> D[Harness Desktop Host 插件]
    D --> A[原生 Harness Agent]
    A --> S[现有 DSH_HOME 会话]
    A --> U[Desktop 实时对话]
    S --> T[DSH TUI 恢复]
    T --> S
    S --> D
    D --> R[任务状态与结果摘要]
    R --> C
```

## 并行与审批

默认最多同时委派 8 项，重叠写目录仍互斥。通过部署目录 settings.json 调整 maxParallel 与 approvalTimeoutSeconds（默认 600 秒，设为 0 关闭审批超时）。插件每 3 秒检查一次当前回合。status 显示 waiting-approval、工具和时间，只有单个审批阻塞、没有其他在途工具和作业且无人接手时才请求原生暂停。暂停保留会话，不同意审批。原生清理结束后才能释放名额。长计算不触发该超时。

用 ping 核实上限、活动数量及审批超时。遇到 paused 且 pauseReason 为 approval-timeout，先核对操作是否仍有必要，再用原任务 ID 续接。插件代码更新需重启 Desktop，参数可热读。

## 安装和更新

需要 Windows、PowerShell 7、PATH 上的 Node.js 24 和 Desktop 自带的 `dsh.cmd`。部署在 Harness `0.2.2-rc.3` 上验证。使用既有配置中的 `deepseek-official/deepseek-flash`，显式指定 `max`。实际用量来自 Harness 提交的供应商使用记录，缺失值和费用留空。

```powershell
node --test
pwsh -File ./deployment/install.ps1
```

首次安装通过官方插件管理器加入 Desktop profile。更新已安装副本前从 Desktop 菜单退出，运行同一安装命令，然后打开程序。安装器按实际环境定位路径，并在项目 `.runtime/backups` 保存受影响设置的原始文件。程序副本位于用户 `%LOCALAPPDATA%/Codex-DSH/0.1.0`。配置和源码都可从此项目重新部署。调整并行上限时修改安装副本的 `deployment/settings.json` 并同步更新项目中的模板。

Codex 规则追加到有效的用户级 `AGENTS.md`。Skill 安装到 `%USERPROFILE%/.agents/skills/codex-dsh-dispatch/SKILL.md`。新项目可以直接使用；已有聊天重新开始后加载全局指令。桌面应用需要处于运行状态，隐藏到托盘时仍可处理任务。

Desktop 与 TUI 共用官方路由。请在 Harness 中配置官方 API，并在 TUI 选择 deepseek-official/deepseek-flash 和 max。安装器保留既有供应商和历史别名。

## 日常使用

在任意项目正常描述任务。项目规则或用户授权应覆盖拟发送给当前供应商的非公开代码。Codex 选择只读或工作区写入，交代可修改范围，并验收结果。调度默认同时最多三项，写入任务的工作目录不能重叠。需要改同一仓库的不同文件时可使用独立 worktree。备用收费模型需明确授权，当前调度器固定选择 DeepSeek Max。

需要手动管理时在 PowerShell 使用已部署入口。

```powershell
$dispatch = Join-Path $env:LOCALAPPDATA 'Codex-DSH/0.1.0/src/cli.mjs'
node $dispatch ping
node $dispatch start --name '分析 RTL 接口' --cwd (Get-Location).Path --prompt ./task.txt
node $dispatch list
node $dispatch wait <任务ID>
node $dispatch handoff <任务ID>
```

交接后等待 `owner=human`，然后从 Desktop 历史打开对应的 `[Codex委派]` 会话，或在原工作目录运行 `dsh-tui --resume <Session ID>`。正常完成或 `cancel` 也先等待终态。人类完成后，Codex 用 `collect <任务ID>` 回收最新持久化回复。若明确要让 Codex 再接管，先退出持有此会话的 TUI 或释放 Desktop 中的会话，再运行 `resume <任务ID> --reclaim --prompt <补充文件>`。原生写锁拒绝跨进程同时写入。Desktop 中直接发送输入时，插件把当前任务让给原生队列。恢复时已有输入、工作目录变化或 Desktop 仍持有会话都会拒绝自动接管。

`completed` 代表 Harness 回合完成。由 Codex 通过测试、文件或 diff 验收工程目标。完整指令、回复、工具调用、工具输出和修改记录使用 Desktop/TUI 的会话视图。Codex 默认读取有限摘要和用量。任务及日志保存在项目 `.runtime/jobs`。请求邮箱使用受限的 Windows 用户临时子目录，进程重启后旧请求不会重放。若系统清理邮箱或移动项目位置，重新运行安装脚本。

本机 SSH 客户端可复用已有授权连接。由工作区的既有 SSH 别名或工程脚本明确指定远端，并遵守 Harness 的命令审批。CLI 的工作目录是 Windows 本地路径。远端目录通过获准的 SSH 命令访问。

## 技术路线与恢复

Headless 和 SDK 可同用持久化后端。这个版本的 Desktop 实时视图订阅 Host 进程内事件，所以在 Desktop 中用原生插件创建 Agent。Codex CLI 与插件经文件系统队列通信。私有目录使用用户与 SYSTEM 的 ACL，Desktop 的内部认证和进程间凭据由应用管理。此部署无需 Codex MCP 或 Web 前端。

- [Harness 对应版本与插件源代码](https://github.com/deepseek-ai/deepseek-harness/tree/38a6a5c965aa99ab525161efb7cc5cf1fe62fced)
- [Codex 用户级 Skill](https://learn.chatgpt.com/docs/build-skills)
- [Codex 全局 AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)

撤销部署时，先结束调度任务，并用 `dsh plugin --profile desktop remove @local/codex-dsh-delegation` 移除本插件。从用户级 AGENTS 文件移除带 `codex-dsh-dispatch` 注释标记的区段，并移走对应 Skill 文件夹。原有会话始终保存在 Harness 数据目录。
