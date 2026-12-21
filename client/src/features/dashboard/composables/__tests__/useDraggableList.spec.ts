import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { useDraggableList } from '../useDraggableList'

function dragEvent(overrides: Partial<DragEvent> = {}): DragEvent {
  const dataTransfer = {
    effectAllowed: 'none',
    dropEffect: 'none',
    setData: vi.fn<(format: string, data: string) => void>(),
    getData: vi.fn<(format: string) => string>(),
  }
  return {
    preventDefault: vi.fn<() => void>(),
    dataTransfer,
    ...overrides,
  } as unknown as DragEvent
}

describe('useDraggableList', () => {
  it('reorders on drop after a drag start that sets a Firefox-required payload', () => {
    const list = ref(['a', 'b', 'c'])
    const api = useDraggableList(list)
    const start = dragEvent()

    api.onDragStart(start, 0)
    expect(start.dataTransfer?.setData).toHaveBeenCalledWith('text/plain', '0')
    expect(start.dataTransfer?.effectAllowed).toBe('move')

    const over = dragEvent()
    api.onDragOver(over, 2)
    expect(over.preventDefault).toHaveBeenCalled()
    expect(api.dragOverIndex.value).toBe(2)

    const drop = dragEvent()
    api.onDrop(drop, 2)
    expect(drop.preventDefault).toHaveBeenCalled()
    expect(list.value).toEqual(['b', 'c', 'a'])
    expect(api.draggedIndex.value).toBeNull()
  })

  it('moves items with the up and down fallbacks', () => {
    const list = ref(['a', 'b', 'c'])
    const api = useDraggableList(list)

    api.moveDown(0)
    expect(list.value).toEqual(['b', 'a', 'c'])
    api.moveUp(2)
    expect(list.value).toEqual(['b', 'c', 'a'])
    api.moveUp(0)
    expect(list.value).toEqual(['b', 'c', 'a'])
    api.moveDown(2)
    expect(list.value).toEqual(['b', 'c', 'a'])
  })

  it('ignores a drop on the same index and clears drag state on end', () => {
    const list = ref(['a', 'b'])
    const api = useDraggableList(list)
    api.onDragStart(dragEvent(), 1)
    api.onDrop(dragEvent(), 1)
    expect(list.value).toEqual(['a', 'b'])
    api.onDragStart(dragEvent(), 0)
    api.onDragEnd()
    expect(api.draggedIndex.value).toBeNull()
    expect(api.dragOverIndex.value).toBeNull()
  })
})
