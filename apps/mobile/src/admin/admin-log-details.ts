import type { LocalLabel } from './admin-types';

type DetailGroup = { label: LocalLabel; fields: readonly string[] };
const group = (label: LocalLabel, ...fields: string[]): DetailGroup => ({ label, fields });
const request: LocalLabel = ['请求', 'Request'];
const loggedUser = group(['用户', 'User'], 'userLabel', 'userDisplayName', 'username', 'userID');
const logs: Record<string, readonly DetailGroup[]> = {
  '/admin/audit-logs': [
    group(['审计事件', 'Audit event'], 'id', 'action', 'resource', 'resourceID', 'createdAt'),
    group(['操作人', 'Actor'], 'actorLabel', 'actorUsername', 'actorUserID'),
    group(request, 'requestID', 'ip', 'userAgent'),
  ],
  '/admin/user-auth-events': [
    group(['认证事件', 'Authentication event'], 'id', 'eventType', 'result', 'reason', 'occurredAt'),
    loggedUser, group(request, 'requestID', 'clientIP', 'userAgent'),
  ],
  '/admin/call-logs': [
    group(['调用', 'Call'], 'id', 'userLabel', 'userID', 'conversationID', 'createdAt'),
    group(['模型路由', 'Model route'], 'platformModelName', 'upstreamName', 'upstreamModelName', 'routedBindingCode', 'providerProtocol'),
    group(['用量与计费', 'Usage and billing'], 'billedUSD', 'balanceAfterUSD', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens',
      'outputTokens', 'reasoningTokens', 'callCount', 'durationSeconds', 'latencyMS'),
  ],
  '/admin/payment-orders': [
    group(['订单', 'Order'], 'id', 'orderNo', 'orderType', 'provider', 'status', 'createdAt', 'paidAt'),
    loggedUser,
    group(['付款', 'Payment'], 'payAmountCents', 'payCurrency', 'baseAmountCents', 'baseCurrency', 'creditUSD',
      'billingInterval', 'cycles', 'externalPaymentID', 'externalCheckoutID'),
  ],
  '/admin/redemptions': [
    group(['兑换记录', 'Redemption'], 'id', 'refNo', 'createdAt'),
    loggedUser, group(['兑换码', 'Redemption code'], 'codeHint', 'codeID', 'codeDescription', 'codeStatus'),
    group(['奖励', 'Reward'], 'rewardType', 'planName', 'planID', 'durationDays', 'subscriptionID', 'creditUSD', 'balanceBeforeNanousd', 'balanceAfterNanousd'),
  ],
  '/admin/conversation-events': [
    group(['对话事件', 'Conversation event'], 'id', 'runID', 'eventScope', 'eventType', 'status', 'stage', 'phase',
      'seq', 'createdAt', 'latencyMS', 'title', 'summary'),
    group(['用户与对话', 'User and conversation'], 'userLabel', 'userID', 'conversationID', 'messageID'),
    group(['模型与工具', 'Model and tool'], 'platformModelName', 'upstreamName', 'upstreamModelName', 'providerProtocol',
      'routedBindingCode', 'toolName', 'toolCallID'),
  ],
  '/admin/error-logs': [
    group(['错误', 'Error'], 'requestID', 'errorCode', 'cause', 'statusCode', 'createdAt'),
    loggedUser, group(request, 'method', 'path', 'route', 'clientIP', 'message'),
  ],
  '/admin/content-moderation/events': [
    group(['审核事件', 'Moderation event'], 'publicID', 'createdAt', 'result', 'direction', 'modality', 'categories', 'latencyMS'),
    loggedUser, group(['内容与策略', 'Content and policy'], 'contentSummary', 'model', 'policyVersion', 'errorCode', 'errorMessage', 'runID'),
  ],
};

export function logDetailGroups(path: string) {
  return logs[path];
}
