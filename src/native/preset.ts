/**
 * 内置采集源清单（公开的苹果CMS v10 接口）。
 * 第一次启动时自动落成一条订阅，之后可以在设置页删掉或换成自己的。
 */

export interface PresetSite {
  key: string
  name: string
  api: string
}

export const PRESET_SITES: PresetSite[] = [
  { key: 'ffzy', name: '非凡资源', api: 'https://api.ffzyapi.com/api.php/provide/vod' },
  { key: 'lzi', name: '量子资源', api: 'https://cj.lziapi.com/api.php/provide/vod' },
  { key: 'dyttzy', name: '电影天堂', api: 'https://caiji.dyttzyapi.com/api.php/provide/vod' },
  { key: 'guangsu', name: '光速资源', api: 'https://api.guangsuapi.com/api.php/provide/vod' },
  { key: 'subo', name: '素博资源', api: 'https://subocaiji.com/api.php/provide/vod' },
  { key: 'ryzy', name: '如意资源', api: 'https://cj.rycjapi.com/api.php/provide/vod' },
  { key: 'hnzy', name: '红牛资源', api: 'https://www.hongniuzy2.com/api.php/provide/vod' },
  { key: 'bfzy', name: '暴风资源', api: 'https://bfzyapi.com/api.php/provide/vod' },
  { key: 'wujin', name: '无尽资源', api: 'https://api.wujinapi.me/api.php/provide/vod' },
  { key: 'jisu', name: '极速资源', api: 'https://jszyapi.com/api.php/provide/vod' },
  { key: 'zuid', name: '最大资源', api: 'https://api.zuidapi.com/api.php/provide/vod' },
  { key: 'jyzy', name: '金鹰资源', api: 'https://jyzyapi.com/api.php/provide/vod' },
  { key: 'mdzy', name: '魔都资源', api: 'https://www.mdzyapi.com/api.php/provide/vod' },
  { key: 'sdtv', name: '闪电资源', api: 'https://sdzyapi.com/api.php/provide/vod' },
  { key: 'bdzy', name: '百度采集', api: 'https://api.apibdzy.com/api.php/provide/vod/' },
  { key: 'sony', name: '索尼资源', api: 'https://suoniapi.com/api.php/provide/vod/' },
  { key: 'huya', name: '虎牙资源', api: 'https://www.huyaapi.com/api.php/provide/vod/from/hym3u8' },
  { key: 'huohu', name: '火狐资源', api: 'https://hhzyapi.com/api.php/provide/vod/' }
]

export const PRESET_LIVE: { name: string; url: string }[] = [
  { name: '公开直播源·IPv4', url: 'https://live.zbds.top/tv/iptv4.txt' }
]

/**
 * 内置央视补充源：上游 txt 清单里只有 CCTV3/8/13/17，缺 CCTV1/2/5/6/7/9~12/14~16。
 * 这里把实测可播的 CCTV1~17 直链固定在包里，断网/上游缺频道时央视分组仍然完整。
 * 放在上游分组前面合并，同名频道优先使用这里的可用线路。
 */
export const PRESET_CCTV: { name: string; url: string }[] = [
  // 实测平板端切片 0.2-0.9s 可下完的央视频道直链；channel 23 = CCTV5+
  ...[
    ['CCTV1', 1], ['CCTV2', 2], ['CCTV3', 3], ['CCTV4', 4], ['CCTV5', 5],
    ['CCTV6', 6], ['CCTV7', 7], ['CCTV8', 8], ['CCTV9', 9], ['CCTV10', 10],
    ['CCTV11', 11], ['CCTV12', 12], ['CCTV13', 13], ['CCTV14', 14], ['CCTV15', 15],
    ['CCTV16', 16], ['CCTV17', 17], ['CCTV5+', 23]
  ].map(([name, ch]) => ({
    name: name as string,
    url: `http://114.241.110.52:85/tsfile/live/${ch}/${1000 + (ch as number)}_1.m3u8?key=txiptv`
  }))
]
