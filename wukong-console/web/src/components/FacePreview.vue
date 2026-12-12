<template>
  <svg viewBox="0 0 120 120" class="face" :class="`mood-${mood}`" role="img" aria-label="表情示意">
    <circle cx="60" cy="60" r="52" class="face-bg" />
    <template v-if="mood === 'sleepy'">
      <path d="M30 52 Q40 58 50 52" class="line" />
      <path d="M70 52 Q80 58 90 52" class="line" />
    </template>
    <template v-else-if="mood === 'happy' || mood === 'love'">
      <path d="M30 50 Q40 40 50 50" class="line" />
      <path d="M70 50 Q80 40 90 50" class="line" />
    </template>
    <template v-else-if="mood === 'cool'">
      <rect x="26" y="42" width="68" height="20" rx="8" class="shades" />
      <path d="M60 52 L60 52" class="line" />
    </template>
    <template v-else-if="mood === 'dizzy' || mood === 'confused'">
      <path d="M34 46 L48 60 M48 46 L34 60" class="line" />
      <path d="M72 46 L86 60 M86 46 L72 60" class="line" />
    </template>
    <template v-else-if="mood === 'wink' || mood === 'playful'">
      <circle cx="40" cy="50" r="6" class="dot" />
      <path d="M72 52 Q80 44 88 52" class="line" />
    </template>
    <template v-else-if="mood === 'surprised'">
      <circle cx="40" cy="50" r="8" class="dot" />
      <circle cx="80" cy="50" r="8" class="dot" />
    </template>
    <template v-else-if="mood === 'pain'">
      <path d="M34 48 L48 54 M48 48 L34 54" class="line" />
      <path d="M72 48 L86 54 M86 48 L72 54" class="line" />
    </template>
    <template v-else>
      <circle cx="40" cy="50" r="6" class="dot" />
      <circle cx="80" cy="50" r="6" class="dot" />
    </template>

    <path v-if="['angry', 'sad', 'confused'].includes(mood)" d="M30 36 L50 42" class="brow" />
    <path v-if="['angry', 'sad', 'confused'].includes(mood)" d="M70 42 L90 36" class="brow" />

    <path v-if="mood === 'happy'" d="M40 76 Q60 94 80 76" class="mouth" />
    <path v-else-if="['sad', 'shy', 'longing'].includes(mood)" d="M40 86 Q60 70 80 86" class="mouth" />
    <path v-else-if="['angry', 'pain'].includes(mood)" d="M42 88 Q60 78 78 88" class="mouth" />
    <circle v-else-if="mood === 'surprised'" cx="60" cy="82" r="8" class="mouth-open" />
    <path v-else-if="mood === 'sleepy'" d="M52 82 L68 82" class="line" />
    <path v-else-if="mood === 'playful' || mood === 'wink'" d="M42 78 Q60 90 78 78 Q68 86 60 86 Q52 86 42 78" class="mouth" />
    <path v-else-if="mood === 'love'" d="M40 76 Q60 94 80 76" class="mouth" />
    <path v-else d="M46 82 Q60 88 74 82" class="mouth" />

    <text x="104" y="110" text-anchor="end" class="hint">示意</text>
  </svg>
</template>

<script setup>
defineProps({ mood: { type: String, default: 'neutral' } });
</script>

<style scoped>
.face { width: 120px; height: 120px; }
.face-bg { fill: #eef4ef; stroke: #d7e3da; stroke-width: 2; }
.dot { fill: #2f3b35; }
.line { fill: none; stroke: #2f3b35; stroke-width: 4; stroke-linecap: round; }
.brow { fill: none; stroke: #2f3b35; stroke-width: 3; stroke-linecap: round; }
.mouth { fill: none; stroke: #2f3b35; stroke-width: 4; stroke-linecap: round; }
.mouth-open { fill: #2f3b35; }
.shades { fill: #2f3b35; }
.hint { font-size: 9px; fill: #a0aaa4; }
.mood-happy .face-bg, .mood-love .face-bg { fill: #fff4d9; stroke: #ead8a8; }
.mood-sad .face-bg, .mood-pain .face-bg { fill: #eef1f8; stroke: #d4dbea; }
.mood-angry .face-bg { fill: #faeae6; stroke: #eccfc8; }
.mood-sleepy .face-bg { fill: #eef0f4; stroke: #d9dde5; }
.mood-surprised .face-bg { fill: #f1f7ea; stroke: #d9e6cc; }
.mood-cool .face-bg { fill: #eef2f5; stroke: #d2dbe2; }
</style>
