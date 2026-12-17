/**
 * Locale copy for the "Command Code" settings page, and the declaration that
 * merges the page's namespace into the framework's `LocaleNamespaceMap` so
 * `ctx.locale.register` / `ctx.slots.register(..., { locale })` are typed.
 *
 * zh is the source of truth for the key set (repo convention); en must carry
 * the exact same keys — a mismatch is a compile error at the register site.
 *
 * 账号开通的状态文案也收在这里：宿主与浏览器侧控制器只产出语义键
 * （`EnrollmentMessageKey`），界面语言只有这一侧知道，文案因此只有一个来源。
 */
import type { EnrollmentMessageKey } from '../enrollment-wire.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'settings.commandcode': SettingsCommandCodeKey
  }
}

/** Dictionary keys of the Command Code settings page. */
export type SettingsCommandCodeKey =
  | 'openAnalytics'
  | 'nav'
  | 'title'
  | 'intro'
  | 'apiKey'
  | 'apiKeyHint'
  | 'apiKeySet'
  | 'apiKeyUnset'
  | 'apiKeyLocked'
  | 'apiBase'
  | 'requestTimeoutMs'
  | 'requestTimeoutMsHint'
  | 'streamIdleTimeoutMs'
  | 'streamIdleTimeoutMsHint'
  | 'transportMaxRetries'
  | 'transportMaxRetriesHint'
  | 'offloadSeenImagesForCache'
  | 'offloadSeenImagesForCacheHint'
  | 'advancedSettings'
  | 'advancedSettingsHint'
  | 'groupOverriddenOne'
  | 'groupOverriddenMany'
  | 'groupInvalid'
  | 'saveLocate'
  | 'accountsSummaryOne'
  | 'accountsSummaryMany'
  | 'accountsSummaryIssues'
  | 'visibleModelsSummary'
  | 'visibleModelsSummaryAll'
  | 'filterModelsByPlan'
  | 'filterModelsByPlanHint'
  | 'webSearch'
  | 'webSearchHint'
  | 'showSidebarQuota'
  | 'showSidebarQuotaHint'
  | 'zdr'
  | 'zdrHint'
  | 'zdrOverridesTitle'
  | 'zdrOverridesHint'
  | 'zdrSupportedTag'
  | 'zdrUnsupportedTag'
  | 'accountsTitle'
  | 'accountsHint'
  | 'accountAdd'
  | 'accountDefault'
  | 'modelSearchPlaceholder'
  | 'modelSearchEmpty'
  | 'modelSearchClear'
  | 'modelSelectAll'
  | 'modelDeselectAll'
  | 'modelInvertSelection'
  | 'modelGroupToggleAll'
  | 'modelGroupToggleNone'
  | 'modelStale'
  | 'visibleModelsTitle'
  | 'visibleModelsHint'
  | 'visibleModelsPick'
  | 'visibleModelsCount'
  | 'visibleModelsCountOf'
  | 'visibleModelsShowAll'
  | 'visibleModelsStaleHint'
  | 'visibleModelsCleanStale'
  | 'contextWindow'
  | 'contextWindowHint'
  | 'contextOverridesTitle'
  | 'contextOverridesHint'
  | 'contextOverrideAdd'
  | 'contextOverrideRemove'
  | 'contextOverrideModel'
  | 'contextOverrideValue'
  | 'contextOverrideNoCatalog'
  | 'contextOverrideEmpty'
  | 'modelNamesTitle'
  | 'modelNamesHint'
  | 'modelNamesAdd'
  | 'modelNamesRemove'
  | 'modelNamesModel'
  | 'modelNamesValue'
  | 'modelNamesNoCatalog'
  | 'modelNamesEmpty'
  | 'listCountOne'
  | 'listCountMany'
  | 'contextWindowTooSmall'
  | 'contextWindowTooLarge'
  | 'contextWindowInvalid'
  | 'maxOutputTokens'
  | 'maxOutputTokensHint'
  | 'maxOutputTokensTooSmall'
  | 'maxOutputTokensTooLarge'
  | 'maxOutputTokensInvalid'
  | 'overridden'
  | 'helpShowFor'
  | 'reset'
  | 'unitSeconds'
  | 'unitTokens'
  | 'unitRetries'
  | 'placeholderCatalog'
  | 'placeholderAuto'
  | 'invalidNumber'
  | 'numberTooSmall'
  | 'numberTooLarge'
  | 'durationTooSmall'
  | 'durationTooLarge'
  | 'durationInvalid'
  | 'readOnly'
  | 'save'
  | 'saving'
  | 'saved'
  | 'saveFailed'
  | 'writeConflict'
  | 'writeConfigUnconfirmed'
  | 'writeConfigUnconfirmedKey'
  | 'writeConfigLockTimeout'
  | 'writeConfigLockTimeoutKey'
  | 'writeConfigPermission'
  | 'writeConfigPermissionKey'
  | 'writeConfigOverridden'
  | 'writeConfigOverriddenKey'
  | 'writeConfigReloaded'
  | 'writeConfigReloadedKey'
  | 'writeHostError'
  | 'writeConfigSaved'
  | 'writeKeyNotIssued'
  | 'writeKeyUnconfirmed'
  | 'writeKeyConfirmed'
  | 'writeTargetBefore'
  | 'writeTargetAfter'
  | 'writeClosed'
  | 'writeCleanupPending'
  | 'writeRefreshFailed'
  | 'writeRefreshRetry'
  | 'writeStateUnknown'
  | 'writeCredentialRefNote'
  | 'unsavedChanges'
  | 'saveInvalid'
  | 'discard'
  | 'cancel'
  | 'show'
  | 'hide'
  | 'usageRefresh'
  | 'usageRefreshing'
  | 'usageLoading'
  | 'usageError'
  | 'usageRequests'
  | 'usageFailed'
  | 'usageCompleted'
  | 'usageBillingPeriod'
  | 'usageToday'
  | 'usageTodaySpend'
  | 'usagePeriodSection'
  | 'usageSuccessRate'
  | 'usageCost'
  | 'usageTokens'
  | 'usageTokensIn'
  | 'usageTokensOut'
  | 'usagePurchased'
  | 'usageFree'
  | 'usageFiveHour'
  | 'usageWeekly'
  | 'usageMonthlyLeft'
  | 'usageMonthlyDepleted'
  | 'usageExceeded'
  | 'usageReset'
  | 'usagePartial'
  | 'usageKeyInvalid'
  | 'usageKeyInvalidHint'
  | 'usageServiceUnavailable'
  | 'usageServiceUnavailableHint'
  | 'usageNetworkError'
  | 'usageNetworkHint'
  | 'usageInvalidResponse'
  | 'usageInvalidResponseHint'
  | 'usageUpdated'
  | 'usagePeriodEnd'
  | 'usageActive'
  | 'usageCooldown'
  | 'usageInvalidKey'
  | 'usageUnconfigured'
  | 'pluginDetails'
  | 'pluginUpdateTo'
  | 'pluginReleaseNotes'
  | 'pluginSaveBeforeUpdate'
  | 'pluginAccountBusyBeforeUpdate'
  | 'pluginNavigationFailed'
  | 'pluginUpdateTitle'
  | 'pluginUpdateDescription'
  | 'pluginUpdateDefaultRegistry'
  | 'pluginUpdateConfirm'
  | 'pluginUpdateChecking'
  | 'pluginUpdateRemoving'
  | 'pluginUpdateInstalling'
  | 'pluginUpdateRestoring'
  | 'pluginUpdateApplied'
  | 'pluginUpdateRestart'
  | 'pluginUpdateOverridden'
  | 'pluginUpdateRestored'
  | 'pluginUpdateRestoreFailed'
  | 'pluginUpdateFailed'
  | 'pluginUpdateUnknown'
  | 'pluginUpdateStartFailed'
  | 'loginTitle'
  | 'loginHintIdle'
  | 'loginButton'
  | 'loginStarting'
  | 'loginWaiting'
  | 'loginOpenLink'
  | 'loginCancel'
  | 'loginSuccess'
  | 'loginUnavailable'
  | 'loginDenied'
  | 'loginTimeout'
  | 'loginInvalidKey'
  | 'loginNetwork'
  | 'loginStoreFailed'
  | 'loginCancelled'
  | 'loginTargetChanged'
  | 'loginTargetChangedAfterWrite'
  | 'loginFailedGeneric'
  | 'cardTitle'
  | 'cardRouteActive'
  | 'cardLoadingHint'
  | 'cardRegistrationHint'
  | 'accountsRotationHint'
  | 'accountModeAuto'
  | 'accountModePinned'
  | 'accountStatusPinned'
  | 'accountActions'
  | 'accountActionPin'
  | 'accountActionUnpin'
  | 'accountActionLogin'
  | 'accountActionKey'
  | 'accountActionRename'
  | 'accountActionClearKey'
  | 'accountActionRemove'
  | 'accountRemoveConfirm'
  | 'accountClearKeyConfirm'
  | 'accountConfirmRemove'
  | 'accountConfirmClear'
  | 'accountApply'
  | 'accountNoKeyHint'
  | 'accountAddHint'
  | 'accountAddLogin'
  | 'accountAddPaste'
  | 'accountAddConfirm'
  | 'accountAddCancel'
  | 'accountAddStart'
  | 'accountAddMethod'
  | 'accountAddLinkHint'
  | 'accountAddOpenLink'
  | 'accountNamePlaceholder'
  | 'accountNameN'
  | 'accountNameSaveRetry'
  | 'accountNameAcceptExisting'
  | 'accountKeyPlaceholder'
  | 'accountOpFailed'
  | 'accountCleanupPending'
  | 'accountCleanupRetry'
  | 'accountEnrollmentCleanupRetry'
  | 'accountRefSeparator'
  | 'accountModels'
  | 'accountModelsHint'
  | 'accountModelOwner'
  | 'modelPick'
  | 'modelCount'
  | 'modelAllowance'
  | 'modelAllowanceTitle'
  | 'modelCatalogFailed'
  | 'modelsTitle'
  | 'contextTitle'
  | 'privacyTitle'
  // 账号开通状态的语义键：宿主与浏览器侧控制器共同产出，见 `EnrollmentMessageKey`。
  | EnrollmentMessageKey

