// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WizardDefinition } from '@shared/wizard'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('../runtime', () => ({ tables: { worktrees: { get: () => undefined } } }))

const { createWizardService, parseEnv, quoteEnvValue, upsertEnv, validateDefinition } = await import('./wizards')

let root: string
let worktree: string
let gh: ReturnType<typeof vi.fn>

function service() {
  return createWizardService({
    dir: join(root, 'wizards'),
    worktreePath: (id) => (id === 'wt-1' ? worktree : undefined),
    runGh: gh as never
  })
}

const def = (over: Partial<WizardDefinition> = {}): WizardDefinition => ({
  title: 'Stripe setup',
  steps: [
    {
      id: 'keys',
      title: 'API keys',
      links: [{ label: 'Dashboard', url: 'https://dashboard.stripe.com/test/apikeys' }],
      checklist: ['Switch to test mode'],
      fields: [
        { name: 'STRIPE_PUBLISHABLE_KEY', label: 'Publishable key', env: true, pattern: '^pk_test_' },
        { name: 'STRIPE_SECRET_KEY', label: 'Secret key', secret: true, env: true, githubSecret: true }
      ]
    },
    { id: 'webhook', title: 'Webhook', confirm: 'This creates a live endpoint.' },
    { id: 'done', title: 'Check', fields: [{ name: 'NOTE', label: 'Anything else', optional: true }] }
  ],
  ...over
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbital-wizards-'))
  worktree = join(root, 'wt')
  mkdirSync(worktree)
  gh = vi.fn(async () => '')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('validateDefinition', () => {
  it('accepts a sound wizard and defaults the env file', () => {
    const r = validateDefinition(def())
    expect(r.ok && r.value.envFile).toBe('.env')
  })

  it('refuses what it could not run safely', () => {
    const bad = (over: Partial<WizardDefinition>) => validateDefinition(def(over))
    expect(bad({ title: ' ' }).ok).toBe(false)
    expect(bad({ steps: [] }).ok).toBe(false)
    expect(bad({ envFile: '../.env' }).ok).toBe(false)
    expect(bad({ envFile: 'C:/x/.env' }).ok).toBe(false)
    expect(bad({ steps: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] }).ok).toBe(false)
    expect(bad({ steps: [{ id: 'a', title: 'A', links: [{ label: 'x', url: 'file:///etc/passwd' }] }] }).ok).toBe(false)
    expect(bad({ steps: [{ id: 'a', title: 'A', fields: [{ name: 'BAD-NAME', label: 'x' }] }] }).ok).toBe(false)
    expect(bad({ steps: [{ id: 'a', title: 'A', fields: [{ name: 'X', label: 'x', pattern: '(' }] }] }).ok).toBe(false)
    expect(bad({ steps: [{ id: 'a', title: 'A', fields: [{ name: 'X', label: 'x', secret: true, githubVariable: true }] }] }).ok).toBe(false)
  })
})

describe('env file helpers', () => {
  it('quotes only what needs it, and refuses what dotenv cannot hold', () => {
    expect(quoteEnvValue('pk_test_123')).toBe('pk_test_123')
    expect(quoteEnvValue('a b')).toBe("'a b'")
    expect(quoteEnvValue("it's")).toBe('"it\'s"')
    expect(quoteEnvValue('it\'s "x"')).toBeNull()
  })

  it('upserts one key and leaves every other line alone', () => {
    const text = '# comment\nA=1\nexport B=2\nA=old\n'
    expect(upsertEnv(text, 'A', 'A=new')).toBe('# comment\nA=new\nexport B=2\n')
    expect(upsertEnv('', 'C', 'C=3')).toBe('C=3\n')
    expect(parseEnv(upsertEnv(text, 'B', "B='two words'"))).toEqual({ A: 'old', B: 'two words' })
  })
})

describe('wizard service', () => {
  it('creates a wizard on disk and reads it back after a restart', () => {
    const w = service().create(def(), 'wt-1', 'chat-1')
    expect(w.ok).toBe(true)
    if (!w.ok) return
    expect(w.value.id).toMatch(/^wiz-[a-f0-9]{12}$/)
    const again = service().get(w.value.id)
    expect(again?.definition.title).toBe('Stripe setup')
    expect(again?.state.current).toBe(-1)
  })

  it('completes a step: writes the env file and the GitHub secret, keeps no secret', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    const v = await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 'sk_test_SECRET' })
    expect(parseEnv(readFileSync(join(worktree, '.env'), 'utf8'))).toEqual({
      STRIPE_PUBLISHABLE_KEY: 'pk_test_1',
      STRIPE_SECRET_KEY: 'sk_test_SECRET'
    })
    expect(gh).toHaveBeenCalledWith(['secret', 'set', 'STRIPE_SECRET_KEY'], worktree, 'sk_test_SECRET')
    expect(v.state.steps.keys.doneAt).toBeTruthy()
    expect(v.state.current).toBe(1)
    expect(v.state.writes['github-secret:STRIPE_SECRET_KEY'].ok).toBe(true)
    // The file on disk holds no secret value; the view shows the key only as present.
    const stored = readFileSync(join(root, 'wizards', `${w.value.id}.json`), 'utf8')
    expect(stored).not.toContain('sk_test_SECRET')
    expect(v.envValues).toEqual({ STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: null })
  })

  it('refuses a step that is incomplete, mistyped or unconfirmed, writing nothing', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    await expect(svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1' })).rejects.toThrow(/Secret key is needed/)
    await expect(svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'nope', STRIPE_SECRET_KEY: 's' })).rejects.toThrow(/doesn't look right/)
    await expect(svc.complete(w.value.id, 'webhook', {})).rejects.toThrow(/Confirm/)
    expect(existsSync(join(worktree, '.env'))).toBe(false)
    expect(gh).not.toHaveBeenCalled()
    await svc.patch(w.value.id, { step: { id: 'webhook', confirmed: true } })
    await expect(svc.complete(w.value.id, 'webhook', {})).resolves.toBeTruthy()
  })

  it('keeps the current env value when a field is left blank, and does not resend a secret already set', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 'sk_1' })
    gh.mockClear()
    const v = await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: '', STRIPE_SECRET_KEY: '' })
    expect(gh).not.toHaveBeenCalled()
    expect(v.state.steps.keys.doneAt).toBeTruthy()
  })

  it('records a failed GitHub write with the way to do it by hand, and still completes the step', async () => {
    gh.mockRejectedValueOnce(new Error('The GitHub CLI (gh) is not installed.'))
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    const v = await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 'sk_1' })
    const write = v.state.writes['github-secret:STRIPE_SECRET_KEY']
    expect(write.ok).toBe(false)
    expect(write.error).toMatch(/not installed.*gh secret set STRIPE_SECRET_KEY/)
    expect(svc.status(w.value.id)).toMatch(/Writes that failed/)
    // It stays on the step, where the failure shows and can be retried.
    expect(v.state.current).toBe(0)
  })

  it('saves a step again without retyping a secret only GitHub holds', async () => {
    const svc = service()
    const w = svc.create(def({ steps: [{ id: 'ci', title: 'CI', fields: [{ name: 'DEPLOY_TOKEN', label: 'Token', secret: true, githubSecret: true }] }] }), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    await expect(svc.complete(w.value.id, 'ci', { DEPLOY_TOKEN: '' })).rejects.toThrow(/needed/)
    await svc.complete(w.value.id, 'ci', { DEPLOY_TOKEN: 'tok' })
    gh.mockClear()
    await expect(svc.complete(w.value.id, 'ci', { DEPLOY_TOKEN: '' })).resolves.toBeTruthy()
    expect(gh).not.toHaveBeenCalled()
  })

  it('starting over puts every step back to do, keeping values and notes', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    await svc.patch(w.value.id, { step: { id: 'keys', notes: 'used the team account', checked: [0] } })
    await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 's' })
    await svc.skip(w.value.id, 'webhook')
    const v = await svc.patch(w.value.id, { reopen: true })
    expect(v.state.steps).toEqual({ keys: { notes: 'used the team account' }, webhook: {} })
    expect(v.state.current).toBe(-1)
    expect(v.state.values.STRIPE_PUBLISHABLE_KEY).toBe('pk_test_1')
  })

  it('keeps drafts of plain fields only', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    const v = await svc.patch(w.value.id, { values: { STRIPE_PUBLISHABLE_KEY: 'pk_test_draft', STRIPE_SECRET_KEY: 'sk_typed' } })
    expect(v.state.values).toEqual({ STRIPE_PUBLISHABLE_KEY: 'pk_test_draft' })
  })

  it('finishes once every step is done or skipped, and reports where it stands without secrets', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    const id = w.value.id
    await svc.complete(id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 'sk_hidden' })
    await svc.skip(id, 'webhook')
    const v = await svc.complete(id, 'done', {})
    expect(v.state.finishedAt).toBeTruthy()
    expect(v.state.current).toBe(3)
    const status = svc.status(id)
    expect(status).toMatch(/Finished/)
    expect(status).toMatch(/\[skipped\] Webhook/)
    expect(status).toMatch(/STRIPE_PUBLISHABLE_KEY = pk_test_1/)
    expect(status).toMatch(/STRIPE_SECRET_KEY: set \(secret, not shown\)/)
    expect(status).not.toContain('sk_hidden')
  })

  it('revising keeps progress on steps that kept their id', async () => {
    const svc = service()
    const w = svc.create(def(), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 's' })
    await svc.skip(w.value.id, 'webhook')
    const revised = svc.revise(w.value.id, def({ steps: [def().steps[0], { id: 'new', title: 'New step' }] }))
    if (!revised.ok) throw new Error(revised.error)
    expect(Object.keys(revised.value.state.steps)).toEqual(['keys'])
    expect(revised.value.state.finishedAt).toBeUndefined()
  })

  it('lists a worktree’s wizards, and refuses a worktree that is gone', () => {
    const svc = service()
    svc.create(def(), 'wt-1')
    expect(svc.list('wt-1')).toHaveLength(1)
    expect(svc.list('wt-2')).toHaveLength(0)
    expect(svc.create(def(), 'wt-2').ok).toBe(false)
  })

  it('writes the env file named by the wizard, inside the worktree', async () => {
    const svc = service()
    const w = svc.create(def({ envFile: 'apps/web/.env.local' }), 'wt-1')
    if (!w.ok) throw new Error(w.error)
    writeFileSync(join(worktree, 'unrelated'), '')
    await svc.complete(w.value.id, 'keys', { STRIPE_PUBLISHABLE_KEY: 'pk_test_1', STRIPE_SECRET_KEY: 's' })
    expect(existsSync(join(worktree, 'apps', 'web', '.env.local'))).toBe(true)
  })
})
