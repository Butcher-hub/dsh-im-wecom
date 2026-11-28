# @butcher-hub/dsh-wecom · 企业微信智能机器人 × DSH 桥接

把企业微信「智能机器人」接入 DeepSeek Harness：企微里发消息或文件，DSH 自动建/续会话处理，处理结果回传企微；Agent 也可以主动把文件、图片、Markdown、模板卡片发到指定会话。

基于企业微信智能机器人 **WebSocket 长连接**（`wss://openws.work.weixin.qq.com`），**不需要公网 IP、回调 URL 或加解密配置**。

## 功能

- **收**：文本、图片、文件、图文混排、语音（企微已转写文本）、视频。
- **合并发送**：企微输入框里「文件 + 文字」一次发送会被客户端拆成两条消息，插件在 `inbound.mergeWindowMs` 窗口内自动合并成一轮，顺序无关、只回一次处理中提示。
- **自动处理**：附件保存到工作区 `wecom-inbox/<日期>/`，消息连同附件路径交给对应 DSH 会话；处理完自动把最终回答发回来源企微会话。
- **自动回传文件（hook）**：回合结束时自动把本轮生成/修改的文件、回答中链接的文件、`present` 的交付物作为附件发回企微，**不依赖模型调用工具**，同一文件只发一次。
- **发**：Agent 工具发送 Markdown、文件、图片、模板卡片；支持按钮点击后把预设提示词注入 DSH 会话。
- **通知**：非桥接会话的回合完成/出错可自动推送到指定群。
- **状态面板**：DSH 设置页「企业微信」只读面板，显示连接状态、BotId（脱敏）、工作区、收件箱、会话映射、计数和最近消息。

## 前提：创建企业微信智能机器人

1. 企业微信管理后台 → 应用管理 → **智能机器人** → 创建机器人。
2. 在机器人详情页获取 **BotId** 和 **Secret**，并确认已开启 API/长连接模式（私有化部署的企业还需确认长连接地址）。
3. 把测试成员加入机器人可见范围；群聊中需要 **@机器人** 才会收到消息。
4. 同一机器人同一时间只允许一条长连接，请勿让多个 DSH 实例同时使用同一套凭据。

## 凭据

**不要把 Secret 写入工作区仓库。** 推荐放在 DSH 配置目录：

```
$DSH_HOME/wecom/credentials.json
```

```json
{
  "botId": "你的 BotId",
  "secret": "你的 Secret"
}
```

解析优先级：插件配置 `bot.botId` / `bot.secret` → 环境变量 `WECOM_BOT_ID` / `WECOM_BOT_SECRET` → 凭据文件。默认凭据文件路径为 `$DSH_HOME/wecom/credentials.json`，可用 `credentialsFile` 覆盖。

修改凭据后需要重启 DSH 或禁用/启用插件才会重新连接。

> 联调完成后建议到企业微信后台重置一次 Secret（它可能出现在聊天记录或日志里）。

## 本地配置（免改 profile）

除 profile 的 loader 配置外，插件还会读取一个本机 JSON 覆盖文件：

```
$DSH_HOME/wecom/config.json
```

```json
{
  "inbound": {
    "workspace": "C:\\Users\\butcher\\Desktop\\工作项目\\dsh-wecom-workspace"
  }
}
```

优先级：loader 配置行 > 本地 config.json > 内置默认值。适合放工作区路径这类**非敏感**本机设置；Secret 仍只放 `credentials.json`。通过设置页表单保存会立即生效；手工编辑该文件后需重启 DSH 或禁用/启用插件。

## 界面配置（设置页表单）

DSH 设置 → **企业微信**。顶部是一行紧凑状态条（连接状态、工作区、BotId、会话数、收发计数），下方是单列配置表单，每个配置项一行、按类型分组：