export const zh: Record<SettingsCommandCodeKey, string> = {
  openAnalytics: '用量分析',
  nav: 'Command Code',
  title: 'Command Code',
  intro: '账户操作立即生效；其余改动点底部「保存」。密钥仅存于本机凭据服务，不回显。',
  apiKey: 'API 密钥',
  apiKeyHint: '在 commandcode.ai 控制台创建。留空保存不会覆盖已存储的密钥。',
  apiKeySet: '已配置',
  apiKeyUnset: '未配置',
  apiKeyLocked: '密钥由只读来源提供',
  apiBase: 'API 地址',
  requestTimeoutMs: '请求超时',
  requestTimeoutMsHint: '等待首个字节的超时，默认 300 秒；Provider API 要等上游模型吐出第一个 token 才返回，上游慢时可调高。',
  streamIdleTimeoutMs: '流空闲超时',
  streamIdleTimeoutMsHint: '生成流停滞多久视为断连，默认 300 秒（长思考模型可能静默数分钟）。',
  transportMaxRetries: '网络失败重试次数',
  transportMaxRetriesHint: '连接失败时自动重试的次数，默认 5 次（约 15 秒）；填 0 不重试，限流与 5xx 的重试不受影响。',
  offloadSeenImagesForCache: '已看过的图片不再重复发送',
  offloadSeenImagesForCacheHint: '仅 CLI 传输。模型回复过的旧图片改用文字占位，减少新增图片时的缓存回退；重看需重新读取或附加。',
  advancedSettings: '高级设置',
  advancedSettingsHint: '隐私、联网与显示选项。',
  groupOverriddenOne: '已自定义 1 项',
  groupOverriddenMany: '已自定义 {count} 项',
  // 分组头的摘要徽标：收起时不展开也能看出该组现状（决策记录第十章第4条）。
  groupInvalid: '有未填好的数字',
  saveLocate: '定位',
  accountsSummaryOne: '1 个账户',
  accountsSummaryMany: '{count} 个账户',
  accountsSummaryIssues: '{count} 个异常',
  visibleModelsSummary: '显示范围 {count} 个',
  visibleModelsSummaryAll: '显示全部模型',
  filterModelsByPlan: '隐藏套餐外模型',
  filterModelsByPlanHint: '只显示套餐内模型；按需余额账户仍显示全部。',
  webSearch: '用 Command Code 承载联网搜索',
  webSearchHint: '用同一密钥承载 dsh 的 web_search；「网页搜索」里已指定其他后端时本开关不生效。',
  showSidebarQuota: '在侧边栏显示额度卡片',
  showSidebarQuotaHint: '在侧边栏底部显示套餐与额度卡片，点击打开完整仪表盘；关闭时不在后台刷新用量。',
  zdr: '零数据保留（ZDR）',
  zdrHint: '仅使用不留存、不训练的上游；可用模型可能更少且价格通常更高。',
  zdrOverridesTitle: 'ZDR 例外模型',
  zdrOverridesHint: '仅 ZDR 开启时生效；选中的模型不使用 ZDR。',
  zdrSupportedTag: '支持 ZDR',
  zdrUnsupportedTag: '不支持 ZDR',
  accountsTitle: '账户',
  accountsHint: '可以添加多个账户：当前账户达到用量限额或密钥失效时，请求会自动切换到下一个。',
  accountAdd: '添加账户',
  accountDefault: '默认账户',
  modelSearchPlaceholder: '搜索模型…',
  modelSearchEmpty: '没有匹配的模型。',
  modelSearchClear: '清除搜索',
  modelSelectAll: '全选当前列表（{count}）',
  modelDeselectAll: '取消全选（{count}）',
  modelInvertSelection: '反选当前列表（{count}）',
  modelGroupToggleAll: '全选',
  modelGroupToggleNone: '取消',
  modelStale: '已下架',
  modelAllowance: '${amount}/月',
  modelAllowanceTitle: '该模型每月可用的额度（美元）。套餐内所有模型共用同一个月度额度池，这不是额外赠送的额度。',
  visibleModelsTitle: '自定义显示范围',
  visibleModelsHint: '只列出勾选的模型，都不勾选＝显示全部。网页与终端共用。',
  visibleModelsPick: '选择要保留的模型…',
  visibleModelsCount: '已选 {count} 个模型',
  visibleModelsCountOf: '已选 {count} / {total} 个模型',
  visibleModelsShowAll: '显示全部',
  visibleModelsStaleHint: '有 {count} 个已选模型在目录中找不到了（可能已下架），不影响其他模型；可清理或保留。',
  visibleModelsCleanStale: '清理失效（{count}）',
  contextWindow: '自定义上下文长度',
  contextWindowHint: '覆盖目录公布的上下文窗口，影响上下文计量与自动压缩；留空跟随目录，支持 32K、1M。',
  contextOverridesTitle: '专属上下文长度',
  contextOverridesHint: '为单个模型设置上下文长度，优先于上面的全局值；只能选自定义显示范围内的模型。',
  contextOverrideAdd: '添加',
  contextOverrideRemove: '移除该模型的上下文覆盖',
  contextOverrideModel: '模型',
  contextOverrideValue: '上下文长度',
  contextOverrideNoCatalog: '模型目录尚未加载，暂时无法添加专属上下文长度。',
  contextOverrideEmpty: '暂无覆盖 · 所有模型跟随目录默认',
  modelNamesTitle: '自定义显示名称',
  modelNamesHint: '为单个模型指定选择器里显示的名称，便于按名称判断条件的插件匹配；留空沿用目录名。',
  modelNamesAdd: '添加',
  modelNamesRemove: '移除该模型的名称',
  modelNamesModel: '模型',
  modelNamesValue: '显示名称',
  modelNamesNoCatalog: '模型目录尚未加载，暂时无法添加自定义显示名称。',
  modelNamesEmpty: '暂无重命名 · 列表使用目录给出的名称',
  listCountOne: '1 项',
  listCountMany: '{count} 项',
  contextWindowTooSmall: '上下文长度不能小于 1',
  contextWindowTooLarge: '上下文长度不能大于 10,000,000',
  contextWindowInvalid: '请输入有效的整数 token 数',
  maxOutputTokens: '单轮输出上限',
  maxOutputTokensHint: '留空按模型推导；0＝不发送该字段（仅 CLI 与 OpenAI，Claude 的 Messages 端点必填）。上限 131072，支持 64K。',
  maxOutputTokensTooSmall: '输出上限不能小于 0（0 表示不发送该字段）',
  maxOutputTokensTooLarge: '输出上限不能大于 131072（网关上限）',
  maxOutputTokensInvalid: '请输入 0 或有效的整数 token 数',
  overridden: '已自定义',
  helpShowFor: '查看{label}说明',
  reset: '重置',
  // 数字输入框右侧的单位后缀；标签里不再重复单位。
  unitSeconds: '秒',
  unitTokens: 'tokens',
  unitRetries: '次',
  // 空输入框里的占位：说明留空时实际用的是什么。
  placeholderCatalog: '跟随目录',
  placeholderAuto: '自动',
  invalidNumber: '无效数字',
  numberTooSmall: '重试次数不能小于 0',
  numberTooLarge: '重试次数不能大于 50',
  durationTooSmall: '不能小于 0.001 秒（1 毫秒）',
  durationTooLarge: '不能大于 3600 秒',
  durationInvalid: '请输入秒数，最多保留三位小数',
  readOnly: '当前配置为只读。',
  save: '保存',
  saving: '保存中',
  saved: '设置已保存',
  saveFailed: '保存失败，请重试。',
  writeConflict: '待提交字段已被其他操作修改，配置未写入；请核对后再保存。',
  writeConfigUnconfirmed: '配置保存失败，未写入宿主；请稍后重试。',
  writeConfigUnconfirmedKey: '保存失败，配置与密钥均未写入宿主；请稍后重试。',
  writeConfigLockTimeout: '其他插件正在更新或有写入占用配置锁，本次未写入；请等待完成后重试（若持续出现，可重启 DSH 或删除报错中的 .lock 文件）。',
  writeConfigLockTimeoutKey: '其他插件正在更新或有写入占用配置锁，配置与密钥均未写入；请等待完成后重试（若持续出现，可重启 DSH 或删除报错中的 .lock 文件）。',
  writeConfigPermission: '配置文件或目录无写入权限（或被系统/安全软件拦截），本次未写入；请检查 .dsh 目录权限后重试。',
  writeConfigPermissionKey: '配置文件或目录无写入权限（或被系统/安全软件拦截），配置与密钥均未写入；请检查 .dsh 目录权限后重试。',
  writeConfigOverridden: '该配置正被全局配置或启动参数覆盖，无法在当前页面修改；请先调整上层配置后重试。',
  writeConfigOverriddenKey: '该配置正被全局配置或启动参数覆盖，配置与密钥均未写入；请先调整上层配置后重试。',
  writeConfigReloaded: '插件或配置项刚发生重载，本次未写入；请刷新页面后重试。',
  writeConfigReloadedKey: '插件或配置项刚发生重载，配置与密钥均未写入；请刷新页面后重试。',
  writeHostError: '宿主返回：{message}',
  writeConfigSaved: '配置已保存。',
  writeKeyNotIssued: '密钥操作尚未发出；请核对后重试。',
  writeKeyUnconfirmed: '密钥操作未获确认；请核对后手动重试。',
  writeKeyConfirmed: '原引用的密钥操作已获确认。',
  writeTargetBefore: '默认密钥的目标槽位已变更，本次密钥修改未发出；请确认当前账户后重试。',
  writeTargetAfter: '旧密钥槽位的修改已发出，但默认密钥槽位随后发生变更；请核对新旧两个槽位。',
  writeClosed: '页面已关闭或刷新，尚未发出的操作已取消；已完成保存的修改仍保留。',
  writeCleanupPending: '账号修改已保存，旧密钥的清理尚未完成，请点重试清理。',
  writeRefreshFailed: '密钥状态刷新失败；已获确认的写入仍有效。',
  writeRefreshRetry: '仅刷新密钥状态',
  writeStateUnknown: '密钥状态尚未确认',
  writeCredentialRefNote: '（原引用：{ref}）',
  unsavedChanges: '有未保存的更改',
  saveInvalid: '有字段填写不正确，修正后才能保存',
  discard: '放弃',
  cancel: '取消',
  show: '显示',
  hide: '隐藏',
  usageRefresh: '刷新',
  usageRefreshing: '刷新中…',
  usageLoading: '正在获取账户用量…',
  usageError: '用量获取失败',
  usageRequests: '请求',
  usageFailed: '失败',
  usageSuccessRate: '成功率',
  usageCost: '花费',
  usageCompleted: '成功',
  usageBillingPeriod: '官方账期用量',
  usageToday: '今日',
  usageTodaySpend: '今日花费',
  usagePeriodSection: '本账期',
  usageTokens: 'Token',
  usageTokensIn: '入',
  usageTokensOut: '出',
  usagePurchased: '已购',
  usageFree: '赠送',
  usageFiveHour: '5 小时窗口',
  usageWeekly: '每周窗口',
  usageMonthlyLeft: '月额度剩余',
  usageMonthlyDepleted: '月额度已用完，已购与赠送余额将无法使用。',
  usageExceeded: '已超限',
  usageReset: '重置于',
  usagePartial: '部分端点数据不可用',
  usageKeyInvalid: 'API 密钥无效或已过期',
  usageKeyInvalidHint: '服务端拒绝了全部请求（401）。请检查该账户配置的密钥，或到 commandcode.ai 控制台重新生成。',
  usageServiceUnavailable: 'Command Code 服务暂时不可用',
  usageServiceUnavailableHint: '服务端返回了错误（5xx），稍后点击刷新重试。',
  usageNetworkError: '无法连接 Command Code 服务',
  usageNetworkHint: '所有请求都没有到达服务端。请检查网络连接或插件配置中的服务地址。',
  usageInvalidResponse: 'Command Code 响应无法读取',
  usageInvalidResponseHint: '已收到响应，但正文读取或解析失败。下方详情可区分读取超时、中断与格式异常；可先点击刷新重试。',
  usageUpdated: '更新于',
  usagePeriodEnd: '账期截止',
  usageActive: '当前使用',
  usageCooldown: '限额冷却中',
  usageInvalidKey: '密钥无效',
  usageUnconfigured: '该账户尚未配置 API 密钥。',
  pluginDetails: '插件详情',
  pluginUpdateTo: '更新到 v{version}',
  pluginReleaseNotes: '查看 v{version} 发布说明',
  pluginSaveBeforeUpdate: '更新前请先保存或放弃设置修改。',
  pluginAccountBusyBeforeUpdate: '请先完成或取消正在进行的账号操作。',
  pluginNavigationFailed: '暂时无法打开插件详情，请重试。',
  pluginUpdateTitle: '将 Command Code 从 v{from} 更新到 v{version}',
  pluginUpdateDescription: 'DSH 将优先使用 {registry}。更新期间此设置页可能暂时消失；若未恢复，可从侧栏「插件」重新安装。',
  pluginUpdateDefaultRegistry: '默认 npm 源',
  pluginUpdateConfirm: '确认更新',
  pluginUpdateChecking: '正在检查 v{version}…',
  pluginUpdateRemoving: '正在卸载当前版本…',
  pluginUpdateInstalling: '正在安装 v{version}…',
  pluginUpdateRestoring: '更新失败，正在恢复原版本…',
  pluginUpdateApplied: '已更新到 v{version}。',
  pluginUpdateRestart: '已安装 v{version}，重启 DSH 后生效。',
  pluginUpdateOverridden: '已安装 v{version}。运行状态受更高优先级配置控制，请查看插件详情。',
  pluginUpdateRestored: '更新失败，已重新安装 v{from}。',
  pluginUpdateRestoreFailed: '更新和恢复均失败，请在侧栏「插件」核对安装状态。',
  pluginUpdateFailed: '未能更新到 v{version}，请在插件详情查看可用版本。',
  pluginUpdateUnknown: '更新结果未确认，请先在插件详情核对已安装版本。',
  pluginUpdateStartFailed: '未能开始更新，请核对插件详情后重试。',
  loginTitle: '通过官方登录获取密钥',
  loginHintIdle: '也可通过网页授权自动获取并保存密钥。',
  loginButton: '登录 Command Code',
  loginStarting: '正在启动本地回调服务…',
  loginWaiting: '等待在浏览器中完成授权；若页面未自动打开，请点击授权链接。',
  loginOpenLink: '打开授权页面',
  loginCancel: '取消登录',
  loginSuccess: '已登录为',
  loginUnavailable: '此环境暂不支持登录流程，请手动粘贴密钥。',
  loginDenied: '授权被拒绝。可重试，或手动粘贴密钥。',
  loginTimeout: '登录超时：未在规定时间内完成浏览器授权，请重试。',
  loginInvalidKey: '获取到的密钥未通过校验（401），请重试或手动粘贴。',
  loginNetwork: '无法连接 Command Code 服务校验密钥，请检查网络后重试。',
  loginStoreFailed: '登录成功，但无法将密钥写入本机凭据库，请手动复制并粘贴密钥。',
  loginCancelled: '登录已取消。',
  loginTargetChangedAfterWrite: '凭据已写入原引用，但登录目标已变更。请核对原账号并重新登录。',
  loginTargetChanged: '网关或凭据引用已变更，请重新登录。',
  loginFailedGeneric: '登录失败，请重试或手动粘贴密钥。',
  cardTitle: 'Command Code',
  cardRouteActive: '已启用',
  cardLoadingHint: '正在读取 Command Code 配置…',
  cardRegistrationHint: '此卡片由 Command Code 插件提供，正在等待设置页装配，稍后即可显示完整内容。',
  accountsRotationHint: '当前账户达到限额或密钥失效时，请求会按列表顺序切换到下一个可用账户。',
  accountModeAuto: '使用方式：自动切换（按列表顺序）',
  accountModePinned: '使用方式：固定使用「{name}」，不可用时仍会自动切换',
  accountStatusPinned: '已固定',
  accountActions: '账户操作',
  accountActionPin: '固定使用此账户',
  accountActionUnpin: '恢复自动切换',
  accountActionLogin: '网页登录获取新密钥',
  accountActionKey: '粘贴新密钥',
  accountActionRename: '重命名',
  accountActionClearKey: '删除密钥',
  accountActionRemove: '移除账户',
  accountRemoveConfirm: '移除「{name}」？它保存的密钥和模型绑定设置会一起删除。',
  accountClearKeyConfirm: '删除默认账户保存的密钥？之后会回退到环境变量或官方 CLI 的登录信息。',
  accountConfirmRemove: '移除',
  accountConfirmClear: '删除',
  accountApply: '确定',
  accountNoKeyHint: '还没有密钥：通过网页登录自动获取，或粘贴在 commandcode.ai 控制台创建的 API 密钥。',
  accountAddHint: '网页登录会打开 Command Code 授权页，授权完成后账户自动添加；也可以直接粘贴 API 密钥。',
  accountAddLogin: '网页登录',
  accountAddPaste: '粘贴密钥',
  accountAddConfirm: '添加',
  accountAddCancel: '取消开通',
  accountAddStart: '开始登录',
  accountAddMethod: '添加方式',
  accountAddLinkHint: '若登录页面未自动打开，请点击下方链接。',
  accountAddOpenLink: '打开浏览器登录',
  accountNamePlaceholder: '备注名（可选，网页登录时默认使用账户名）',
  accountNameN: '账户 {n}',
  accountNameSaveRetry: '重试保存名称',
  accountNameAcceptExisting: '接受已有名称',
  accountKeyPlaceholder: '粘贴 API 密钥',
  accountOpFailed: '账户操作未能完成，请重试。',
  accountCleanupPending: '账户已移除，但有密钥尚未清理。可重试，不影响其他账户。',
  accountCleanupRetry: '重试清理密钥',
  accountEnrollmentCleanupRetry: '重试清理',
  accountRefSeparator: '：',
  accountModels: '模型绑定',
  accountModelsHint: '当使用所选模型时自动切换到当前账户',
  accountModelOwner: '属于 {name}',
  modelPick: '选择模型…',
  modelCount: '已选 {count} 个模型',
  modelCatalogFailed: '模型目录获取失败，暂时无法选择模型；已保存的设置仍会生效。',
  modelsTitle: '模型显示配置',
  contextTitle: '上下文配置',
  privacyTitle: '隐私与安全',
  enrollmentCreating: '正在创建账号',
  enrollmentWaiting: '等待浏览器登录',
  enrollmentWriting: '正在保存凭据',
  enrollmentNaming: '账号已登录，正在保存名称',
  enrollmentNameFailed: '账号已登录，名称保存失败，请重试或接受已有名称',
  enrollmentFinished: '账号开通完成',
  enrollmentCancelling: '正在等待写入结束并清理',
  enrollmentCancelled: '已取消',
  enrollmentCancelledCleaned: '已取消并清理',
  enrollmentFailed: '账号开通失败，未创建账号',
  enrollmentTargetChanged: '网关、临时账号或凭据已变更，请核对账号后重新登录。',
  enrollmentFailedCleaned: '开通失败，已清理临时账号',
  enrollmentCleanupPending: '临时账号清理未完成，请点击重试',
  enrollmentCleanupFailed: '临时账号清理失败，请点击重试',
  enrollmentRecordNaming: '已登录账号等待确认名称',
  enrollmentRecordCleanup: '上次账号添加未完成清理，请点击重试',
  enrollmentBeginFailed: '账号开通请求失败，请检查连接后重试',
  enrollmentCancelUnconfirmed: '取消请求暂未收到确认；恢复连接后请检查账户列表',
  enrollmentNameRequestFailed: '名称保存失败，请重试或接受已有名称',
  enrollmentCleanupRequestFailed: '收尾请求失败，请检查连接后重试',
  enrollmentDisconnected: '连接已断开，后台仍在处理收尾；恢复连接后请检查账户列表',
  enrollmentHostUnavailable: '宿主无法完成账号开通，请检查连接与写入权限',
  enrollmentStatusUnavailable: '开通状态暂不可用，正在等待重新连接',
}

