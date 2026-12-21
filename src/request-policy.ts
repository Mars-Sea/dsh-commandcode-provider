import { API_ROUTE_PREFIX } from './api-routes.ts'
import { requiresMessagesEndpoint } from './capabilities.ts'
import { classifyAccountRejection, isMessagesImageRejection, isMessagesOverloadedRejection, isMessagesPermissionRejection, isUpgradeRequiredError, parseProviderError } from './provider-errors.ts'
import type { CommandCodeProtocol } from './stream-response.ts'
import type { CommandCodeModel } from './gateway-facts.ts'
import type { CommandCodeConnectionOptions } from './request-options.ts'

/** 有实时端点信息时优先使用，老目录才按模型族兜底。 */
export function modelRoutes(model: string, entry?: CommandCodeModel) {
  const endpoints = entry?.supportedEndpoints
  const messages = endpoints?.length ? endpoints.includes('/messages') : requiresMessagesEndpoint(model)
  return { messages, onlyMessages: messages && !endpoints?.includes('/chat/completions') }
}

/**
 * 预构建和真实请求共用同一优先级。只有没有明确结论时才需要读取账号偏好。
 *
 * `preferChat` 是调用用途对传输层的额外要求，不是路由偏好：会话标题只有
 * 64 个输出词元，而 Messages 端点的思考开关关不掉（DeepSeek 即使不传
 * thinking 也会先思考）。只有 Chat Completions / CLI 能用 `off` 把预算留给
 * 正文；双端点模型在 auto 下为标题临时借道 Chat Completions，普通对话仍走
 * Messages 复用 Prompt Cache（#142）。显式 protocol 覆盖优先，只有 Messages
 * 端点的模型永远不会被改投到 Chat Completions。
 */
export function protocolBeforeAccount(
  forced: CommandCodeConnectionOptions['protocol'],
  routes: ReturnType<typeof modelRoutes>,
  bypassForImages: boolean,
  preferChat = false,
): CommandCodeProtocol | undefined {
  if (forced === 'cli') return forced
  if (routes.onlyMessages) return 'messages'
  if (forced === 'openai' || forced === 'messages') return forced
  if (preferChat && routes.messages) return 'openai'
  if (routes.messages && !bypassForImages) return 'messages'
  return undefined
}

/** 决策不修改缓存或发送请求。调度器只在对应分支执行重建、切换和记录。 */
export function decideGenerateRejection(
  attempt: { endpoint: string; status: number; errText: string },
  protocol: CommandCodeProtocol,
  connection: Pick<CommandCodeConnectionOptions, 'apiBase' | 'protocol'>,
  onlyMessages: boolean,
  hasImages: boolean,
) {
  const { endpoint, status, errText } = attempt
  const error = parseProviderError(errText)
  // 回退资格取决于这次实际发送的路径，其他请求可能已更新网关记忆。
  if (protocol === 'cli' && status === 404 && endpoint === connection.apiBase + API_ROUTE_PREFIX + '/generate') {
    return { kind: 'legacy' } as const
  }
  const imageRejected = protocol === 'messages' && !onlyMessages && hasImages
    && isMessagesImageRejection(status, errText, error)
  if (imageRejected && connection.protocol !== 'messages') {
    return { kind: 'openai', reason: 'image', identifier: error.code ?? error.type ?? 'invalid_request_error' } as const
  }
  if (protocol === 'messages' && !onlyMessages && connection.protocol !== 'messages' && isMessagesOverloadedRejection(status, error)) {
    return { kind: 'openai', reason: 'overloaded', identifier: error.type ?? error.code ?? 'overloaded_error' } as const
  }
  const permission = protocol === 'messages' && isMessagesPermissionRejection(status, error)
  if (protocol !== 'cli' && (permission || isUpgradeRequiredError(status, errText, error))) {
    // Messages 权限仅影响当前模型，不能将同一账号的其他模型一起降级。
    return { kind: 'cli', remember: protocol !== 'messages', permission, error } as const
  }
  return { kind: 'rejected', error, imageRejected, rejection: classifyAccountRejection(status, errText, error) } as const
}
