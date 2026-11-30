/**
 * Client half: a "企业微信" section inside DSH Settings.
 *
 * Top: live status polled from GET /dsh-wecom/status.
 * Bottom: a form for the local plugin config (GET/POST /dsh-wecom/config) plus
 * manual reconnection (POST /dsh-wecom/reconnect). The secret is shown in plain
 * text by default (product decision) with a show/hide toggle; it is only ever
 * persisted to credentials.json, never to config.json.
 */
window.__ModuleLoader__.load({
  id: '@butcher-hub/dsh-wecom',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const STRINGS = {
      zh: {
        nav: '企业微信',
        title: '企业微信机器人',
        subtitle: '智能机器人 WebSocket · 状态与配置',
        loading: '正在读取状态…',
        unavailable: '无法读取状态',
        hint: '状态接口不可用：请确认企业微信插件已启用且 Host 已加载。',
        connected: '已连接',
        connecting: '连接中',
        reconnecting: '重连中',
        unconfigured: '未配置',
        error: '异常',
        closed: '已关闭',
        bot: '机器人',
        workspace: '工作区',
        inbox: '收件箱',
        chats: '会话映射',
        counters: '收发计数',
        countersValue: '收 {received} · 回 {replied} · 失败 {failed}',
        files: '文件',
        filesValue: '接收 {filesIn} · 发送 {filesOut}',
        recent: '最近消息',
        recentCount: '最近消息（{n}）',
        statusBot: '机器人 {id}',
        statusWorkspace: '工作区 {name}',
        statusChats: '会话 {n}',
        statusCounters: '收 {in} · 回 {out}',
        statusRuntime: '处理 {active} · 排队 {queued}',
        empty: '暂无消息',
        lastError: '最近错误',
        sendError: '最近发送失败',
        inbound: '收',
        outbound: '发',
        system: '系统',
        footer: '保存即生效；凭据变更自动重连。',
        formTitle: '配置',
        formSubtitle: '写入本机 DSH 配置目录，不修改工作区文件。',
        quickstartTitle: '三步接入企业微信',
        quickstartStep1: '在企业微信管理后台（应用管理 → 智能机器人）创建机器人，复制 BotId 与 Secret。',
        quickstartStep2: '把 BotId 与 Secret 填入下方「机器人连接」，点「保存并连接」。',
        quickstartStep3: '点「测试连接」，看到「连接成功」即表示机器人已在线。',
        quickstartLink: '打开企业微信开发者文档 ↗',
        advancedSection: '更多配置（入站、快捷指令、回复、通知）',
        secretConfigured: '已保存（来源：{source}）',
        secretMissing: '尚未保存 Secret',
        secretPlaceholder: '粘贴企业微信机器人 Secret',
        secretHint: '按你的要求明文显示；只写入本机 credentials.json，不会上传。',
        showSecret: '显示',
        hideSecret: '隐藏',
        srcConfig: '插件配置',
        srcEnv: '环境变量',
        srcFile: '本地凭据文件',
        srcNone: '未配置',
        credentialSourceBadge: '凭据来源：{source}',
        save: '保存配置',
        saveAndConnect: '保存并连接',
        saving: '保存中…',
        reset: '撤销修改',
        reread: '重新读取',
        unsavedChip: '有未保存修改',
        saveOk: '已保存并生效',
        saveOkRestart: '已保存，连接已重启',
        saveOverridden: '已保存，但以下设置被更高优先级配置覆盖：{fields}',
        saveApplyFailed: '已保存，但应用失败',
        fieldSeparator: '、',
        saveFailed: '保存失败',
        saveBlocked: '有字段未填好，请先修正标红项',
        errTimeout: '请输入 10–86400 之间的秒数',
        errMaxFileMB: '请输入 1–500 之间的数字',
        errMergeWindow: '请输入 0–10000 之间的毫秒数',
        testConnection: '测试连接',
        testingConnection: '正在测试连接…',
        testOk: '连接成功',
        testFailed: '连接失败：{error}',
        testTimeout: '连接超时，请检查网络或凭据后重试',
        reconnectBtn: '重新连接',
        reconnectingBtn: '重连中…',
        reloadCode: '重新加载插件代码',
        reloadingCode: '正在重新加载…',
        reloadOk: 'Host 代码已重新加载，连接将自动重连',
        reloadFailed: '重载失败',
        devHint: '开发模式：修改 Host 代码（lib/*.js）后点“重新加载插件代码”即可生效；Client UI 改动仍需刷新页面。',
        loadFailed: '读取配置失败',
        noPaths: '（尚未确定）',
        fieldBotId: 'BotId',
        fieldSecret: 'Secret',
        fieldWsUrl: 'WebSocket 地址（私有部署才需要）',
        sectionConnection: '机器人连接',
        sectionInbound: '入站与工作区',
        sectionCommands: '快捷指令',
        sectionReply: '回复与主动发送',
        sectionNotify: '通知、卡片与其他',
        fieldWorkspace: '入站工作区',
        workspaceDefault: '（DSH 默认工作区）',
        fieldCommandsEnabled: '启用快捷指令',
        fieldCmdNew: '“新对话”关键词（逗号或换行分隔）',
        fieldCmdStop: '“停止”关键词',
        fieldCmdStatus: '“状态”关键词',
        fieldCmdHelp: '“帮助”关键词',
        fieldCmdWorkspace: '“工作区”关键词（发送后回一张工作区选择卡片）',
        commandsHint: '在企微聊天中发送任一关键词即可触发；“新对话”会结束当前绑定，下一条消息创建新的 DSH 会话。',
        fieldPermission: '新建会话权限预设',
        fieldApproval: '审批策略',
        fieldAgentPreset: 'Agent 预设（空 = DSH 默认）',
        fieldMaxFileMB: '入站附件上限（MB）',
        fieldMergeWindow: '文件与文本合并窗口（毫秒，0=不合并）',
        fieldAutoReply: '自动把最终回答回传企微',
        fieldAckText: '处理中提示文案',
        fieldProgressPrefix: '进度气泡前缀',
        fieldTimeout: '等待模型超时（秒）',
        fieldDefaultChat: '默认发送目标（userid/chatid）',
        fieldOutside: '允许发送工作区外的文件',
        fieldAutoSendFiles: '自动回传本轮生成的文件（hook）',
        fieldAutoSendScan: '自动识别范围',
        scanInbox: '仅收件箱 wecom-inbox（推荐）',
        scanWorkspace: '整个工作区',
        scanNone: '仅显式交付（present / wecom_send_file）',
        autoSendHint: '开启后，本轮新写入/修改的收件箱文件、回答里链接的文件、present 的交付物都会在正文之后自动作为附件发回企微，不需要模型调用工具。',
        fieldNotify: '启用回合完成/出错通知',
        fieldNotifyChat: '通知目标（userid/chatid，留空=最近群）',
        fieldNotifyCompleted: '回合完成时通知',
        fieldNotifyError: '消息处理出错时通知',
        fieldCards: '启用模板卡片',
        fieldWelcome: '单聊欢迎语（留空关闭）',
        fieldLogLevel: '日志级别',
        evReplied: '已回复',
        evFailed: '失败',
        evPending: '处理中',
        evSlow: '较慢',
        evUnsupported: '不支持',
        evOk: '正常',
        noWorkspace: '（未选择）',
      },
      en: {
        nav: 'WeCom',
        title: 'WeCom bot bridge',
        subtitle: 'Smart-robot WebSocket · status and settings',
        loading: 'Loading status…',
        unavailable: 'Status unavailable',
        hint: 'The status route is unavailable. Check that the WeCom plugin is enabled and the Host loaded.',
        connected: 'Connected',
        connecting: 'Connecting',
        reconnecting: 'Reconnecting',
        unconfigured: 'Not configured',
        error: 'Error',
        closed: 'Closed',
        bot: 'Bot',
        workspace: 'Workspace',
        inbox: 'Inbox',
        chats: 'Chat sessions',
        counters: 'Messages',
        countersValue: 'in {received} · out {replied} · failed {failed}',
        files: 'Files',
        filesValue: 'received {filesIn} · sent {filesOut}',
        recent: 'Recent events',
        recentCount: 'Recent events ({n})',
        statusBot: 'Bot {id}',
        statusWorkspace: 'Workspace {name}',
        statusChats: 'Chats {n}',
        statusCounters: 'in {in} · out {out}',
        statusRuntime: 'running {active} · queued {queued}',
        empty: 'No messages yet',
        lastError: 'Last error',
        sendError: 'Last send error',
        inbound: 'in',
        outbound: 'out',
        system: 'sys',
        footer: 'Saves apply immediately; credential changes reconnect.',
        formTitle: 'Configuration',
        formSubtitle: 'Written to the local DSH config directory, never to the workspace.',
        quickstartTitle: 'Connect WeCom in three steps',
        quickstartStep1: 'Create a bot in the WeCom admin console (App management → Smart robot) and copy its BotId and Secret.',
        quickstartStep2: 'Paste BotId and Secret into "Connection" below, then click "Save and connect".',
        quickstartStep3: 'Click "Test connection"; "Connected" means the bot is online.',
        quickstartLink: 'Open the WeCom developer docs ↗',
        advancedSection: 'More settings (inbound, commands, replies, notifications)',
        secretConfigured: 'Stored (source: {source})',
        secretMissing: 'No secret stored yet',
        secretPlaceholder: 'Paste the WeCom bot Secret',
        secretHint: 'Shown in plain text as requested; written only to local credentials.json and never uploaded.',
        showSecret: 'Show',
        hideSecret: 'Hide',
        srcConfig: 'plugin config',
        srcEnv: 'environment variables',
        srcFile: 'local credentials file',
        srcNone: 'not configured',
        credentialSourceBadge: 'Credentials from: {source}',
        save: 'Save settings',
        saveAndConnect: 'Save and connect',
        saving: 'Saving…',
        reset: 'Revert changes',
        reread: 'Reload from host',
        unsavedChip: 'Unsaved changes',
        saveOk: 'Saved and applied',
        saveOkRestart: 'Saved; connection restarted',
        saveOverridden: 'Saved, but these settings are overridden by higher-priority config: {fields}',
        saveApplyFailed: 'Saved, but applying it failed',
        fieldSeparator: ', ',
        saveFailed: 'Save failed',
        saveBlocked: 'Some fields are invalid; fix the highlighted ones first',
        errTimeout: 'Enter a number of seconds between 10 and 86400',
        errMaxFileMB: 'Enter a number between 1 and 500',
        errMergeWindow: 'Enter a number of milliseconds between 0 and 10000',
        testConnection: 'Test connection',
        testingConnection: 'Testing connection…',
        testOk: 'Connected',
        testFailed: 'Connection failed: {error}',
        testTimeout: 'Connection timed out; check the network or credentials and retry',
        reconnectBtn: 'Reconnect',
        reconnectingBtn: 'Reconnecting…',
        reloadCode: 'Reload plugin code',
        reloadingCode: 'Reloading…',
        reloadOk: 'Host code reloaded; the connection will restart',
        reloadFailed: 'Reload failed',
        devHint: 'Dev mode: after editing Host code (lib/*.js), click "Reload plugin code"; Client UI changes still need a page refresh.',
        loadFailed: 'Failed to load settings',
        noPaths: '(not resolved yet)',
        fieldBotId: 'BotId',
        fieldSecret: 'Secret',
        fieldWsUrl: 'WebSocket URL (private deployments only)',
        sectionConnection: 'Connection',
        sectionInbound: 'Inbound and workspace',
        sectionCommands: 'Quick commands',
        sectionReply: 'Replies and sending',
        sectionNotify: 'Notifications, cards and more',
        fieldWorkspace: 'Inbound workspace',
        workspaceDefault: '(DSH default workspace)',
        fieldCommandsEnabled: 'Enable quick commands',
        fieldCmdNew: '"New chat" keywords (comma or newline separated)',
        fieldCmdStop: '"Stop" keywords',
        fieldCmdStatus: '"Status" keywords',
        fieldCmdHelp: '"Help" keywords',
        fieldCmdWorkspace: '"Workspace" keywords (sends a workspace picker card)',
        commandsHint: 'Send any keyword in WeCom to trigger it; "New chat" unbinds the current session so the next message creates a fresh DSH session.',
        fieldPermission: 'Permission preset for new sessions',
        fieldApproval: 'Approval policy',
        fieldAgentPreset: 'Agent preset (empty = DSH default)',
        fieldMaxFileMB: 'Inbound attachment limit (MB)',
        fieldMergeWindow: 'File + text merge window (ms, 0 = off)',
        fieldAutoReply: 'Auto-deliver final answers to WeCom',
        fieldAckText: 'Processing notice text',
        fieldProgressPrefix: 'Progress bubble prefix',
        fieldTimeout: 'Model wait timeout (seconds)',
        fieldDefaultChat: 'Default send target (userid/chatid)',
        fieldOutside: 'Allow sending files outside the workspace',
        fieldAutoSendFiles: 'Auto-send files produced by each turn (hook)',
        fieldAutoSendScan: 'Auto-detect scope',
        scanInbox: 'Inbox wecom-inbox only (recommended)',
        scanWorkspace: 'Whole workspace',
        scanNone: 'Explicit only (present / wecom_send_file)',
        autoSendHint: 'When enabled, files newly written/modified in the inbox, files linked in the answer, and presented deliverables are sent back to WeCom after the final text without the model calling any tool.',
        fieldNotify: 'Enable turn completion/error notices',
        fieldNotifyChat: 'Notice target (userid/chatid; empty = latest group)',
        fieldNotifyCompleted: 'Notify on completion',
        fieldNotifyError: 'Notify on errors',
        fieldCards: 'Enable template cards',
        fieldWelcome: 'Single-chat welcome text (empty = off)',
        fieldLogLevel: 'Log level',
        evReplied: 'replied',
        evFailed: 'failed',
        evPending: 'pending',
        evSlow: 'slow',
        evUnsupported: 'unsupported',
        evOk: 'ok',
        noWorkspace: '(not set)',
      },
    };

    const CSS = `
      .dsh-wecom-root { display: flex; flex-direction: column; gap: 16px; padding: 4px 0 24px; max-width: 720px; width: 100%; box-sizing: border-box; color: var(--dsw-alias-label-primary); font-size: 14px; }
      .dsh-wecom-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .dsh-wecom-title { font-size: 15px; font-weight: 600; margin: 0; }
      .dsh-wecom-sub { margin-top: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-statusbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
      .dsh-wecom-statusbar-action { margin-left: auto; }
      .dsh-wecom-chip { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; border: 0.5px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); font-size: 12px; color: var(--dsw-alias-label-secondary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsh-wecom-chip-warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); }
      .dsh-wecom-details { display: flex; flex-direction: column; gap: 6px; }
      .dsh-wecom-details > summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); list-style: none; display: flex; align-items: center; gap: 6px; }
      .dsh-wecom-details > summary::-webkit-details-marker { display: none; }
      .dsh-wecom-details > summary::before { content: '▸'; color: var(--dsw-alias-label-secondary); font-size: 11px; transition: transform 0.15s ease; }
      .dsh-wecom-details[open] > summary::before { transform: rotate(90deg); }
      .dsh-wecom-advanced > summary { font-size: 13px; }
      .dsh-wecom-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; border: 0.5px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); font-size: 12px; line-height: 18px; }
      .dsh-wecom-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
      .dsh-wecom-dot.ok { background: var(--dsw-alias-state-success-primary); }
      .dsh-wecom-dot.warn { background: var(--dsw-alias-state-warn-primary); }
      .dsh-wecom-dot.error { background: var(--dsw-alias-state-error-primary); }
      .dsh-wecom-button { border: 0.5px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary); border-radius: var(--dsw-radius-md, 8px); padding: 5px 12px; font-size: 13px; cursor: pointer; }
      .dsh-wecom-button:hover { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2, #f5f5f5)); }
      .dsh-wecom-button.primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #ffffff; }
      .dsh-wecom-button:disabled { opacity: 0.6; cursor: default; }
      .dsh-wecom-button:focus-visible, .dsh-wecom-checkbox:focus-visible, .dsh-wecom-quickstart-link:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4d6bfe));
        outline-offset: 2px;
      }
      .dsh-wecom-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
      .dsh-wecom-card { border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, #d9dde3)); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); border-radius: var(--dsw-radius-xl, 12px); padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .dsh-wecom-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-value { font-size: 14px; word-break: break-all; line-height: 20px; }
      .dsh-wecom-error { border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 10px; padding: 10px 12px; font-size: 13px; color: var(--dsw-alias-label-primary); white-space: pre-wrap; word-break: break-word; }
      .dsh-wecom-list { display: flex; flex-direction: column; border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, #d9dde3)); border-radius: var(--dsw-radius-xl, 12px); overflow: hidden; background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); }
      .dsh-wecom-row { display: grid; grid-template-columns: 64px 36px 1fr auto; gap: 10px; align-items: baseline; padding: 8px 12px; border-top: 0.5px solid var(--dsw-alias-border-l2, #ebedf0); font-size: 13px; }
      .dsh-wecom-row:first-child { border-top: none; }
      .dsh-wecom-time { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
      .dsh-wecom-dir { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .dsh-wecom-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsh-wecom-status { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .dsh-wecom-status.failed { color: var(--dsw-alias-state-error-primary); }
      .dsh-wecom-empty { padding: 14px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-footer { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-section { display: flex; flex-direction: column; gap: 8px; }
      .dsh-wecom-section-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .dsh-wecom-quickstart { border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, #d9dde3)); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); border-radius: var(--dsw-radius-xl, 12px); padding: 14px; display: flex; flex-direction: column; gap: 8px; }
      .dsh-wecom-quickstart-title { font-size: 14px; font-weight: 600; }
      .dsh-wecom-quickstart-steps { margin: 0; padding-left: 20px; font-size: 13px; line-height: 22px; }
      .dsh-wecom-quickstart-link { font-size: 13px; color: var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary)); text-decoration: none; }
      .dsh-wecom-quickstart-link:hover { text-decoration: underline; }
      .dsh-wecom-form { display: flex; flex-direction: column; gap: 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, #d9dde3)); border-radius: var(--dsw-radius-xl, 12px); padding: 14px; background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); }
      .dsh-wecom-form-head { display: flex; flex-direction: column; gap: 4px; border-bottom: 0.5px solid var(--dsw-alias-border-l2, #ebedf0); padding-bottom: 10px; }
      .dsh-wecom-form-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .dsh-wecom-form-title { font-size: 14px; font-weight: 600; }
      .dsh-wecom-form-sub { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-form-body { display: flex; flex-direction: column; gap: 16px; padding-top: 10px; }
      .dsh-wecom-form-section { display: flex; flex-direction: column; gap: 10px; }
      .dsh-wecom-form-section-title { font-size: 13px; font-weight: 600; }
      .dsh-wecom-form-rows { display: flex; flex-direction: column; gap: 10px; }
      .dsh-wecom-field { display: grid; grid-template-columns: 180px minmax(0, 1fr); align-items: start; gap: 12px; min-width: 0; }
      .dsh-wecom-field-label { font-size: 12px; color: var(--dsw-alias-label-secondary); padding-top: 8px; }
      .dsh-wecom-field-control { display: flex; flex-direction: column; align-items: stretch; gap: 4px; min-width: 0; }
      .dsh-wecom-field-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }
      .dsh-wecom-field-invalid .dsh-wecom-input, .dsh-wecom-field-invalid .dsh-wecom-select { border-color: var(--dsw-alias-state-error-primary); }
      .dsh-wecom-checkbox { width: 16px; height: 16px; accent-color: var(--dsw-alias-brand-primary); }
      @media (max-width: 560px) { .dsh-wecom-field { grid-template-columns: minmax(0, 1fr); align-items: start; gap: 4px; } .dsh-wecom-field-label { padding-top: 0; } }
      .dsh-wecom-input, .dsh-wecom-select, .dsh-wecom-textarea { border: 1px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary); border-radius: var(--dsw-radius-md, 8px); padding: 7px 10px; font-size: 13px; font-family: inherit; width: 100%; box-sizing: border-box; }
      .dsh-wecom-input:hover, .dsh-wecom-select:hover, .dsh-wecom-textarea:hover { border-color: var(--dsw-alias-border-l4, #c9cdd4); }
      .dsh-wecom-input:focus, .dsh-wecom-select:focus, .dsh-wecom-textarea:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
      .dsh-wecom-textarea { resize: vertical; min-height: 58px; }
      .dsh-wecom-check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
      .dsh-wecom-check input { accent-color: var(--dsw-alias-brand-primary); }
      .dsh-wecom-secret-row { display: flex; align-items: center; gap: 8px; width: 100%; }
      .dsh-wecom-secret-row .dsh-wecom-input { flex: 1 1 auto; }
      .dsh-wecom-form-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; border-top: 0.5px solid var(--dsw-alias-border-l2, #ebedf0); padding-top: 12px; }
      .dsh-wecom-form-actions-inline { border-top: none; padding-top: 4px; }
      .dsh-wecom-feedback { display: flex; flex-direction: column; gap: 4px; min-height: 0; }
      .dsh-wecom-feedback-ok { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); }
      .dsh-wecom-feedback-warn { font-size: 13px; line-height: 20px; color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); }
      .dsh-wecom-feedback-error { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); border-left: 2px solid var(--dsw-alias-state-error-primary); padding-left: 8px; white-space: pre-wrap; word-break: break-word; }
      .dsh-wecom-test-result { font-size: 12px; line-height: 18px; min-height: 0; }
      .dsh-wecom-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 18px; }
      .dsh-wecom-ok { color: var(--dsw-alias-state-success-primary); font-size: 13px; }
      .dsh-wecom-warn { color: var(--dsw-alias-state-warn-label, var(--dsw-alias-label-primary)); font-size: 12px; }
    `;

    let localeService = null;

    function text(key, vars) {
      let active = 'zh';
      try {
        active = localeService?.getLocale?.()?.active ?? 'zh';
      } catch {
        active = 'zh';
      }
      const primary = String(active).toLowerCase().startsWith('zh') ? 'zh' : 'en';
      let value = STRINGS[primary]?.[key] ?? STRINGS.zh[key] ?? key;
      if (vars) {
        for (const [name, replacement] of Object.entries(vars)) {
          value = value.split(`{${name}}`).join(String(replacement));
        }
      }
      return value;
    }

    function phaseMeta(phase) {
      switch (phase) {
        case 'authenticated':
          return { label: text('connected'), tone: 'ok' };
        case 'connecting':
          return { label: text('connecting'), tone: 'warn' };
        case 'reconnecting':
          return { label: text('reconnecting'), tone: 'warn' };
        case 'unconfigured':
          return { label: text('unconfigured'), tone: 'idle' };
        case 'error':
          return { label: text('error'), tone: 'error' };
        case 'closed':
          return { label: text('closed'), tone: 'error' };
        default:
          return { label: String(phase ?? text('unconfigured')), tone: 'idle' };
      }
    }

    function formatTime(value) {
      try {
        return new Date(value).toLocaleTimeString();
      } catch {
        return '';
      }
    }

    function basenameOf(value) {
      if (typeof value !== 'string' || !value) return '';
      const parts = value.split(/[\\/]+/).filter(Boolean);
      return parts[parts.length - 1] ?? value;
    }

    function sleep(ms) {
      return new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    }

    /** Form fields -> i18n label keys, in display order. */
    const FIELD_LABEL_KEYS = {
      botId: 'fieldBotId',
      secret: 'fieldSecret',
      workspace: 'fieldWorkspace',
      permissionPreset: 'fieldPermission',
      approval: 'fieldApproval',
      maxFileMB: 'fieldMaxFileMB',
      mergeWindowMs: 'fieldMergeWindow',
      commandsEnabled: 'fieldCommandsEnabled',
      cmdNew: 'fieldCmdNew',
      cmdStop: 'fieldCmdStop',
      cmdStatus: 'fieldCmdStatus',
      cmdHelp: 'fieldCmdHelp',
      cmdWorkspace: 'fieldCmdWorkspace',
      autoReply: 'fieldAutoReply',
      ackText: 'fieldAckText',
      progressPrefix: 'fieldProgressPrefix',
      turnTimeoutSec: 'fieldTimeout',
      allowOutsideWorkspace: 'fieldOutside',
      autoSendFiles: 'fieldAutoSendFiles',
      autoSendScan: 'fieldAutoSendScan',
      notifyEnabled: 'fieldNotify',
      notifyOnCompleted: 'fieldNotifyCompleted',
      notifyOnError: 'fieldNotifyError',
      cardsEnabled: 'fieldCards',
      welcomeText: 'fieldWelcome',
      logLevel: 'fieldLogLevel',
    };

    function labelOfField(fieldKey) {
      const labelKey = FIELD_LABEL_KEYS[fieldKey];
      return labelKey ? text(labelKey) : String(fieldKey);
    }

    function credentialSourceLabel(source) {
      switch (source) {
        case 'config':
          return text('srcConfig');
        case 'env':
          return text('srcEnv');
        case 'file':
          return text('srcFile');
        default:
          return text('srcNone');
      }
    }

    function eventStatusLabel(status) {
      switch (status) {
        case 'replied':
          return text('evReplied');
        case 'failed':
          return text('evFailed');
        case 'pending':
          return text('evPending');
        case 'slow':
          return text('evSlow');
        case 'unsupported':
          return text('evUnsupported');
        case 'ok':
          return text('evOk');
        default:
          return typeof status === 'string' && status ? status : '-';
      }
    }

    /** Collapse comma/newline separated keyword text into one canonical string. */
    function normalizeKeywords(value) {
      const list = Array.isArray(value)
        ? value
        : String(value ?? '').split(/[\n,，;；]+/);
      return list.map((item) => String(item).trim()).filter(Boolean).join(', ');
    }

    function formFromView(view) {
      const config = view?.config ?? {};
      const inbound = config.inbound ?? {};
      const reply = config.reply ?? {};
      const outbound = config.outbound ?? {};
      const notify = config.notify ?? {};
      const cards = config.cards ?? {};
      const commands = config.commands ?? {};
      return {
        botId: view?.botId ?? '',
        secret: view?.secret ?? '',
        workspace: inbound.workspace ?? '',
        permissionPreset: inbound.permissionPreset ?? 'workspace-write',
        approval: inbound.approval ?? 'never',
        maxFileMB: Math.max(1, Math.round((inbound.maxFileBytes ?? 52428800) / 1048576)),
        mergeWindowMs: Number(inbound.mergeWindowMs ?? 800),
        commandsEnabled: commands.enabled !== false,
        cmdNew: normalizeKeywords(commands.newSession?.keywords),
        cmdStop: normalizeKeywords(commands.stop?.keywords),
        cmdStatus: normalizeKeywords(commands.status?.keywords),
        cmdHelp: normalizeKeywords(commands.help?.keywords),
        cmdWorkspace: normalizeKeywords(commands.workspace?.keywords),
        autoReply: reply.auto !== false,
        ackText: reply.ackText ?? '',
        progressPrefix: reply.progressPrefix ?? '🤪 疯狂处理中',
        turnTimeoutSec: Math.max(1, Math.round((reply.turnTimeoutMs ?? 600000) / 1000)),
        allowOutsideWorkspace: Boolean(outbound.allowOutsideWorkspace),
        autoSendFiles: outbound.autoSendFiles !== false,
        autoSendScan: outbound.autoSendScan ?? 'inbox',
        notifyEnabled: Boolean(notify.enabled),
        notifyOnError: notify.onError !== false,
        notifyOnCompleted: Boolean(notify.onCompleted),
        cardsEnabled: cards.enabled !== false,
        welcomeText: config.welcomeText ?? '',
        logLevel: config.log?.level ?? 'info',
      };
    }

    /** Parse a numeric form value; empty/whitespace is invalid, never 0. */
    function finiteNumber(value) {
      const textValue = String(value ?? '').trim();
      if (!textValue) return undefined;
      const number = Number(textValue);
      return Number.isFinite(number) ? number : undefined;
    }

    /**
     * Build the config patch submitted to POST /dsh-wecom/config.
     * Numeric fields are always validated first; an invalid one is omitted
     * instead of being silently rewritten to the minimum (the old bug that
     * turned a cleared timeout into 1 second).
     */
    function patchFromForm(form) {
      const timeoutSec = finiteNumber(form.turnTimeoutSec);
      const maxFileMB = finiteNumber(form.maxFileMB);
      const mergeWindowMs = finiteNumber(form.mergeWindowMs);
      return {
        bot: {
          botId: form.botId,
          secret: form.secret,
        },
        inbound: {
          workspace: form.workspace,
          permissionPreset: form.permissionPreset,
          approval: form.approval,
          maxFileBytes: maxFileMB === undefined ? undefined : Math.round(maxFileMB * 1048576),
          mergeWindowMs: mergeWindowMs === undefined ? undefined : Math.trunc(mergeWindowMs),
        },
        commands: {
          enabled: form.commandsEnabled,
          newSession: { keywords: form.cmdNew },
          stop: { keywords: form.cmdStop },
          status: { keywords: form.cmdStatus },
          help: { keywords: form.cmdHelp },
          workspace: { keywords: form.cmdWorkspace },
        },
        reply: {
          auto: form.autoReply,
          ackText: form.ackText,
          progressPrefix: form.progressPrefix,
          turnTimeoutMs: timeoutSec === undefined ? undefined : Math.round(timeoutSec * 1000),
        },
        outbound: {
          allowOutsideWorkspace: form.allowOutsideWorkspace,
          autoSendFiles: form.autoSendFiles !== false,
          autoSendScan: form.autoSendScan || 'inbox',
        },
        notify: {
          enabled: form.notifyEnabled,
          onError: form.notifyOnError,
          onCompleted: form.notifyOnCompleted,
        },
        cards: { enabled: form.cardsEnabled },
        welcomeText: form.welcomeText,
        log: { level: form.logLevel },
      };
    }

    /** The form the submitted patch is expected to produce, in view form. */
    function formFromPatch(form) {
      return formFromView({
        botId: form?.botId ?? '',
        secret: form?.secret ?? '',
        config: patchFromForm(form ?? {}),
      });
    }

    /** Same value after view/patch round-tripping (numbers compared loosely). */
    function sameValue(left, right) {
      if (typeof left === 'number' && typeof right === 'number') {
        return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) < 1e-9;
      }
      return String(left ?? '') === String(right ?? '');
    }

    function formsEqual(left, right) {
      if (!left || !right) return !left && !right;
      return Object.keys(FIELD_LABEL_KEYS).every((key) => sameValue(left[key], right[key]));
    }

    function isDirty(form, baseline) {
      return Boolean(form && baseline) && !formsEqual(form, baseline);
    }

    /**
     * Fields whose submitted value did not survive the save: the effective
     * config (loader patch > local config.json, env credentials) wins over
     * what the form posted. `view` is the final effective config.
     */
    function overriddenFields(form, view) {
      if (!form || !view) return [];
      const expected = formFromPatch(form);
      const actual = formFromView(view);
      return Object.keys(FIELD_LABEL_KEYS).filter((key) => !sameValue(expected[key], actual[key]));
    }

    /** Validate the numeric fields before saving; returns field -> message. */
    function validateForm(form) {
      const errors = {};
      if (!form) return errors;
      const timeoutText = String(form.turnTimeoutSec ?? '').trim();
      const timeoutSec = Number(timeoutText);
      if (!timeoutText || !Number.isFinite(timeoutSec) || timeoutSec < 10 || timeoutSec > 86400) {
        errors.turnTimeoutSec = text('errTimeout');
      }
      const fileText = String(form.maxFileMB ?? '').trim();
      const fileMB = Number(fileText);
      if (!fileText || !Number.isFinite(fileMB) || fileMB < 1 || fileMB > 500) {
        errors.maxFileMB = text('errMaxFileMB');
      }
      const mergeText = String(form.mergeWindowMs ?? '').trim();
      const mergeMs = Number(mergeText);
      if (!mergeText || !Number.isFinite(mergeMs) || mergeMs < 0 || mergeMs > 10000) {
        errors.mergeWindowMs = text('errMergeWindow');
      }
      return errors;
    }

    function fieldId(key) {
      return `dsh-wecom-${key}`;
    }

    function focusField(key) {
      if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return;
      try {
        document.getElementById(fieldId(key))?.focus?.();
      } catch {
        // Focus is best effort only.
      }
    }

    function Card(label, value) {
      return h(
        'div',
        { className: 'dsh-wecom-card' },
        h('div', { className: 'dsh-wecom-label' }, label),
        h('div', { className: 'dsh-wecom-value' }, value),
      );
    }

    /** Label + control row; `key` links the label, error text and control. */
    function Field(label, key, control, options = {}) {
      const error = options.error;
      return h(
        'div',
        { className: `dsh-wecom-field ${error ? 'dsh-wecom-field-invalid' : ''}`.trim() },
        h('label', { className: 'dsh-wecom-field-label', htmlFor: key ? fieldId(key) : undefined }, label),
        h(
          'div',
          { className: 'dsh-wecom-field-control' },
          control,
          error ? h('div', { className: 'dsh-wecom-field-error', id: `${fieldId(key)}-error` }, error) : null,
          options.hint ? h('div', { className: 'dsh-wecom-hint' }, options.hint) : null,
        ),
      );
    }

    function toggleField(label, checked, onChange, key) {
      const id = fieldId(key);
      return h(
        'div',
        { className: 'dsh-wecom-field' },
        h('label', { className: 'dsh-wecom-field-label', htmlFor: id }, label),
        h(
          'div',
          { className: 'dsh-wecom-field-control' },
          h('input', {
            id,
            className: 'dsh-wecom-checkbox',
            type: 'checkbox',
            checked: Boolean(checked),
            'aria-label': label,
            onChange: (event) => onChange(event.target.checked),
          }),
        ),
      );
    }

    function textInput(value, onChange, extra = {}) {
      return h('input', {
        className: 'dsh-wecom-input',
        type: 'text',
        value: value ?? '',
        onChange: (event) => onChange(event.target.value),
        ...extra,
      });
    }

    function numberInput(value, onChange, extra = {}) {
      return h('input', {
        className: 'dsh-wecom-input',
        type: 'number',
        step: '1',
        value: value ?? '',
        onChange: (event) => onChange(event.target.value),
        ...extra,
      });
    }

    function textArea(value, onChange, rows = 2) {
      return h('textarea', {
        className: 'dsh-wecom-textarea',
        rows,
        value: value ?? '',
        onChange: (event) => onChange(event.target.value),
      });
    }

    function selectInput(value, options, onChange, extra = {}) {
      return h(
        'select',
        { className: 'dsh-wecom-select', value, onChange: (event) => onChange(event.target.value), ...extra },
        options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
      );
    }

    function Panel() {
      const [nonce, setNonce] = React.useState(0);
      const [, setLocaleRev] = React.useState(0);
      const [state, setState] = React.useState({ loading: true, data: null, error: '' });
      const [formState, setFormState] = React.useState({
        loading: true,
        view: null,
        form: null,
        baseline: null,
        saving: false,
        status: '',
        message: '',
        warnings: [],
        error: '',
        fieldErrors: {},
      });
      const [reloadState, setReloadState] = React.useState({ busy: false, message: '', error: '' });
      const [testState, setTestState] = React.useState({ busy: false, ok: null, message: '' });
      const [showSecret, setShowSecret] = React.useState(true);
      const [advancedOpen, setAdvancedOpen] = React.useState(false);

      React.useEffect(() => {
        if (!localeService?.subscribe) return undefined;
        return localeService.subscribe(() => setLocaleRev((value) => value + 1));
      }, []);

      React.useEffect(() => {
        let alive = true;
        async function tick() {
          const fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
          if (!fetchImpl) {
            if (alive) setState({ loading: false, data: null, error: 'fetch unavailable' });
            return;
          }
          try {
            const response = await fetchImpl('/dsh-wecom/status', {
              method: 'GET',
              headers: { accept: 'application/json' },
              cache: 'no-store',
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (alive) setState({ loading: false, data, error: '' });
          } catch (error) {
            // Keep the previous snapshot; a single failed poll must not blank
            // the whole status area. The next successful tick clears the error.
            if (alive) setState((prev) => ({ ...prev, loading: false, error: String(error?.message ?? error) }));
          }
        }
        void tick();
        const timer = setInterval(() => void tick(), 5000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [nonce]);

      React.useEffect(() => {
        let alive = true;
        async function load() {
          const fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
          if (!fetchImpl) {
            if (alive) setFormState((prev) => ({ ...prev, loading: false, error: 'fetch unavailable' }));
            return;
          }
          try {
            const response = await fetchImpl('/dsh-wecom/config', {
              method: 'GET',
              headers: { accept: 'application/json' },
              cache: 'no-store',
            });
            const data = await response.json();
            if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
            if (!alive) return;
            const nextForm = formFromView(data);
            setFormState({
              loading: false,
              view: data,
              form: nextForm,
              baseline: nextForm,
              saving: false,
              status: '',
              message: '',
              warnings: data.warnings ?? [],
              error: '',
              fieldErrors: {},
            });
            setAdvancedOpen(data.configured === true);
          } catch (error) {
            if (alive) {
              setFormState((prev) => ({
                ...prev,
                loading: false,
                error: `${text('loadFailed')}: ${error?.message ?? error}`,
              }));
            }
          }
        }
        void load();
        return () => {
          alive = false;
        };
      }, []);

      const data = state.data;
      const connection = data?.connection ?? {};
      const counters = data?.counters ?? {};
      const paths = data?.paths ?? {};
      const bridge = data?.bridge ?? {};
      const runtime = data?.runtime ?? {};
      const lastSendError = data?.lastSendError ?? null;
      const meta = phaseMeta(connection.phase);
      const tone = meta.tone === 'idle' ? '' : meta.tone;
      const recent = Array.isArray(data?.recent) ? data.recent : [];
      const view = formState.view;
      const form = formState.form;
      const dirty = isDirty(form, formState.baseline);
      const firstRun = Boolean(form) && view?.configured === false;

      function updateForm(key, value) {
        setFormState((prev) => {
          const fieldErrors = { ...(prev.fieldErrors ?? {}) };
          delete fieldErrors[key];
          return {
            ...prev,
            form: { ...prev.form, [key]: value },
            fieldErrors,
            message: '',
            error: '',
            status: '',
          };
        });
      }

      function fieldError(key) {
        return formState.fieldErrors?.[key] || '';
      }

      function inputProps(key) {
        const error = fieldError(key);
        return {
          id: fieldId(key),
          'aria-invalid': error ? 'true' : undefined,
          'aria-describedby': error ? `${fieldId(key)}-error` : undefined,
        };
      }

      function renderField(labelKey, key, control, options = {}) {
        return Field(text(labelKey), key, control, {
          error: fieldError(key),
          hint: options.hint,
        });
      }

      async function saveForm() {
        if (!form) return;
        const errors = validateForm(form);
        const errorKeys = Object.keys(errors);
        if (errorKeys.length > 0) {
          // Block the request entirely: an empty numeric field must never be
          // saved as its minimum (the old path wrote a 1-second timeout).
          setFormState((prev) => ({
            ...prev,
            fieldErrors: errors,
            status: 'error',
            message: '',
            error: text('saveBlocked'),
          }));
          setTimeout(() => focusField(errorKeys[0]), 0);
          return;
        }
        setFormState((prev) => ({ ...prev, saving: true, message: '', error: '', warnings: [], fieldErrors: {} }));
        const fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
        if (!fetchImpl) {
          setFormState((prev) => ({ ...prev, saving: false, error: 'fetch unavailable' }));
          return;
        }
        try {
          const response = await fetchImpl('/dsh-wecom/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-wecom-ui': '1' },
            body: JSON.stringify(patchFromForm(form)),
          });
          let result = null;
          try {
            result = await response.json();
          } catch {
            result = null;
          }
          // "Saved to disk but applying it failed": the host returns 500 with
          // the view of what is now persisted, so refresh the form instead of
          // pretending nothing was written.
          if (result && result.view && (!response.ok || result.ok === false)) {
            const nextForm = formFromView(result.view);
            setFormState({
              loading: false,
              view: result.view,
              form: nextForm,
              baseline: nextForm,
              saving: false,
              status: 'error',
              message: '',
              error: `${text('saveApplyFailed')}${result.error ? `：${result.error}` : ''}`,
              warnings: result.view.warnings ?? [],
              fieldErrors: {},
            });
            setNonce((value) => value + 1);
            return;
          }
          if (!response.ok || !result?.ok) throw new Error(result?.error || `HTTP ${response.status}`);
          const nextForm = formFromView(result.view);
          const overridden = overriddenFields(form, result.view);
          const messages = [];
          if (overridden.length > 0) {
            messages.push(
              text('saveOverridden', {
                fields: overridden.map((key) => labelOfField(key)).join(text('fieldSeparator')),
              }),
            );
          }
          if (result.restarted) messages.push(text('saveOkRestart'));
          if (messages.length === 0) messages.push(text('saveOk'));
          setFormState({
            loading: false,
            view: result.view,
            form: nextForm,
            baseline: nextForm,
            saving: false,
            status: overridden.length > 0 ? 'overridden' : result.restarted ? 'restarted' : 'ok',
            message: messages.join('  '),
            warnings: result.warnings ?? [],
            error: '',
            fieldErrors: {},
          });
          setNonce((value) => value + 1);
        } catch (error) {
          setFormState((prev) => ({
            ...prev,
            saving: false,
            status: 'error',
            error: `${text('saveFailed')}: ${error?.message ?? error}`,
          }));
        }
      }

      async function reloadForm() {
        const fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
        if (!fetchImpl) return;
        try {
          const response = await fetchImpl('/dsh-wecom/config', {
            method: 'GET',
            headers: { accept: 'application/json' },
            cache: 'no-store',
          });
          const next = await response.json();
          if (!response.ok || !next.ok) throw new Error(next.error || `HTTP ${response.status}`);
          const nextForm = formFromView(next);
          setFormState({
            loading: false,
            view: next,
            form: nextForm,
            baseline: nextForm,
            saving: false,
            status: '',
            message: '',
            warnings: next.warnings ?? [],
            error: '',
            fieldErrors: {},
          });
        } catch (error) {
          setFormState((prev) => ({
            ...prev,
            loading: false,
            error: `${text('loadFailed')}: ${error?.message ?? error}`,
          }));
        }
      }

      /** Discard local edits and restore the last loaded/saved snapshot. */
      function revertForm() {
        setFormState((prev) => {
          if (!prev.baseline) return prev;
          return {
            ...prev,
            form: { ...prev.baseline },
            fieldErrors: {},
            status: '',
            message: '',
            error: '',
          };
        });
      }

      async function testConnection() {
        if (testState.busy) return;
        const fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
        if (!fetchImpl) {
          setTestState({ busy: false, ok: false, message: 'fetch unavailable' });
          return;
        }
        const startedAt = Date.now();
        setTestState({ busy: true, ok: null, message: '' });
        try {
          const response = await fetchImpl('/dsh-wecom/reconnect', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-wecom-ui': '1' },
            body: '{}',
          });
          let result = null;
          try {
            result = await response.json();
          } catch {
            result = null;
          }
          if (!response.ok || !result?.ok) throw new Error(result?.error || `HTTP ${response.status}`);
        } catch (error) {
          setTestState({
            busy: false,
            ok: false,
            message: text('testFailed', { error: error?.message ?? error }),
          });
          return;
        }
        // Poll the status route for up to 10s: authenticated means the new
        // socket completed the credential handshake.
        const deadline = Date.now() + 10000;
        let lastSnapshot = null;
        let phaseFailure = '';
        while (Date.now() < deadline) {
          await sleep(500);
          try {
            const response = await fetchImpl('/dsh-wecom/status', {
              method: 'GET',
              headers: { accept: 'application/json' },
              cache: 'no-store',
            });
            if (!response.ok) continue;
            const snapshot = await response.json();
            lastSnapshot = snapshot;
            const currentConnection = snapshot?.connection ?? {};
            if (currentConnection.phase === 'authenticated') {
              setTestState({ busy: false, ok: true, message: text('testOk') });
              setNonce((value) => value + 1);
              return;
            }
            if (currentConnection.phase === 'unconfigured') {
              phaseFailure = text('unconfigured');
              break;
            }
            const lastError = currentConnection.lastError;
            const errorTime = Number(lastError?.time ?? 0);
            const failedPhase = currentConnection.phase === 'error' || currentConnection.phase === 'closed';
            if (failedPhase && lastError?.message && errorTime >= startedAt) {
              phaseFailure = String(lastError.message);
              break;
            }
          } catch {
            // Keep polling; the next tick may succeed.
          }
        }
        setNonce((value) => value + 1);
        const lastError = lastSnapshot?.connection?.lastError?.message ?? '';
        const reason = phaseFailure || lastError;
        setTestState({
          busy: false,
          ok: false,
          message: reason ? text('testFailed', { error: reason }) : text('testTimeout'),
        });
      }

      async function reloadCode() {
        const fetchImpl = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
        if (!fetchImpl) {
          setReloadState({ busy: false, message: '', error: 'fetch unavailable' });
          return;
        }
        setReloadState({ busy: true, message: '', error: '' });
        try {
          const response = await fetchImpl('/dsh-wecom/reload-code', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-wecom-ui': '1' },
            body: '{}',
          });
          const result = await response.json();
          if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
          setReloadState({ busy: false, message: text('reloadOk'), error: '' });
          setNonce((value) => value + 1);
          // Give the new runtime a moment to register its routes, then refresh the form.
          await sleep(1500);
          await reloadForm();
        } catch (error) {
          setReloadState({ busy: false, message: '', error: `${text('reloadFailed')}: ${error?.message ?? error}` });
        }
      }

      function handleAdvancedToggle(event) {
        const nextOpen = event?.currentTarget?.open;
        if (typeof nextOpen === 'boolean') setAdvancedOpen(nextOpen);
      }

      const permissionOptions = [
        { value: 'workspace-write', label: 'workspace-write' },
        { value: 'read-only', label: 'read-only' },
        { value: 'danger-full-access', label: 'danger-full-access' },
      ];
      const approvalOptions = [
        { value: 'never', label: 'never' },
        { value: 'ask', label: 'ask' },
      ];
      const scanOptions = [
        { value: 'inbox', label: text('scanInbox') },
        { value: 'workspace', label: text('scanWorkspace') },
        { value: 'none', label: text('scanNone') },
      ];
      const logOptions = [
        { value: 'debug', label: 'debug' },
        { value: 'info', label: 'info' },
        { value: 'warn', label: 'warn' },
        { value: 'error', label: 'error' },
      ];

      const workspaceOptions = (() => {
        const options = [{ value: '', label: text('workspaceDefault') }];
        for (const item of view?.workspaces ?? []) {
          if (typeof item?.path !== 'string' || !item.path) continue;
          options.push({ value: item.path, label: `${item.title || item.path} — ${item.path}` });
        }
        if (form?.workspace && !options.some((option) => option.value === form.workspace)) {
          options.push({ value: form.workspace, label: form.workspace });
        }
        return options;
      })();

      const quickstart = firstRun
        ? h(
            'div',
            { className: 'dsh-wecom-quickstart' },
            h('div', { className: 'dsh-wecom-quickstart-title' }, text('quickstartTitle')),
            h(
              'ol',
              { className: 'dsh-wecom-quickstart-steps' },
              h('li', null, text('quickstartStep1')),
              h('li', null, text('quickstartStep2')),
              h('li', null, text('quickstartStep3')),
            ),
            h(
              'a',
              {
                className: 'dsh-wecom-quickstart-link',
                href: 'https://developer.work.weixin.qq.com/',
                target: '_blank',
                rel: 'noreferrer',
              },
              text('quickstartLink'),
            ),
          )
        : null;

      const secretStateHint = view?.hasSecret
        ? `${text('secretConfigured', { source: credentialSourceLabel(view?.credentialSource) })} · ${text('secretHint')}`
        : `${text('secretMissing')} · ${text('secretHint')}`;

      // The form arrives asynchronously from GET /dsh-wecom/config; until then
      // `form` is null. Every field read below must stay behind this guard,
      // otherwise the first render throws and React blanks the whole section.
      const advancedSections = form ? [
        h(
          'div',
          { className: 'dsh-wecom-form-section', key: 'inbound' },
          h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionInbound')),
          h(
            'div',
            { className: 'dsh-wecom-form-rows' },
            renderField(
              'fieldWorkspace',
              'workspace',
              selectInput(form.workspace, workspaceOptions, (value) => updateForm('workspace', value), inputProps('workspace')),
            ),
            renderField(
              'fieldPermission',
              'permissionPreset',
              selectInput(form.permissionPreset, permissionOptions, (value) => updateForm('permissionPreset', value), inputProps('permissionPreset')),
            ),
            renderField(
              'fieldApproval',
              'approval',
              selectInput(form.approval, approvalOptions, (value) => updateForm('approval', value), inputProps('approval')),
            ),
            renderField(
              'fieldMaxFileMB',
              'maxFileMB',
              numberInput(form.maxFileMB, (value) => updateForm('maxFileMB', value), {
                ...inputProps('maxFileMB'),
                min: 1,
                max: 500,
              }),
            ),
            renderField(
              'fieldMergeWindow',
              'mergeWindowMs',
              numberInput(form.mergeWindowMs, (value) => updateForm('mergeWindowMs', value), {
                ...inputProps('mergeWindowMs'),
                min: 0,
                max: 10000,
              }),
            ),
          ),
        ),
        h(
          'div',
          { className: 'dsh-wecom-form-section', key: 'commands' },
          h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionCommands')),
          h(
            'div',
            { className: 'dsh-wecom-form-rows' },
            toggleField(text('fieldCommandsEnabled'), form.commandsEnabled, (value) => updateForm('commandsEnabled', value), 'commandsEnabled'),
            renderField('fieldCmdNew', 'cmdNew', textInput(form.cmdNew, (value) => updateForm('cmdNew', value), inputProps('cmdNew'))),
            renderField('fieldCmdStop', 'cmdStop', textInput(form.cmdStop, (value) => updateForm('cmdStop', value), inputProps('cmdStop'))),
            renderField(
              'fieldCmdStatus',
              'cmdStatus',
              textInput(form.cmdStatus, (value) => updateForm('cmdStatus', value), inputProps('cmdStatus')),
            ),
            renderField('fieldCmdHelp', 'cmdHelp', textInput(form.cmdHelp, (value) => updateForm('cmdHelp', value), inputProps('cmdHelp'))),
            renderField(
              'fieldCmdWorkspace',
              'cmdWorkspace',
              textInput(form.cmdWorkspace, (value) => updateForm('cmdWorkspace', value), inputProps('cmdWorkspace')),
            ),
            h('div', { className: 'dsh-wecom-hint' }, text('commandsHint')),
          ),
        ),
        h(
          'div',
          { className: 'dsh-wecom-form-section', key: 'reply' },
          h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionReply')),
          h(
            'div',
            { className: 'dsh-wecom-form-rows' },
            toggleField(text('fieldAutoReply'), form.autoReply, (value) => updateForm('autoReply', value), 'autoReply'),
            renderField('fieldAckText', 'ackText', textInput(form.ackText, (value) => updateForm('ackText', value), inputProps('ackText'))),
            renderField(
              'fieldProgressPrefix',
              'progressPrefix',
              textInput(form.progressPrefix, (value) => updateForm('progressPrefix', value), inputProps('progressPrefix')),
            ),
            renderField(
              'fieldTimeout',
              'turnTimeoutSec',
              numberInput(form.turnTimeoutSec, (value) => updateForm('turnTimeoutSec', value), {
                ...inputProps('turnTimeoutSec'),
                min: 10,
                max: 86400,
              }),
            ),
            toggleField(
              text('fieldOutside'),
              form.allowOutsideWorkspace,
              (value) => updateForm('allowOutsideWorkspace', value),
              'allowOutsideWorkspace',
            ),
            toggleField(text('fieldAutoSendFiles'), form.autoSendFiles, (value) => updateForm('autoSendFiles', value), 'autoSendFiles'),
            renderField(
              'fieldAutoSendScan',
              'autoSendScan',
              selectInput(form.autoSendScan, scanOptions, (value) => updateForm('autoSendScan', value), inputProps('autoSendScan')),
            ),
            h('div', { className: 'dsh-wecom-hint' }, text('autoSendHint')),
          ),
        ),
        h(
          'div',
          { className: 'dsh-wecom-form-section', key: 'notify' },
          h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionNotify')),
          h(
            'div',
            { className: 'dsh-wecom-form-rows' },
            toggleField(text('fieldNotify'), form.notifyEnabled, (value) => updateForm('notifyEnabled', value), 'notifyEnabled'),
            toggleField(
              text('fieldNotifyCompleted'),
              form.notifyOnCompleted,
              (value) => updateForm('notifyOnCompleted', value),
              'notifyOnCompleted',
            ),
            toggleField(text('fieldNotifyError'), form.notifyOnError, (value) => updateForm('notifyOnError', value), 'notifyOnError'),
            toggleField(text('fieldCards'), form.cardsEnabled, (value) => updateForm('cardsEnabled', value), 'cardsEnabled'),
            renderField('fieldWelcome', 'welcomeText', textInput(form.welcomeText, (value) => updateForm('welcomeText', value), inputProps('welcomeText'))),
            renderField(
              'fieldLogLevel',
              'logLevel',
              selectInput(form.logLevel, logOptions, (value) => updateForm('logLevel', value), inputProps('logLevel')),
            ),
          ),
        ),
      ] : [];

      const feedbackMessageClass =
        formState.status === 'overridden'
          ? 'dsh-wecom-feedback-warn'
          : formState.status === 'error'
            ? 'dsh-wecom-feedback-error'
            : 'dsh-wecom-feedback-ok';

      const formSection = form
        ? h(
            'div',
            { className: 'dsh-wecom-form' },
            h(
              'div',
              { className: 'dsh-wecom-form-head' },
              h(
                'div',
                { className: 'dsh-wecom-form-title-row' },
                h('div', { className: 'dsh-wecom-form-title' }, text('formTitle')),
                dirty ? h('span', { className: 'dsh-wecom-chip dsh-wecom-chip-warn' }, text('unsavedChip')) : null,
              ),
              h('div', { className: 'dsh-wecom-form-sub' }, text('formSubtitle')),
            ),
            quickstart,
            h(
              'div',
              { className: 'dsh-wecom-form-section' },
              h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionConnection')),
              h(
                'div',
                { className: 'dsh-wecom-form-rows' },
                renderField(
                  'fieldBotId',
                  'botId',
                  textInput(form.botId, (value) => updateForm('botId', value), {
                    ...inputProps('botId'),
                    placeholder: 'aibf…',
                  }),
                ),
                renderField(
                  'fieldSecret',
                  'secret',
                  h(
                    'div',
                    { className: 'dsh-wecom-secret-row' },
                    textInput(form.secret, (value) => updateForm('secret', value), {
                      ...inputProps('secret'),
                      type: showSecret ? 'text' : 'password',
                      autoComplete: 'new-password',
                      placeholder: text('secretPlaceholder'),
                    }),
                    h(
                      'button',
                      {
                        className: 'dsh-wecom-button',
                        type: 'button',
                        'aria-pressed': showSecret,
                        onClick: () => setShowSecret((value) => !value),
                      },
                      showSecret ? text('hideSecret') : text('showSecret'),
                    ),
                  ),
                  { hint: secretStateHint },
                ),
              ),
              h(
                'div',
                { className: 'dsh-wecom-form-actions dsh-wecom-form-actions-inline' },
                h(
                  'button',
                  {
                    className: 'dsh-wecom-button',
                    type: 'button',
                    disabled: testState.busy,
                    onClick: () => void testConnection(),
                  },
                  testState.busy ? text('testingConnection') : text('testConnection'),
                ),
              ),
              h(
                'div',
                {
                  className: 'dsh-wecom-test-result',
                  role: 'status',
                  'aria-live': 'polite',
                },
                testState.message,
              ),
            ),
            h(
              'details',
              { className: 'dsh-wecom-details dsh-wecom-advanced', open: advancedOpen, onToggle: handleAdvancedToggle },
              h('summary', null, text('advancedSection')),
              h('div', { className: 'dsh-wecom-form-body' }, advancedSections),
            ),
            h(
              'div',
              { className: 'dsh-wecom-feedback', 'aria-live': 'polite' },
              formState.message ? h('div', { className: feedbackMessageClass }, formState.message) : null,
              formState.error ? h('div', { className: 'dsh-wecom-feedback-error' }, formState.error) : null,
              reloadState.message ? h('div', { className: 'dsh-wecom-feedback-ok' }, reloadState.message) : null,
              reloadState.error ? h('div', { className: 'dsh-wecom-feedback-error' }, reloadState.error) : null,
              formState.warnings.length > 0
                ? h(
                    'div',
                    { className: 'dsh-wecom-feedback-warn' },
                    formState.warnings.map((warning, index) => h('div', { key: index }, `⚠ ${warning}`)),
                  )
                : null,
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-actions' },
              h(
                'button',
                { className: 'dsh-wecom-button primary', type: 'button', disabled: formState.saving, onClick: () => void saveForm() },
                formState.saving ? text('saving') : view?.configured === false ? text('saveAndConnect') : text('save'),
              ),
              h(
                'button',
                { className: 'dsh-wecom-button', type: 'button', disabled: formState.saving || !dirty, onClick: () => revertForm() },
                text('reset'),
              ),
              h(
                'button',
                { className: 'dsh-wecom-button', type: 'button', disabled: formState.saving, onClick: () => void reloadForm() },
                text('reread'),
              ),
              view?.devMode
                ? h(
                    'button',
                    { className: 'dsh-wecom-button', type: 'button', disabled: reloadState.busy, onClick: () => void reloadCode() },
                    reloadState.busy ? text('reloadingCode') : text('reloadCode'),
                  )
                : null,
            ),
            view?.devMode ? h('div', { className: 'dsh-wecom-hint' }, text('devHint')) : null,
          )
        : null;

      return h(
        React.Fragment,
        null,
        h('style', { key: 'dsh-wecom-style' }, CSS),
        h(
          'div',
          { className: 'dsh-wecom-root' },
          h(
            'div',
            { className: 'dsh-wecom-header' },
            h(
              'div',
              null,
              h('h3', { className: 'dsh-wecom-title' }, text('title')),
              h('div', { className: 'dsh-wecom-sub' }, text('subtitle')),
            ),
          ),
          h(
            'div',
            { className: 'dsh-wecom-statusbar' },
            h(
              'span',
              { className: 'dsh-wecom-badge' },
              h('span', { className: `dsh-wecom-dot ${tone}`.trim() }),
              meta.label,
            ),
            h(
              'span',
              { className: 'dsh-wecom-chip', title: paths.workspace },
              text('statusWorkspace', { name: basenameOf(paths.workspace) || text('noPaths') }),
            ),
            h('span', { className: 'dsh-wecom-chip' }, text('statusBot', { id: connection.botIdMasked || text('unconfigured') })),
            h('span', { className: 'dsh-wecom-chip' }, text('statusChats', { n: bridge.chatCount ?? 0 })),
            h('span', { className: 'dsh-wecom-chip' }, text('statusCounters', { in: counters.received ?? 0, out: counters.replied ?? 0 })),
            h(
              'span',
              { className: 'dsh-wecom-chip' },
              text('statusRuntime', { active: runtime.activeTurns ?? 0, queued: runtime.queueDepth ?? 0 }),
            ),
            view?.credentialSource && view.credentialSource !== 'none'
              ? h(
                  'span',
                  { className: 'dsh-wecom-chip' },
                  text('credentialSourceBadge', { source: credentialSourceLabel(view.credentialSource) }),
                )
              : null,
            h(
              'button',
              {
                className: 'dsh-wecom-button dsh-wecom-statusbar-action',
                type: 'button',
                disabled: testState.busy,
                onClick: () => void testConnection(),
              },
              testState.busy ? text('reconnectingBtn') : text('reconnectBtn'),
            ),
          ),
          state.loading && !data ? h('div', { className: 'dsh-wecom-empty' }, text('loading')) : null,
          state.error
            ? h('div', { className: 'dsh-wecom-error' }, `${text('unavailable')}: ${state.error}\n${text('hint')}`)
            : null,
          connection.lastError
            ? h(
                'div',
                { className: 'dsh-wecom-error' },
                `${text('lastError')}: ${connection.lastError.message ?? ''} (${formatTime(connection.lastError.time)})`,
              )
            : null,
          lastSendError?.message
            ? h(
                'div',
                { className: 'dsh-wecom-error' },
                `${text('sendError')}: ${lastSendError.message ?? ''} (${formatTime(lastSendError.time)})`,
              )
            : null,
          h(
            'div',
            { className: 'dsh-wecom-section' },
            formState.loading && !form ? h('div', { className: 'dsh-wecom-empty' }, text('loading')) : null,
            formState.error && !form ? h('div', { className: 'dsh-wecom-error' }, formState.error) : null,
            formSection,
          ),
          h(
            'details',
            { className: 'dsh-wecom-details' },
            h('summary', null, text('recentCount', { n: recent.length })),
            h(
              'div',
              { className: 'dsh-wecom-list' },
              recent.length === 0
                ? h('div', { className: 'dsh-wecom-empty' }, text('empty'))
                : recent.map((entry, index) =>
                    h(
                      'div',
                      { className: 'dsh-wecom-row', key: `${entry.time}-${index}` },
                      h('div', { className: 'dsh-wecom-time' }, formatTime(entry.time)),
                      h(
                        'div',
                        { className: 'dsh-wecom-dir' },
                        entry.direction === 'in'
                          ? text('inbound')
                          : entry.direction === 'out'
                            ? text('outbound')
                            : text('system'),
                      ),
                      h('div', { className: 'dsh-wecom-summary', title: entry.summary }, entry.summary || entry.type),
                      h(
                        'div',
                        { className: `dsh-wecom-status ${entry.status === 'failed' ? 'failed' : ''}`.trim() },
                        eventStatusLabel(entry.status),
                      ),
                    ),
                  ),
            ),
          ),
          h('div', { className: 'dsh-wecom-footer' }, text('footer')),
        ),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        localeService = ctx.locale ?? null;
        const disposers = [];
        const dictionaries = [
          ['zh', STRINGS.zh],
          ['zh-CN', STRINGS.zh],
          ['en', STRINGS.en],
        ];
        if (localeService && typeof localeService.register === 'function') {
          for (const [locale, dict] of dictionaries) {
            try {
              disposers.push(localeService.register('wecom', locale, dict));
            } catch {
              // A language pack may own this tag; the UI falls back to zh/en anyway.
            }
          }
        }
        const disposeSlot = ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'wecom',
              order: 50,
              label: () => text('nav'),
            },
            Panel,
          ),
        );
        ctx.effect(() => () => {
          try {
            disposeSlot?.();
          } catch {
            // Already disposed with the slot owner.
          }
          for (const dispose of disposers.splice(0)) {
            try {
              dispose?.();
            } catch {
              // Ignore duplicate disposal.
            }
          }
        }, 'wecom.client.cleanup()');
      },
      // Pure helpers exposed for node-side smoke tests (no DOM / React hooks).
      __test: {
        formFromView,
        formFromPatch,
        patchFromForm,
        validateForm,
        overriddenFields,
        isDirty,
        eventStatusLabel,
        credentialSourceLabel,
        labelOfField,
        FIELD_LABEL_KEYS,
      },
    };
  },
});