- **机器人连接**：BotId、Secret（按你的要求**明文显示**；只写入本机 `credentials.json`，不会上传）。
- **入站与工作区**：入站工作区（**下拉选择 DSH 已有工作区**，不填绝对路径）、权限预设、审批策略、附件大小上限、文件与文本合并窗口。
- **快捷指令**：启用开关，以及「新对话 / 停止 / 状态 / 帮助」四组关键词（逗号或换行分隔），详见下方“快捷指令”。
- **回复与主动发送**：自动回传最终回答、处理中提示文案、模型等待超时、允许发送工作区外文件、**自动回传本轮生成的文件（hook）及其识别范围**。
- **通知、卡片与其他**：回合完成/出错通知、模板卡片开关、单聊欢迎语、日志级别。

保存写入 `$DSH_HOME/wecom/config.json`，Secret 单独写入 `credentials.json`；权限预设（仅影响新建会话）、快捷指令、回复、通知、日志级别即时生效；BotId/Secret/WebSocket 地址变更会自动重启连接。Host 使用以下路由：

- `GET /dsh-wecom/config`：表单数据（含明文 Secret 与工作区列表）
- `POST /dsh-wecom/config`：必须带 `content-type: application/json` 与 `x-dsh-wecom-ui: 1`，并限制同源 Origin，避免跨站请求篡改本机配置。

## 快捷指令

在企微聊天里发送配置的关键词即可触发（默认值）：

| 指令 | 默认关键词 | 行为 |
|---|---|---|
| 新对话 | `新对话` / `/new` / `新会话` | 结束当前绑定（取消运行中任务），下一条消息创建新的 DSH 会话 |
| 停止 | `停止` / `/stop` / `停止任务` | 取消该企微会话对应的运行中 DSH 任务 |
| 状态 | `状态` / `/status` | 回复连接、工作区、会话映射与计数摘要 |
| 帮助 | `帮助` / `/help` | 列出当前配置的关键词 |

关键词可在设置页「快捷指令」分组中修改；指令回复内容也可在 `commands.<action>.reply` 中配置（留空使用默认文案）。

## 工作区

- `inbound.workspace` 显式配置时使用该目录；设置页用**下拉框**选择当前 DSH 已有工作区。
- 留空时自动选择 **最近更新过的 DSH 工作区**（`workspaceRegistry` 中 `updatedAt` 最新且目录存在者）；仍无法确定时退回 DSH 默认目录。
- 入站会话创建前会自动把该目录注册为 DSH 工作区，便于在侧边栏找到对应会话。
- 附件保存在 `<workspace>/wecom-inbox/<日期>/`。

## 安装（其他人）

### 方式一：插件市场索引（推荐）

1. DSH 插件页 → **实验性插件** → 启用 **自定义插件索引**；
2. 插件页 → **发现** → 添加索引源：
   ```
   https://raw.githubusercontent.com/Butcher-hub/dsh-im-wecom/main/index.json
   ```
3. 找到「企业微信智能机器人桥接」→ 安装；
4. 刷新 DSH Web 页面；如果 Host 提示需要重启，请重启 DSH。

### 方式二：直接按 Git commit 安装

在 DSH 会话里安装（需要管理员权限/审批）：

```
plugin_manager install_bundle target="git+https://github.com/Butcher-hub/dsh-im-wecom.git#d3057b391e07cadd915b31f137dfe0a3e472d77d"
```

### 方式三：本地目录（开发者）

```
plugin_manager install_bundle target="C:\path\to\dsh-im-wecom"
```

安装会安装依赖 `@wecom/aibot-node-sdk`。安装完成后在 **设置 → 企业微信** 填 BotId / Secret 即可使用；Secret 只写入本机 `$DSH_HOME/wecom/credentials.json`。

## 更新

插件市场**不支持原地升级**：发现页会显示 `update-available`，但仍需先卸载再安装新版本。

维护者发布新版本：

1. 修改代码，并把 `package.json` 的 `version` bump 到新版本（如 `0.3.1`）；
2. commit + push，记录新的 commit SHA；
3. 更新仓库根目录的 `index.json`：
   - `versions` 增加新版本条目；
   - 填新的 `version`、`publishTimestamp`（Unix 秒）和 `source.commit`（新 SHA）；
   - `engines.dsh` 保持兼容范围；
4. commit + push `index.json`；
5. 用户先在「已安装」卸载旧版本，再到「发现」安装新版本。

用 Git 方式安装的用户同理：卸载旧 bundle 后，用新 commit 的 target 重新安装。

