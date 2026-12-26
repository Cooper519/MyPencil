<script setup lang="ts">
defineProps<{ name: string; size?: number }>()
const paths: Record<string, string> = {
  select: 'M4 3 21 13 13.6 14.3 10 21Z',
  hand: 'M6 13V7a1.5 1.5 0 0 1 3 0v4-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v7c0 5-2.3 7-6 7-3 0-4.3-1.3-6.1-4.1L3 12a1.6 1.6 0 0 1 2.6-1.8L8 14',
  frame: 'M7 3v18M17 3v18M3 7h18M3 17h18',
  rect:'M4 4h16v16H4z',
  ellipse:'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0',
  text:'M5 7V4h14v3M12 4v16M9 20h6',
  path:'M3 3l4 13 8 2 3-3-2-8L3 3zm0 0 7 7m6 10 4-4m-8-5a1.3 1.3 0 1 1-2.6 0 1.3 1.3 0 1 1 2.6 0',
  component:'m12 2 4 4-4 4-4-4zm6 6 4 4-4 4-4-4zM6 8l4 4-4 4-4-4zm6 6 4 4-4 4-4-4z',
  instance:'M12 3l9 9-9 9-9-9z',
  boolean:'M3 3h12v12H3zm6 12v6h12V9h-6',
  union:'M3 3h12v6h6v12H9v-6H3Z',
  subtract:'M3 3h12v6H9v6H3zM19 9h2v12H9v-2',
  intersect:'M9 9h6v6H9zm6-4V3H3v12h2m14-6h2v12H9v-2',
  exclude:'M3 3h12v6H9v6H3zm12 6h6v12H9v-6h6z',
  down:'m6 9 6 6 6-6',
  next:'m9 6 6 6-6 6',
  up:'m6 15 6-6 6 6',
  close:'m6 6 12 12m0-12L6 18',
  plus:'M5 12h14M12 5v14',
  minus:'M5 12h14',
  check:'m4 12 5 5L20 6',
  undo:'M8 5 3 10l5 5M4 10h10a6 6 0 0 1 6 6v2',
  redo:'m16 5 5 5-5 5m4-5H10a6 6 0 0 0-6 6v2',
  fit:'M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5m4-8h10v8H7z',
  zoom:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-2 5 6 6',
  layers:'m2 7 10-5 10 5-10 5zm0 5 10 5 10-5M2 17l10 5 10-5',
  inspector:'M3 4h18v16H3zm11 0v16',
  code:'m7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18',
  design:'m4 17 13-13a2 2 0 0 1 3 3L7 20l-4 1zM14 7l3 3',
  ruler:'M2 16 16 2l6 6L8 22zM6 12l3 3m0-6 2 2m1-5 3 3',
  copy:'M8 8h12v13H8zm-4 8V3h12',
  link:'m12 7 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0m2 2-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0',
  share:'M16 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m10-13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0m5 0v6m-3-3h6',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  upload:'M12 15V3m-5 5 5-5 5 5M4 16v4h16v-4',
  cloud:'M6 18a5 5 0 0 1 0-10 6 6 0 0 1 12 1 4.5 4.5 0 0 1 0 9h-1M8 13l3 3 5-5',
  file:'M5 3h9l5 5v13H5zm9 0v5h5M9 13h6M9 17h6',
  visible:'M2 12Q12-3 22 12 12 27 2 12zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hidden:'M3 3l18 18M2 12q2-4 5-5m4-2q6 0 11 7l-3 4M2 12q6 9 14 6',
  lock:'M5 10h14v11H5zm3 0V7a4 4 0 1 1 8 0v3m-4 5v2',
  unlock:'M5 10h14v11H5zm3 0V7a4 4 0 0 1 8 0m-4 8v2',
  angle:'M4 19 14 4M4 19h17m-7 0q0-6-5-8',
  radius:'M4 19v-8a7 7 0 0 1 7-7h8M4 4h1',
  opacity:'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 4v16M9 5v14M6 7v10',
  left:'M4 3v18m4-16h12v5H8zm0 9h8v5H8z',
  center:'M12 2v3m0 5v4m0 5v3M4 5h16v5H4zm3 9h10v5H7z',
  right:'M20 3v18M4 5h12v5H4zm4 9h8v5H8z',
  top:'M3 4h18M5 8h5v12H5zm9 0h5v8h-5z',
  middle:'M2 12h3m5 0h4m5 0h3M5 4h5v16H5zm9 3h5v10h-5z',
  bottom:'M3 20h18M5 4h5v12H5zm9 4h5v8h-5z',
  row:'M3 4h18v16H3zm5 5v6m4-6v6m4-6v6',
  column:'M4 3h16v18H4zm5 5h6m-6 4h6m-6 4h6',
  grid:'M5 3v18M19 3v18M3 5h18M3 19h18M9 9h6v6H9z',
  variable:'M12 2 3 7v10l9 5 9-5V7zm0 0v20M3 7l18 10M3 17 21 7',
  trash:'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M9 10v7m6-7v7',
  more:'M5 12h.1M12 12h.1M19 12h.1',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2m0 3v.2'
}
</script>

<template>
  <svg :width="size ?? 17" :height="size ?? 17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    :stroke-width="name === 'more' ? 3 : 1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
