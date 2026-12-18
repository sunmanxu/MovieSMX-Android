/**
 * 顶栏 + 分类栏的统一磨砂带（与 PC 端同一构造）。
 *
 * 单元素 + backdrop-filter 整条恒定模糊，再用同一条 (1 - t²) 曲线
 * 的 mask 把模糊和底色一起连续衰减到底部透明，避免分段模糊产生横向色带。
 */
export function FrostBand(): JSX.Element {
  return <div className="frost-band" aria-hidden />
}