## 配置

配置写在 profile 的 `cordis.patch.yml`（或在 Plugin Manager 中覆盖 `wecom-bridge` 行），也可以放进上面介绍的 `$DSH_HOME/wecom/config.json`。默认值如下：

```yaml
bot:
  botId: ''                    # 留空走环境变量/凭据文件
  secret: ''
  wsUrl: ''                    # 私有部署才需要覆盖
  maxReconnectAttempts: -1     # -1 = 无限重连
  heartbeatInterval: 30000
credentialsFile: ''            # 默认 $DSH_HOME/wecom/credentials.json
inbound:
  enabled: true
  workspace: ''                # 空 = DSH 当前默认工作区
  inboxDir: 'wecom-inbox'      # 相对 workspace
  scope: 'per-chat'            # per-chat | shared | per-message
  agentPreset: 'cordis'        # 需要 shell/命令执行与 skill 的预设；standard 只有 Office/IM 工具
  permissionPreset: 'workspace-write'
  approval: 'never'            # never = 不弹审批；ask = 保留审批
  model: { provider: '', model: '' }   # 空 = DSH 默认模型
  pendingAckText: '文件已收到，请发送你的问题。'  # 附件暂存后的提示
  mergeWindowMs: 800            # 文件+文字合并窗口；0 = 不合并（逐条处理）
  maxFileBytes: 52428800       # 50MB
  maxTextChars: 100000
reply:
  auto: true
  ackText: '已收到，正在处理…'
  emptyText: '（处理完成，但模型没有返回文本）'
  errorPrefix: '处理失败：'
  maxBytes: 20000              # 企微 Markdown 上限 20480
  turnTimeoutMs: 600000        # 预计等待；90%（且不超过 9 分钟）时关流并提醒转后台
  slowNoticeText: '这个任务比较耗时，我先转到后台继续处理，完成后把结果发给你。'
  progressIntervalMs: 0        # 0 = 不限最小间隔（实时）
  progressMaxMessages: 0       # 0 = 不限制更新次数
  progressPrefix: '🤪 疯狂处理中'  # 进度气泡前缀，可自定义
outbound:
  defaultChatId: ''
  allowOutsideWorkspace: false
  maxUploadBytes: 52428800
  autoSendFiles: true          # 自动回传本轮生成/修改的文件（hook，不依赖模型调用工具）
  autoSendScan: 'inbox'        # inbox | workspace | none：自动识别范围
  autoSendExtensions:          # 自动识别时视为附件的扩展名（大小写/点号会自动归一化）
    ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'rtf',
     'odt', 'ods', 'odp', 'txt', 'md',
     'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg',
     'zip', '7z', 'rar', 'tar', 'gz',
     'mp3', 'm4a', 'wav', 'mp4', 'mov']
  autoSendMaxFiles: 10         # 单轮自动回传上限
notify:
  enabled: false
  chatId: ''                   # 空 = 最近活跃群
  onError: true
  onCompleted: false
  scope: 'non-bridge'          # non-bridge | all
  includeSummary: true
cards:
  enabled: true
  ttlMs: 86400000
commands:
  enabled: true
  newSession: { keywords: ['新对话', '/new', '新会话'], reply: '已开始新对话，下一条消息会创建新的 DSH 会话。' }
  stop: { keywords: ['停止', '/stop', '停止任务'], reply: '已停止当前任务。' }
  status: { keywords: ['状态', '/status'], reply: '' }
  help: { keywords: ['帮助', '/help'], reply: '' }
welcomeText: ''                # 非空时，用户首次进入单聊会收到欢迎语
status:
  enabled: true
  recentLimit: 20
log:
  level: 'info'                # debug | info | warn | error
```

## 接收范围

不限制用户或群：机器人可见范围内的任何成员、任意群聊都可以触发；单聊回复给发送者，群聊回复到该群（群聊需 @机器人 才会收到）。`wecom_status` 工具和状态面板会显示脱敏后的最近会话。

### 文件与文字合并（同一输入框一起发送）

企微允许把文件和文字放在**同一个输入框**里一次发送，但客户端实际会拆成两条消息（文件消息 + 文本消息，顺序不固定）。插件用**合并窗口**兼容这个场景：

