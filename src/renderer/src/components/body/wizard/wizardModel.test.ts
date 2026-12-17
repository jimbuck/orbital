import { describe, expect, it } from 'vitest'
import type { WizardState, WizardView } from '@shared/wizard'
import { applyPatch, fieldProblem, firstOpen, hasProgress, progressOf, stillToDo, withoutSecrets, writePlan, written } from './wizardModel'

function view(state: Partial<WizardState> = {}, over: Partial<WizardView> = {}): WizardView {
  return {
    id: 'wiz-1',
    worktreeId: 'w1',
    createdAt: 0,
    definition: {
      title: 'Set up',
      steps: [
        { id: 'a', title: 'First', checklist: ['one', 'two'], links: [{ label: 'Docs', url: 'https://example.com' }] },
        {
          id: 'b',
          title: 'Second',
          fields: [
            { name: 'API_URL', label: 'API URL', pattern: '^https://', env: true, githubVariable: true },
            { name: 'API_KEY', label: 'API key', secret: true, env: true, githubSecret: true },
            { name: 'REGION', label: 'Region', optional: true }
          ]
        },
        { id: 'c', title: 'Third', confirm: 'Sure?' }
      ]
    },
    state: { current: -1, steps: {}, values: {}, secretsSet: {}, writes: {}, updatedAt: 1, ...state },
    envFile: '.env',
    envValues: {},
    ...over
  }
}

describe('wizardModel', () => {
  it('counts progress and finds the first step still to do', () => {
    const v = view({ steps: { a: { doneAt: 1 }, b: { skipped: true } } })
    expect(progressOf(v)).toEqual({ total: 3, done: 1, skipped: 1, open: 1 })
    expect(firstOpen(v)).toBe(2)
    expect(firstOpen(view({ steps: { a: { doneAt: 1 }, b: { doneAt: 1 }, c: { skipped: true } } }))).toBe(3)
  })

  it('knows a fresh wizard from one that has been worked on', () => {
    expect(hasProgress(view())).toBe(false)
    expect(hasProgress(view({ steps: { a: {} } }))).toBe(false)
    expect(hasProgress(view({ steps: { a: { checked: [0] } } }))).toBe(true)
    expect(hasProgress(view({ values: { API_URL: 'https://x' } }))).toBe(true)
  })

  it('says what a step will write', () => {
    const v = view()
    expect(writePlan(v.definition.steps[1], '.env.local')).toBe('Saves 2 values to .env.local, 1 GitHub secret and 1 GitHub variable')
    expect(writePlan(v.definition.steps[0], '.env')).toBe('')
  })

  it('needs a value unless the field is optional or the env file has one, and checks the pattern', () => {
    const [url, key, region] = view().definition.steps[1].fields ?? []
    expect(fieldProblem(view(), url, '  ')).toBe('Needed to complete this step.')
    expect(fieldProblem(view(), region, '')).toBeNull()
    expect(fieldProblem(view({}, { envValues: { API_KEY: null } }), key, '')).toBeNull()
    expect(fieldProblem(view(), url, 'http://x')).toBe("Doesn't match the expected format (^https://).")
    expect(fieldProblem(view(), url, ' https://x ')).toBeNull()
  })

  it('applies a patch the way main will, and keeps secrets out of the values', () => {
    const v = view({ steps: { a: { visited: ['https://example.com'] } } })
    const next = applyPatch(v, {
      current: 99,
      step: { id: 'a', checked: [1, 0, 1], visited: ['https://example.com'], notes: 'n' },
      values: { API_URL: 'https://x', API_KEY: 'hunter2' }
    })
    expect(next.state.current).toBe(3)
    expect(next.state.steps.a).toEqual({ visited: ['https://example.com'], checked: [0, 1], notes: 'n' })
    expect(next.state.values).toEqual({ API_URL: 'https://x' })
    // The view it was made from is untouched.
    expect(v.state.values).toEqual({})
    expect(withoutSecrets(v, { API_KEY: 'hunter2', REGION: 'eu' })).toEqual({ REGION: 'eu' })

    const reopened = applyPatch(view({ current: 3, finishedAt: 9 }), { reopen: true })
    expect(reopened.state.current).toBe(-1)
    expect(reopened.state.finishedAt).toBeUndefined()
  })

  it('lists steps not done and writes that failed as still to do, and what was written', () => {
    const v = view({
      steps: { a: { skipped: true }, b: { doneAt: 1 } },
      values: { API_URL: 'https://x' },
      writes: {
        'env:API_URL': { kind: 'env', name: 'API_URL', ok: true, at: 1 },
        'github-variable:API_URL': { kind: 'github-variable', name: 'API_URL', ok: false, error: 'no gh', at: 1 },
        'env:API_KEY': { kind: 'env', name: 'API_KEY', ok: true, at: 1 }
      }
    })
    expect(stillToDo(v).map((t) => [t.kind, t.stepIndex, t.write?.name])).toEqual([
      ['skipped', 0, undefined],
      ['failed', 1, 'API_URL'],
      ['todo', 2, undefined]
    ])
    expect(written(v, 'env')).toEqual([
      { name: 'API_URL', secret: false, value: 'https://x' },
      { name: 'API_KEY', secret: true }
    ])
    expect(written(v, 'github-variable')).toEqual([])
  })
})
