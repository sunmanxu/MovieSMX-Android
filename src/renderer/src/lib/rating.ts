import { metaKey } from '@shared/metakey'

/** 海报角标的缓存键，规则与主进程一致 */
export function metaKeyOf(name: string, year?: string): string {
  return metaKey(name, year)
}
