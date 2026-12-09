<script setup>
import { ref, computed, onMounted } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Slider } from '@/components/ui/slider'
import {
  Search, Play, Pause, RotateCcw, Maximize2, Volume2, Sparkles,
  Users, History, PictureInPicture2, MonitorPlay, ListVideo, CircleAlert,
} from 'lucide-vue-next'
import { loadChannels } from '@/lib/m3u'

/* ---- 真实数据：开发期从 /legacy/playlists/cctv.m3u 读（与旧前端同一份文件） ---- */
const channels = ref([])
const loadErr = ref('')
const brandIcon = '/legacy/icons/icon-192.png'   // 走 dev 中间件，别写成静态 src（Vite 会当模块解析）
onMounted(async () => {
  try { channels.value = await loadChannels() } catch (e) { loadErr.value = e.message }
})

const activeCat = ref('全部')
const query = ref('')

const cats = computed(() => {
  const counter = new Map()
  for (const c of channels.value) counter.set(c.group, (counter.get(c.group) || 0) + 1)
  // 注意别把 map 结果直接塞进数组元素（会退化成 v-for 里的一项数组，渲染成空按钮）
  return [{ name: '全部', n: channels.value.length },
          ...[...counter.entries()].map(([name, n]) => ({ name, n }))]
})

const visible = computed(() => {
  const q = query.value.trim().toLowerCase()
  return channels.value.filter((c) =>
    (activeCat.value === '全部' || c.group === activeCat.value) &&
    (!q || c.name.toLowerCase().includes(q) || c.group.includes(q)))
})

const current = ref(null)
const playing = ref(false)
const vol = ref([80])
const initials = (n) => n.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '').slice(0, 4)

function pick(ch) { current.value = ch; playing.value = true }
function togglePlay() { if (current.value) playing.value = !playing.value }
</script>