export const en: Record<SettingsCommandCodeKey, string> = {
  openAnalytics: 'Usage analysis',
  nav: 'Command Code',
  title: 'Command Code',
  intro: 'Account actions apply immediately; other changes need Save below. The key stays in the local credential service and is never echoed.',
  apiKey: 'API key',
  apiKeyHint: 'Create one in the commandcode.ai console. Saving with this field'
    + ' blank keeps the stored key.',
  apiKeySet: 'Configured',
  apiKeyUnset: 'Not configured',
  apiKeyLocked: 'Key provided by a read-only source',
  apiBase: 'API base URL',
  requestTimeoutMs: 'Request timeout',
  requestTimeoutMsHint: 'Wait for the first response byte; default 300 s. The Provider API route answers only after the upstream’s first token, so raise it for a slow upstream.',
  streamIdleTimeoutMs: 'Stream idle timeout',
  streamIdleTimeoutMsHint: 'How long a stalled stream counts as dead; default 300 s (long-thinking models can go quiet for minutes).',
  transportMaxRetries: 'Transport retries',
  transportMaxRetriesHint: 'Automatic retries after a failed connection; default 5 (~15 s in all). 0 disables them; rate limits and 5xx keep their own retries.',
  offloadSeenImagesForCache: 'Stop replaying images already seen',
  offloadSeenImagesForCacheHint: 'CLI transport only. Images the model already answered become text placeholders, so a new image no longer rolls back the cache; to see one again, reread or reattach it.',
  advancedSettings: 'Advanced',
  advancedSettingsHint: 'Privacy, web search and display options.',
  groupOverriddenOne: '1 customized',
  groupOverriddenMany: '{count} customized',
  groupInvalid: 'Needs a fix',
  saveLocate: 'Show',
  accountsSummaryOne: '1 account',
  accountsSummaryMany: '{count} accounts',
  accountsSummaryIssues: '{count} need attention',
  visibleModelsSummary: '{count} in display range',
  visibleModelsSummaryAll: 'All models shown',
  filterModelsByPlan: 'Hide out-of-plan models',
  filterModelsByPlanHint: 'Show only models in your plan; on-demand credit accounts still see the full catalog.',
  webSearch: 'Serve dsh web search with Command Code',
  webSearchHint: 'Use the same key for dsh web search. No effect while the Web search settings pin another backend.',
  showSidebarQuota: 'Show the quota card in the sidebar',
  showSidebarQuotaHint: 'Show a plan and quota card at the bottom of the sidebar that opens the full dashboard; while off, nothing refreshes in the background.',
  zdr: 'Zero data retention (ZDR)',
  zdrHint: 'Use only upstreams that retain no data and do not train on requests; availability and pricing may differ.',
  zdrOverridesTitle: 'ZDR exception models',
  zdrOverridesHint: 'Only applies while ZDR is on; selected models don\'t use ZDR.',
  zdrSupportedTag: 'Supports ZDR',
  zdrUnsupportedTag: 'No ZDR',
  accountsTitle: 'Accounts',
  accountsHint: 'Add more accounts and requests switch to the next one when the current account hits its usage limit or its key stops working.',
  accountAdd: 'Add account',
  accountDefault: 'Default account',
  modelSearchPlaceholder: 'Search models…',
  modelSearchEmpty: 'No matching models.',
  modelSearchClear: 'Clear search',
  modelSelectAll: 'Select all ({count})',
  modelDeselectAll: 'Deselect all ({count})',
  modelInvertSelection: 'Invert selection ({count})',
  modelGroupToggleAll: 'Select all',
  modelGroupToggleNone: 'Deselect',
  modelStale: 'Retired',
  modelAllowance: '${amount}/mo',
  modelAllowanceTitle: 'Monthly usage this model can draw, in USD. Every model shares one monthly pool — this is not extra credit on top of the plan.',
  visibleModelsTitle: 'Custom display range',
  visibleModelsHint: 'Only checked models are listed; none checked shows all. Web and terminal share this.',
  visibleModelsPick: 'Select models to keep…',
  visibleModelsCount: '{count} model(s) selected',
  visibleModelsCountOf: '{count} of {total} models selected',
  visibleModelsShowAll: 'Show all',
  visibleModelsStaleHint: '{count} selected model(s) are no longer in the catalog (possibly retired);'
    + ' other models are unaffected. Clean them up or keep them.',
  visibleModelsCleanStale: 'Clean stale ({count})',
  contextWindow: 'Custom context length',
  contextWindowHint: 'Overrides the catalog’s context window; the context meter and auto-compaction follow it. Empty follows the catalog; 32K or 1M accepted.',
  contextOverridesTitle: 'Dedicated context length',
  contextOverridesHint: 'Set one model’s context length; it wins over the global value above. Only models in the custom display range can be picked.',
  contextOverrideAdd: 'Add',
  contextOverrideRemove: 'Remove this model’s context override',
  contextOverrideModel: 'Model',
  contextOverrideValue: 'Context length',
  contextOverrideNoCatalog: 'The model catalog has not loaded yet; dedicated context lengths cannot be added right now.',
  contextOverrideEmpty: 'No overrides yet · every model follows the catalog default',
  modelNamesTitle: 'Custom display names',
  modelNamesHint: 'Set the name a model shows in the picker so plugins that match on the name can identify it. Leave empty to use the catalog name.',
  modelNamesAdd: 'Add',
  modelNamesRemove: 'Remove this model’s name',
  modelNamesModel: 'Model',
  modelNamesValue: 'Display name',
  modelNamesNoCatalog: 'The model catalog has not loaded yet; custom display names cannot be added right now.',
  modelNamesEmpty: 'No custom names yet · the list uses catalog names',
  listCountOne: '1 item',
  listCountMany: '{count} items',
  contextWindowTooSmall: 'Context length must be at least 1',
  contextWindowTooLarge: 'Context length must not exceed 10,000,000',
  contextWindowInvalid: 'Enter a valid whole-token count',
  maxOutputTokens: 'Output limit per turn',
  maxOutputTokensHint: 'Empty derives it from the model. 0 omits the field (CLI and OpenAI only; Claude’s Messages endpoint requires it). Capped at 131,072; 64K accepted.',
  maxOutputTokensTooSmall: 'Output limit must be at least 0 (0 omits the field)',
  maxOutputTokensTooLarge: 'Output limit must not exceed 131,072 (the gateway cap)',
  maxOutputTokensInvalid: 'Enter 0 or a valid whole-token count',
  overridden: 'Customized',
  helpShowFor: 'Show help for {label}',
  reset: 'Reset',
  unitSeconds: 's',
  unitTokens: 'tokens',
  unitRetries: 'times',
  placeholderCatalog: 'Catalog',
  placeholderAuto: 'Auto',
  invalidNumber: 'Invalid number',
  numberTooSmall: 'Retries must be at least 0',
  numberTooLarge: 'Retries must not exceed 50',
  durationTooSmall: 'Must be at least 0.001 seconds (1 ms)',
  durationTooLarge: 'Must not exceed 3600 seconds',
  durationInvalid: 'Enter seconds with at most three decimal places',
  readOnly: 'Settings are read-only.',
  save: 'Save',
  saving: 'Saving',
  saved: 'Settings saved',
  saveFailed: 'Save failed, please retry.',
  writeConflict: 'Pending fields were modified by another operation; the configuration was not written. Please review and save again.',
  writeConfigUnconfirmed: 'Failed to save configuration; nothing was written. Please try again.',
  writeConfigUnconfirmedKey: 'Save failed; neither the configuration nor the key was written. Please try again.',
  writeConfigLockTimeout: 'Another plugin update or write holds the configuration lock; nothing was written. Wait for it to finish and retry (if it persists, restart DSH or remove the .lock file shown below).',
  writeConfigLockTimeoutKey: 'Another plugin update or write holds the configuration lock; neither the configuration nor the key was written. Wait for it to finish and retry (if it persists, restart DSH or remove the .lock file shown below).',
  writeConfigPermission: 'No write permission to the configuration file or directory (or blocked by system/security software); nothing was written. Check .dsh directory permissions and retry.',
  writeConfigPermissionKey: 'No write permission to the configuration file or directory (or blocked by system/security software); neither the configuration nor the key was written. Check .dsh directory permissions and retry.',
  writeConfigOverridden: 'This setting is overridden by a home patch or command-line option and cannot be changed here. Update the higher-priority config and retry.',
  writeConfigOverriddenKey: 'This setting is overridden by a home patch or command-line option; neither the configuration nor the key was written. Update the higher-priority config and retry.',
  writeConfigReloaded: 'The plugin or configuration entry just reloaded; nothing was written. Refresh the page and retry.',
  writeConfigReloadedKey: 'The plugin or configuration entry just reloaded; neither the configuration nor the key was written. Refresh the page and retry.',
  writeHostError: 'Host returned: {message}',
  writeConfigSaved: 'Configuration saved.',
  writeKeyNotIssued: 'The key operation has not been issued; please review and retry.',
  writeKeyUnconfirmed: 'The key operation was not confirmed; please review and retry manually.',
  writeKeyConfirmed: 'The key operation on the original reference has been confirmed.',
  writeTargetBefore: 'The default key slot changed, so this key change was not issued. Check the current target and retry.',
  writeTargetAfter: 'The key change was issued to the previous slot, then the default slot changed. Please check both slots.',
  writeClosed: 'The page closed or reloaded; unissued operations were cancelled. Confirmed changes are kept.',
  writeCleanupPending: 'The account change was saved, but old-key cleanup has not finished yet. Please retry cleanup.',
  writeRefreshFailed: 'Key status refresh failed; confirmed writes remain valid.',
  writeRefreshRetry: 'Refresh key status only',
  writeStateUnknown: 'Key status not yet confirmed',
  writeCredentialRefNote: '(original ref: {ref})',
  unsavedChanges: 'You have unsaved changes',
  saveInvalid: 'Fix the highlighted field before saving',
  discard: 'Discard',
  cancel: 'Cancel',
  show: 'Show',
  hide: 'Hide',
  usageRefresh: 'Refresh',
  usageRefreshing: 'Refreshing…',
  usageLoading: 'Fetching account usage…',
  usageError: 'Could not fetch usage',
  usageRequests: 'Requests',
  usageFailed: 'failed',
  usageSuccessRate: 'Success rate',
  usageCost: 'Spend',
  usageCompleted: 'Completed',
  usageBillingPeriod: 'Official billing-period usage',
  usageToday: 'Today',
  usageTodaySpend: "Today's spend",
  usagePeriodSection: 'Period',
  usageTokens: 'Tokens',
  usageTokensIn: 'in',
  usageTokensOut: 'out',
  usagePurchased: 'Purchased',
  usageFree: 'Free',
  usageFiveHour: '5-hour window',
  usageWeekly: 'Weekly window',
  usageMonthlyLeft: 'Monthly left',
  usageMonthlyDepleted: 'Monthly credit is used up; purchased and free credit can no longer be spent.',
  usageExceeded: 'Exceeded',
  usageReset: 'Resets',
  usagePartial: 'Some endpoint data unavailable',
  usageKeyInvalid: 'API key invalid or expired',
  usageKeyInvalidHint: 'The server rejects every request (401). Check the key configured for this account, or generate a new one in the commandcode.ai console.',
  usageServiceUnavailable: 'The Command Code service is temporarily unavailable',
  usageServiceUnavailableHint: 'The server returned errors (5xx); try Refresh again later.',
  usageNetworkError: 'Could not reach the Command Code service',
  usageNetworkHint: 'No request reached the server. Check your network connection or the service address in the plugin configuration.',
  usageInvalidResponse: 'Could not read the Command Code response',
  usageInvalidResponseHint: 'Responses arrived, but reading or parsing their bodies failed. Details below distinguish timeouts, interrupted reads, and invalid formats. Try Refresh again.',
  usageUpdated: 'Updated',
  usagePeriodEnd: 'Period ends',
  usageActive: 'Active',
  usageCooldown: 'Cooling down',
  usageInvalidKey: 'Invalid key',
  usageUnconfigured: 'No API key configured for this account yet.',
  pluginDetails: 'Plugin details',
  pluginUpdateTo: 'Update to v{version}',
  pluginReleaseNotes: 'See v{version} release notes',
  pluginSaveBeforeUpdate: 'Save or discard your settings changes before updating.',
  pluginAccountBusyBeforeUpdate: 'Finish or cancel the current account operation before updating.',
  pluginNavigationFailed: 'Could not open plugin details. Try again.',
  pluginUpdateTitle: 'Update Command Code from v{from} to v{version}',
  pluginUpdateDescription: 'DSH will try {registry} first. This settings page may disappear during the update. If the plugin does not return, reinstall it from Plugins in the sidebar.',
  pluginUpdateDefaultRegistry: 'the default npm registry',
  pluginUpdateConfirm: 'Confirm update',
  pluginUpdateChecking: 'Checking v{version}…',
  pluginUpdateRemoving: 'Removing the current version…',
  pluginUpdateInstalling: 'Installing v{version}…',
  pluginUpdateRestoring: 'The update failed. Restoring the previous version…',
  pluginUpdateApplied: 'Updated to v{version}.',
  pluginUpdateRestart: 'Installed v{version}. Restart DSH to apply the update.',
  pluginUpdateOverridden: 'Installed v{version}. Higher-priority settings control its activation. See plugin details.',
  pluginUpdateRestored: 'The update failed and v{from} was reinstalled.',
  pluginUpdateRestoreFailed: 'The update and restore both failed. Check the installation in Plugins in the sidebar.',
  pluginUpdateFailed: 'Could not update to v{version}. See plugin details for available versions.',
  pluginUpdateUnknown: 'The update result is unknown. Check the installed version in plugin details before trying again.',
  pluginUpdateStartFailed: 'Could not start the update. Check plugin details and try again.',
  loginTitle: 'Sign in to fetch a key',
  loginHintIdle: 'Alternatively, sign in to fetch and store a key automatically.',
  loginButton: 'Sign in to Command Code',
  loginStarting: 'Starting the local callback server…',
  loginWaiting: 'Waiting for authorization in your browser. If the page did not open automatically, use the authorization link.',
  loginOpenLink: 'Open the authorization page',
  loginCancel: 'Cancel sign-in',
  loginSuccess: 'Signed in as',
  loginUnavailable: 'Sign-in is unavailable in this environment; paste the API key instead.',
  loginDenied: 'Authorization was denied. Try again or paste the key manually.',
  loginTimeout: 'Sign-in timed out before browser authorization finished. Please retry.',
  loginInvalidKey: 'The delivered key failed validation (401). Try again or paste it manually.',
  loginNetwork: 'Could not reach the Command Code service to validate the key; check your network and retry.',
  loginStoreFailed: 'Signed in, but the key could not be stored in the local credential store; please paste it manually.',
  loginCancelled: 'Sign-in cancelled.',
  loginTargetChangedAfterWrite: 'The key was stored for the original account, but the login target changed. Check that account and sign in again.',
  loginTargetChanged: 'The gateway or credential reference changed. Please sign in again.',
  loginFailedGeneric: 'Sign-in failed; try again or paste the key manually.',
  cardTitle: 'Command Code',
  cardRouteActive: 'Active',
  cardLoadingHint: 'Loading the Command Code configuration…',
  cardRegistrationHint: 'This card is contributed by the Command Code plugin and is waiting for the settings page to finish assembling.',
  accountsRotationHint: 'When the current account hits its limit or its key stops working, requests switch to the next usable account in list order.',
  accountModeAuto: 'Mode: switch automatically (list order)',
  accountModePinned: 'Mode: pinned to "{name}", still switching when it is unavailable',
  accountStatusPinned: 'Pinned',
  accountActions: 'Account actions',
  accountActionPin: 'Pin this account',
  accountActionUnpin: 'Switch automatically',
  accountActionLogin: 'Sign in for a new key',
  accountActionKey: 'Paste a new key',
  accountActionRename: 'Rename',
  accountActionClearKey: 'Delete key',
  accountActionRemove: 'Remove account',
  accountRemoveConfirm: 'Remove "{name}"? Its stored key and model-binding settings are deleted with it.',
  accountClearKeyConfirm: 'Delete the default account\'s stored key? The provider then falls back to the environment or the official CLI sign-in.',
  accountConfirmRemove: 'Remove',
  accountConfirmClear: 'Delete',
  accountApply: 'Apply',
  accountNoKeyHint: 'No key yet: sign in through the browser, or paste an API key created in the commandcode.ai console.',
  accountAddHint: 'Sign-in opens the Command Code authorization page and adds the account once you approve; you can also paste an API key.',
  accountAddLogin: 'Sign in',
  accountAddPaste: 'Paste key',
  accountAddConfirm: 'Add',
  accountAddCancel: 'Cancel setup',
  accountAddStart: 'Start sign-in',
  accountAddMethod: 'Method',
  accountAddLinkHint: 'If the sign-in page did not open automatically, use the link below.',
  accountAddOpenLink: 'Open the sign-in page',
  accountNamePlaceholder: 'Name (optional; sign-in uses the account name)',
  accountNameN: 'Account {n}',
  accountNameSaveRetry: 'Retry saving the name',
  accountNameAcceptExisting: 'Accept the existing name',
  accountKeyPlaceholder: 'Paste an API key',
  accountOpFailed: 'The account change did not complete. Try again.',
  accountCleanupPending: 'The account was removed, but credential cleanup is still pending. Retry without affecting other accounts.',
  accountCleanupRetry: 'Retry credential cleanup',
  accountEnrollmentCleanupRetry: 'Retry cleanup',
  accountRefSeparator: ': ',
  accountModels: 'Model binding',
  accountModelsHint: 'Automatically switches to this account when one of those models is used',
  accountModelOwner: 'on {name}',
  modelPick: 'Choose models…',
  modelCount: '{count} models selected',
  modelCatalogFailed: 'The model catalog could not be loaded; saved settings still apply.',
  modelsTitle: 'Model display',
  contextTitle: 'Context',
  privacyTitle: 'Privacy & security',
  enrollmentCreating: 'Creating the account',
  enrollmentWaiting: 'Waiting for the browser sign-in',
  enrollmentWriting: 'Saving the credential',
  enrollmentNaming: 'Signed in. Saving the name',
  enrollmentNameFailed: 'Signed in, but saving the name failed. Retry, or accept the existing name.',
  enrollmentFinished: 'Account setup complete',
  enrollmentCancelling: 'Waiting for the write to finish, then cleaning up',
  enrollmentCancelled: 'Cancelled',
  enrollmentCancelledCleaned: 'Cancelled and cleaned up',
  enrollmentFailed: 'Account setup failed. No account was created.',
  enrollmentTargetChanged: 'The gateway, temporary account, or credential changed. Check the account and sign in again.',
  enrollmentFailedCleaned: 'Setup failed; the temporary account was cleaned up.',
  enrollmentCleanupPending: 'Temporary account cleanup is not finished. Please retry.',
  enrollmentCleanupFailed: 'Temporary account cleanup failed. Please retry.',
  enrollmentRecordNaming: 'Signed-in account waiting for its name to be confirmed',
  enrollmentRecordCleanup: 'The previous account setup did not finish cleanup. Please retry.',
  enrollmentBeginFailed: 'The account setup request failed. Check the connection and retry.',
  enrollmentCancelUnconfirmed: 'The cancel request was not confirmed. After reconnecting, check the account list.',
  enrollmentNameRequestFailed: 'Saving the name failed. Retry, or accept the existing name.',
  enrollmentCleanupRequestFailed: 'The cleanup request failed. Check the connection and retry.',
  enrollmentDisconnected: 'The connection dropped while the host finishes cleanup. After reconnecting, check the account list.',
  enrollmentHostUnavailable: 'The host could not complete the account setup. Check the connection and write permissions.',
  enrollmentStatusUnavailable: 'Setup status is unavailable; waiting to reconnect.',
}

