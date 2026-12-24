import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ByteProgressBar from '../ByteProgressBar.vue'

describe('ByteProgressBar', () => {
  it('renders a determinate bar from loaded/total bytes', () => {
    const wrapper = mount(ByteProgressBar, {
      props: { loaded: 40, total: 100, label: 'Downloading 40%' },
    })

    const bar = wrapper.get('[data-testid="byte-progress-bar"]')
    expect(bar.attributes('role')).toBe('progressbar')
    expect(bar.attributes('aria-valuenow')).toBe('40')
    expect(bar.attributes('aria-valuemax')).toBe('100')
    expect(bar.attributes('aria-label')).toBe('Downloading 40%')
    expect(wrapper.get('[data-testid="byte-progress-fill"]').attributes('style')).toContain('width: 40%')
  })

  it('renders an indeterminate bar when total is unknown', () => {
    const wrapper = mount(ByteProgressBar, {
      props: { loaded: 5 * 1024 * 1024, total: null, label: 'Downloading 5 MB' },
    })

    const bar = wrapper.get('[data-testid="byte-progress-bar"]')
    expect(bar.attributes('aria-valuenow')).toBeUndefined()
    expect(wrapper.find('[data-testid="byte-progress-indeterminate"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="byte-progress-fill"]').exists()).toBe(false)
  })
})
