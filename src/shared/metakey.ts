/** 影片资料的缓存键：主进程与界面必须用同一套归一化规则，否则对不上 */
export function metaKey(name: string, year?: string): string {
  const base = name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .replace(/第[一二三四五六七八九十\d]+季/g, '')
    .toLowerCase()
  return `${base}#${(year ?? '').trim()}`
}
