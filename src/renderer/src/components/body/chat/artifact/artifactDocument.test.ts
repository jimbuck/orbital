// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { themeById } from '@shared/themes'
import {
  ARTIFACT_CSP,
  ARTIFACT_SANDBOX,
  BRIDGE_SCRIPT,
  INITIAL_FRAME_HEIGHT,
  MIN_FRAME_HEIGHT,
  artifactTheme,
  buildArtifactDocument,
  documentMessage,
  frameHeight,
  parseFrameMessage,
  themeCss,
  themeMessage
} from './artifactDocument'

/**
 * The containment of model-written HTML, pinned as strings. A change that
 * loosens any of it should have to edit a test that says what it loosened.
 */

const dark = artifactTheme(themeById('dark'), null)
const light = artifactTheme(themeById('light'), null)

/** Anything in a CSP that could reach a host. */
const NETWORK_SOURCE = /https?:|wss?:|\*|'self'|\bfile:|\bftp:/i

describe('the sandbox', () => {
  it('allows scripts and nothing else', () => {
    expect(ARTIFACT_SANDBOX).toBe('allow-scripts')
  })

  it.each(['allow-same-origin', 'allow-top-navigation', 'allow-popups', 'allow-forms', 'allow-modals', 'allow-downloads'])(
    'never grants %s',
    (token) => {
      expect(ARTIFACT_SANDBOX).not.toContain(token)
    }
  )
})

describe('the content security policy', () => {
  it('denies by default', () => {
    expect(ARTIFACT_CSP).toContain("default-src 'none'")
  })

  it('names no source that reaches the network', () => {
    expect(ARTIFACT_CSP).not.toMatch(NETWORK_SOURCE)
  })

  it('does not allow eval', () => {
    expect(ARTIFACT_CSP).not.toContain('unsafe-eval')
  })

  it('blocks form posts and a <base> that would redirect relative URLs', () => {
    expect(ARTIFACT_CSP).toContain("form-action 'none'")
    expect(ARTIFACT_CSP).toContain("base-uri 'none'")
  })

  it('is the same policy the shell page declares', () => {
    const shell = readFileSync(resolve(__dirname, 'artifact-shell.html'), 'utf8')
    const declared = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(shell)?.[1]
    expect(declared).toBe(ARTIFACT_CSP)
  })

  it('is declared in the shell before any script', () => {
    const shell = readFileSync(resolve(__dirname, 'artifact-shell.html'), 'utf8')
    expect(shell.indexOf('Content-Security-Policy"')).toBeGreaterThan(-1)
    expect(shell.indexOf('Content-Security-Policy"')).toBeLessThan(shell.indexOf('<script'))
  })
})

describe('buildArtifactDocument', () => {
  const artifact = '<!doctype html><html><head><title>t</title></head><body><h1>Hi</h1><script>go()</script></body></html>'
  const doc = buildArtifactDocument(artifact, dark)

  it('carries the policy in a meta tag', () => {
    expect(doc).toContain(`<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`)
  })

  it('puts the policy ahead of every byte of the artifact', () => {
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf(artifact))
  })

  it('opens in standards mode whatever the artifact starts with', () => {
    expect(doc.startsWith('<!doctype html>')).toBe(true)
    expect(buildArtifactDocument('<p>fragment</p>', dark).startsWith('<!doctype html>')).toBe(true)
  })

  it('leaves the artifact exactly as written', () => {
    expect(doc.endsWith(artifact)).toBe(true)
  })

  it('injects the theme ahead of the artifact, so the artifact’s own styles win', () => {
    const style = doc.indexOf('<style id="orbital-theme">')
    expect(style).toBeGreaterThan(-1)
    expect(style).toBeLessThan(doc.indexOf(artifact))
  })

  it('injects the bridge', () => {
    expect(doc).toContain(`<script>${BRIDGE_SCRIPT}</script>`)
  })

  it('differs by theme only in the stylesheet', () => {
    const other = buildArtifactDocument(artifact, light)
    expect(other).not.toBe(doc)
    expect(other.replace(themeCss(light), '')).toBe(doc.replace(themeCss(dark), ''))
  })
})

