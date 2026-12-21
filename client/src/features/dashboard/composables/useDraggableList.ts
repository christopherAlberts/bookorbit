import { ref, type Ref } from 'vue'

/**
 * HTML5 drag-and-drop for a draft list, with move-up / move-down for touch and as a
 * keyboard-friendly fallback. Drag must call dataTransfer.setData or Firefox never fires drop.
 */
export function useDraggableList<T>(list: Ref<T[]>) {
  const draggedIndex = ref<number | null>(null)
  const dragOverIndex = ref<number | null>(null)

  function onDragStart(event: DragEvent, index: number) {
    if (!event.dataTransfer) return
    draggedIndex.value = index
    dragOverIndex.value = index
    event.dataTransfer.effectAllowed = 'move'
    // Firefox refuses to fire drop unless some payload is set.
    event.dataTransfer.setData('text/plain', String(index))
  }

  function onDragOver(event: DragEvent, index: number) {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    if (draggedIndex.value === null || draggedIndex.value === index) return
    dragOverIndex.value = index
  }

  function onDragEnter(event: DragEvent, index: number) {
    event.preventDefault()
    if (draggedIndex.value === null || draggedIndex.value === index) return
    dragOverIndex.value = index
  }

  function onDrop(event: DragEvent, index: number) {
    event.preventDefault()
    if (draggedIndex.value === null || draggedIndex.value === index) {
      draggedIndex.value = null
      dragOverIndex.value = null
      return
    }
    const items = [...list.value]
    const [moved] = items.splice(draggedIndex.value, 1)
    if (moved) items.splice(index, 0, moved)
    list.value = items
    draggedIndex.value = null
    dragOverIndex.value = null
  }

  function onDragEnd() {
    draggedIndex.value = null
    dragOverIndex.value = null
  }

  function moveUp(index: number) {
    if (index <= 0) return
    const items = [...list.value]
    ;[items[index - 1], items[index]] = [items[index]!, items[index - 1]!]
    list.value = items
  }

  function moveDown(index: number) {
    if (index < 0 || index >= list.value.length - 1) return
    const items = [...list.value]
    ;[items[index], items[index + 1]] = [items[index + 1]!, items[index]!]
    list.value = items
  }

  return {
    draggedIndex,
    dragOverIndex,
    onDragStart,
    onDragOver,
    onDragEnter,
    onDrop,
    onDragEnd,
    moveUp,
    moveDown,
  }
}
