/** Vite 将 Skia 的二进制作为独立资产发布。 */
declare module 'canvaskit-wasm/bin/canvaskit.wasm?url' {
  const path: string
  export default path
}
