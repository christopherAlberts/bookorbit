import { ref } from 'vue'

const sheetOpen = ref(false)

/** Shared open state for the offline Downloads sheet (sidebar dock + mobile shell bar). */
export function useOfflineDownloadsUi() {
  function openDownloads() {
    sheetOpen.value = true
  }

  function closeDownloads() {
    sheetOpen.value = false
  }

  function setDownloadsOpen(open: boolean) {
    sheetOpen.value = open
  }

  return {
    sheetOpen,
    openDownloads,
    closeDownloads,
    setDownloadsOpen,
  }
}
