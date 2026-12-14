/* 台标明暗分版（2026-12-14 夜）。
 *
 * 远程那套央视台标（fanmingming/live）是为**压在视频画面上**画的：
 * 透明底、白色主体逐像素实测 63,038 / 79,168 = 79%，红块只占 7%。
 * 放在近白的侧栏底（#eeeff2）或白卡片上，白字等于消失，48×32 里只剩约 7×8 的红点。
 *
 * 所以同一张图出两份：
 *   · 画面右上角的角标 —— 继续用远程原图（白字压视频，正确）
 *   · 侧栏列表 / 网格卡片 —— 浅色主题用随包的墨色版（web/logo/ink/）
 * 暗色主题下侧栏底是 #12151b，白字反而是对的，所以暗色仍用原图。
 *
 * 这个模块给 ChanLogo.vue（列表）和 App.vue（网格）共用 —— 两处都得换，
 * 只换一处会变成「列表正常、切到网格又全是小红点」。
 */
import { isDark } from './theme.js'

/* 随包带了墨色版的台。
 * ⚠️ 必须是白名单，不能靠路径猜：省级卫视的 tvg-logo 也挂在同一个仓库的 /tv/ 下
 * （…/tv/湖南卫视.png），放行的话它们会被改写成不存在的本地文件，
 * 结果是整列卫视台标变破图。这份清单与 web/logo/ink/ 下的文件名一一对应。 */
const INK = new Set([
  'CCTV1', 'CCTV2', 'CCTV3', 'CCTV4', 'CCTV5', 'CCTV5+', 'CCTV6', 'CCTV7',
  'CCTV8', 'CCTV9', 'CCTV10', 'CCTV11', 'CCTV12', 'CCTV13', 'CCTV14', 'CCTV15',
  'CCTV16', 'CCTV17', 'CCTV4K', 'CGTN',
  /* CETV1（2026-12-14 四改，用户「可以一起换过去」）：实测 300×180、不透明像素
     10,661、白占 85.2%、红 0 —— 比央视那批更白，浅色主题下基本等于消失。
     它没有红块，墨化后整张就是一个 #181A1F，所以产物里残留白像素同样是 0。 */
  'CETV1',
])

/* 远程地址 → 本地墨色版地址；不是这批台就返回空串。
 *
 * 用运行期字符串拼接、不用静态 `src="./logo/…"`：Vite 会把静态 src 当模块解析，
 * lib 构建直接失败（Sidebar.vue 的 brandIcon 上面记过同样的坑）。
 *
 * ⚠️ 拼接时用已编码形态（CCTV5%2B）：磁盘上的文件叫 CCTV5+.png，
 * 请求带 %2B 由服务器解码回来；反过来拼字面量 `+` 会被当成空格。 */
export function inkFor(url) {
  const m = /\/tv\/([^/]+)\.png$/i.exec(url || '')
  if (!m) return ''
  let base
  try {
    base = decodeURIComponent(m[1])
  } catch (e) {
    return ''
  }
  return INK.has(base) ? './logo/ink/' + m[1] + '.png' : ''
}

/* 按当前主题给出该显示哪个地址。
 * 读 isDark.value 会让调用它的模板/计算属性自动跟着主题重新求值。 */
export function logoSrc(url) {
  if (!url || isDark.value) return url
  return inkFor(url) || url
}
