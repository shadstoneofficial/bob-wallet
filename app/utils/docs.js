export function bobDocsBase(locale) {
  const prefix = new Map([
    ['zh-CN', '/zh'], ['ru-RU', '/ru'], ['th-TH', '/th'],
  ]).get(locale) || '';
  return `https://bobwallet.org${prefix}/docs`;
}
