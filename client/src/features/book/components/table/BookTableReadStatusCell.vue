<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { ChevronDown } from '@lucide/vue'
import { STATUS_ICONS, STATUS_COLORS } from '@/features/book/composables/useBookStatus'
import {
  currentReadStatusLabel,
  isStatusPickerSelected,
  statusPickerLabel,
  statusPickerOptions,
  type StatusPickerOption,
} from '@/features/book/lib/status-picker-options'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { ReadStatus, UserBookStatus } from '@bookorbit/types'

const props = defineProps<{
  value: UserBookStatus | null
  isActive: boolean
  isReadOnly?: boolean
}>()

const emit = defineEmits<{
  activate: []
  save: [value: { status: ReadStatus; elsewhere?: boolean }]
  cancel: []
  navigate: [direction: 'next' | 'prev']
}>()

const isOpen = ref(false)
const saving = ref(false)
const statusOptions = statusPickerOptions()

const currentStatus = computed<ReadStatus>(() => props.value?.status ?? 'unread')
const CurrentIcon = computed(() => STATUS_ICONS[currentStatus.value] as unknown)
const currentColor = computed(() => STATUS_COLORS[currentStatus.value])
const currentLabel = computed(() => currentReadStatusLabel(props.value))

watch(
  () => props.isActive,
  (active) => {
    if (active && !isOpen.value) isOpen.value = true
    else if (!active && isOpen.value) isOpen.value = false
  },
)

function handleOpenChange(open: boolean) {
  isOpen.value = open
  if (open) {
    if (!props.isActive) emit('activate')
  } else {
    if (!saving.value && props.isActive) emit('cancel')
    saving.value = false
  }
}

function selectOption(option: StatusPickerOption) {
  saving.value = true
  isOpen.value = false
  emit('save', option.kind === 'read' ? { status: option.status, elsewhere: option.elsewhere } : { status: option.status })
}

function isSelected(option: StatusPickerOption) {
  return isStatusPickerSelected(option, props.value)
}

function handleTab(e: KeyboardEvent) {
  isOpen.value = false
  emit('cancel')
  emit('navigate', e.shiftKey ? 'prev' : 'next')
}
</script>

<template>
  <div class="w-full min-w-0">
    <DropdownMenu :open="isOpen" @update:open="handleOpenChange">
      <DropdownMenuTrigger as-child :disabled="isReadOnly">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 rounded-xs px-1 py-0.5 text-xs transition-colors"
          :class="[currentColor, isReadOnly ? 'cursor-default' : 'hover:bg-primary/5 cursor-pointer']"
        >
          <component :is="CurrentIcon" :size="12" />
          <span class="truncate">{{ currentLabel }}</span>
          <ChevronDown v-if="!isReadOnly" :size="10" class="ml-auto shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" class="min-w-[140px]" :trap-focus="false" @keydown.tab.prevent="handleTab">
        <DropdownMenuItem
          v-for="option in statusOptions"
          :key="option.key"
          class="gap-2 text-xs"
          :class="isSelected(option) ? 'text-primary font-medium' : ''"
          @select="selectOption(option)"
        >
          <component :is="STATUS_ICONS[option.status]" :size="12" :class="STATUS_COLORS[option.status]" />
          {{ statusPickerLabel(option) }}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
</template>
