<script setup>
/* 频道台标（B 版迁移 P2）。
 *
 * 三个状态与 A 版逐条对齐（31-sources-ui.js 老 buildRow 的行为）：
 *   1. 默认 visibility:hidden —— 台标加载完才显形，避免一列破图
 *   2. load 失败且源里带 fallbackLogo → 换成回退 logo 再试一次
 *   3. 回退也失败 / 没有 logo → 保持隐藏，但 **img 元素仍在**（48×32 的品牌底块），
 *      这样一串没台标的卡片行高与对齐不会塌
 *
 * 2026-12-14 夜加：浅色主题换墨色版台标（用户要求）。
 * 原因不是审美 —— 远程那套央视台标是为**压在视频画面上**画的：透明底，
 * 白色主体逐像素实测 63,038 / 79,168 = 79%，红块只占 7%。
 * 放在近白的侧栏底（--color-sidebar #eeeff2）上白字等于消失，
 * 48×32 里只剩一个约 7×8 的红点。画面右上角的角标继续用原图（白字压视频是对的），
 * 只有侧栏这一处换成墨色版。映射关系与白名单都在 lib/ink.js —— App.vue 的网格
 * 视图也用同一份，否则会出现「列表好了、切成网格又是一片小红点」。
 */
import { ref, watch, computed } from 'vue'
import { isDark } from '../lib/theme.js'
import { logoSrc, isWideMark } from '../lib/ink.js'

const props = defineProps({
  logo: { type: String, default: '' },
  fallback: { type: String, default: '' },
})

/* 「高清台标」那一段按主题挑地址：暗色用远程原图，浅色用墨色版。 */
function hdUrl() {
  return logoSrc(props.logo || '')
}

const src = ref('')
const ready = ref(false)
let stage = 'hd'          // hd → fb → dead

function urlFor(s) {
  if (s === 'hd') return hdUrl()
  if (s === 'fb') return props.fallback
  return ''
}

function reset() {
  stage = props.logo ? 'hd' : (props.fallback ? 'fb' : 'dead')
  src.value = urlFor(stage)
  ready.value = false
}
reset()
watch(() => [props.logo, props.fallback], reset)

/* 主题一变就换图。只动 hd 阶段：
 * dead 的不重试（已经证明没有图可显示）；
 * fb 的不动 —— 回退图来自源清单，本身不分深浅，换一次只会闪一下。 */
watch(isDark, () => {
  if (stage !== 'hd') return
  const next = hdUrl()
  if (!next || next === src.value) return
  src.value = next
  ready.value = false
})

/* 央视原版整幅（2:1）→ 绑 `.wide`，theme.css 单独缩（2026-12-15 三改「央视的图标太大」）。
 * 两个地址都看：props.logo 是内置/归一名（主判据），src 兜住回退阶段换上的远程地址。 */
const wide = computed(() => isWideMark(props.logo) || isWideMark(src.value))

function onLoad() { ready.value = true }
function onError() {
  // 先退一步：当前显示的是墨色版、而远程原图还在 → 换回远程原图，
  // 别直接掉到源清单那张低清图上。墨色版是随包文件，理论上不会缺；
  // 但一旦缺了，这个分支保证浅色主题下看到的仍是清晰台标，而不是糊的那张。
  if (stage === 'hd' && props.logo && src.value !== props.logo) {
    src.value = props.logo
    ready.value = false
    return
  }
  if (stage === 'hd' && props.fallback) {
    stage = 'fb'
    src.value = props.fallback
    ready.value = false
    return
  }
  stage = 'dead'
  ready.value = false
}
</script>

<template>
  <img
    alt=""
    :class="{ wide }"
    loading="lazy"
    decoding="async"
    draggable="false"
    referrerpolicy="no-referrer"
    :src="src || null"
    :style="{ visibility: ready ? 'visible' : 'hidden' }"
    @load="onLoad"
    @error="onError"
  >
</template>
