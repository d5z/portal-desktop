import { translator } from '../../../shared/i18n';

export const messages = {
  appStoppedDueToExcessiveUpdates: {
    en: 'App stopped due to excessive updates.',
    zh: '应用更新过于频繁，已停止',
  },
  appFailedToRun: { en: 'App failed to run.', zh: '应用运行失败' },
  appStopped: { en: 'App stopped.', zh: '应用已停止' },
  pendingActionLimit: {
    en: 'Too many pending actions. Restart the app.',
    zh: '待处理操作过多，已停止，请重新启动',
  },
  appStoppedAfterATimeout: { en: 'App stopped after a timeout.', zh: '应用计算超时，已停止' },
  unableToStartLocalProcessingDetail: {
    en: 'Unable to start local processing. {detail}',
    zh: '无法启动本地计算：{detail}',
  },
  localStartupTimeout: {
    en: 'Local startup timed out. Restart to try again.',
    zh: '本地计算启动超时，请重新启动',
  },
  localStartupFailedRestartToTry: {
    en: 'Local startup failed. Restart to try again.',
    zh: '本地计算未能启动，请重新启动',
  },
  appsCannotContainOtherApps: { en: 'Apps cannot contain other apps.', zh: '应用不能嵌套应用' },
  invalidAppOutput: { en: 'Invalid app output.', zh: '应用输出无效' },
  interactiveTool: { en: 'Interactive tool', zh: '交互工具' },
  invalidGeneratedContentError: {
    en: 'Invalid generated content. {error}',
    zh: '生成内容格式不符合要求：{error}',
  },
  askBeingToFix: { en: 'Ask Being to fix', zh: '让 Being 修正' },
  repairApp: {
    en: 'Please fix the interactive interface. Client validation error: {error}. Keep the original task and correct the components that violate the protocol. Draw SVGs with diagram primitives instead of SVG strings in image. Return the complete intelligent-ui interface.',
    zh: '请修正刚才生成的交互界面。客户端校验错误：{error}。请保留原任务，修正不符合协议的组件；如果需要绘制 SVG，请使用 diagram 图元，而不是 image 中的 SVG 字符串。重新输出完整的 intelligent-ui 界面。',
  },
  restart: { en: 'Restart', zh: '重新启动' },
  play: { en: 'Play', zh: '播放' },
  isolatedRuntime: { en: 'Isolated runtime', zh: '隔离计算运行时' },
  preparingInteractiveContent: { en: 'Preparing interactive content…', zh: '正在准备交互体验…' },
  imageUnavailable: { en: '· Image unavailable', zh: '· 图片暂不可用' },
  copied: { en: 'Copied', zh: '已复制' },
  copyFailedTryAgain: { en: 'Copy failed. Try again.', zh: '复制失败，请重试' },
  copyChecklist: { en: 'Copy checklist', zh: '复制清单' },
  checklist: { en: 'Checklist', zh: '清单' },
  checklistProgress: { en: '{value} progress', zh: '{value}完成进度' },
  categories: { en: 'Categories', zh: '内容分类' },
  invalidBreakdown: {
    en: 'Breakdown requires valid nonnegative numbers.',
    zh: '组成比例需要有效的非负数值。',
  },
  interfaceDescriptionExceeds100Kb: {
    en: 'Interface description exceeds 100 KB.',
    zh: '界面描述超过 100 KB',
  },
  invalidDocumentShape: {
    en: 'Expected version: 1, title, state, and body.',
    zh: '需要 version: 1、title、state 和 body',
  },
  tooManyStateFields: { en: 'Too many state fields.', zh: '状态字段过多' },
  invalidStateField: { en: 'Invalid state field.', zh: '无效的状态字段' },
  expressionTooComplex: { en: 'Expression too complex.', zh: '表达式过于复杂' },
  invalidExpression: { en: 'Invalid expression.', zh: '无效的表达式' },
  unsupportedExpressionOperator: {
    en: 'Unsupported expression operator.',
    zh: '不支持的表达式操作',
  },
  invalidComponentTypeNestingOrId: {
    en: 'Invalid component type, nesting, or ID.',
    zh: '组件类型、层级或 id 无效',
  },
  nodeParent: {
    en: 'Place parent at the top level of the event alongside op and node, outside the node object.',
    zh: 'parent 是 node 事件的外层字段，须与 op、node 同级，不能放在 node 对象内。',
  },
  checkFieldNamesAndNestingAgainst: {
    en: 'Check field names and nesting against the component catalog.',
    zh: '请按组件目录检查字段名称和所在层级。',
  },
  unknownProperty: {
    en: 'Component “{id}” ({type}) has unknown properties: {properties}. {hint}',
    zh: '组件「{id}」（{type}）包含未知属性：{properties}。{hint}',
  },
  invalidComponentLabel: { en: 'Invalid component label.', zh: '组件标签无效' },
  invalidDescription: { en: 'Invalid description.', zh: '说明字段无效' },
  onlyStepperSupportsRange: { en: 'Only stepper supports range.', zh: 'range仅适用于stepper' },
  onlyChecklistSupportsCopyable: {
    en: 'Only checklist supports copyable.',
    zh: 'copyable仅适用于checklist',
  },
  whenRequiresABooleanExpression: {
    en: 'when requires a Boolean expression.',
    zh: 'when需要布尔表达式',
  },
  invalidAppearance: {
    en: 'appearance requires a design properties object.',
    zh: 'appearance需要设计属性对象',
  },
  invalidSpan: { en: 'span must be between 1 and 3.', zh: 'span必须为1到3' },
  unsupportedDesignPropertyKey: {
    en: 'Unsupported design property: {key}',
    zh: '不支持的设计属性：{key}',
  },
  changesMustContain120State: {
    en: 'changes must contain 1–20 state updates for a set button.',
    zh: 'changes仅用于set按钮，包含1到20个状态更新',
  },
  setMustReferToDeclaredState: {
    en: 'set must refer to declared state.',
    zh: 'set必须引用已声明状态',
  },
  setCannotChangeAStateValues: {
    en: 'set cannot change a state value’s type.',
    zh: 'set不能改变状态类型',
  },
  invalidProgressExpression: {
    en: 'progress requires a numeric expression and valid min/max.',
    zh: 'progress需要数值表达式及有效min/max',
  },
  invalidChoice: {
    en: 'choice requires a text selection and valid items.',
    zh: 'choice需要文本选择及有效items',
  },
  inputComponentsRequireAValidBind: {
    en: 'Input components require a valid bind.',
    zh: '输入组件需要有效的 bind',
  },
  invalidSliderRange: { en: 'Invalid slider range.', zh: '滑块范围无效' },
  toggleRequiresBooleanState: { en: 'Toggle requires Boolean state.', zh: '开关需要布尔状态' },
  inputRequiresTextState: { en: 'Input requires text state.', zh: '输入需要文本状态' },
  invalidOptions: { en: 'Invalid options.', zh: '选项无效' },
  unsupportedAction: { en: 'Unsupported action.', zh: '不支持的动作' },
  imageSource: {
    en: 'Image src must be an HTTPS URL or Base64 PNG, JPEG, or WebP bitmap. Use diagram primitives for SVG.',
    zh: '图片 src 仅支持 HTTPS 地址或 PNG/JPEG/WebP 的 Base64 位图；SVG 请使用 diagram 图元',
  },
  invalidOrOversizedAppCode: { en: 'Invalid or oversized app code.', zh: '应用代码无效或过长' },
  invalidComponentVariant: { en: 'Invalid component variant.', zh: '组件样式类型无效' },
  invalidHeadingLevel: { en: 'Invalid heading level.', zh: '标题层级无效' },
  headingRequiresALabel: { en: 'Heading requires a label.', zh: '标题需要 label' },
  invalidQuantityList: { en: 'Invalid quantity list.', zh: '数量列表无效' },
  quantityListsRequireNameAndValue: {
    en: 'Quantity lists require name and value columns.',
    zh: '数量列表需要名称和值两列',
  },
  invalidCheckboxSettings: { en: 'Invalid checkbox settings.', zh: '勾选配置无效' },
  invalidTimeline: { en: 'Invalid timeline.', zh: '时间线无效' },
  invalidTimelineItem: { en: 'Invalid timeline item.', zh: '时间线项目无效' },
  invalidChecklistItemProperties: {
    en: 'Invalid checklist item properties.',
    zh: '清单项目属性无效',
  },
  groupNamesMustBeShortText: { en: 'Group names must be short text.', zh: '分组需要简短文本' },
  onlyChecklistSupportsRowValues: {
    en: 'Only checklist supports row values.',
    zh: '行数值仅适用于checklist',
  },
  checkboxConflict: {
    en: 'Generated checkbox state conflicts with an existing field.',
    zh: '自动勾选状态与已有字段冲突',
  },
  tabsRequireTextSelectionState: {
    en: 'Tabs require text selection state.',
    zh: '标签页需要文本选择状态',
  },
  unknownDiagramAsset: { en: 'Unknown diagram asset.', zh: '未知图解素材' },
  explodedViewRequiresAValueBetween: {
    en: 'Exploded view requires a value between 0 and 1.',
    zh: '拆解状态需要 0 到 1 的数值',
  },
  invalidDiagramBounds: { en: 'Invalid diagram bounds.', zh: '图解范围无效' },
  diagramRequiresTextSelectionState: {
    en: 'Diagram requires text selection state.',
    zh: '图解需要文本选择状态',
  },
  diagramPart: {
    en: 'Component “{id}” (diagram) requires a part object at parts[{index}].',
    zh: '组件「{id}」（diagram）的 parts[{index}] 必须是部件对象',
  },
  diagramId: {
    en: 'Use a unique ID of up to 64 letters, digits, underscores, or hyphens starting with an English letter, such as step1. Put ① in label. Update shapes.part, bound state, options, and expressions that reference the ID.',
    zh: 'id 必须以英文字母开头，仅含字母、数字、下划线或连字符，最长 64 字符且不可重复（例如 step1；① 可放在 label 中）；修改 id 后请同步 shapes.part、绑定状态、选项及引用它的表达式',
  },
  invalidLabelLength: {
    en: 'label must be text up to 100 characters.',
    zh: 'label 必须是最多 100 字符的文本',
  },
  invalidDescriptionLength: {
    en: 'description must be text up to 2,000 characters. Use an empty string if unavailable.',
    zh: 'description 必须提供文本，最多 2000 字符（无说明可填空字符串）',
  },
  diagramIssues: {
    en: 'Component “{id}” (diagram), parts[{index}]: {value}',
    zh: '组件「{id}」（diagram）的 parts[{index}]：{value}',
  },
  invalidShapeType: { en: 'Invalid shape type.', zh: '图元类型无效' },
  rectangleDimensionsConflict: { en: 'Rectangle dimensions conflict.', zh: '矩形尺寸属性冲突' },
  invalidShapeCoordinates: { en: 'Invalid shape coordinates.', zh: '图元坐标无效' },
  invalidShapeFill: { en: 'Invalid shape fill.', zh: '图元填充无效' },
  invalidPath: { en: 'Invalid path.', zh: '路径无效' },
  invalidShapeText: { en: 'Invalid shape text.', zh: '图元文本无效' },
  invalidShapePartReference: { en: 'Invalid shape part reference.', zh: '图元部件引用无效' },
  invalidShapeColor: { en: 'Invalid shape color.', zh: '图元颜色无效' },
  unknownShapeProperty: { en: 'Unknown shape property.', zh: '未知图元属性' },
  missingShapeProperty: { en: 'Missing shape property.', zh: '图元属性缺失' },
  invalidShapeDimensions: { en: 'Invalid shape dimensions.', zh: '图元尺寸无效' },
  invalidTableData: { en: 'Invalid table data.', zh: '表格数据无效' },
  chartRequiresLabelAndValueColumns: {
    en: 'Chart requires label and value columns.',
    zh: '图表需要标签和值两列',
  },
  columnCountMismatch: { en: 'Column count mismatch.', zh: '数据列数不匹配' },
  onlyContainersSupportChildren: {
    en: 'Only containers support children.',
    zh: '仅容器支持 children',
  },
  splitSupportsUpToTwoChildren: {
    en: 'split supports up to two children.',
    zh: 'split最多容纳两项内容',
  },
  gallerySupportsUpToSixImages: {
    en: 'Gallery supports up to six images.',
    zh: '图库最多支持6张图片',
  },
  invalidTabs: {
    en: 'Tabs require titled sections. Select a child by ID.',
    zh: '标签页需要带标题的section，选择值为子节点id',
  },
  invalidActionResultYourSelectionWas: {
    en: 'Invalid action result. Your selection was kept.',
    zh: '操作结果无效，已保留当前选择',
  },
  interfaceExceedsTheSizeLimit: { en: 'Interface exceeds the size limit.', zh: '界面超过大小限制' },
  invalidInterfaceFormat: { en: 'Invalid interface format.', zh: '界面格式错误' },
  skippedAnIncompleteEventAskBeing: {
    en: 'Skipped an incomplete event. Ask Being to fix the generated content.',
    zh: '有界面事件缺少闭合括号，已跳过；请让 Being 修正生成内容',
  },
  interfaceEventsMustBeJsonObjects: {
    en: 'Interface events must be JSON objects.',
    zh: '界面事件必须是 JSON 对象',
  },
  mismatchedBracketsInInterfaceEvent: {
    en: 'Mismatched brackets in interface event.',
    zh: '界面事件的括号不匹配',
  },
  generationInterrupted: {
    en: 'Generation interrupted. Kept complete events and skipped the unfinished last event.',
    zh: '生成中断：最后一个界面事件未完成，已保留完整内容',
  },
  tooManyInterfaceEvents: { en: 'Too many interface events.', zh: '界面事件过多' },
  invalidEventFormat: { en: 'Invalid event format.', zh: '事件格式无效' },
  invalidEventSequenceNumber: { en: 'Invalid event sequence number.', zh: '事件序号无效' },
  interfaceAlreadyFinished: { en: 'Interface already finished.', zh: '界面已结束' },
  invalidBegin: { en: 'Invalid begin.', zh: '无效的 begin' },
  surfaceidMustContain1128Letters: {
    en: 'surfaceId must contain 1–128 letters, digits, underscores, or hyphens.',
    zh: 'surfaceId 需为 1–128 位字母、数字、下划线或连字符',
  },
  invalidUpdateMode: {
    en: 'Update mode must be replace or patch.',
    zh: '界面更新 mode 必须为 replace 或 patch',
  },
  invalidBaseRevision: {
    en: 'baseRevision must match the current positive integer revision.',
    zh: 'baseRevision 必须是当前界面的正整数版本号',
  },
  patchVersionMismatch: {
    en: 'Patch requires the current version of the matching surfaceId.',
    zh: '增量更新缺少原界面，请提供对应 surfaceId 的当前版本',
  },
  missingBegin: { en: 'Missing begin.', zh: '缺少 begin' },
  invalidStateKey: { en: 'Invalid state key.', zh: '无效的状态键' },
  invalidNode: { en: 'Invalid node.', zh: '无效的节点' },
  tooManyComponents: { en: 'Too many components.', zh: '组件过多' },
  removeRequiresAnExistingComponentId: {
    en: 'remove requires an existing component ID.',
    zh: 'remove 需要已存在的组件 id',
  },
  unknownEvent: { en: 'Unknown event.', zh: '未知事件' },
  invalidEventSyntax: { en: 'Invalid event syntax.', zh: '事件格式错误' },
  nodesNestedTooDeeply: { en: 'Nodes nested too deeply.', zh: '节点嵌套过深' },
  circularNodeReference: { en: 'Circular node reference.', zh: '节点引用循环' },
  invalidParent: {
    en: 'Missing parent or circular component reference.',
    zh: '有组件缺少父节点或存在循环引用',
  },
  generationInterruptedHint: {
    en: 'Generation interrupted. Completed content preserved.',
    zh: '生成中断：保留已完成的界面',
  },
  componentMissingAParent: { en: 'Component missing a parent.', zh: '有组件缺少父节点' },
  updateError: { en: 'Interface unchanged. {error}', zh: '界面未更新：{error}' },
  updatingOriginalInterface: { en: 'Updating original interface…', zh: '正在更新原界面…' },
  interactiveInterface: { en: 'Interactive interface', zh: '交互界面' },
  updatedValue: { en: 'Updated “{value}”', zh: '已更新「{value}」' },
  viewOriginal: { en: 'View original', zh: '查看原界面' },
  interfaceVersion: { en: 'Interface version', zh: '界面版本' },
  latestRevision: { en: 'Latest · v{revision}', zh: '最新 · 第 {revision} 版' },
  historicalPreviewHint: {
    en: 'History preview · Changes won’t affect the current version',
    zh: '历史预览 · 选择不会影响当前版本',
  },
  unsavedSurface: {
    en: 'The original interface was not saved. Output a complete interface with a new surfaceId.',
    zh: '原界面尚未成功保存，不能基于它更新。请用新的 surfaceId 输出完整界面。',
  },
  revisionRequired: {
    en: 'Missing baseRevision. This surfaceId is at revision {revision}. To update, include baseRevision:{revision2} in begin. For a new interface, use a new surfaceId.',
    zh: '更新缺少 baseRevision。此 surfaceId 已有第 {revision} 版；修改原界面请在 begin 中填写 baseRevision:{revision2}，新建界面请使用新的 surfaceId。',
  },
  revisionType: {
    en: 'baseRevision must be a positive integer. The current revision is {revision}. The protocol version (2) is separate from the interface revision.',
    zh: 'baseRevision 必须是数字形式的正整数；当前界面为第 {revision} 版。协议 version:2 与界面版本号不同。',
  },
  revisionConflict: {
    en: 'This update targets revision {baseRevision}, but revision {revision} is current. The original was preserved. Regenerate the update against the current revision.',
    zh: '更新基于第 {baseRevision} 版，但当前界面为第 {revision} 版。为避免覆盖已有修改，已保留原界面；请基于当前版本重新生成更新。',
  },
  missingSurface: {
    en: 'Unable to find the interface. Output the full interface with a new surfaceId.',
    zh: '找不到要更新的界面，请重新输出完整界面并使用新的 surfaceId。',
  },
  repairUnsaved: {
    en: 'Please fix the unsaved interface “{id}”. Client error: {error}. Keep the original task and valid content, return the complete intelligent-ui interface with a new unique surfaceId, omit baseRevision, and end with commit.',
    zh: '请修正未成功保存的界面「{id}」。客户端报告：{error}。保留原任务和有效内容，请使用新的唯一 surfaceId 输出完整 intelligent-ui 界面，省略 baseRevision，以 commit 结束。',
  },
  repairRevision: {
    en: 'Please fix the update for interface {id}. Client report: {error}\nThe saved revision is {revision}. The protocol version is always 2 and is separate from baseRevision.\nUse an intelligent-ui code fence. Start with this event:\n{value}\nThen output the full set of state and node events, ending with {"op":"commit"}. Keep the original task, node IDs, and state keys so the client can retain user choices. Include baseRevision and reuse the existing surfaceId.',
    zh: '请修正界面 {id} 的更新。客户端报告：{error}\n当前已保存的是第 {revision} 版；协议 version 固定为 2，与 baseRevision 不同。\n请使用 intelligent-ui 代码围栏，第一条事件为：\n{value}\n然后输出完整的 state/node 事件，最后输出 {"op":"commit"}。保留原任务内容、稳定节点 id 和状态键，客户端会保留用户选择。不要省略 baseRevision，也不要为更新重复创建新 surfaceId。',
  },
  generating: { en: 'Generating', zh: '正在生成' },
  selectionHint: {
    en: 'Include this interface and current selections in the next message',
    zh: '将此界面及当前选择带入下一条消息',
  },
  collapseInterface: { en: 'Collapse interface', zh: '收起界面' },
  expandInterface: { en: 'Expand interface', zh: '展开界面' },
  moreInterfaceOptions: { en: 'More interface options', zh: '界面更多选项' },
  backToPreview: { en: 'Back to preview', zh: '返回预览' },
  receivingInterfaceDescription: {
    en: 'Receiving interface description…',
    zh: '正在接收界面描述…',
  },
  availableContentPreserved: { en: ' · Available content preserved', zh: ' · 已保留可用内容' },
  updateNotice: { en: 'Interface unchanged. {notice}{value}', zh: '界面未更新：{notice}{value}' },
  repairInterface: {
    en: 'Please fix the generated interface “{value}”. Client report: {notice}. Correct the indicated nodes, fields, and nesting without removing other valid properties. In a node event, parent belongs alongside op and node, outside the node object. section.value, slider.value, and description on list and checklist items are valid. Preserve the original requirements and valid content. Return a complete intelligent-ui interface. Linked results must use bound state. Only claim client validation if verified in the client. Parsing JSON alone is insufficient.',
    zh: '请修正刚才生成的智能界面「{value}」。客户端报告：{notice}。请优先按上述错误中的节点、字段和层级修正，不要猜测删除其他合法属性。node 事件的 parent 必须与 op、node 同级，不能写入 node 对象；section.value、slider.value 和 list/checklist 项目的 description 都是合法字段。保留原需求和有效内容，重新输出完整的 intelligent-ui 界面；联动结果必须实际引用绑定状态。JSON 能解析不等于客户端校验通过，未经实际验证不要声称通过。',
  },
  currentSelection: {
    en: 'Current selections for “{title}”:\n{value}',
    zh: '界面「{title}」的当前选择：\n{value}',
  },
  continueWithSelection: {
    en: 'Please continue with the following selections.\n\n{text}',
    zh: '请根据以下当前选择继续处理。\n\n{text}',
  },
  actionFailed: { en: 'Action failed', zh: '操作失败' },
  addedToDraftEditBeforeSending: {
    en: 'Added to draft. Edit before sending.',
    zh: '已放入输入框，可编辑后发送',
  },
  decreaseValue: { en: 'Decrease {value}', zh: '减少{value}' },
  increaseValue: { en: 'Increase {value}', zh: '增加{value}' },
  reset: { en: 'Reset', zh: '重置' },
  addToDraft: { en: 'Add to draft', zh: '带入草稿' },
  table: { en: 'Table', zh: '表格' },
  pagination: { en: '{value} pagination', zh: '{value}分页' },
  items: { en: 'items ·', zh: '项 ·' },
  previousPage: { en: 'Previous page', zh: '上一页' },
  nextPage: { en: 'Next page', zh: '下一页' },
  trendChart: { en: 'Trend chart', zh: '趋势图' },
  viewChartData: { en: 'View chart data', zh: '查看图表数据' },
  interactiveDiagram: { en: 'Interactive diagram', zh: '交互图解' },
  assembled: { en: 'Assembled', zh: '完整装配' },
  explodedView: { en: 'Exploded view', zh: '拆解程度' },
  explodedStructure: { en: 'Exploded structure', zh: '拆解结构' },
  choosePart: { en: 'Choose part', zh: '选择部件' },
  exploreTheStructure: { en: 'Explore the structure', zh: '探索结构' },
  bicycleHint: {
    en: 'The frame supports your weight. The drivetrain turns pedaling into motion. Choose a part to see how the five systems work together.',
    zh: '车架承载重量，传动系统将踩踏变成前进的动力。点选部件，了解五个系统如何共同工作。',
  },
  diagramHint: {
    en: 'Select a part or label to learn what it does and how it connects.',
    zh: '点选图中的部件或标签，查看它的作用与连接关系。',
  },
  revision: { en: 'v{revision}', zh: '第 {revision} 版' },
  contextTooLarge: {
    en: 'Intelligent UI content is too long to send. Shorten it or disable Intelligent UI for this message and try again.',
    zh: '当前智能 UI 内容过长，未发送。请缩短填写内容，或关闭“本条使用智能 UI”后重试。',
  },
} as const;

declare module '../../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.shared.intelligent-ui': typeof messages;
  }
}

export const t = translator(messages, 'renderer.shared.intelligent-ui');