- 同一聊天的入站消息在 `inbound.mergeWindowMs`（默认 **800ms**）窗口内视为一批，整批作为**一轮**处理；顺序无关：文件先到或文字先到都会合并。附件下载尚未完成时窗口会顺带等它落盘。
- 有文字时立即回一条 `reply.ackText`（默认“已收到，正在处理…”），窗口结束后用**同一条流式气泡**给出最终回答；**不会再出现“文件已收到”的暂存提示**。
- 一批里可以有多个附件，按到达顺序每行一个 `@[文件名](相对路径)` 附在问句后面。
- 只发文件、窗口结束后仍没有文字：附件保存到 `<workspace>/wecom-inbox/<日期>/` 并**暂存**，回复 `pendingAckText`，不创建会话、不调用模型。
- `inbound.mergeWindowMs: 0` 关闭合并窗口（不再等待，基本回到“一条消息一轮”的旧行为）；文件上传很慢、两条消息间隔超过窗口时，可适当调大（如 1500–3000ms），代价是纯文本消息也会多等这一小段时间。快捷指令（新对话/停止/状态/帮助）不受窗口影响，仍然立即执行；「新对话」「停止」会丢弃窗口内尚未处理的消息。

随后发送文本（或语音转写）时：文本作为问句，与暂存附件一起提交；交给模型的 prompt 是问句后每个附件一行，以 `@[文件名](相对路径)` 形式标记：
```
将这个文档转为pdf
@[xxx.docx](wecom-inbox/2026-11-26/xxx.docx)
@[yyy.pdf](wecom-inbox/2026-11-26/yyy.pdf)
```
不含聊天来源、附件说明等包装文本。

- 暂存在 30 分钟内有效，多个文件会累积；只有第一个文件会收到“文件已收到”提示。
- 图文混排消息本身带文本时直接作为问句处理，不再暂存。
- “新对话”指令会同时清空暂存附件。

### 消息气泡与附件顺序

- 进度更新写回**同一个流式气泡**：`🤪 疯狂处理中 00:30 · 调用 web_fetch`。更新是**实时事件驱动**的：工具调用/结果、步骤变化，以及模型的 reasoning/text/tool-call 流式 chunk 都会立即刷新气泡。默认不限最小间隔、不限次数（`reply.progressIntervalMs: 0` / `reply.progressMaxMessages: 0`）；写入会按企微串行 ack 排队并把最新状态合并，避免多帧同时发送。企微客户端对流式中间内容的渲染不稳定，可能只显示首帧或最终内容；但最终答案一定会替换该气泡。
- 任务完成时用完整回答正文替换该气泡；随后自动发送本轮产生的附件，**等正文更新之后再发**，保证“先文字、后附件”的顺序。附件由**回合结束时的自动收集 hook** 决定（见下方“文件怎么回到企微”）：本轮新写入/修改的收件箱文件、回答中链接的文件、`present` 的交付物，以及 Agent 显式调用 `wecom_send_file` 排队的文件（同一文件只发一次）。
- 如果流式气泡已因长任务提前关闭，正文和附件改用主动消息发送补发。

### 耗时任务（后台继续 + 主动提醒）

- 从消息交给 DSH 会话开始计时，到 `reply.turnTimeoutMs` 的 90% 或 **9 分钟**（企微流式气泡约 10 分钟过期，取较早者）时，插件会**用提醒文案关闭当前气泡**（`finish=true`），默认文案“这个任务比较耗时，我先转到后台继续处理，完成后把结果发给你。”，同时停止进度消息。
- 提醒只发一次；**没有硬超时、不会判失败**，任务继续在后台跑，完成后把正文和附件用主动消息补发。超长任务可放心跑。
- 等待期间可以发「停止」取消该 DSH 任务，或发「新对话」换新会话。

### 会话映射

- `per-chat`（默认）：一个企微单聊/群聊 ↔ 一个 DSH 会话。
- `shared`：所有企微会话共用一个 DSH 会话。
- `per-message`：每条消息新建会话（不常用）。

