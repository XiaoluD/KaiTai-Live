<script setup>
/* 频道台标（B 版迁移 P2）。
 *
 * 三个状态与 A 版逐条对齐（31-sources-ui.js 老 buildRow 的行为）：
 *   1. 默认 visibility:hidden —— 台标加载完才显形，避免一列破图
 *   2. load 失败且源里带 fallbackLogo → 换成回退 logo 再试一次
 *   3. 回退也失败 / 没有 logo → 保持隐藏，但 **img 元素仍在**（48×32 的品牌底块），
 *      这样一串没台标的卡片行高与对齐不会塌
 */
import { ref, watch } from 'vue'

const props = defineProps({
  logo: { type: String, default: '' },
  fallback: { type: String, default: '' },
})

const src = ref('')
const ready = ref(false)
let stage = 'hd'          // hd → fb → dead

function reset() {
  stage = props.logo ? 'hd' : (props.fallback ? 'fb' : 'dead')
  src.value = props.logo || props.fallback || ''
  ready.value = false
}
reset()
watch(() => [props.logo, props.fallback], reset)

function onLoad() { ready.value = true }
function onError() {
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
    loading="lazy"
    referrerpolicy="no-referrer"
    :src="src || null"
    :style="{ visibility: ready ? 'visible' : 'hidden' }"
    @load="onLoad"
    @error="onError"
  >
</template>
