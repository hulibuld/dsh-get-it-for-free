// Raccoon 双通道展示投影：纯前端展示，不改路由、会话与默认模型
const PICKER_HIDDEN_PROVIDERS = new Set(['raccoon'])
const PICKER_TWIN_OF = { raccoon: 'raccoon-vision' }
const PICKER_TWIN_SUFFIX = ' + 自动识图'
const PICKER_PROVIDER_LABELS = { 'raccoon-vision': 'Raccoon' }
const pickerStateCache = new WeakMap()
const pickerDirectoryCache = new WeakMap()

function buildTwinModelIds(state) {
  const byGroup = new Map()
  if (state === null || typeof state !== 'object' || !Array.isArray(state.groups)) return byGroup
  for (const group of state.groups) {
    if (group === null || typeof group !== 'object' || typeof group.id !== 'string') continue
    if (!Array.isArray(group.models) || group.models.length === 0) continue
    const ids = new Set()
    for (const model of group.models) {
      if (model !== null && typeof model === 'object' && typeof model.id === 'string' && model.id !== '') {
        ids.add(model.id)
      }
    }
    if (ids.size > 0) byGroup.set(group.id, ids)
  }
  return byGroup
}

function hasTwinModel(state, twinId, modelId) {
  if (typeof twinId !== 'string' || twinId === '') return false
  if (typeof modelId !== 'string' || modelId === '') return false
  const ids = buildTwinModelIds(state).get(twinId)
  return ids !== undefined && ids.has(modelId)
}

function readDirectorySnapshot(directory) {
  if (directory === null || typeof directory !== 'object') return undefined
  try {
    if (typeof directory.getSnapshot === 'function') return directory.getSnapshot()
    if (directory.store !== null && typeof directory.store === 'object' && typeof directory.store.getSnapshot === 'function') {
      return directory.store.getSnapshot()
    }
  } catch {
    // 快照读取异常时保留原始 selection，避免阻断选模型
  }
  return undefined
}

function projectPickerState(state) {
  if (state === null || typeof state !== 'object' || !Array.isArray(state.groups)) return state
  const cached = pickerStateCache.get(state)
  if (cached !== undefined) return cached
  let changed = false
  const groups = []
  const twinModelIds = buildTwinModelIds(state)
  for (const group of state.groups) {
    if (group === null || typeof group !== 'object' || typeof group.id !== 'string') {
      groups.push(group)
      continue
    }
    if (PICKER_HIDDEN_PROVIDERS.has(group.id)) {
      const mergedInto = PICKER_TWIN_OF[group.id]
      const coveredIds = mergedInto === undefined ? undefined : twinModelIds.get(mergedInto)
      if (coveredIds !== undefined && coveredIds.size > 0 && Array.isArray(group.models)) {
        const remaining = group.models.filter((model) => !(model !== null && typeof model === 'object' && typeof model.id === 'string' && coveredIds.has(model.id)))
        if (remaining.length === 0) {
          changed = true
          continue
        }
        if (remaining.length < group.models.length) {
          changed = true
          groups.push({ ...group, models: remaining })
          continue
        }
      }
      groups.push(group)
      continue
    }
    const label = PICKER_PROVIDER_LABELS[group.id]
    const stripped = typeof group.name === 'string' && group.name.endsWith(PICKER_TWIN_SUFFIX)
      ? group.name.slice(0, -PICKER_TWIN_SUFFIX.length)
      : undefined
    if (label !== undefined || stripped !== undefined) {
      changed = true
      groups.push({ ...group, name: label !== undefined ? label : stripped })
      continue
    }
    groups.push(group)
  }
  let current = state.current
  if (current !== null && typeof current === 'object' && typeof current.provider === 'string' && PICKER_HIDDEN_PROVIDERS.has(current.provider)) {
    const twin = PICKER_TWIN_OF[current.provider]
    if (twin !== undefined && hasTwinModel(state, twin, current.model)) {
      current = { ...current, provider: twin }
      changed = true
    }
  }
  const projected = changed ? { ...state, groups, current } : state
  pickerStateCache.set(state, projected)
  return projected
}

function projectPickerSelection(selection, state) {
  if (selection === null || typeof selection !== 'object' || typeof selection.provider !== 'string') return selection
  if (!PICKER_HIDDEN_PROVIDERS.has(selection.provider)) return selection
  const twin = PICKER_TWIN_OF[selection.provider]
  if (twin === undefined || !hasTwinModel(state, twin, selection.model)) return selection
  return { ...selection, provider: twin }
}

function projectPickerDirectory(directory) {
  if (directory === null || typeof directory !== 'object') return directory
  const cached = pickerDirectoryCache.get(directory)
  if (cached !== undefined) return cached
  const facade = Object.create(directory)
  if (typeof directory.getSnapshot === 'function') {
    facade.getSnapshot = () => projectPickerState(directory.getSnapshot())
  }
  if (typeof directory.subscribe === 'function') {
    facade.subscribe = (listener) => directory.subscribe(listener)
  }
  if (typeof directory.load === 'function') {
    facade.load = () => Promise.resolve(directory.load()).then((state) => projectPickerState(state))
  }
  if (typeof directory.select === 'function') {
    facade.select = (selection) => directory.select(projectPickerSelection(selection, readDirectorySnapshot(directory)))
  }
  if (directory.store !== null && typeof directory.store === 'object') {
    const store = directory.store
    facade.store = {
      ...(typeof store.getSnapshot === 'function' ? { getSnapshot: () => projectPickerState(store.getSnapshot()) } : {}),
      ...(typeof store.subscribe === 'function' ? { subscribe: (listener) => store.subscribe(listener) } : {}),
      ...(typeof store.set === 'function' ? { set: (value) => store.set(value) } : {}),
      ...(typeof store.update === 'function' ? { update: (updater) => store.update(updater) } : {}),
    }
  }
  pickerDirectoryCache.set(directory, facade)
  return facade
}

function installProviderLayout(ctx) {
  ctx.inject(['modelDirectories'], (scope) => {
    const models = scope.modelDirectories
    if (models === null || typeof models !== 'object' || typeof models.directoryFor !== 'function') return
    if (models.__getItForFreePicker === true) return
    const original = models.directoryFor
    try {
      models.directoryFor = function directoryFor(sessionId) {
        return projectPickerDirectory(original.call(this, sessionId))
      }
      models.__getItForFreePicker = true
    } catch (error) {
      void error
      return
    }
    scope.effect?.(() => () => {
      try {
        models.directoryFor = original
        delete models.__getItForFreePicker
      } catch (error) {
        void error
      }
    })
  })
}

export { installProviderLayout, projectPickerDirectory, projectPickerSelection, projectPickerState }