describe('the theme', () => {
  it('declares the colour scheme of the applied theme', () => {
    expect(themeCss(dark)).toContain('color-scheme:dark')
    expect(themeCss(light)).toContain('color-scheme:light')
  })

  it('passes Orbital’s colour tokens through by their own names', () => {
    for (const name of ['--color-bg', '--color-pane', '--color-text', '--color-text-2', '--color-line', '--color-accent', '--color-red']) {
      expect(dark.vars[name], name).toBeTruthy()
      expect(themeCss(dark)).toContain(`${name}:${dark.vars[name]}`)
    }
  })

  it('gives light and dark different surfaces', () => {
    expect(dark.vars['--color-pane']).not.toBe(light.vars['--color-pane'])
  })

  it('follows a registry theme, not only the built-ins', () => {
    const nord = artifactTheme(themeById('nord'), null)
    expect(nord.vars['--color-bg']).toBe(themeById('nord').bg)
  })

  it('leaves out tokens that are app chrome', () => {
    expect(Object.keys(dark.vars).some((name) => name.startsWith('--shadow') || name.startsWith('--checker'))).toBe(false)
  })

  it('applies the workspace accent over the theme’s own', () => {
    const tinted = artifactTheme(themeById('dark'), '#3ddc97')
    expect(tinted.vars['--color-accent']).not.toBe(dark.vars['--color-accent'])
    expect(tinted.vars['--color-pane']).toBe(dark.vars['--color-pane'])
  })

  it('ignores an accent that is not a colour', () => {
    expect(artifactTheme(themeById('dark'), 'red; } body { display:none').vars).toEqual(dark.vars)
  })

  it('offers font stacks that end in a system font', () => {
    expect(dark.vars['--font-sans']).toMatch(/sans-serif$/)
    expect(dark.vars['--font-mono']).toMatch(/monospace$/)
  })

  it('defaults the page without out-ranking the artifact’s CSS', () => {
    expect(themeCss(dark)).toContain(':where(html){background:var(--color-pane)')
  })

  it('drops a name or value that could escape the stylesheet', () => {
    const css = themeCss({
      scheme: 'dark',
      vars: {
        '--ok': '#123456',
        '--close': '</style><script>alert(1)</script>',
        '--block': 'red} html{display:none',
        'not-a-var': 'blue',
        '--x;y': 'green'
      }
    })
    expect(css).toContain('--ok:#123456')
    expect(css).not.toContain('<')
    expect(css).not.toContain('display:none')
    expect(css).not.toContain('not-a-var')
    expect(css).not.toContain('green')
  })

  it('treats an unknown scheme as dark', () => {
    expect(themeCss({ scheme: 'sepia' as never, vars: {} })).toContain('color-scheme:dark')
  })
})

describe('the bridge', () => {
  it('cannot close the script element it is injected into', () => {
    expect(BRIDGE_SCRIPT).not.toMatch(/<\/script/i)
  })

  it('is valid script', () => {
    expect(() => new Function(BRIDGE_SCRIPT)).not.toThrow()
  })

  it('does not wait on animation frames, which stop for a frame scrolled out of view', () => {
    expect(BRIDGE_SCRIPT).not.toContain('requestAnimationFrame')
  })

  it('only takes a theme from the embedding window', () => {
    expect(BRIDGE_SCRIPT).toContain('e.source!==parent')
  })

  it('forwards Escape and no other key', () => {
    expect(BRIDGE_SCRIPT).toContain("e.key!=='Escape'")
    expect(BRIDGE_SCRIPT.match(/addEventListener\('key/g)).toHaveLength(1)
  })
})

describe('messages', () => {
  it('wraps a document for the shell', () => {
    expect(documentMessage('<p>x</p>')).toEqual({ type: 'orbital-artifact:document', html: '<p>x</p>' })
  })

  it('sends a theme change as a stylesheet', () => {
    expect(themeMessage(light)).toEqual({ type: 'orbital-artifact:theme', css: themeCss(light) })
  })

  it('reads the three messages a frame sends', () => {
    expect(parseFrameMessage({ type: 'orbital-artifact:shell-ready' })).toEqual({ type: 'shell-ready' })
    expect(parseFrameMessage({ type: 'orbital-artifact:escape' })).toEqual({ type: 'escape' })
    expect(parseFrameMessage({ type: 'orbital-artifact:size', height: 311.2 })).toEqual({ type: 'size', height: 312 })
  })

  it.each([
    null,
    undefined,
    'orbital-artifact:size',
    42,
    {},
    { type: 7 },
    { type: 'size', height: 10 },
    { type: 'orbital-artifact:document', html: '<p>' },
    { type: 'orbital-artifact:run', command: 'rm -rf' }
  ])('drops %j', (data) => {
    expect(parseFrameMessage(data)).toBeNull()
  })

  it.each([NaN, Infinity, -1, '300', null, undefined])('drops a size whose height is %j', (height) => {
    expect(parseFrameMessage({ type: 'orbital-artifact:size', height })).toBeNull()
  })

  it('caps an absurd height', () => {
    expect(parseFrameMessage({ type: 'orbital-artifact:size', height: 1e12 })).toEqual({ type: 'size', height: 100_000 })
  })
})

describe('frameHeight', () => {
  it('starts at a placeholder height until the document reports', () => {
    expect(frameHeight(null, 420)).toBe(INITIAL_FRAME_HEIGHT)
  })

  it('follows the document between the floor and the cap', () => {
    expect(frameHeight(200, 420)).toBe(200)
    expect(frameHeight(5, 420)).toBe(MIN_FRAME_HEIGHT)
    expect(frameHeight(5000, 420)).toBe(420)
  })

  it('does not adopt the zero a hidden tab reports', () => {
    expect(frameHeight(0, 420)).toBe(INITIAL_FRAME_HEIGHT)
  })

  it('never exceeds a cap smaller than the placeholder', () => {
    expect(frameHeight(null, 100)).toBe(100)
  })
})
