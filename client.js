/**
 * Client half: a "企业微信" section inside DSH Settings.
 *
 * Top: live status polled from GET /dsh-wecom/status.
 * Bottom: a form for the local plugin config (GET/POST /dsh-wecom/config).
 * The form never displays the bot secret; leaving the secret field empty keeps
 * the stored credential unchanged.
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
        empty: '暂无消息',
        lastError: '最近错误',
        inbound: '收',
        outbound: '发',
        system: '系统',
        footer: '保存即生效；凭据变更自动重连。',
        formTitle: '配置',
        formSubtitle: '写入本机 DSH 配置目录，不修改工作区文件。',
        secretConfigured: '已保存 Secret（留空不修改）',
        secretMissing: '尚未保存 Secret',
        save: '保存配置',
        saving: '保存中…',
        reset: '撤销修改',
        saveOk: '已保存',
        saveOkRestart: '已保存，连接已重启',
        saveFailed: '保存失败',
        reloadCode: '重新加载插件代码',
        reloadingCode: '正在重新加载…',
        reloadOk: 'Host 代码已重新加载，连接将自动重连',
        reloadFailed: '重载失败',
        devHint: '开发模式：修改 Host 代码（lib/*.js）后点“重新加载插件代码”即可生效；Client UI 改动仍需刷新页面。',
        loadFailed: '读取配置失败',
        fieldBotId: 'BotId',
        fieldSecret: 'Secret',
        secretHint: '按你的要求明文显示；只写入本机 credentials.json，不会上传。',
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
        commandsHint: '在企微聊天中发送任一关键词即可触发；“新对话”会结束当前绑定，下一条消息创建新的 DSH 会话。',
        fieldAllowAll: '允许所有可见成员（不推荐）',
        fieldAllowUsers: '允许的企微 userid（每行一个）',
        fieldAllowChats: '允许的群 chatid（每行一个）',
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
        saveHint: '修改白名单、权限、通知等即时生效；BotId/Secret/WS 地址变更会自动重启连接。',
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
        empty: 'No messages yet',
        lastError: 'Last error',
        inbound: 'in',
        outbound: 'out',
        system: 'sys',
        footer: 'Saves apply immediately; credential changes reconnect.',
        formTitle: 'Configuration',
        formSubtitle: 'Written to the local DSH config directory, never to the workspace.',
        secretConfigured: 'Secret stored (leave empty to keep)',
        secretMissing: 'No secret stored yet',
        save: 'Save settings',
        saving: 'Saving…',
        reset: 'Revert changes',
        saveOk: 'Saved',
        saveOkRestart: 'Saved; connection restarted',
        saveFailed: 'Save failed',
        reloadCode: 'Reload plugin code',
        reloadingCode: 'Reloading…',
        reloadOk: 'Host code reloaded; the connection will restart',
        reloadFailed: 'Reload failed',
        devHint: 'Dev mode: after editing Host code (lib/*.js), click "Reload plugin code"; Client UI changes still need a page refresh.',
        loadFailed: 'Failed to load settings',
        fieldBotId: 'BotId',
        fieldSecret: 'Secret',
        secretHint: 'Shown in plain text as requested; written only to local credentials.json and never uploaded.',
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
        commandsHint: 'Send any keyword in WeCom to trigger it; "New chat" unbinds the current session so the next message creates a fresh DSH session.',
        fieldAllowAll: 'Allow every visible member (not recommended)',
        fieldAllowUsers: 'Allowed WeCom userids (one per line)',
        fieldAllowChats: 'Allowed group chatids (one per line)',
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
        saveHint: 'Allow-list, permission and notification changes apply immediately; BotId/Secret/WS URL changes restart the connection.',
        noWorkspace: '(not set)',
      },
    };

    const CSS = `
      .dsh-wecom-root { display: flex; flex-direction: column; gap: 16px; padding: 4px 0 24px; color: var(--dsw-alias-label-primary); font-size: 14px; }
      .dsh-wecom-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .dsh-wecom-title { font-size: 15px; font-weight: 600; margin: 0; }
      .dsh-wecom-sub { margin-top: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-statusbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
      .dsh-wecom-chip { display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px; border: 0.5px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); font-size: 12px; color: var(--dsw-alias-label-secondary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsh-wecom-details { display: flex; flex-direction: column; gap: 6px; }
      .dsh-wecom-details > summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); list-style: none; display: flex; align-items: center; gap: 6px; }
      .dsh-wecom-details > summary::-webkit-details-marker { display: none; }
      .dsh-wecom-details > summary::before { content: '▸'; color: var(--dsw-alias-label-secondary); font-size: 11px; transition: transform 0.15s ease; }
      .dsh-wecom-details[open] > summary::before { transform: rotate(90deg); }
      .dsh-wecom-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; border: 0.5px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); font-size: 12px; line-height: 18px; }
      .dsh-wecom-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
      .dsh-wecom-dot.ok { background: var(--dsw-alias-state-success-primary); }
      .dsh-wecom-dot.warn { background: var(--dsw-alias-state-warn-primary); }
      .dsh-wecom-dot.error { background: var(--dsw-alias-state-error-primary); }
      .dsh-wecom-button { border: 0.5px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary); border-radius: var(--dsw-radius-md, 8px); padding: 5px 12px; font-size: 13px; cursor: pointer; }
      .dsh-wecom-button:hover { background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2, #f5f5f5)); }
      .dsh-wecom-button.primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #ffffff; }
      .dsh-wecom-button:disabled { opacity: 0.6; cursor: default; }
      .dsh-wecom-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
      .dsh-wecom-card { border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, #d9dde3)); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); border-radius: var(--dsw-radius-xl, 12px); padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .dsh-wecom-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-value { font-size: 14px; word-break: break-all; line-height: 20px; }
      .dsh-wecom-error { border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 10px; padding: 10px 12px; font-size: 13px; color: var(--dsw-alias-state-error-primary); white-space: pre-wrap; word-break: break-word; }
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
      .dsh-wecom-form { display: flex; flex-direction: column; gap: 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, #d9dde3)); border-radius: var(--dsw-radius-xl, 12px); padding: 14px; background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); }
      .dsh-wecom-form-head { display: flex; flex-direction: column; gap: 4px; border-bottom: 0.5px solid var(--dsw-alias-border-l2, #ebedf0); padding-bottom: 10px; }
      .dsh-wecom-form-title { font-size: 14px; font-weight: 600; }
      .dsh-wecom-form-sub { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-form-section { display: flex; flex-direction: column; gap: 10px; }
      .dsh-wecom-form-section-title { font-size: 13px; font-weight: 600; }
      .dsh-wecom-form-rows { display: flex; flex-direction: column; gap: 10px; }
      .dsh-wecom-field { display: grid; grid-template-columns: 180px minmax(0, 1fr); align-items: center; gap: 12px; min-width: 0; }
      .dsh-wecom-field-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-field-control { display: flex; align-items: center; min-width: 0; }
      .dsh-wecom-checkbox { width: 16px; height: 16px; accent-color: var(--dsw-alias-brand-primary); }
      @media (max-width: 560px) { .dsh-wecom-field { grid-template-columns: minmax(0, 1fr); align-items: start; gap: 4px; } }
      .dsh-wecom-input, .dsh-wecom-select, .dsh-wecom-textarea { border: 1px solid var(--dsw-alias-border-l3, #d9dde3); background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary); border-radius: var(--dsw-radius-md, 8px); padding: 7px 10px; font-size: 13px; font-family: inherit; width: 100%; box-sizing: border-box; }
      .dsh-wecom-input:hover, .dsh-wecom-select:hover, .dsh-wecom-textarea:hover { border-color: var(--dsw-alias-border-l4, #c9cdd4); }
      .dsh-wecom-input:focus, .dsh-wecom-select:focus, .dsh-wecom-textarea:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
      .dsh-wecom-textarea { resize: vertical; min-height: 58px; }
      .dsh-wecom-check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
      .dsh-wecom-check input { accent-color: var(--dsw-alias-brand-primary); }
      .dsh-wecom-form-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; border-top: 0.5px solid var(--dsw-alias-border-l2, #ebedf0); padding-top: 12px; }
      .dsh-wecom-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .dsh-wecom-ok { color: var(--dsw-alias-state-success-primary); font-size: 13px; }
      .dsh-wecom-warn { color: var(--dsw-alias-state-warn-primary); font-size: 12px; }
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

    function Card(label, value) {
      return h(
        'div',
        { className: 'dsh-wecom-card' },
        h('div', { className: 'dsh-wecom-label' }, label),
        h('div', { className: 'dsh-wecom-value' }, value),
      );
    }

    function Field(label, control) {
      return h('label', { className: 'dsh-wecom-field' }, h('span', { className: 'dsh-wecom-field-label' }, label), control);
    }

    function toggleField(label, checked, onChange) {
      return h(
        'div',
        { className: 'dsh-wecom-field' },
        h('span', { className: 'dsh-wecom-field-label' }, label),
        h(
          'div',
          { className: 'dsh-wecom-field-control' },
          h('input', {
            className: 'dsh-wecom-checkbox',
            type: 'checkbox',
            checked: Boolean(checked),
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
        min: 1,
        value: value ?? '',
        onChange: (event) => onChange(event.target.value),
        ...extra,
      });
    }

    function passwordInput(value, onChange, placeholder) {
      return h('input', {
        className: 'dsh-wecom-input',
        type: 'password',
        value: value ?? '',
        placeholder,
        autoComplete: 'new-password',
        onChange: (event) => onChange(event.target.value),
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

    function selectInput(value, options, onChange) {
      return h(
        'select',
        { className: 'dsh-wecom-select', value, onChange: (event) => onChange(event.target.value) },
        options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
      );
    }

    function checkboxRow(label, checked, onChange) {
      return h(
        'label',
        { className: 'dsh-wecom-check' },
        h('input', { type: 'checkbox', checked: Boolean(checked), onChange: (event) => onChange(event.target.checked) }),
        label,
      );
    }

    function formFromView(view) {
      const config = view?.config ?? {};
      const inbound = config.inbound ?? {};
      const reply = config.reply ?? {};
      const outbound = config.outbound ?? {};
      const notify = config.notify ?? {};
      const cards = config.cards ?? {};
      return {
        botId: view?.botId ?? '',
        secret: view?.secret ?? '',
        workspace: inbound.workspace ?? '',
        permissionPreset: inbound.permissionPreset ?? 'workspace-write',
        approval: inbound.approval ?? 'never',
        maxFileMB: Math.max(1, Math.round((inbound.maxFileBytes ?? 52428800) / 1048576)),
        mergeWindowMs: Number(inbound.mergeWindowMs ?? 800),
        commandsEnabled: config.commands?.enabled !== false,
        cmdNew: (config.commands?.newSession?.keywords ?? []).join(', '),
        cmdStop: (config.commands?.stop?.keywords ?? []).join(', '),
        cmdStatus: (config.commands?.status?.keywords ?? []).join(', '),
        cmdHelp: (config.commands?.help?.keywords ?? []).join(', '),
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

    function patchFromForm(form) {
      const mergeWindow = form.mergeWindowMs === '' || !Number.isFinite(Number(form.mergeWindowMs))
        ? 800
        : Math.max(0, Math.min(10000, Math.trunc(Number(form.mergeWindowMs))));
      return {
        bot: {
          botId: form.botId,
          secret: form.secret,
        },
        inbound: {
          workspace: form.workspace,
          permissionPreset: form.permissionPreset,
          approval: form.approval,
          maxFileBytes: Math.max(1, Number(form.maxFileMB) || 1) * 1048576,
          mergeWindowMs: mergeWindow,
        },
        commands: {
          enabled: form.commandsEnabled,
          newSession: { keywords: form.cmdNew },
          stop: { keywords: form.cmdStop },
          status: { keywords: form.cmdStatus },
          help: { keywords: form.cmdHelp },
        },
        reply: {
          auto: form.autoReply,
          ackText: form.ackText,
          progressPrefix: form.progressPrefix,
          turnTimeoutMs: Math.max(1, Number(form.turnTimeoutSec) || 1) * 1000,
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

    function Panel() {
      const [nonce, setNonce] = React.useState(0);
      const [, setLocaleRev] = React.useState(0);
      const [state, setState] = React.useState({ loading: true, data: null, error: '' });
      const [formState, setFormState] = React.useState({
        loading: true,
        view: null,
        form: null,
        saving: false,
        message: '',
        warnings: [],
        error: '',
      });
      const [reloadState, setReloadState] = React.useState({ busy: false, message: '', error: '' });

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
            if (alive) setState({ loading: false, data: null, error: String(error?.message ?? error) });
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
            setFormState({
              loading: false,
              view: data,
              form: formFromView(data),
              saving: false,
              message: '',
              warnings: data.warnings ?? [],
              error: '',
            });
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
      const meta = phaseMeta(connection.phase);
      const tone = meta.tone === 'idle' ? '' : meta.tone;
      const recent = Array.isArray(data?.recent) ? data.recent : [];
      const view = formState.view;
      const form = formState.form;

      function updateForm(key, value) {
        setFormState((prev) => ({
          ...prev,
          form: { ...prev.form, [key]: value },
          message: '',
          error: '',
        }));
      }

      async function saveForm() {
        if (!form) return;
        setFormState((prev) => ({ ...prev, saving: true, message: '', error: '', warnings: [] }));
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
          const result = await response.json();
          if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
          setFormState({
            loading: false,
            view: result.view,
            form: formFromView(result.view),
            saving: false,
            message: result.restarted ? text('saveOkRestart') : text('saveOk'),
            warnings: result.warnings ?? [],
            error: '',
          });
          setNonce((value) => value + 1);
        } catch (error) {
          setFormState((prev) => ({
            ...prev,
            saving: false,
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
          const data = await response.json();
          if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
          setFormState((prev) => ({
            ...prev,
            view: data,
            form: formFromView(data),
            message: '',
            error: '',
            warnings: data.warnings ?? [],
          }));
        } catch (error) {
          setFormState((prev) => ({ ...prev, error: String(error?.message ?? error) }));
        }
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
          setReloadState({
            busy: false,
            message: `${text('reloadOk')}（${result.generation ?? ''}）`,
            error: '',
          });
          setNonce((value) => value + 1);
          // Give the new runtime a moment to register its routes, then refresh the form.
          await new Promise((resolve) => setTimeout(resolve, 1500));
          await reloadForm();
        } catch (error) {
          setReloadState({ busy: false, message: '', error: `${text('reloadFailed')}: ${error?.message ?? error}` });
        }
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

      const formSection = form
        ? h(
            'div',
            { className: 'dsh-wecom-form' },
            h(
              'div',
              { className: 'dsh-wecom-form-head' },
              h('div', { className: 'dsh-wecom-form-title' }, text('formTitle')),
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-section' },
              h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionConnection')),
              h(
                'div',
                { className: 'dsh-wecom-form-rows' },
                Field(text('fieldBotId'), textInput(form.botId, (value) => updateForm('botId', value), { placeholder: 'aibf...' })),
                Field(text('fieldSecret'), textInput(form.secret, (value) => updateForm('secret', value))),
              ),
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-section' },
              h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionInbound')),
              h(
                'div',
                { className: 'dsh-wecom-form-rows' },
                Field(text('fieldWorkspace'), selectInput(form.workspace, workspaceOptions, (value) => updateForm('workspace', value))),
                Field(text('fieldPermission'), selectInput(form.permissionPreset, permissionOptions, (value) => updateForm('permissionPreset', value))),
                Field(text('fieldApproval'), selectInput(form.approval, approvalOptions, (value) => updateForm('approval', value))),
                Field(text('fieldMaxFileMB'), numberInput(form.maxFileMB, (value) => updateForm('maxFileMB', value))),
                Field(text('fieldMergeWindow'), numberInput(form.mergeWindowMs, (value) => updateForm('mergeWindowMs', value), { min: 0, max: 10000 })),
              ),
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-section' },
              h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionCommands')),
              h(
                'div',
                { className: 'dsh-wecom-form-rows' },
                toggleField(text('fieldCommandsEnabled'), form.commandsEnabled, (value) => updateForm('commandsEnabled', value)),
                Field(text('fieldCmdNew'), textInput(form.cmdNew, (value) => updateForm('cmdNew', value))),
                Field(text('fieldCmdStop'), textInput(form.cmdStop, (value) => updateForm('cmdStop', value))),
                Field(text('fieldCmdStatus'), textInput(form.cmdStatus, (value) => updateForm('cmdStatus', value))),
                Field(text('fieldCmdHelp'), textInput(form.cmdHelp, (value) => updateForm('cmdHelp', value))),
              ),
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-section' },
              h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionReply')),
              h(
                'div',
                { className: 'dsh-wecom-form-rows' },
                toggleField(text('fieldAutoReply'), form.autoReply, (value) => updateForm('autoReply', value)),
                Field(text('fieldAckText'), textInput(form.ackText, (value) => updateForm('ackText', value))),
                Field(text('fieldProgressPrefix'), textInput(form.progressPrefix, (value) => updateForm('progressPrefix', value))),
                Field(text('fieldTimeout'), numberInput(form.turnTimeoutSec, (value) => updateForm('turnTimeoutSec', value))),
                toggleField(text('fieldOutside'), form.allowOutsideWorkspace, (value) => updateForm('allowOutsideWorkspace', value)),
                toggleField(text('fieldAutoSendFiles'), form.autoSendFiles, (value) => updateForm('autoSendFiles', value)),
                Field(text('fieldAutoSendScan'), selectInput(form.autoSendScan, scanOptions, (value) => updateForm('autoSendScan', value))),
                h('div', { className: 'dsh-wecom-hint' }, text('autoSendHint')),
              ),
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-section' },
              h('div', { className: 'dsh-wecom-form-section-title' }, text('sectionNotify')),
              h(
                'div',
                { className: 'dsh-wecom-form-rows' },
                toggleField(text('fieldNotify'), form.notifyEnabled, (value) => updateForm('notifyEnabled', value)),
                toggleField(text('fieldNotifyCompleted'), form.notifyOnCompleted, (value) => updateForm('notifyOnCompleted', value)),
                toggleField(text('fieldNotifyError'), form.notifyOnError, (value) => updateForm('notifyOnError', value)),
                toggleField(text('fieldCards'), form.cardsEnabled, (value) => updateForm('cardsEnabled', value)),
                Field(text('fieldWelcome'), textInput(form.welcomeText, (value) => updateForm('welcomeText', value))),
                Field(text('fieldLogLevel'), selectInput(form.logLevel, logOptions, (value) => updateForm('logLevel', value))),
              ),
            ),
            h(
              'div',
              { className: 'dsh-wecom-form-actions' },
              h(
                'button',
                { className: 'dsh-wecom-button primary', type: 'button', disabled: formState.saving, onClick: () => void saveForm() },
                formState.saving ? text('saving') : text('save'),
              ),
              h('button', { className: 'dsh-wecom-button', type: 'button', disabled: formState.saving, onClick: () => void reloadForm() }, text('reset')),
              h(
                'button',
                { className: 'dsh-wecom-button', type: 'button', disabled: reloadState.busy, onClick: () => void reloadCode() },
                reloadState.busy ? text('reloadingCode') : text('reloadCode'),
              ),
              formState.message ? h('span', { className: 'dsh-wecom-ok' }, formState.message) : null,
              formState.error ? h('span', { className: 'dsh-wecom-warn' }, formState.error) : null,
              reloadState.message ? h('span', { className: 'dsh-wecom-ok' }, reloadState.message) : null,
              reloadState.error ? h('span', { className: 'dsh-wecom-warn' }, reloadState.error) : null,
            ),
            formState.warnings.length > 0
              ? h(
                  'div',
                  { className: 'dsh-wecom-warn' },
                  formState.warnings.map((warning, index) => h('div', { key: index }, `⚠ ${warning}`)),
                )
              : null,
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
                        entry.status,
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
    };
  },
});