映射持久化在 `$DSH_HOME/wecom/state.json`，重启后仍会尝试恢复原 DSH 会话。

## Agent 工具

| 工具 | 用途 |
| --- | --- |
| `wecom_status` | 查看连接状态、脱敏 BotId、工作区/收件箱、会话数、计数、最近事件。 |
| `wecom_send_message` | 发送 Markdown/文本到指定 `chat_id`；不传时优先当前会话绑定的企微会话，再退回 `outbound.defaultChatId`。 |
| `wecom_send_file` | 发送工作区内的文件/图片；默认限制在工作区内，单文件 ≤ 50MB。 |
| `wecom_send_card` | 发送模板卡片与按钮；按钮可配置 `prompt`，点击后注入绑定会话。 |

入站回合的最终回答会自动发回来源会话，因此通常不需要再调用 `wecom_send_message` 发送同一段文本。

**文件怎么回到企微**：企微入站回合的附件回传由插件在回合结束时**自动完成（hook）**，不需要模型主动调用任何工具：

1. **本轮生成/修改的文件**：回合开始后新写入或修改过的文件（默认只扫描 `<workspace>/wecom-inbox`，可改为整个工作区），符合 `outbound.autoSendExtensions`、≤ `outbound.maxUploadBytes` 的都会在正文之后作为附件发出；
2. **回答里链接的文件**：最终回答中 `[名称](相对路径)` 形式的链接，若文件是本轮写的、或 30 分钟内生成/修改的（例如“把刚才的 PDF 再发我一次”），也会自动发送；用户上传的输入附件永远不会被回传；
3. **`present` 的交付物**：模型用 `present` 发布到 DSH 交付区的文件同样自动转发（企微用户看不到 DSH 的交付物卡片）。

同一文件只发一次；单轮最多 `outbound.autoSendMaxFiles` 个；`outbound.autoSendFiles: false` 可整体关闭，`autoSendScan: 'none'` 只保留链接/`present` 两种显式来源。显式调用 `wecom_send_file` 依然可用（会去重），适合提前发送或发到别的会话。用户自己上传的输入附件（回合前落盘）不会被回传。

示例提示词：

> 把这个会话的 `wecom-inbox/2026-11-25/xxx.pdf` 总结成 5 条要点，然后用 wecom_send_file 把摘要文件发回给我。

## 通知

```yaml
notify:
  enabled: true
  chatId: 'wrxxxxxxxx'   # 目标群/人；留空则用最近活跃群
  onError: true
  onCompleted: true
  scope: 'non-bridge'    # 只通知不是由企微入站触发的会话，避免重复回复
```

## 状态面板

DSH 设置 → **企业微信**：

- 连接阶段、BotId 脱敏、工作区、收件箱
- 会话映射数、收发/文件计数
- 最近 20 条收发事件（ID 已脱敏）
- 最近错误

面板通过 Host 的只读 `GET /dsh-wecom/status` 获取数据，每 5 秒刷新；不返回 secret，也不提供写操作。

## 安全说明

- 凭据只存 `$DSH_HOME/wecom/credentials.json`；不会写入工作区、包、日志或状态接口。
- 入站内容来自 IM，视为不可信输入。默认 `permissionPreset: workspace-write` + `approval: never`，把影响面限制在工作区内；如需更严格可改 `permissionPreset: 'read-only'`，或把 `approval` 设为 `ask`（但无人值守时审批会挂起）。
- `wecom_send_file` 默认只能读取工作区内的文件；符号链接会被 realpath 检查拦截。
- 模板卡片按钮仅记录选择/注入提示词，**不代替 DSH 的审批**；不要用它做授权确认。
- 单实例：同一机器人只能有一条长连接。

## 排错