/** 同一确认结果在设置页和模型卡使用相同措辞，不从 configured 推断写入结果。 */
export function settingsWriteNotice(
  result: import('./settings-write.ts').SettingsWriteResult | undefined,
  t: (key: SettingsCommandCodeKey) => string,
): string {
  if (!result) return ''
  let key: SettingsCommandCodeKey | undefined
  if (result.issue === 'closed') key = 'writeClosed'
  else if (result.issue === 'target-changed') key = result.credential === 'not-issued' ? 'writeTargetBefore' : 'writeTargetAfter'
  else if (result.issue === 'cleanup-pending') key = 'writeCleanupPending'
  else if (result.config === 'conflict') key = 'writeConflict'
  // 只有本次保存带了密钥（`not-issued`）才说密钥：配置写入失败与密钥无关
  // 时提「密钥未写入」会把人引到错误的方向（issue #110）。
  else if (result.config === 'unconfirmed') key = configUnconfirmedKey(result.hostError, result.credential === 'not-issued')
  else if (result.credential === 'unconfirmed') key = 'writeKeyUnconfirmed'
  else if (result.credential === 'not-issued') key = 'writeKeyNotIssued'
  const messages = key ? [t(key)] : []
  if (result.issue === 'target-changed' && result.credentialRef) {
    messages.push(t(result.credential === 'confirmed' ? 'writeKeyConfirmed' : 'writeKeyUnconfirmed'))
    messages.push(t('writeCredentialRefNote').replace('{ref}', result.credentialRef))
  }
  if (key && result.config === 'confirmed' && result.issue !== 'cleanup-pending') messages.unshift(t('writeConfigSaved'))
  if (result.refreshFailed) messages.push(t('writeRefreshFailed'))
  // 宿主原文放在最后：固定文案回答「怎么办」，原文只补「为什么」。
  const hostError = result.hostError
  if (hostError !== undefined && hostError.trim() !== '') {
    messages.push(t('writeHostError').replace('{message}', () => hostErrorText(hostError)))
  }
  return messages.join(' ')
}

