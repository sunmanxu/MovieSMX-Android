// src/shared/ipdb.ts
function ipNorm(raw) {
  let s = String(raw ?? "");
  s = s.replace(/[（(【\[][^)）】\]]*[)）】\]]/g, "");
  s = s.replace(
    /(国语版|粤语版|英语版|国语|粤语|中字|中英双字|双语|高清|超清|蓝光|完整版|未删减|加长版|重制版|电影版|剧场版|4K|UHD|HD|TC|TS|BD|WEB)/gi,
    ""
  );
  s = s.replace(/第([一二三四五六七八九十\d]+)季/g, (_m, d) => `${cnNum(d)}\u5B63`).replace(/第([一二三四五六七八九十\d]+)部/g, (_m, d) => `${cnNum(d)}`).replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】/\\]/g, "").toLowerCase();
  return s;
}
function cnNum(d) {
  if (/^\d+$/.test(d)) return d;
  const map = {
    \u4E00: 1,
    \u4E8C: 2,
    \u4E09: 3,
    \u56DB: 4,
    \u4E94: 5,
    \u516D: 6,
    \u4E03: 7,
    \u516B: 8,
    \u4E5D: 9,
    \u5341: 10
  };
  if (d === "\u5341") return "10";
  if (d.length === 2 && d[0] === "\u5341") return String(10 + (map[d[1]] ?? 0));
  if (d.length === 2 && d[1] === "\u5341") return String((map[d[0]] ?? 0) * 10);
  return String(map[d] ?? d);
}
var M = (series, re, line, opts = {}) => ({
  owner: "marvel",
  kind: "movie",
  series,
  re,
  line,
  kw: opts.kw ?? series,
  ...opts
});
var MT = (series, re, line, opts = {}) => ({
  ...M(series, re, line, opts),
  kind: "tv"
});
var D = (series, re, line, opts = {}) => ({
  owner: "dc",
  kind: "movie",
  series,
  re,
  line,
  kw: opts.kw ?? series,
  ...opts
});
var IP_RULES = [
  /* ------------------------------------------------ 漫威 · MCU 电影（官方时间线） */
  M("\u7F8E\u56FD\u961F\u957F", /^美国队长(1)?$/, 1, { year: 2011 }),
  M("\u7F8E\u56FD\u961F\u957F", /^美国队长2/, 10, { no: 2, year: 2014 }),
  M("\u7F8E\u56FD\u961F\u957F", /^美国队长3/, 14, { no: 3, year: 2016 }),
  M("\u7F8E\u56FD\u961F\u957F", /^美国队长4/, 44, { no: 4, year: 2025 }),
  M("\u60CA\u5947\u961F\u957F", /^惊奇队长$/, 2, { year: 2019 }),
  M("\u60CA\u5947\u961F\u957F", /^惊奇队长2/, 40, { no: 2, year: 2023 }),
  M("\u94A2\u94C1\u4FA0", /^钢铁侠(1)?$/, 3, { year: 2008 }),
  M("\u94A2\u94C1\u4FA0", /^钢铁侠2/, 5, { no: 2, year: 2010 }),
  M("\u94A2\u94C1\u4FA0", /^钢铁侠3/, 8, { no: 3, year: 2013 }),
  M("\u65E0\u654C\u6D69\u514B", /^(无敌浩克|绿巨人浩克|神奇的绿巨人|新绿巨人)$/, 4, { year: 2008 }),
  M("\u96F7\u795E", /^雷神(1)?$/, 6, { year: 2011 }),
  M("\u96F7\u795E", /^雷神2/, 9, { no: 2, year: 2013 }),
  M("\u96F7\u795E", /^雷神3/, 19, { no: 3, year: 2017 }),
  M("\u96F7\u795E", /^雷神4/, 33, { no: 4, year: 2022 }),
  M("\u590D\u4EC7\u8005\u8054\u76DF", /^复仇者联盟(1)?$/, 7, { year: 2012 }),
  M("\u590D\u4EC7\u8005\u8054\u76DF", /^复仇者联盟2/, 12, { no: 2, year: 2015 }),
  M("\u590D\u4EC7\u8005\u8054\u76DF", /^复仇者联盟3/, 21, { no: 3, year: 2018 }),
  M("\u590D\u4EC7\u8005\u8054\u76DF", /^复仇者联盟4/, 22, { no: 4, year: 2019 }),
  M("\u94F6\u6CB3\u62A4\u536B\u961F", /^银河护卫队(1)?$/, 11, { year: 2014 }),
  M("\u94F6\u6CB3\u62A4\u536B\u961F", /^银河护卫队2/, 16, { no: 2, year: 2017 }),
  M("\u94F6\u6CB3\u62A4\u536B\u961F", /^银河护卫队3/, 37, { no: 3, year: 2023 }),
  M("\u8681\u4EBA", /^蚁人$/, 13, { year: 2015 }),
  M("\u8681\u4EBA", /^蚁人2/, 20, { no: 2, year: 2018 }),
  M("\u8681\u4EBA", /^蚁人(3|与黄蜂女|和黄蜂女)/, 36, { no: 3, year: 2023 }),
  M("\u9ED1\u5BE1\u5987", /^黑寡妇$/, 15, { year: 2021 }),
  M("\u9ED1\u8C79", /^黑豹$/, 16, { year: 2018 }),
  M("\u9ED1\u8C79", /^黑豹2/, 34, { no: 2, year: 2022 }),
  M("\u5947\u5F02\u535A\u58EB", /^奇异博士(1)?$/, 18, { year: 2016 }),
  M("\u5947\u5F02\u535A\u58EB", /^奇异博士2/, 31, { no: 2, year: 2022 }),
  M("\u8718\u86DB\u4FA0", /英雄归来/, 17, { no: 1, year: 2017, kw: "\u8718\u86DB\u4FA0" }),
  M("\u8718\u86DB\u4FA0", /英雄远征/, 26, { no: 2, year: 2019, kw: "\u8718\u86DB\u4FA0" }),
  M("\u8718\u86DB\u4FA0", /英雄无归/, 27, { no: 3, year: 2021, kw: "\u8718\u86DB\u4FA0" }),
  M("\u5C1A\u6C14", /^(尚气|十环传奇)/, 27, { year: 2021, kw: "\u5C1A\u6C14" }),
  M("\u6C38\u6052\u65CF", /^永恒族$/, 28, { year: 2021 }),
  M("\u6B7B\u4F8D", /^死侍$/, 102, { no: 1, year: 2016 }),
  M("\u6B7B\u4F8D", /^死侍2/, 103, { no: 2, year: 2018 }),
  M("\u6B7B\u4F8D", /(死侍与金刚狼|死侍3)/, 42, { no: 3, year: 2024, kw: "\u6B7B\u4F8D" }),
  M("\u795E\u5947\u56DB\u4FA0", /^(神奇四侠|新神奇四侠|神奇4侠)/, 46, { year: 2025 }),
  M("\u96F7\u9706\u7279\u5DE5\u961F", /^(雷霆特工队|雷霆特攻队)/, 45, { year: 2025 }),
  /* ------------------------------------------- 漫威 · MCU 剧集（按剧情位置） */
  MT("\u6D1B\u57FA", /^洛基(1季)?$/, 23, { year: 2021 }),
  MT("\u6D1B\u57FA", /^洛基2季$/, 39, { no: 2, year: 2023 }),
  MT("\u65FA\u8FBE\u5E7B\u89C6", /^旺达幻视/, 24, { year: 2021 }),
  MT("\u730E\u9E70\u4E0E\u51AC\u5175", /^(猎鹰与冬兵|猎鹰和冬兵)/, 25, { year: 2021 }),
  MT("\u9E70\u773C", /^鹰眼$/, 29, { year: 2021 }),
  MT("\u6708\u5149\u9A91\u58EB", /^月光骑士/, 30, { year: 2022 }),
  MT("\u5973\u6D69\u514B", /^女浩克/, 32, { year: 2022 }),
  MT("\u60CA\u5947\u5C11\u5973", /^惊奇少女/, 35, { year: 2022 }),
  MT("\u79D8\u5BC6\u5165\u4FB5", /^秘密入侵/, 38, { year: 2023 }),
  MT("\u56DE\u58F0", /^回声$/, 41, { year: 2024 }),
  MT("\u963F\u52A0\u838E", /^阿加莎/, 43, { year: 2024 }),
  MT("\u591C\u9B54\u4FA0", /^(夜魔侠|超胆侠)/, 47, { year: 2015 }),
  MT("\u5047\u5982", /^假如/, 50, { year: 2021 }),
  MT("\u795E\u76FE\u5C40\u7279\u5DE5", /^神盾局特工/, 51, { year: 2013 }),
  MT("\u7279\u5DE5\u5361\u7279", /^特工卡特/, 52, { year: 2015 }),
  MT("\u6770\u897F\u5361\u743C\u65AF", /^杰西卡琼斯/, 53, { year: 2015 }),
  MT("\u5362\u514B\u51EF\u5947", /^卢克凯奇/, 54, { year: 2016 }),
  MT("\u94C1\u62F3", /^铁拳(侠)?$/, 55, { year: 2017 }),
  MT("\u634D\u536B\u8005\u8054\u76DF", /^捍卫者联盟/, 56, { year: 2017 }),
  MT("\u60E9\u7F5A\u8005", /^惩罚者/, 57, { year: 2017 }),
  /* ------------------------------------ 漫威 · 非 MCU（老片，排到 MCU 后面） */
  M("X\u6218\u8B66", /^x战警(1)?$/, 110, { year: 2e3 }),
  M("X\u6218\u8B66", /^x战警2/, 111, { no: 2, year: 2003 }),
  M("X\u6218\u8B66", /^x战警3/, 112, { no: 3, year: 2006 }),
  M("X\u6218\u8B66", /(第一战)/, 113, { no: 4, year: 2011 }),
  M("X\u6218\u8B66", /(逆转未来|未来昔日)/, 114, { no: 5, year: 2014 }),
  M("X\u6218\u8B66", /^x战警(天启|启示录)/, 115, { no: 6, year: 2016 }),
  M("X\u6218\u8B66", /(黑凤凰)/, 116, { no: 7, year: 2019 }),
  M("X\u6218\u8B66", /(新变种人)/, 117, { no: 8, year: 2020 }),
  M("\u91D1\u521A\u72FC", /^金刚狼(1)?$/, 120, { year: 2009 }),
  M("\u91D1\u521A\u72FC", /^金刚狼2/, 121, { no: 2, year: 2013 }),
  M("\u91D1\u521A\u72FC", /^(金刚狼3|罗根)/, 122, { no: 3, year: 2017 }),
  /* 托比版三部曲单列一个系列，别跟 MCU 蜘蛛侠撞号 */
  M("\u8718\u86DB\u4FA0\uFF08\u8001\u7248\uFF09", /^蜘蛛侠(1)?$/, 130, { year: 2002 }),
  M("\u8718\u86DB\u4FA0\uFF08\u8001\u7248\uFF09", /^蜘蛛侠2$/, 131, { no: 2, year: 2004 }),
  M("\u8718\u86DB\u4FA0\uFF08\u8001\u7248\uFF09", /^蜘蛛侠3$/, 132, { no: 3, year: 2007 }),
  M("\u8D85\u51E1\u8718\u86DB\u4FA0", /^超凡蜘蛛侠(1)?$/, 133, { year: 2012 }),
  M("\u8D85\u51E1\u8718\u86DB\u4FA0", /^超凡蜘蛛侠2/, 134, { no: 2, year: 2014 }),
  /* 索尼动画版：跟真人版不是一个世界观，单列 */
  M("\u8718\u86DB\u4FA0\uFF1A\u5E73\u884C\u5B87\u5B99", /平行宇宙/, 170, { year: 2018 }),
  M("\u8718\u86DB\u4FA0\uFF1A\u7EB5\u6A2A\u5B87\u5B99", /纵横宇宙/, 171, { year: 2023 }),
  M("\u795E\u5947\u56DB\u4FA0", /^神奇四侠$/, 140, { year: 2005 }),
  M("\u795E\u5947\u56DB\u4FA0", /^神奇四侠2/, 141, { no: 2, year: 2007 }),
  M("\u795E\u5947\u56DB\u4FA0", /^(神奇四侠2015|新神奇四侠)/, 142, { no: 3, year: 2015 }),
  M("\u5200\u950B\u6218\u58EB", /^刀锋战士(1)?$/, 150, { year: 1998 }),
  M("\u5200\u950B\u6218\u58EB", /^刀锋战士2/, 151, { no: 2, year: 2002 }),
  M("\u5200\u950B\u6218\u58EB", /^刀锋战士3/, 152, { no: 3, year: 2004 }),
  M("\u6076\u7075\u9A91\u58EB", /^恶灵骑士(1)?$/, 153, { year: 2007 }),
  M("\u6076\u7075\u9A91\u58EB", /^恶灵骑士2/, 154, { no: 2, year: 2011 }),
  M("\u5EB7\u65AF\u5766\u4E01", /^康斯坦丁$/, 155),
  M("\u6BD2\u6DB2", /^(毒液1?|毒液致命守护者)$/, 160, { year: 2018 }),
  M("\u6BD2\u6DB2", /^(毒液2|毒液屠杀)/, 161, { no: 2, year: 2021 }),
  M("\u6BD2\u6DB2", /^(毒液3|毒液最后一舞)/, 162, { no: 3, year: 2024 }),
  M("\u83AB\u6BD4\u4E9A\u65AF", /^莫比亚斯/, 163),
  M("\u730E\u4EBA\u514B\u83B1\u6587", /^(猎人克莱文|克莱文)/, 164),
  /* ------------------------------------------------------- DC · 电影（上映序） */
  D("\u94A2\u94C1\u4E4B\u8EAF", /^(超人钢铁之躯|钢铁之躯|超人manofsteel|manofsteel)/, 1, { year: 2013 }),
  D("\u8759\u8760\u4FA0\u5927\u6218\u8D85\u4EBA", /^蝙蝠侠大战超人/, 2, { year: 2016 }),
  D("\u81EA\u6740\u5C0F\u961F", /^自杀小队$/, 3, { year: 2016 }),
  D("\u795E\u5947\u5973\u4FA0", /^神奇女侠(1)?$/, 4, { year: 2017 }),
  D("\u6B63\u4E49\u8054\u76DF", /^正义联盟$/, 5, { year: 2017 }),
  D("\u6D77\u738B", /^海王(1)?$/, 6, { year: 2018 }),
  D("\u96F7\u9706\u6C99\u8D5E", /^(雷霆沙赞|沙赞)(1)?$/, 7, { year: 2019 }),
  D("\u731B\u79BD\u5C0F\u961F", /^(猛禽小队|哈莉奎茵)/, 8, { year: 2020 }),
  D("\u795E\u5947\u5973\u4FA0", /^神奇女侠1984/, 9, { no: 2, year: 2020 }),
  D("\u81EA\u6740\u5C0F\u961F", /自杀小队2|全员集结|x特遣队/, 10, { no: 2, year: 2021, kw: "\u81EA\u6740\u5C0F\u961F" }),
  D("\u9ED1\u4E9A\u5F53", /^黑亚当/, 11, { year: 2022 }),
  D("\u96F7\u9706\u6C99\u8D5E", /^(雷霆沙赞|沙赞)2/, 12, { no: 2, year: 2023 }),
  D("\u95EA\u7535\u4FA0", /^闪电侠$/, 13, { year: 2023 }),
  D("\u84DD\u7532\u866B", /^蓝甲虫/, 14, { year: 2023 }),
  D("\u6D77\u738B", /^海王2/, 15, { no: 2, year: 2023 }),
  D("\u5C0F\u4E11", /^小丑$/, 20, { year: 2019 }),
  D("\u5C0F\u4E11", /^小丑2/, 21, { no: 2, year: 2024 }),
  D("\u65B0\u8759\u8760\u4FA0", /^(新蝙蝠侠|蝙蝠侠2022)/, 22, { year: 2022, kw: "\u8759\u8760\u4FA0" }),
  D("\u8759\u8760\u4FA0", /侠影之谜/, 30, { no: 1, year: 2005, kw: "\u4FA0\u5F71\u4E4B\u8C1C" }),
  D("\u8759\u8760\u4FA0", /黑暗骑士崛起/, 32, { no: 3, year: 2012, kw: "\u9ED1\u6697\u9A91\u58EB\u5D1B\u8D77" }),
  D("\u8759\u8760\u4FA0", /黑暗骑士/, 31, { no: 2, year: 2008, kw: "\u9ED1\u6697\u9A91\u58EB" }),
  D("\u8759\u8760\u4FA0", /^蝙蝠侠$/, 33, { no: 4, year: 1989, kw: "\u8759\u8760\u4FA0" }),
  D("\u8759\u8760\u4FA0", /^蝙蝠侠归来/, 34, { no: 5, year: 1992, kw: "\u8759\u8760\u4FA0" }),
  D("\u8759\u8760\u4FA0", /永远的蝙蝠侠/, 35, { no: 6, year: 1995, kw: "\u8759\u8760\u4FA0" }),
  D("\u8759\u8760\u4FA0", /蝙蝠侠与罗宾/, 36, { no: 7, year: 1997, kw: "\u8759\u8760\u4FA0" }),
  D("\u8D85\u4EBA", /^(超人|superman)$/, 40, { year: 1978 }),
  D("\u8D85\u4EBA", /^超人2/, 41, { no: 2, year: 1980 }),
  D("\u8D85\u4EBA", /^超人归来/, 42, { no: 3, year: 2006 }),
  D("\u8D85\u4EBA", /^(超人2025|超人)$/, 48, { no: 4, year: 2025, kw: "\u8D85\u4EBA" }),
  D("\u5973\u8D85\u4EBA", /^(女超人|超女)$/, 43, { year: 1984 }),
  D("\u7EFF\u706F\u4FA0", /^绿灯侠$/, 44, { year: 2011 }),
  D("\u5EB7\u65AF\u5766\u4E01", /^康斯坦丁$/, 45, { year: 2005 }),
  D("\u732B\u5973", /^猫女$/, 46, { year: 2004 }),
  D("\u5B88\u671B\u8005", /^守望者$/, 47, { year: 2009 }),
  /* --------------------------------------------------------- DC · 剧集 */
  D("\u54E5\u8C2D", /^哥谭骑士/, 75, { kind: "tv", year: 2023, kw: "\u54E5\u8C2D" }),
  D("\u54E5\u8C2D", /^哥谭/, 60, { kind: "tv", year: 2014 }),
  D("\u8D85\u4EBA\u4E0E\u9732\u6613\u4E1D", /^(超人与露易丝|超人和露易丝)/, 76, { kind: "tv", year: 2021, kw: "\u8D85\u4EBA\u4E0E\u9732\u6613\u4E1D" }),
  D("\u5973\u8759\u8760\u4FA0", /^(女蝙蝠侠|蝙蝠女侠)/, 77, { kind: "tv", year: 2019, kw: "\u5973\u8759\u8760\u4FA0" }),
  D("\u7EFF\u7BAD\u4FA0", /^绿箭侠/, 61, { kind: "tv", year: 2012 }),
  D("\u95EA\u7535\u4FA0", /^闪电侠(第)?\d*季?$/, 62, { kind: "tv", year: 2014 }),
  D("\u5973\u8D85\u4EBA", /^(女超人|超女)(第)?\d*季?$/, 63, { kind: "tv", year: 2015 }),
  D("\u660E\u65E5\u4F20\u5947", /^(明日传奇|dc明日传奇)/, 64, { kind: "tv", year: 2016 }),
  D("\u6CF0\u5766", /^泰坦(第)?\d*季?$/, 65, { kind: "tv", year: 2018 }),
  D("\u672B\u65E5\u5DE1\u903B\u961F", /^末日巡逻队/, 66, { kind: "tv", year: 2019 }),
  D("\u548C\u5E73\u4F7F\u8005", /^和平使者/, 67, { kind: "tv", year: 2022 }),
  D("\u4F01\u9E45\u4EBA", /^企鹅人/, 68, { kind: "tv", year: 2024 }),
  D("\u6F58\u5C3C\u6C83\u65AF", /^(潘尼沃斯|阿福)/, 69, { kind: "tv", year: 2019 }),
  D("\u6C2A\u661F", /^氪星/, 70, { kind: "tv", year: 2018 }),
  D("\u6CBC\u6CFD\u602A\u7269", /^沼泽怪物/, 71, { kind: "tv", year: 2019 }),
  D("\u5B88\u671B\u8005", /^守望者(第)?\d*季?$/, 72, { kind: "tv", year: 2019 }),
  D("\u8DEF\u897F\u6CD5", /^路西法/, 73, { kind: "tv", year: 2016 }),
  D("\u5EB7\u65AF\u5766\u4E01", /^康斯坦丁(第)?\d*季?$/, 74, { kind: "tv", year: 2014 })
];
function ipTagOf(name, year, typeName) {
  const n = ipNorm(name);
  if (!n) return null;
  const looksTv = /季|全集|连载|更新至/.test(n) || /(剧|连续|动漫|动画)/.test(typeName ?? "");
  const y = Number(/(\d{4})/.exec(String(year ?? ""))?.[1] ?? 0) || 0;
  let best = null;
  for (const r2 of IP_RULES) {
    if (!r2.re.test(n)) continue;
    if (r2.kind === "tv" && !looksTv) continue;
    if (r2.kind === "movie" && looksTv && /季/.test(n)) continue;
    if (r2.year && y && Math.abs(r2.year - y) > 1) continue;
    const diff = r2.year && y ? Math.abs(r2.year - y) : r2.year ? 3 : 4;
    if (!best || diff < best.diff) best = { rule: r2, diff };
  }
  if (!best) return null;
  const r = best.rule;
  return { owner: r.owner, kind: r.kind, series: r.series, no: r.no ?? 1, line: r.line };
}
var SCAN_BY_OWNER = {
  marvel: [
    "\u94A2\u94C1\u4FA0",
    "\u7F8E\u56FD\u961F\u957F",
    "\u96F7\u795E",
    "\u590D\u4EC7\u8005\u8054\u76DF",
    "\u65E0\u654C\u6D69\u514B",
    "\u8718\u86DB\u4FA0",
    "\u8D85\u51E1\u8718\u86DB\u4FA0",
    "\u8718\u86DB\u4FA0\u5E73\u884C\u5B87\u5B99",
    "\u8718\u86DB\u4FA0\u7EB5\u6A2A\u5B87\u5B99",
    "\u9ED1\u5BE1\u5987",
    "\u9ED1\u8C79",
    "\u5947\u5F02\u535A\u58EB",
    "\u8681\u4EBA",
    "\u94F6\u6CB3\u62A4\u536B\u961F",
    "\u60CA\u5947\u961F\u957F",
    "\u5C1A\u6C14",
    "\u6C38\u6052\u65CF",
    "\u6B7B\u4F8D",
    "\u795E\u5947\u56DB\u4FA0",
    "\u96F7\u9706\u7279\u5DE5\u961F",
    "\u83AB\u6BD4\u4E9A\u65AF",
    "\u730E\u4EBA\u514B\u83B1\u6587",
    "\u6BD2\u6DB2",
    "\u5200\u950B\u6218\u58EB",
    "\u6076\u7075\u9A91\u58EB",
    "X\u6218\u8B66",
    "\u91D1\u521A\u72FC",
    "\u591C\u9B54\u4FA0",
    "\u60E9\u7F5A\u8005",
    "\u6D1B\u57FA",
    "\u65FA\u8FBE\u5E7B\u89C6",
    "\u730E\u9E70\u4E0E\u51AC\u5175",
    "\u9E70\u773C",
    "\u6708\u5149\u9A91\u58EB",
    "\u5973\u6D69\u514B",
    "\u79D8\u5BC6\u5165\u4FB5",
    "\u963F\u52A0\u838E",
    "\u60CA\u5947\u5C11\u5973",
    "\u56DE\u58F0",
    "\u5047\u5982",
    "\u795E\u76FE\u5C40\u7279\u5DE5",
    "\u7279\u5DE5\u5361\u7279",
    "\u6770\u897F\u5361\u743C\u65AF",
    "\u5362\u514B\u51EF\u5947",
    "\u94C1\u62F3",
    "\u634D\u536B\u8005\u8054\u76DF"
  ],
  dc: [
    "\u8759\u8760\u4FA0",
    "\u9ED1\u6697\u9A91\u58EB",
    "\u9ED1\u6697\u9A91\u58EB\u5D1B\u8D77",
    "\u4FA0\u5F71\u4E4B\u8C1C",
    "\u8759\u8760\u4FA0\u5F52\u6765",
    "\u65B0\u8759\u8760\u4FA0",
    "\u8759\u8760\u4FA0\u5927\u6218\u8D85\u4EBA",
    "\u5C0F\u4E11",
    "\u731B\u79BD\u5C0F\u961F",
    "\u54C8\u8389\u594E\u8335",
    "\u732B\u5973",
    "\u8D85\u4EBA",
    "\u94A2\u94C1\u4E4B\u8EAF",
    "\u8D85\u4EBA\u4E0E\u9732\u6613\u4E1D",
    "\u5973\u8D85\u4EBA",
    "\u795E\u5947\u5973\u4FA0",
    "\u6D77\u738B",
    "\u95EA\u7535\u4FA0",
    "\u6B63\u4E49\u8054\u76DF",
    "\u81EA\u6740\u5C0F\u961F",
    "X\u7279\u9063\u961F",
    "\u6C99\u8D5E",
    "\u96F7\u9706\u6C99\u8D5E",
    "\u9ED1\u4E9A\u5F53",
    "\u7EFF\u706F\u4FA0",
    "\u5B88\u671B\u8005",
    "\u84DD\u7532\u866B",
    "\u5EB7\u65AF\u5766\u4E01",
    "\u6CBC\u6CFD\u602A\u7269",
    "\u54E5\u8C2D",
    "\u7EFF\u7BAD\u4FA0",
    "\u6CF0\u5766",
    "\u548C\u5E73\u4F7F\u8005",
    "\u4F01\u9E45\u4EBA",
    "\u660E\u65E5\u4F20\u5947",
    "\u672B\u65E5\u5DE1\u903B\u961F",
    "\u6F58\u5C3C\u6C83\u65AF",
    "\u6C2A\u661F",
    "\u8DEF\u897F\u6CD5",
    "\u5973\u8759\u8760\u4FA0"
  ]
};
function ipKeywords(owner) {
  return SCAN_BY_OWNER[owner] || [];
}
export {
  IP_RULES,
  ipKeywords,
  ipNorm,
  ipTagOf
};
