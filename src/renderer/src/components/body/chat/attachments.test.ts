import { describe, expect, it } from 'vitest'
import { addAttachments, fileSize, MAX_FILES, withAttachments, type FileAttachment } from './attachments'

const f = (path: string): FileAttachment => ({ path, name: path.split(/[\\/]/).pop() ?? path, size: 10 })

describe('withAttachments', () => {
  it('lists the files after what was typed', () => {
    expect(withAttachments('  Look at this  ', [f('C:\\data\\a.json')])).toBe('Look at this\n\nAttached file:\n- C:\\data\\a.json')
    expect(withAttachments('', [f('/a.json'), f('/b.log')])).toBe('Attached files:\n- /a.json\n- /b.log')
    expect(withAttachments(' hi ', [])).toBe('hi')
  })
})

describe('addAttachments', () => {
  it('skips a file already attached and stops at the limit', () => {
    expect(addAttachments([f('C:\\A.json')], [f('c:\\a.json'), f('C:\\b.json')]).map((x) => x.path)).toEqual(['C:\\A.json', 'C:\\b.json'])
    const many = Array.from({ length: MAX_FILES + 5 }, (_, i) => f(`/f${i}`))
    expect(addAttachments([], many)).toHaveLength(MAX_FILES)
  })
})

describe('fileSize', () => {
  it('reads coarsely', () => {
    expect(fileSize(900)).toBe('900 B')
    expect(fileSize(12 * 1024)).toBe('12 KB')
    expect(fileSize(3.4 * 1024 * 1024)).toBe('3.4 MB')
  })
})
