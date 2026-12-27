import assert from 'node:assert/strict'
import test from 'node:test'

import {
  projectPickerDirectory,
  projectPickerSelection,
  projectPickerState,
} from '../ui/panels/picker-layout.js'

test('keeps raccoon visible and unrewritten when raccoon-vision is not installed (#7)', () => {
  const rawState = {
    groups: [
      { id: 'raccoon', name: 'Raccoon', models: [{ id: 'raccoon-pro', name: 'Raccoon Pro' }] },
      { id: 'qwenwork', name: '千问办公', models: [{ id: 'pro', name: 'Pro' }] },
    ],
    current: { provider: 'raccoon', model: 'raccoon-pro' },
  }

  const projected = projectPickerState(rawState)
  assert.equal(projected, rawState)
  assert.deepEqual(
    projectPickerSelection({ provider: 'raccoon', model: 'raccoon-pro' }, rawState),
    { provider: 'raccoon', model: 'raccoon-pro' },
  )

  let selected = null
  const facade = projectPickerDirectory({
    getSnapshot: () => rawState,
    subscribe: () => () => {},
    load: async () => rawState,
    select: (sel) => { selected = sel },
  })
  facade.select({ provider: 'raccoon', model: 'raccoon-pro' })
  assert.deepEqual(selected, { provider: 'raccoon', model: 'raccoon-pro' })
})

test('rewrites raccoon to raccoon-vision only when twin exists and covers the model', () => {
  const rawState = {
    groups: [
      {
        id: 'raccoon',
        name: 'Raccoon',
        models: [
          { id: 'm-shared', name: 'Shared' },
          { id: 'm-only-raccoon', name: 'Only Raccoon' },
        ],
      },
      {
        id: 'raccoon-vision',
        name: 'Raccoon + 自动识图',
        models: [{ id: 'm-shared', name: 'Shared' }],
      },
    ],
    current: { provider: 'raccoon', model: 'm-shared' },
  }

  const projected = projectPickerState(rawState)
  assert.deepEqual(projected.current, { provider: 'raccoon-vision', model: 'm-shared' })
  // Partial coverage: m-only-raccoon must remain visible in raccoon group
  const raccoonGroup = projected.groups.find((g) => g.id === 'raccoon')
  assert.ok(raccoonGroup)
  assert.deepEqual(raccoonGroup.models.map((m) => m.id), ['m-only-raccoon'])
  const visionGroup = projected.groups.find((g) => g.id === 'raccoon-vision')
  assert.equal(visionGroup.name, 'Raccoon')

  assert.deepEqual(
    projectPickerSelection({ provider: 'raccoon', model: 'm-shared' }, rawState),
    { provider: 'raccoon-vision', model: 'm-shared' },
  )
  assert.deepEqual(
    projectPickerSelection({ provider: 'raccoon', model: 'm-only-raccoon' }, rawState),
    { provider: 'raccoon', model: 'm-only-raccoon' },
  )
  assert.deepEqual(
    projectPickerSelection({ provider: 'raccoon', model: '' }, rawState),
    { provider: 'raccoon', model: '' },
  )
})

test('falls back safely when directory.getSnapshot is missing or throws', () => {
  const rawState = {
    groups: [
      { id: 'raccoon-vision', name: 'Raccoon + 自动识图', models: [{ id: 'm1', name: 'M1' }] },
    ],
  }

  let selectedFromStore = null
  const storeOnlyDir = projectPickerDirectory({
    store: { getSnapshot: () => rawState },
    select: (sel) => { selectedFromStore = sel },
  })
  storeOnlyDir.select({ provider: 'raccoon', model: 'm1' })
  assert.deepEqual(selectedFromStore, { provider: 'raccoon-vision', model: 'm1' })

  let selectedFromThrow = null
  const throwingDir = projectPickerDirectory({
    getSnapshot: () => { throw new Error('boom') },
    select: (sel) => { selectedFromThrow = sel },
  })
  throwingDir.select({ provider: 'raccoon', model: 'm1' })
  assert.deepEqual(selectedFromThrow, { provider: 'raccoon', model: 'm1' })
})
