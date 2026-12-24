import test from 'node:test'
import assert from 'node:assert/strict'
import type { Scope } from '../product/ui/data-sources/model.js'
import {
  changeRight,
  changedScope,
  commonRight,
  hasSetting,
  toggleTargets,
  canRestoreSelection,
} from '../product/ui/data-sources/scope-editor.js'

const cn = { market: 'CN', capability: 'announcements', upstream: 'cninfo' }
const bj = { ...cn, market: 'BSE' }
const hk = { ...cn, market: 'HKEX' }
const other = { ...cn, upstream: 'other' }
const issuer = { ...hk, capability: 'issuer_directory' }
const original: Scope = {
  rights: { query: 'allow', notify: 'deny' },
  rules: [
    { ...cn, rights: { query: 'allow', session: 'deny' } },
    { ...hk, rights: { query: 'unknown', raw_export: 'deny' } },
    { ...other, rights: { query: 'unknown' } },
    { market: 'CN', capability: 'announcements', rights: { model: 'deny' } },
    { ...issuer, rights: { local: 'allow' } },
  ],
  max_days: 90,
  starts_at: 1,
  expires_at: 2100000000,
  recipients: ['local'],
  fields: ['price'],
}

test('multi-edit changes only one permission on the chosen market, capability and upstream', () => {
  const before = structuredClone(original)
  const group = [cn, bj, hk]
  assert.equal(commonRight(original, group, 'query'), 'mixed')
  assert.equal(commonRight(original, group, 'session'), 'mixed')
  assert.equal(commonRight(original, group, 'notify'), '')
  const next = changeRight(original, group, 'query', 'allow')
  assert.equal(commonRight(next, group, 'query'), 'allow')
  assert.equal(commonRight(next, [hk], 'raw_export'), 'deny')
  assert.equal(commonRight(next, [cn], 'session'), 'deny')
  assert.equal(commonRight(next, [other], 'query'), 'unknown')
  assert.equal(commonRight(next, [issuer], 'local'), 'allow')
  assert.equal(next.rules?.length, 6)
  assert.deepEqual(
    next.rules?.find((r) => !r.upstream),
    original.rules?.[3],
  )
  assert.deepEqual({ ...next, rules: undefined }, { ...before, rules: undefined })
  assert.deepEqual(original, before)
  assert.deepEqual(
    group.map((t) => changedScope(original, next, t)),
    [false, true, true],
  )
})

test('an individual exception survives subsequent edits to another shared field', () => {
  const batch = changeRight(original, [cn, bj, hk], 'query', 'allow')
  const local = changeRight(batch, [hk], 'query', 'deny')
  const again = changeRight(local, [cn, bj, hk], 'local', 'allow')
  assert.equal(commonRight(again, [cn, bj], 'query'), 'allow')
  assert.equal(commonRight(again, [hk], 'query'), 'deny')
  assert.equal(commonRight(again, [cn, hk], 'query'), 'mixed')
  assert.equal(commonRight(again, [cn, bj, hk], 'local'), 'allow')
  assert.equal(again.rules?.length, 6)
})

test('clearing a setting removes only empty exact rules and never changes the connection default', () => {
  const s = changeRight(original, [bj, hk], 'query', 'deny')
  const reset = changeRight(s, [bj, hk], 'query', '')
  assert.equal(hasSetting(reset, bj), false)
  assert.equal(hasSetting(reset, hk), true)
  assert.equal(commonRight(reset, [hk], 'raw_export'), 'deny')
  assert.equal(commonRight(reset, [hk, bj], 'query'), '')
  assert.equal(changedScope(original, reset, bj), false)
  assert.deepEqual(reset.rights, original.rights)
  const changed = changeRight(reset, ['default'], 'query', 'deny')
  assert.deepEqual(changed.rules, reset.rules)
  assert.equal(commonRight(changed, ['default'], 'query'), 'deny')
  assert.equal(changedScope(original, changed, 'default'), true)
})

test('no selection and mixed display values cannot create permissions', () => {
  assert.equal(changeRight(original, [], 'query', 'allow'), original)
  assert.equal(changeRight(original, [cn, hk], 'query', 'mixed'), original)
  assert.equal(changeRight(original, ['default', cn], 'query', 'allow'), original)
  assert.equal(changeRight(original, [cn], 'local', ''), original)
  assert.equal(commonRight(original, [cn, bj], 'query'), 'mixed')
  assert.equal(hasSetting(original, bj), false)
})

test('selecting and clearing a whole market preserves other selections and validates every id on resize', () => {
  const added = toggleTargets(['hk', 'cn1'], ['cn1', 'cn2'])
  assert.deepEqual(added, ['hk', 'cn1', 'cn2'])
  assert.deepEqual(toggleTargets(added, ['cn1', 'cn2']), ['hk'])
  const coverage = added.map((sample_id) => ({ sample_id }))
  assert.equal(canRestoreSelection({ target: '', batch: added }, coverage), true)
  assert.equal(canRestoreSelection({ target: '', batch: [] }, coverage), true)
  assert.equal(canRestoreSelection({ target: 'absent' }, coverage), false)
  assert.equal(canRestoreSelection({ target: 'hk', batch: ['hk', 'stale'] }, coverage), false)
})
