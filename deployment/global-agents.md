## DeepSeek Harness 工程任务调度

对授权可使用外部模型的工程任务，涉及大范围检索、独立实现、测试或反复调试时，自动使用 `codex-dsh-dispatch` Skill，优先委派给 DeepSeek 官方 API 的 Flash Max。Codex 负责架构、任务边界、关键审查与验收。简单问答和小改动可直接完成。备用收费模型需要用户明确授权。项目指令、当前工作区权限和用户本轮要求优先。
