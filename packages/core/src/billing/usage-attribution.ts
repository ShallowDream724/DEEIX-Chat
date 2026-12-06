export const CAMERA_SEARCH_USAGE_SOURCE = 'camera_search';
export const usageSources = ['chat', 'vision', CAMERA_SEARCH_USAGE_SOURCE] as const;
export const cameraUsageOperations = ['quick_analysis', 'explanation', 'follow_up'] as const;

export type UsageAttribution = {
  source?: string;
  operation?: string;
  fundingSource?: string;
};

export function describeUsageAttribution(item: UsageAttribution) {
  const cameraSearch = item.source === CAMERA_SEARCH_USAGE_SOURCE;
  return {
    cameraSearch,
    cameraOperation: cameraSearch ? cameraUsageOperations.find((operation) => operation === item.operation) : undefined,
    balanceOnly: item.fundingSource === 'balance_only',
  };
}