<template>
  <div class="h-full flex flex-col text-ink">
    <!-- 顶栏：品牌 / 居中搜索 / 工具（与 A 版几何一致：搜索钉在窗口正中） -->
    <header class="relative h-[52px] shrink-0 flex items-center justify-between gap-4 px-4 bg-surface border-b border-line">
      <div class="flex items-center gap-2 font-bold text-[14px] tracking-tight">
        <img :src="brandIcon" alt="" class="w-[22px] h-[22px] rounded-lg" />
        开台直播
      </div>
      <div class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[min(440px,46vw)]">
        <Search class="absolute left-3 top-1/2 -translate-y-1/2 w-[15px] h-[15px] text-ink-3 pointer-events-none" />
        <Input v-model="query" placeholder="搜索频道或节目" type="search"
               class="h-8 pl-9 rounded-full bg-bg border-line focus-visible:ring-1 focus-visible:ring-brand" />
      </div>
      <div class="flex items-center gap-1.5">
        <Button variant="ghost" size="sm" class="rounded-lg text-ink-2 hover:text-ink">
          <History class="w-4 h-4 mr-1.5" />预约
        </Button>
        <Button variant="ghost" size="sm" class="rounded-lg text-ink-2 hover:text-ink">
          <ListVideo class="w-4 h-4 mr-1.5" />节目指南
        </Button>
      </div>
    </header>

    <div class="flex-1 flex min-h-0">
      <!-- 侧栏：分类来自清单的 group-title，计数实时算 -->
      <aside class="w-[264px] shrink-0 bg-sidebar border-r border-line flex flex-col min-h-0">
        <div class="px-3 pt-3 pb-1 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">分类</div>
        <div class="px-2 space-y-0.5">
          <button v-for="c in cats" :key="c.name"
                  class="w-full flex items-center justify-between px-3 py-1.5 rounded-[10px] text-[13px] transition-colors"
                  :class="activeCat === c.name
                    ? 'bg-brand-soft text-brand font-semibold'
                    : 'text-ink-2 hover:bg-surface-2'"
                  @click="activeCat = c.name">
            <span class="truncate">{{ c.name }}</span>
            <span class="text-[11px] tabular-nums" :class="activeCat === c.name ? 'text-brand' : 'text-ink-3'">{{ c.n }}</span>
          </button>
        </div>

        <div class="px-3 pt-4 pb-2 flex items-baseline justify-between">
          <span class="text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">频道</span>
          <span class="text-[11px] text-ink-3 tabular-nums">{{ visible.length }} / {{ channels.length }}</span>
        </div>

        <div class="flex-1 overflow-y-auto px-2 pb-3 grid grid-cols-2 gap-[7px] content-start">
          <button v-for="ch in visible" :key="ch.id + ch.url"
                  class="group relative flex flex-col items-start gap-2 p-2 rounded-[14px] border text-left transition-all duration-150"
                  :class="current?.url === ch.url
                    ? 'border-brand bg-brand-soft'
                    : 'border-transparent hover:border-brand hover:-translate-y-0.5 bg-surface'"
                  @click="pick(ch)">
            <span class="w-full h-[32px] flex items-center justify-center overflow-hidden">
              <img v-if="ch.logo" :src="ch.logo" :alt="ch.name" class="max-h-[28px] max-w-full object-contain"
                   @error="ch.logo = ''" />
              <span v-else class="w-12 h-8 rounded-[10px] grid place-items-center text-[10px] font-bold text-white"
                    style="background: linear-gradient(135deg, var(--color-brand-from), var(--color-brand-to))">{{ initials(ch.name) }}</span>
            </span>
            <span class="min-w-0 w-full">
              <span class="block text-[13px] font-semibold truncate">{{ ch.name }}</span>
              <span class="block text-[11px] text-ink-3 truncate">{{ ch.group }}</span>
            </span>
            <span v-if="current?.url === ch.url"
                  class="absolute top-1.5 right-1.5 text-[10px] px-1.5 py-0.5 rounded-full bg-brand text-white">正在播放</span>
          </button>
        </div>

        <div v-if="loadErr" class="px-3 pb-3 flex items-center gap-1.5 text-[11px] text-danger">
          <CircleAlert class="w-3.5 h-3.5" />{{ loadErr }}
        </div>
      </aside>

      <!-- 主区：画面贴边（与 A 版沉浸化同构），控制条浮在画面底部 -->
      <main class="flex-1 flex flex-col min-w-0">
        <div class="flex-1 min-h-0 relative overflow-hidden bg-black">
          <div class="absolute inset-0 grid place-content-center text-center">
            <div class="w-14 h-14 rounded-full mx-auto grid place-items-center bg-white/6 ring-1 ring-white/10">
              <MonitorPlay class="w-6 h-6 text-ink-2" />
            </div>
            <div class="text-white/90 text-[17px] font-semibold mt-3.5">
              {{ current ? current.name : '选一个频道开始' }}
            </div>
            <div class="text-white/55 text-xs mt-1.5">
              {{ current ? 'B 版原型：画面层待接 libmpv / hls.js' : '左侧挑选频道 · 视频流由本机直连源站' }}
            </div>
          </div>

          <div class="absolute inset-x-0 bottom-0 border-t-2 border-danger
                      bg-gradient-to-t from-black/85 via-black/35 to-transparent
                      px-3.5 pt-7 pb-3 flex items-center gap-2">
            <Button variant="ghost" size="icon" :disabled="!current"
                    class="text-white hover:bg-white/15 hover:text-white disabled:opacity-45" @click="togglePlay">
              <Pause v-if="playing" class="w-4 h-4" /><Play v-else class="w-4 h-4" />
            </Button>
            <div class="flex items-center gap-2 w-[150px] text-white/90">
              <Volume2 class="w-4 h-4 shrink-0" />
              <Slider v-model="vol" :max="100" :step="1" class="flex-1" />
            </div>
            <div class="flex-1" />
            <Button variant="ghost" size="sm" class="text-white hover:bg-white/15 hover:text-white">
              <RotateCcw class="w-4 h-4 mr-1.5" />重试
            </Button>
            <Button variant="ghost" size="sm" class="text-white hover:bg-white/15 hover:text-white">
              <Sparkles class="w-4 h-4 mr-1.5" />画质
            </Button>
            <Button variant="ghost" size="icon" class="text-white hover:bg-white/15 hover:text-white">
              <PictureInPicture2 class="w-4 h-4" />
            </Button>
            <Button variant="ghost" size="icon" class="text-white hover:bg-white/15 hover:text-white">
              <Maximize2 class="w-4 h-4" />
            </Button>
          </div>
        </div>

        <!-- 信息条：与 A 版 same 结构（标题 + 源切换位 + 右侧工具） -->
        <div class="h-[60px] shrink-0 flex items-center gap-4 px-5">
          <div class="min-w-0">
            <div class="text-[17px] font-bold truncate">{{ current ? current.name : '未播放' }}</div>
            <div class="text-[11px] text-ink-3 truncate mt-0.5">
              {{ current ? current.url : '视频流由本机直连源站，不经任何中转' }}
            </div>
          </div>
          <div class="ml-auto flex items-center gap-2">
            <Badge variant="outline" class="rounded-full border-line text-ink-2 gap-1 font-normal">
              <Sparkles class="w-3 h-3 text-brand" />AI 管家
            </Badge>
            <Badge variant="outline" class="rounded-full border-line text-ink-2 gap-1 font-normal">
              <Users class="w-3 h-3" />一起看
            </Badge>
          </div>
        </div>
      </main>
    </div>
  </div>
</template>
