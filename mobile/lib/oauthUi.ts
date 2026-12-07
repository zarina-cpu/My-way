export const OAUTH_META: Record<string, { label: string; icon: string }> = {
  google: { label: 'Google', icon: 'G' },
  yandex: { label: 'Яндекс', icon: 'Я' },
  apple: { label: 'Apple', icon: '' },
  github: { label: 'GitHub', icon: 'GH' },
  vk: { label: 'ВКонтакте', icon: 'VK' },
};

export function getOAuthMeta(provider: string) {
  return OAUTH_META[provider] ?? { label: provider, icon: '•' };
}
