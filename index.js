/** 谷形选股 — 诊断探针（验证 bundle patch 是否被应用）
 * 如果这个插件被成功加载，apply 会立刻抛错，UI 会显示红色的运行错误。
 * 看到错误 = patch 生效、机制通了；没有任何错误 = patch 没被应用。
 */
export const name = 'quant-panel'
export function apply() {
  throw new Error('QUANT_PROBE_OK: bundle patch applied, plugin loaded')
}
export default { name, apply }
