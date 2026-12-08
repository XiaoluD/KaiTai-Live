<script setup>
import { ref, computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Slider } from '@/components/ui/slider'
import {
  Search, Play, Pause, RotateCcw, Maximize2, Volume2, Sparkles,
  Users, ListVideo, Star, History, Settings, PictureInPicture2, MonitorPlay,
} from 'lucide-vue-next'

/* ---- 静态演示数据（原型不接数据源） ---- */
const cats = [
  { name: '收藏', n: 4 },
  { name: '最近观看', n: 30 },
  { name: '央视频', n: 40 },
  { name: '卫视', n: 31 },
  { name: '地方台', n: 6 },
  { name: '港澳台', n: 26 },
  { name: '少儿', n: 18 },
]
const activeCat = ref('央视频')
const channels = [
  { name: 'CCTV1综合', meta: '央视频' },
  { name: 'CCTV2财经', meta: '央视频' },
  { name: 'CCTV3综艺', meta: '央视频' },
  { name: 'CCTV4中文国际', meta: '央视频' },
  { name: 'CCTV5体育', meta: '央视频' },
  { name: 'CCTV5+体育赛事', meta: '央视频' },
  { name: 'CCTV6电影', meta: '央视频' },
  { name: 'CCTV7国防军事', meta: '央视频' },
  { name: 'CCTV8电视剧', meta: '央视频' },
  { name: 'CCTV9纪录', meta: '央视频' },
  { name: 'CCTV10科教', meta: '央视频' },
  { name: 'CCTV11戏曲', meta: '央视频' },
]
const query = ref('')
const visible = computed(() =>
  channels.filter((c) => c.name.includes(query.value.trim())))

const current = ref(null)
const playing = ref(false)
const vol = ref([80])
const nowText = computed(() =>
  current.value ? `${current.value.name} · ${current.value.meta}` : '未播放')

function pick(ch) {
  current.value = ch
  playing.value = true
}
function togglePlay() {
  if (current.value) playing.value = !playing.value
}
</script>

<template>
  <div class="h-full flex flex-col text-ink">
    <!-- 顶栏 -->
    <header class="h-[52px] shrink-0 flex items-center gap-4 px-4 bg-surface border-b border-line">
      <div class="flex items-center gap-2 font-bold text-[17px] tracking-tight">
        <span class="w-7 h-7 rounded-lg grid place-items-center text-white text-sm"
              style="background: linear-gradient(135deg, var(--color-brand-from), var(--color-brand-to))">▶</span>
        开台直播
      </div>
      <div class="relative w-[260px] ml-4">
        <Search class="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-3" />
        <Input v-model="query" placeholder="搜索频道..." class="pl-8 rounded-full bg-surface-2 border-line" />
      </div>
      <div class="ml-auto flex items-center gap-2">
        <Button variant="outline" size="sm" class="rounded-full border-line text-ink-2">
          <History class="w-4 h-4 mr-1.5" />预约
        </Button>
        <Button variant="outline" size="sm" class="rounded-full border-line text-ink-2">
          <ListVideo class="w-4 h-4 mr-1.5" />节目单
        </Button>
        <Button size="sm" class="rounded-full bg-brand text-white hover:bg-brand/90">
          <Settings class="w-4 h-4 mr-1.5" />设置
        </Button>
      </div>
    </header>

    <div class="flex-1 flex min-h-0">
      <!-- 侧栏 -->
      <aside class="w-[224px] shrink-0 bg-sidebar border-r border-line flex flex-col min-h-0">
        <div class="p-3 space-y-1">
          <button v-for="c in cats" :key="c.name"
                  class="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors"
                  :class="activeCat === c.name
                    ? 'bg-brand-soft text-brand font-semibold border-l-2 border-brand'
                    : 'text-ink-2 hover:bg-surface-2'"
                  @click="activeCat = c.name">
            <span>{{ c.name }}</span>
            <span class="text-xs" :class="activeCat === c.name ? 'text-brand' : 'text-ink-3'">{{ c.n }}</span>
          </button>
        </div>
        <div class="px-3 pb-1 text-xs text-ink-3 font-medium">频道</div>
        <div class="flex-1 overflow-y-auto px-2 pb-3 space-y-1">
          <button v-for="ch in visible" :key="ch.name"
                  class="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors"
                  :class="current?.name === ch.name
                    ? 'bg-brand-soft ring-1 ring-brand'
                    : 'hover:bg-surface-2'"
                  @click="pick(ch)">
            <span class="w-9 h-7 rounded grid place-items-center text-[10px] font-bold text-white shrink-0"
                  style="background: linear-gradient(135deg, #3b3f4a, #1d1d1f)">CCTV</span>
            <span class="min-w-0">
              <span class="block text-[13px] font-medium truncate">{{ ch.name }}</span>
              <span class="block text-[11px] text-ink-3">{{ ch.meta }}</span>
            </span>
            <Star class="w-3.5 h-3.5 ml-auto text-ink-3 shrink-0" />
          </button>
        </div>
      </aside>

      <!-- 主区 -->
      <main class="flex-1 flex flex-col gap-3 p-4 min-w-0">
        <!-- 播放画面 -->
        <div class="flex-1 min-h-0 relative rounded-2xl overflow-hidden bg-black shadow-[0_24px_60px_rgba(30,34,45,.18)]">
          <div class="absolute inset-0 grid place-content-center text-center" v-if="!current">
            <div class="text-white/90 text-[17px] font-semibold">选一个频道开始</div>
            <div class="text-white/55 text-xs mt-1.5">视频流由本机直连源站，不经任何中转</div>
          </div>
          <div class="absolute inset-0 grid place-content-center text-center" v-else>
            <MonitorPlay class="w-12 h-12 mx-auto text-white/30" />
            <div class="text-white/70 text-sm mt-3">{{ current.name }} · 演示画面</div>
          </div>

          <!-- 画面内控制条（红色直播线 + 自动淡出由 A 版同款交互，原型静态常显） -->
          <div class="absolute inset-x-0 bottom-0 border-t-2 border-danger
                      bg-gradient-to-t from-black/85 via-black/40 to-transparent
                      px-3.5 pt-7 pb-3 flex items-center gap-2">
            <Button variant="ghost" size="icon" class="text-white hover:bg-white/15 hover:text-white"
                    :disabled="!current" @click="togglePlay">
              <Pause v-if="playing" class="w-4 h-4" />
              <Play v-else class="w-4 h-4" />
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

        <!-- 播放信息条 -->
        <div class="h-[54px] shrink-0 rounded-xl bg-surface border border-line flex items-center gap-3 px-4">
          <div class="min-w-0">
            <div class="text-[15px] font-semibold truncate">{{ nowText }}</div>
            <div class="text-[11px] text-ink-3" v-if="current">本机直连 · 1080P</div>
          </div>
          <div class="ml-auto flex items-center gap-2">
            <Badge variant="outline" class="rounded-full border-line text-ink-2 gap-1 font-normal">
              <Sparkles class="w-3 h-3" />AI 管家
            </Badge>
            <Badge variant="outline" class="rounded-full border-line text-ink-2 gap-1 font-normal">
              <Users class="w-3 h-3" />一起看
            </Badge>
            <Button size="sm" class="rounded-lg bg-brand text-white hover:bg-brand/90">用 IINA 打开</Button>
          </div>
        </div>
      </main>
    </div>
  </div>
</template>
