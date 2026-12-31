import { translator } from '../../shared/i18n';

export const messages = {
  historyReadFailed: {
    en: 'Could not read local session history. Refresh to try again.',
    zh: '读取本地会话记录失败，请刷新重试。',
  },
  historyOnly: {
    en: 'This local session is read-only. Continue in the original agent.',
    zh: '此本地会话仅供查看，请在原智能体中继续。',
  },
  nativeRequestExpired: {
    en: 'This request is no longer active. Resume the original session to continue.',
    zh: '原生请求已失效，请续接原会话。',
  },
  nativeOptionRequired: {
    en: 'Choose one of the options provided by the agent.',
    zh: '请选择智能体提供的选项。',
  },
  invalidProfile: { en: 'Invalid Subagent model settings.', zh: 'Subagent 模型设置无效。' },
  profileMissing: {
    en: 'The model or connection changed. Choose a model again.',
    zh: '模型或连接已变更，请重新选择模型。',
  },
  profileDefaultRemoval: {
    en: 'Choose a different default model before removing this one.',
    zh: '请先将其他模型设为默认，再删除此模型。',
  },
  profileDuplicate: {
    en: 'This model is already saved for this endpoint. Edit it in the list.',
    zh: '此接口已添加该模型，请在列表中编辑。',
  },
  antigravityAskMode: { en: 'manual approval mode', zh: '按需询问权限模式' },
  optionUnavailable: {
    en: 'The current Antigravity CLI session does not support {value}.',
    zh: 'Antigravity CLI 当前会话不支持此选项：{value}。',
  },
  optionUnconfirmed: {
    en: 'Antigravity CLI did not confirm the selected option: {value}.',
    zh: 'Antigravity CLI 未确认所选选项：{value}。',
  },
  unsupportedAcp: {
    en: 'Antigravity CLI returned an unsupported ACP version.',
    zh: 'Antigravity CLI 返回了不支持的 ACP 版本。',
  },
  sessionNotRestored: {
    en: 'Antigravity CLI did not restore the original session.',
    zh: 'Antigravity CLI 未恢复到原会话。',
  },
  startupCanceled: {
    en: 'Antigravity CLI turn canceled before it started.',
    zh: 'Antigravity CLI 本轮启动已取消。',
  },
  runIncomplete: {
    en: 'Antigravity CLI did not complete this turn.',
    zh: 'Antigravity CLI 未完成本轮执行。',
  },
  image: { en: 'Image', zh: '图片' },
  respondInCodex: { en: 'Respond in Codex: {method}', zh: '请在 Codex 中处理此交互：{method}' },
  codexExecutor: { en: 'Codex executor', zh: 'Codex 执行器' },
  codexPermissions: {
    en: 'Allow Codex these permissions for this turn?',
    zh: '允许 Codex 在本轮使用以下权限？',
  },
  codexAddFile: { en: 'Create {name}', zh: '新建 {name}' },
  codexDeleteFile: { en: 'Delete {name}', zh: '删除 {name}' },
  codexUpdateFile: { en: 'Edit {name}', zh: '修改 {name}' },
  codexFileChange: {
    en: 'Allow Codex to apply these file changes?',
    zh: '允许 Codex 应用这次文件修改？',
  },
  codexAction: { en: 'Allow Codex to perform this action?', zh: '允许 Codex 执行这次操作？' },
  installCodex: {
    en: 'Install Codex CLI or the Codex app.',
    zh: '请安装 Codex CLI 或 Codex 客户端。',
  },
  codexMissing: { en: 'Codex CLI is not installed.', zh: 'Codex CLI 未安装。' },
  invalidCodexRequest: { en: 'Invalid Codex request.', zh: 'Codex 请求无效。' },
  codexTurnUnconfirmed: {
    en: 'Codex did not return a turn ID. Check the session before sending again.',
    zh: 'Codex 未返回轮次 ID，提交结果待确认。请先核对会话，避免重复发送。',
  },
  codexApprovalUnavailable: {
    en: 'Could not verify Codex approval or sandbox settings. No turn was started.',
    zh: '无法确认 Codex 的审批或沙箱设置，本轮未启动。',
  },
  invalidCodexPermissions: { en: 'Invalid Codex permission settings.', zh: 'Codex 权限设置无效。' },
  invalidCodexLaunch: { en: 'Invalid Codex startup parameters.', zh: 'Codex 启动参数无效。' },
  sessionBusy: { en: 'This session is running.', zh: '此会话正在执行。' },
  steerTurnChanged: {
    en: 'The selected turn could not be confirmed. No instructions were sent. Check the current turn before sending again.',
    zh: '无法确认所选轮次，未追加指令。请重新核对并确认当前轮次后再发送。',
  },
  turnTargetUnsupported: {
    en: 'This executor cannot bind submissions to a specific turn. Nothing was sent. Wait for the turn to finish, review the conversation and send a new message, or use the native client.',
    zh: '当前执行器无法在提交时锁定指定轮次，本次未发送。请等本轮结束，核对会话后另发新消息，或在原生客户端处理。',
  },
  stopInCodex: {
    en: 'Stop this task in the Codex client that started it.',
    zh: '请在拥有此运行任务的 Codex 客户端中停止。',
  },
  waitForSession: { en: 'Wait for this session to finish.', zh: '此会话正在执行，请等待完成。' },
  openInCodex: { en: 'Open in Codex', zh: '在 Codex 打开' },
  newCodexChat: { en: 'New Codex chat', zh: 'Codex 新对话' },
  runChanged: {
    en: 'The original run changed. Refresh and try again.',
    zh: '原运行已变化，请刷新后重试。',
  },
  originalMissing: {
    en: 'Original instructions or attachments not found.',
    zh: '找不到原始运行指令或附件。',
  },
  codexWriterConflict: {
    en: 'Another client is using this Codex session. No message was sent. Release the session in that client, then retry in the same session.',
    zh: '另一客户端正在占用此 Codex 会话，本次消息未发送。请在另一客户端释放会话后，回到原会话重试。',
  },
  nativeSessionBusy: {
    en: 'This session is running in the native client.',
    zh: '此会话正在原生客户端执行。',
  },
  restartDeepSeek: {
    en: 'After connecting, restart DeepSeek Harness and select projects and sessions to import.',
    zh: '连接后重启 DeepSeek Harness，再选择需要导入的项目和会话。',
  },
  deepSeekHost: { en: 'DeepSeek native host', zh: 'DeepSeek 原生宿主' },
  invalidDeepSeekConnection: {
    en: 'Invalid local DeepSeek connection details.',
    zh: 'DeepSeek 本机连接信息无效。',
  },
  deepSeekUnauthorized: {
    en: 'Local DeepSeek authentication failed.',
    zh: 'DeepSeek 本机认证失败。',
  },
  invalidDeepSeekRequest: { en: 'Invalid DeepSeek request.', zh: 'DeepSeek 请求无效。' },
  invalidDeepSeekFields: { en: 'Invalid DeepSeek request fields.', zh: 'DeepSeek 请求字段无效。' },
  agentToolPermission: { en: 'Allow this operation?', zh: '允许执行这次操作？' },
  approvalRequiresAgy: {
    en: 'Ask on request requires Antigravity CLI. Gemini CLI cannot forward approvals.',
    zh: '按需询问需要 Antigravity CLI。Gemini CLI 无法转交审批。',
  },
  invalidDeepSeekResume: {
    en: 'Invalid parameters for resuming the DeepSeek chat.',
    zh: 'DeepSeek 续聊参数无效。',
  },
  syncPermissions: {
    en: 'Sync client permissions and resend.',
    zh: '请先同步客户端权限后重新发送。',
  },
  deepSeekRequestFailed: { en: 'DeepSeek request failed.', zh: 'DeepSeek 请求失败。' },
  deepSeekSyncTimeout: { en: 'DeepSeek project sync timed out.', zh: 'DeepSeek 项目同步超时。' },
  deepSeekDisconnected: { en: 'DeepSeek disconnected.', zh: 'DeepSeek 连接已断开。' },
  deepSeekApprovalUnavailable: {
    en: 'DeepSeek’s native approval channel is unavailable.',
    zh: 'DeepSeek 原生审批通道不可用。',
  },
  deepSeekTool: {
    en: 'Allow DeepSeek Harness to call {toolName}?',
    zh: '允许 DeepSeek Harness 调用 {toolName}？',
  },
  openDeepSeekSession: { en: 'Open in DeepSeek', zh: '打开 DeepSeek 原生会话' },
  deepSeekChat: { en: 'DeepSeek chat', zh: 'DeepSeek 对话' },
  submitting: { en: 'Submitting message.', zh: '消息正在提交。' },
  deepSeekSyncFailed: {
    en: 'DeepSeek could not sync client permissions.',
    zh: 'DeepSeek 无法同步客户端权限。',
  },
  terminalLaunchFailed: {
    en: 'Could not open a terminal. Check your terminal and system permissions.',
    zh: '未能打开终端，请检查系统终端或应用权限。',
  },
  claudeIncomplete: {
    en: 'Claude Code did not finish this turn. Check sign-in, permissions and the project folder.',
    zh: 'Claude Code 未完成本轮，请检查登录、权限和项目目录。',
  },
  claudePermissionDenied: {
    en: 'Claude Code was denied a tool request. Check the original session before continuing.',
    zh: 'Claude Code 的工具请求被拒绝，请核对原会话后再继续。',
  },
  claudeSessionMismatch: {
    en: 'Claude Code returned a different session.',
    zh: 'Claude Code 返回的会话与本次请求不一致。',
  },
  executionDisabled: {
    en: 'Command execution is disabled in the client.',
    zh: '客户端已关闭命令执行。',
  },
  fullAccessRequired: {
    en: 'Run {name} in Full Access mode.',
    zh: '请在「完全访问」模式下运行 {name}。',
  },
  catalogUnavailable: {
    en: 'Install {name} to read the model catalog.',
    zh: '{name} 未安装，无法读取模型目录。',
  },
  catalogTimeout: {
    en: 'The Antigravity CLI model catalog request timed out.',
    zh: '读取 Antigravity CLI 模型目录超时。',
  },
  catalogFailed: {
    en: 'Could not read the Antigravity CLI model catalog. Check CLI sign-in.',
    zh: '无法读取 Antigravity CLI 模型目录，请检查 CLI 登录状态。',
  },
  noModels: {
    en: 'Antigravity CLI returned no available models. Check CLI sign-in.',
    zh: 'Antigravity CLI 未返回可用模型，请检查 CLI 登录状态。',
  },
  notInstalled: { en: '{name} is not installed.', zh: '{name} 未安装。' },
  sessionMissing: {
    en: 'Could not find the {name} execution session.',
    zh: '找不到 {name} 执行会话。',
  },
  clientExited: {
    en: 'The client closed before the run finished.',
    zh: '客户端退出时执行尚未完成。',
  },
  openAntigravitySession: { en: 'Open in Antigravity', zh: '打开 Antigravity 原生会话' },
  openExecutionChat: { en: 'Open execution chat', zh: '打开执行对话' },
  checkCli: {
    en: 'Could not find the CLI for this session. Check agent settings.',
    zh: '找不到此会话使用的 CLI，请检查智能体设置。',
  },
  sessionRunning: { en: 'This {name} session is running.', zh: '此 {name} 会话正在运行。' },
  cliMissing: { en: 'Could not find the CLI for this session.', zh: '找不到此会话使用的 CLI。' },
  antigravityRequired: {
    en: 'This model requires Antigravity CLI (agy).',
    zh: '所选模型需要 Antigravity CLI（agy）。',
  },
  geminiStartFailed: {
    en: 'Could not start Gemini CLI. Check the installation and project directory.',
    zh: '无法启动 Gemini CLI，请检查安装和项目目录。',
  },
  agentSignInRequired: {
    en: 'Sign in to {name} in Settings → Agents to run tasks.',
    zh: '请在「设置 → 智能体」中登录 {name} 后再执行任务。',
  },
  signInGemini: {
    en: 'Sign in to gemini in a terminal, then retry this task.',
    zh: '请在终端先登录 gemini，再重试此事项。',
  },
  geminiIncomplete: {
    en: 'Gemini CLI did not finish. Check sign-in and project access in a terminal and try again.',
    zh: 'Gemini CLI 未完成，请在终端检查登录和项目授权后重试。',
  },
  installAgentCli: { en: 'Install {name}', zh: '安装 {name}' },
  manifestFailed: {
    en: 'Could not read the {name} release manifest (HTTP {status}).',
    zh: '{name} 发布清单读取失败（HTTP {status}）。',
  },
  invalidManifest: { en: 'Invalid {name} release manifest.', zh: '{name} 发布清单无效。' },
  downloadFailed: {
    en: 'Could not download the {name} installer (HTTP {status}).',
    zh: '{name} 安装包下载失败（HTTP {status}）。',
  },
  verificationFailed: {
    en: 'The {name} package failed verification.',
    zh: '{name} 安装包校验失败。',
  },
  approvalNotice: {
    en: 'Ask Every Time is on. This executor cannot request approval for individual tools here. You can sync and view sessions. Use the built-in subagent to run tasks.',
    zh: '当前为「每次询问」。此执行器尚不支持客户端逐条工具审批，可同步和查看会话；执行任务请使用内置 Subagent。',
  },
  executionNotice: {
    en: 'Command execution is disabled. External executors can only sync and display sessions.',
    zh: '客户端已关闭命令执行，外部执行器仅可同步和查看会话。',
  },
  taskPermissionDisabled: {
    en: 'This executor cannot run tasks because task access is disabled.',
    zh: '已关闭此执行器的事项执行权限。',
  },
  duplicateExecutor: { en: 'Executor ID already registered: {id}', zh: '执行器 ID 已注册：{id}' },
  unknownExecutor: { en: 'Unknown executor.', zh: '未知的执行器。' },
  invalidConnection: {
    en: 'Invalid agent settings.',
    zh: '智能体设置格式无效。',
  },
  connectionError: {
    en: 'Could not connect to the local executor ({status}).',
    zh: '无法连接到本机执行器（{status}）。',
  },
  connectionFailed: {
    en: 'Could not connect to the local executor.',
    zh: '无法连接到本机执行器。',
  },
  installGuide: {
    en: 'Follow the executor’s official installation instructions.',
    zh: '请通过该执行器的官方安装指引安装。',
  },
  alreadyInstalled: {
    en: 'The executor is installed. Check the connection again.',
    zh: '此执行器已安装，请重新检测连接。',
  },
  cliBusy: {
    en: 'Wait for this executor to finish its active turns before changing the CLI.',
    zh: '该执行器有任务正在运行，请在本轮结束后切换或升级 CLI。',
  },
  cliChangePending: {
    en: 'This CLI is already being updated.',
    zh: '此 CLI 正在更新，请稍后再试。',
  },
  managedOnly: {
    en: 'Switch to the Town-managed CLI before updating it.',
    zh: '请先切换到 Town 托管的 CLI 再升级。',
  },
  cliVersionFailed: {
    en: 'CLI version verification failed. The current selection is unchanged.',
    zh: 'CLI 版本验证失败，已保留原来的选择。',
  },
  cliSourceMissing: {
    en: 'This CLI is missing. Run diagnostics again.',
    zh: '未找到此 CLI，请重新诊断。',
  },
  invalidCliExecutable: {
    en: 'Select an executable file that can run directly.',
    zh: '请选择可直接运行的 CLI 可执行文件。',
  },
  detectionFailed: {
    en: 'Executor still undetected after installation. Check the official installation instructions.',
    zh: '安装完成后仍未检测到执行器，请检查官方安装指引。',
  },
  steerUnsupported: {
    en: 'This executor cannot accept additional instructions while a task is running.',
    zh: '此执行器不支持向运行中的任务追加指令。',
  },
  pluginUnnecessary: {
    en: 'This executor does not require a connection plugin.',
    zh: '此执行器无需安装连接插件。',
  },
  repeatedOutputRecovery: {
    en: 'The model service stopped the last turn for repeated output. Continuing from existing results.',
    zh: '模型服务因重复输出中止了上一轮，正在沿用已有结果继续任务。',
  },
  webBatchRecovery: {
    en: 'The model requested several web calls at once. Switching to one search at a time.',
    zh: '模型连续生成了多项尚未执行的网页请求，正在切换为逐次检索。',
  },
  toolProtocolRecovery: {
    en: 'The last reply included tool calls or errors as text. Continuing from the actual run history.',
    zh: '上一轮将工具调用或错误写成了正文，正在根据实际执行记录继续任务。',
  },
  outputLimitRecovery: {
    en: 'The last turn reached its output limit. Continuing from existing results.',
    zh: '上一轮达到模型输出上限，正在根据已有结果继续交付。',
  },
  imageSizeRecovery: {
    en: 'The model request was too large. Keeping the latest tool image and continuing from existing results.',
    zh: '模型请求过大，正在保留最近一次工具图片和已有结果继续执行。',
  },
  reasoningRecovery: {
    en: 'Continuing with medium reasoning effort in the format supported by this endpoint.',
    zh: '已按当前模型端点支持的格式继续使用中等思考强度。',
  },
  configPending: {
    en: 'Subagent settings have not been applied.',
    zh: 'subagent 配置尚未成功应用。',
  },
  configServicePending: {
    en: 'The subagent configuration service is not ready.',
    zh: 'Subagent 配置服务尚未就绪。',
  },
  configMismatch: {
    en: 'The model validation request differs from the pending configuration.',
    zh: '模型验证请求与待应用配置不一致。',
  },
  configAlreadyApplied: {
    en: 'This configuration request has already run.',
    zh: '此配置请求已执行。',
  },
  configChanged: {
    en: 'Model settings changed. Validate again.',
    zh: '模型配置已变化，请重新验证。',
  },
  configIncomplete: {
    en: 'Model validation did not run. The configuration request is incomplete.',
    zh: '未执行模型验证，配置请求未完成。',
  },
  probeConnectionFailed: {
    en: 'Model validation failed to connect or timed out. Subagent settings are unchanged.',
    zh: '模型验证失败：连接失败或请求超时。原 subagent 配置未更改。',
  },
  probeInterrupted: {
    en: 'Connection lost while validating the model response. Subagent settings are unchanged.',
    zh: '模型验证失败：读取模型响应时连接中断。原 subagent 配置未更改。',
  },
  probeFailed: {
    en: 'Model check failed (HTTP {status}): {detail}. Settings unchanged.',
    zh: '模型验证失败（HTTP {status}）：{detail}。原 subagent 配置未更改。',
  },
  probeUnauthorized: {
    en: 'Check your Being connection or API key',
    zh: '鉴权失败，请检查当前 Being 连接或自定义密钥',
  },
  probeCheckService: {
    en: 'Check the model name, endpoint, and service status',
    zh: '请检查模型名称、接口与服务状态',
  },
  probeStreamInterrupted: { en: 'Response stream failed or ended early', zh: '流式响应出错或中断' },
  probeStreamError: {
    en: 'The model service reported a streaming error',
    zh: '模型服务返回流式错误',
  },
  probeStreamIncomplete: { en: 'Incomplete streamed response', zh: '未收到完整流式生成结果' },
  probeInvalidJson: { en: 'The endpoint returned invalid JSON', zh: '接口未返回有效 JSON' },
  probeInvalidResult: {
    en: 'The model service returned an invalid result',
    zh: '模型服务返回无效结果',
  },
  probeIncomplete: { en: 'Incomplete model response', zh: '未收到完整生成结果' },
  configReadFailed: {
    en: 'Could not read subagent settings. Check your local Portal configuration file.',
    zh: '无法读取 subagent 配置，请检查本机 Portal 配置文件。',
  },
  defaultModelConnection: {
    en: 'Save a valid Being connection before using the default subagent model.',
    zh: '请先保存有效的 Being 连接，再使用默认 subagent 模型。',
  },
  checkEnabled: { en: 'Check whether the subagent is enabled.', zh: '请检查 subagent 启用状态。' },
  checkProvider: {
    en: 'Check the subagent provider, model, and key.',
    zh: '请检查 subagent 的提供商、模型和密钥配置。',
  },
  enterEndpoint: { en: 'Enter the custom model endpoint.', zh: '请填写自定义模型的接口地址。' },
  checkEndpoint: {
    en: 'Check the custom model endpoint and protocol.',
    zh: '请检查自定义模型的接口地址和协议。',
  },
  installTimeout: {
    en: 'Subagent installation timed out. Check your connection, then try again.',
    zh: 'subagent 安装超时，请检查网络后重试。',
  },
  installLaunchFailed: {
    en: 'Could not start subagent installation. Check Portal.',
    zh: '无法启动 subagent 安装，请检查 Portal 程序。',
  },
  installFailed: {
    en: 'Subagent setup failed. Check your connection and model settings, or clear the checkbox to connect first.',
    zh: 'subagent 安装或配置失败。请检查网络和模型配置；可取消勾选后先连接 Being。',
  },
  interrupted: {
    en: 'Run interrupted. Check the run history and saved files before trying again.',
    zh: '执行已中断，请先查看执行记录和已写入的文件，确认进度后再重试。',
  },
  taskTimeout: {
    en: 'The task reached its time limit.',
    zh: '任务已达到执行时限。',
  },
  executorExited: {
    en: 'Executor exited unexpectedly. Check the run history and saved files before trying again.',
    zh: '执行器意外退出，未确认任务完成。请先核对执行记录和已写入的文件，再重试。',
  },
  idle: {
    en: 'No useful model output for {seconds} seconds. Check the connection and progress before retrying.',
    zh: '模型已连续 {seconds} 秒没有返回有效内容。请检查模型连接，核对已有进度后重试。',
  },
  contextTooLong: {
    en: 'The context is still too large after compression. Shorten the input or put long material in a file.',
    zh: '压缩后仍超出模型上下文窗口。请缩短输入或将长材料放入文件，再继续执行。',
  },
  compressionFailed: {
    en: 'Context compression failed. Your session was preserved. Check the model service and progress before retrying.',
    zh: '上下文压缩失败，原会话已保留。请检查模型服务，核对已有进度后重试。',
  },
  webBatchFailed: {
    en: 'Too many web requests. The turn did not finish even after switching to one search at a time.',
    zh: '模型连续生成过多网页请求，切换为逐次检索后仍未能结束本轮。',
  },
  parallelToolsRejected: {
    en: 'The endpoint rejected the sequential tool call setting. Check tool call compatibility.',
    zh: '模型端点拒绝了逐次工具调用参数，请检查该端点的工具调用兼容性。',
  },
  toolProtocolFailed: {
    en: 'The model wrote tool instructions or errors as text. The last step did not run. Review the run history and retry from existing results.',
    zh: '模型在回复里写出了工具指令或报错。最后一步没有执行，任务已停止。可查看执行记录，再从已有结果重试。',
  },
  outputExhausted: {
    en: 'The model hit its output limit twice. The task could not finish.',
    zh: '模型连续两次耗尽单轮输出额度，任务未能完成。',
  },
  repeatedOutput: {
    en: 'The model service stopped this turn after detecting repeated output.',
    zh: '模型服务检测到连续重复输出，已中止本轮生成。',
  },
  requestLimit: {
    en: 'Pi stopped the model request before sending it because it exceeded 2 MiB. Shorten the instructions or read a smaller section. Session details shows the working folder for saved files.',
    zh: '执行中，Pi 在发送前检测到模型请求超过 2 MiB。请缩短说明或缩小读取范围。可在「会话信息」中查看工作目录，查找已保存的文件。',
  },
  imageUnsupported: {
    en: 'This model cannot receive images. Choose a model with image support or provide text and captions.',
    zh: '当前模型无法接收图片。请切换支持图片的模型，或提供文字与字幕。',
  },
  payloadTooLarge: {
    en: 'During execution, the model service rejected the request as too large (HTTP 413). {details} Shorten the instructions, reduce attachments or specify pages or sections to read. Find saved files in the working folder listed under Session details.',
    zh: '任务执行中，模型服务拒绝了过大的请求（HTTP 413）。{details}请缩短说明、减少附件，或指定要读取的页码或章节。可在「会话信息」中查看工作目录，查找已保存的文件。',
  },
  unauthorized: {
    en: 'Model authentication failed (HTTP 401). Check endpoint credentials in Model settings.',
    zh: '模型鉴权失败（HTTP 401），请检查“模型”设置中的接口凭据。',
  },
  forbidden: {
    en: 'Model access denied (HTTP 403). Check the permissions for these credentials.',
    zh: '模型服务拒绝访问（HTTP 403），请检查当前凭据的模型权限。',
  },
  httpRateLimit: {
    en: 'Model rate limit reached (HTTP 429). Try again later.',
    zh: '模型请求触发限流（HTTP 429），请稍后重试。',
  },
  rateLimit: {
    en: 'Model rate limit reached. Try again later.',
    zh: '模型请求触发限流，请稍后重试。',
  },
  contextOverflow: {
    en: 'The task exceeds the model’s context window. Shorten the input or start a new task.',
    zh: '任务上下文超出模型窗口上限，请精简输入或新开任务',
  },
  notFound: {
    en: 'Model or endpoint not found (HTTP 404). Check Model settings.',
    zh: '所选模型或接口地址不可用（HTTP 404），请检查“模型”设置。',
  },
  modelMissing: {
    en: 'Configured model not found. Check Model settings.',
    zh: '找不到配置的模型，请检查“模型”设置。',
  },
  streamDisconnected: {
    en: 'The model stream ended early without an upstream error message.',
    zh: '模型响应流提前断开，未收到具体的上游错误原因。',
  },
  noReason: { en: 'No details provided by the service', zh: '服务未提供具体原因' },
  httpError: {
    en: 'Model service error (HTTP {status}): {reason}',
    zh: '模型服务返回错误（HTTP {status}）：{reason}',
  },
  taskInterrupted: { en: 'Task interrupted: {reason}', zh: '任务中断：{reason}' },
  taskStopped: {
    en: 'The task stopped without an error message from the executor.',
    zh: '任务已停止，执行器未返回错误原因。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.subagent': typeof messages;
  }
}

export const t = translator(messages, 'main.subagent');