/**
 * 把宿主常见的底层拒绝原文翻译成用户能看懂的前置提示；只影响展示层文案，
 * 从不改变 `SettingsWriteResult` 的确认判定，末尾仍附宿主原文便于排查。
 */
function configUnconfirmedKey(hostError: string | undefined, withKey: boolean): SettingsCommandCodeKey {
  if (hostError !== undefined) {
    if (/timed out waiting for the writer lock|FILE_LOCK_TIMEOUT/i.test(hostError)) {
      return withKey ? 'writeConfigLockTimeoutKey' : 'writeConfigLockTimeout'
    }
    if (/\b(?:EACCES|EPERM|EROFS)\b|permission denied/i.test(hostError)) {
      return withKey ? 'writeConfigPermissionKey' : 'writeConfigPermission'
    }
    if (/overridden by a home patch or command-line overlay/i.test(hostError)) {
      return withKey ? 'writeConfigOverriddenKey' : 'writeConfigOverridden'
    }
    if (/is no longer active|is no longer available|changed during (?:reload|the edit)|settings remote namespace is not mounted/i.test(hostError)) {
      return withKey ? 'writeConfigReloadedKey' : 'writeConfigReloaded'
    }
  }
  return withKey ? 'writeConfigUnconfirmedKey' : 'writeConfigUnconfirmed'
}

/**
 * 宿主原文压成一行并限长：锁超时、写权限这类诊断足够；换行会撑高提示区，
 * 超长正文（整页 HTML、大对象）也不该被原样铺到设置页上。
 */
function hostErrorText(message: string): string {
  const oneLine = message.replace(/\s+/g, ' ').trim()
  return oneLine.length > 240 ? `${oneLine.slice(0, 240)}…` : oneLine
}
