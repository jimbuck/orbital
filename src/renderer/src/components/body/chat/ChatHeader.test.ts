import { describe, expect, it } from 'vitest'
import { matchModelOption } from './ChatHeader'

const options = [
  { value: 'default', label: 'Default (recommended)' },
  { value: 'sonnet', label: 'Sonnet 5' },
  { value: 'sonnet[1m]', label: 'Sonnet 5.5' },
  { value: 'haiku', label: 'Haiku 5.5' }
]

describe('matchModelOption', () => {
  it('keeps an exact option value', () => {
    expect(matchModelOption('haiku', options)).toBe('haiku')
  })

  it('maps a resolved model id to the option it is, preferring the longest name', () => {
    expect(matchModelOption('claude-haiku-5-5', options)).toBe('haiku')
    expect(matchModelOption('claude-sonnet-5-5-20261001', options)).toBe('sonnet[1m]')
    expect(matchModelOption('claude-sonnet-5', options)).toBe('sonnet')
  })

  it('leaves an id no option names as it is', () => {
    expect(matchModelOption('claude-opus-4-1', options)).toBe('claude-opus-4-1')
  })

  it('shows the default option before a model is known', () => {
    expect(matchModelOption(undefined, options)).toBe('default')
    expect(matchModelOption(undefined, options.filter((o) => o.value !== 'default'))).toBeUndefined()
  })
})
