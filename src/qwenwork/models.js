// 来源：QwenWorkCN 桌面 App 日志中的模型列表（`rawModels` 字段，实测取得）。

export const QWENWORK_PROVIDER = 'qwenwork';

// ⚠️ **`MAX_INPUT_TOKENS` 必须与发给上游的 `model_config.max_input_tokens` 一致**
export const MAX_INPUT_TOKENS = 1_000_000;
// 单次回复的输出上限（与 `parameters.max_tokens` 一致）。
export const MAX_OUTPUT_TOKENS = 32000;

export const FALLBACK_QWENWORK_MODELS = [
  {
    id: 'pro',
    shortName: '高级',
    billingRate: 1,
    supportsImages: true,
    contextWindow: MAX_INPUT_TOKENS,
    maxTokens: MAX_OUTPUT_TOKENS,
    isDefault: true,
  },
  {
    id: 'flash',
// 千问 3.8。展示 id 用官方全名（上游目录 display_name 实测为
    displayNameId: 'qwen3.8-flash',
    shortName: '标准｜Qwen3.8-Flash',
    billingRate: 0.1,
    supportsImages: true,
    contextWindow: MAX_INPUT_TOKENS,
    maxTokens: MAX_OUTPUT_TOKENS,
    isRecommended: true,
  },
  {
    id: 'frontier-1',
    shortName: 'Qwen4-Max 预览',
    billingRate: 0.4,
    supportsImages: true,
    contextWindow: MAX_INPUT_TOKENS,
    maxTokens: MAX_OUTPUT_TOKENS,
    isNew: true,
  },
  {
    id: 'qwen3.8-max-preview',
    shortName: 'Qwen3.8-Max',
    billingRate: 1.1,
    supportsImages: true,
    contextWindow: MAX_INPUT_TOKENS,
    maxTokens: MAX_OUTPUT_TOKENS,
    isNew: true,
  },
];

// 背景：部分宿主（如 pi）的选择器只渲染描述符 `id`，因此目录条目允许声明
export function normalizeModelKey(model) {
  if (typeof model !== 'string' || model === '') return model;
  const info = FALLBACK_QWENWORK_MODELS.find(
    (m) => m.id === model || m.displayNameId === model,
  );
  return info === undefined ? model : info.id;
}

export function formatRate(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '';
  if (rate === 0) return '免费';
  return `x${rate.toFixed(2)}`;
}

// 倍率必须拼进 `name` 才会出现在选择器里；单独放 `billingRate` 字段
export function displayName(info) {
  const parts = [info.shortName ?? info.id];
  const rate = formatRate(info.billingRate);
  if (rate !== '') parts.push(rate);
  if (info.isDefault === true) parts.push('默认');
  if (info.isRecommended === true) parts.push('推荐');
  if (info.isNew === true) parts.push('新');
  return parts.join(' · ');
}

function describeModel(info) {
  const rate = formatRate(info.billingRate);
  const ctx = info.contextWindow >= 1000000 ? '1M' : `${Math.round(info.contextWindow / 1000)}K`;
  return [
    info.supportsImages === true ? '视觉' : '仅文本',
    ctx,
    rate === '' ? undefined : rate === '免费' ? '免费' : rate,
  ]
    .filter(Boolean)
    .join(' · ');
}