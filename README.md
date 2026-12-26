# 龙之忆宫 · Dragon’s Memory Palace

**用中文记下，换成英文或日文也能找回来。**

龙之忆宫是一个本地运行的 MCP 记忆服务。它让不同会话共用同一份 SQLite 记忆库，适合保存长期偏好、项目决定和未完成的任务。你可以通过支持 MCP 标准输入输出的客户端使用它，也可以先在终端里运行示例。

**v1.0.0** · 首个公开源码包 · [MIT](LICENSE) · Node.js ≥ 22.13 · 中 / EN / 日本語

[快速开始](#快速开始) · [连接客户端](#连接客户端) · [工具速查](#工具速查) · [隐私与备份](#隐私与备份) · [发布说明](RELEASE.md)

## 一条记忆，三种语言

假设你告诉助手「记住，我喜欢在雨天喝热可可」。之后无论问哪一句，助手都可以从同一条记录中找到答案。

| 语言 | 提问 |
| --- | --- |
| 中文 | 雨天我喜欢喝什么？ |
| English | What do I like to drink on rainy days? |
| 日本語 | 雨の日は何を飲むのが好き？ |

检索最多返回三条候选及其原文。模型按语义相似度排序，助手仍需核对原文，尤其要区分“常喝”和“喜欢喝”。

## 快速开始

安装 Node.js 22.13 或更高版本和 npm。下载源码、解压，在包含 `package.json` 的目录中运行以下命令。

```sh
npm ci --ignore-scripts
npm run models
npm run demo
```

- 第一步按锁文件安装依赖。第二步从 ModelScope 下载约 160 MB 模型及分词器，并核对 SHA-256。文件已存在时只做本地校验。
- 演示使用虚构内容和内存数据库，退出后清空。需要验证三语检索和跨进程持久化时，运行 `npm test`。测试使用隔离数据库。
- 模型准备好后，本地向量计算和检索可离线运行。首次检索会加载模型并补建索引，耗时取决于设备和记录数量。

## 连接客户端

在支持 stdio 的 MCP 客户端中新增名为 `dragon-palace` 的服务。可参考 [JSON 配置示例](examples/mcp.json)，把路径换成本机解压后的绝对路径。使用 TOML 配置的客户端可参考下例。

```toml
[mcp_servers.dragon-palace]
command = "node"
args = ["/absolute/path/to/dragonsmemorypalace/palace.mjs", "serve"]
```

Windows 路径可写成 `D:/tools/dragonsmemorypalace/palace.mjs`。如果客户端找不到 Node.js，请将 `command` 改为可执行文件的完整路径。重新加载客户端后，调用 `memory_status`，确认版本为 `1.0.0` 且语言列表为 `zh`、`en`、`ja`。

也可以运行 `node palace.mjs serve`。它会等待标准输入中的 MCP 请求，终端不会出现聊天提示符。需要独立库时，在 `serve` 后追加一个 SQLite 文件的绝对路径，确保父目录已存在。指定独立库后不会连接默认历史库。

### 最小验证

先让客户端调用 `remember`，参数如下。

```json
{"topic":"雨天饮品","note":"我喜欢在雨天喝热可可。"}
```

新开对话，连接同一份库，调用 `recall`。

```json
{"query":"What do I like to drink on rainy days?"}
```

检查返回的 `matches` 中是否包含刚才的中文原文。需要清理示例时，核对该条目的当前 `id`，再用 `forget` 删除。

### 可选的自动记忆

只配置 MCP 服务就能手动调用工具。自动捕捉偏好需要客户端支持 `UserPromptSubmit` 和 `mcp_tool`。示例放在 `examples/`，不会随源码自动启用。

- [用户级示例](examples/hooks.user.json) 将当前输入和工作目录传给 `on_memory_prompt`。启用前请确认你愿意让适用范围内的对话经过本地规则处理。
- [项目级示例](examples/hooks.project.json) 在本仓库根目录使用 `on_prompt`，附加模拟心境和交流风格。用户级钩子会跳过这个目录以避免重复处理。
- 按客户端的钩子配置方式合并示例，保留已有配置。重新加载后发送一条普通消息，再检查 `memory_status` 中的 `calls` 是否增加。服务开关与客户端是否已装好钩子是两件事。

| 操作 | 中文 | English | 日本語 |
| --- | --- | --- | --- |
| 查看状态 | 自动记忆状态 | Automatic memory status | 自動記憶の状態 |
| 暂停 | 暂停自动记忆 | Pause automatic memory | 自動記憶を停止して |
| 恢复 | 恢复自动记忆 | Resume automatic memory | 自動記憶を再開して |

自动写入只覆盖部分明确句式。三语词典将 134 个标准词条及别名映射到统一主题。同一偏好重复出现会复用首条标准短句，冲突时保留旧值。手工笔记保留原文，同主题写入会替换原记录。项目进度的规则提取以中文为主，历史对话按字面关键词搜索。

## 工具速查

| 用途 | MCP 工具 | 说明 |
| --- | --- | --- |
| 记忆管理 | `remember`、`recall`、`forget`、`move_memory` | 保存、查找、删除和分类 |
| 项目接续 | `update_project`、`project_context` | 区分决定、想法、待办和已完成事项 |
| 检索学习 | `feedback`、`dream` | 用本次检索票据反馈，生成待审核的关联 |
| 睡梦整理 | `weave_dream` | 凭本轮有效票据提交有原文依据的简短摘要，空闲后再整理 |
| 历史与状态 | `search_history`、`memory_status` | 搜索已导入的旧对话，检查开关与计数 |
| 可选交互 | `mood_event`、`mood_status`、`mood_reset`、`style_status`、`style_adjust` | 模拟心境，调整回复风格 |

### 在终端审核关联

对默认库调用 `dream` 后，运行 `node review.mjs` 列出待审主题和编号。空数组表示没有待审建议。按输出顺序把两个编号代入下面的一条命令。

```sh
node review.mjs linked ID_A ID_B
node review.mjs ignored ID_A ID_B
```

第一条确认关联，第二条忽略建议。两者都保留两条原记录。终端会显示主题，请留意录屏或共享终端。

## 源码导览

| 模块 | 实现 |
| --- | --- |
| 服务入口 | `palace.mjs` 负责 MCP 通信、事务和检索排序 |
| 语义检索 | `semantic.mjs` 使用 512 维 [BGE 中文模型](https://www.modelscope.cn/models/Xenova/bge-small-zh-v1.5)，`multilingual.mjs` 使用 384 维 [多语言 MiniLM](https://www.modelscope.cn/models/Xenova/paraphrase-multilingual-MiniLM-L12-v2)。长记录会额外按片段建立索引 |
| 输入处理 | `policy.mjs`、`interests.mjs`、`language.mjs`、`vocabulary.mjs` 识别明确偏好、习惯和控制命令 |
| 学习与整理 | `plasticity.mjs`、`chat-learning.mjs`、`sleep.mjs`、`archive.mjs` 管理反馈权重、关联和归档，不训练基础语言模型 |
| 项目与历史 | `projects.mjs` 管理项目进度，`history.mjs` 和 `replay.mjs` 支持可选的本地历史导入和学习 |

检索会遍历本地向量，适合小型个人库。这个发行版只有 MCP 服务与命令行工具，不带网页、3D 场景或 HTTP 服务。

## 隐私与备份

**请只把服务连接到可信客户端。** 默认数据库 `data/palace.sqlite` 和可选历史库 `data/history.sqlite` 都是本地明文文件。同一库的客户端共享记录，服务没有独立的多用户权限隔离。检索返回的内容可能进入客户端使用的远程模型上下文。

- 初始包不含个人数据、预训练的个人权重、历史档案、模型文件或生效中的钩子。首次运行服务时会创建本地库。
- 自动过滤有漏判风险。请勿提交密钥、口令或敏感资料。暂停自动记忆不会删除既有记录，也不会阻止显式调用写入工具。
- 备份时先停止使用该库的进程，再将 `data/` 复制到仓库外的私人位置。遗忘一条记忆不会清除历史对话、客户端记录或备份。
- 提交前用 `git status --short` 和 `git diff --cached --stat` 检查内容。不要强制添加数据目录、导出文件、备份或本机配置。

## 许可证

本项目源码采用 [MIT 许可证](LICENSE)。

第三方依赖和模型各自适用其发布方的许可。模型由安装脚本单独获取。

