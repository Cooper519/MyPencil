<script setup lang="ts">
import { computed } from 'vue'
const props = defineProps<{ color: string; label: string }>()
const emit = defineEmits<{ change: [color: string] }>()
const alpha = computed(() => parseInt(props.color.slice(7) || 'ff', 16))
function hex(e: Event) {
  const input = e.target as HTMLInputElement
  const value = input.value.trim().replace(/^#/, '')
  if (/^[a-f\d]{6}([a-f\d]{2})?$/i.test(value)) emit('change', '#' + value + (value.length === 6 ? props.color.slice(7) : ''))
  else input.value = props.color.slice(1,7)
}
function percent(e: Event) {
  const input = e.target as HTMLInputElement
  if (!input.value || !input.validity.valid) { input.value = String(Math.round(alpha.value/2.55)); return }
  emit('change', props.color.slice(0,7) + Math.round(input.valueAsNumber * 2.55).toString(16).padStart(2,'0'))
}
</script>

<template>
  <div class="paint control">
    <input :aria-label="label" type="color" :value="color.slice(0,7)" @change="emit('change',($event.target as HTMLInputElement).value+color.slice(7))"/>
    <input :aria-label="label+'色值'" :value="color.slice(1,7).toUpperCase()" maxlength="9" @change="hex" />
    <input type="number" min="0" max="100" :aria-label="label+'不透明度'" :value="Math.round(alpha/2.55)" @change="percent" />%
  </div>
</template>