| 现象 | 排查 |
| --- | --- |
| 工具报“连接未就绪” | 检查凭据文件存在且 BotId/Secret 正确；看状态面板的连接阶段与最近错误。 |
| 面板显示“无法读取状态” | 确认插件已启用、Host 已加载；路由是 `GET /dsh-wecom/status`。 |
| 企微发消息无反应 | 群聊必须 @机器人；确认机器人可见范围；查看状态面板的最近错误。 |
| 回复很慢 | 回合执行时间由模型和工具决定；`reply.turnTimeoutMs` 控制等待上限。 |
| 文件和文字一起发却先收到“文件已收到” | 两条消息间隔超过 `inbound.mergeWindowMs`（默认 800ms）；调大该值后重启/热重载，或分开发送。 |
| 文件没有落盘 | 检查 `maxFileBytes`、工作区写权限和日志中的下载错误。 |
| 回答里说生成了文件，企微却没收到附件 | 回传是回合结束时的自动 hook：检查文件是否在本轮写入（回合前就存在的输入不会回传）、是否在自动识别范围（默认 `wecom-inbox`，可改 `outbound.autoSendScan`）、扩展名是否在 `autoSendExtensions`、是否超过 `outbound.maxUploadBytes`/`autoSendMaxFiles`；看日志里的“本轮附件已排队”/“发送附件”记录。 |
| 卡片点击提示失效 | 卡片注册表在内存，重启后旧卡片失效；TTL 由 `cards.ttlMs` 控制。 |
| 回复重复 | 关闭 `notify.onCompleted`，或把 `notify.scope` 保持 `non-bridge`。 |

## 开发与测试

### Host 代码热重载（开发模式）

插件由 `index.js`（supervisor）与 `lib/host.js`（可重载运行时）组成。配置好开发源目录后，修改 Host 代码不再需要重启 DSH：

1. 在 `$DSH_HOME/wecom/config.json` 中配置源目录（本机开发时指向本仓库）：
   ```json
   { "dev": { "source": "C:\\Users\\butcher\\Desktop\\工作项目\\dsh-im-wecom" } }
   ```
2. 本插件安装并重启 DSH 一次（装载 supervisor）。
3. 之后修改 `lib/*.js`，在 **设置 → 企业微信 → 插件配置** 点「**重新加载插件代码**」（或 `POST /dsh-wecom/reload-code`，需带 `content-type: application/json` 与 `x-dsh-wecom-ui: 1`）。
4. supervisor 会把 `dev.source/lib` 复制到 `$DSH_HOME/wecom/runtime/<generation>/`，以 cache-busting URL 重新导入 `lib/host.js`，卸载旧运行时（工具、路由、WebSocket 连接）并启动新运行时；保留最近 3 个运行时代次。重载失败会尝试恢复旧运行时，错误显示在设置页。

边界：supervisor（`index.js` / `lib/runtime-store.js`）变更、以及 Client（`client.js`）变更仍需重新安装并重启/刷新页面；热重载适用于 `lib/*.js` 里的 Host 业务代码。

### 命令

```powershell
# 语法检查
node --check index.js
node --check client.js
Get-ChildItem lib,test -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }

# 单元测试（沙箱内 node --test 会 spawn 子进程失败，逐文件运行等价）
Get-ChildItem test\*.test.js | ForEach-Object { node $_.FullName }
```

测试覆盖：配置/凭据解析、路径安全与文件名、状态持久化、入站消息/附件/去重/快捷指令/卡片、工具调用、状态脱敏、配置表单、运行时代次复制。

## 限制（当前版本）

- 只支持智能机器人 WebSocket 通道；未实现群机器人 Webhook 与自建应用回调。
- 未实现把 DSH 审批请求转发到企微（卡片按钮不代表审批通过）。
- 卡片按钮点击会更新卡片并把 `prompt` 注入绑定会话；该会话随后产生的回答**不会自动回传企微**（需要时由会话内 Agent 调用 `wecom_send_message` 主动回传）。
- 自动回传 hook 只覆盖“企微入站回合内、本轮写出”的文件；回合之外（其他 DSH 会话、子 Agent、历史文件）不会被自动转发。
- 默认不把图片/文件作为模型原生 attachment 块注入，而是落盘 + 在提示词中给出工作区相对路径，避免非视觉模型不兼容。
- 语音依赖企微已转写的文本；语音/视频原文件不做额外保存（视频按文件保存）。
- 评论、会话存档、通讯录查询不在范围内。
- 状态面板的视觉效果、卡片按钮实际点击、群聊 @ 消息需在真实客户端人工确认。
