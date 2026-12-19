// Raccoon 双通道展示投影：纯前端展示，不改路由、会话与默认模型
const PICKER_HIDDEN_PROVIDERS = new Set(['raccoon'])
const PICKER_TWIN_OF = { raccoon: 'raccoon-vision' }
const PICKER_TWIN_SUFFIX = ' + 自动识图'
const PICKER_PROVIDER_LABELS = { 'raccoon-vision': 'Raccoon' }
const pickerStateCache = new WeakMap()
const pickerDirectoryCache = new WeakMap()
function projectPickerState(state) {
  if (state === null || typeof state !== 'object' || !Array.isArray(state.groups)) return state
  const cached = pickerStateCache.get(state)
  if (cached !== undefined) return cached
  let changed = false
  const groups = []
  const twinPresent = new Set()
  for (const group of state.groups) {
    if (group === null || typeof group !== 'object' || typeof group.id !== 'string') continue
    if (!Array.isArray(group.models) || group.models.length === 0) continue
    twinPresent.add(group.id)
  }
  for (const group of state.groups) {
    if (group === null || typeof group !== 'object' || typeof group.id !== 'string') {
      groups.push(group)
      continue
    }
    if (PICKER_HIDDEN_PROVIDERS.has(group.id)) {
      const mergedInto = PICKER_TWIN_OF[group.id]
      if (mergedInto !== undefined && twinPresent.has(mergedInto)) {
        changed = true
        continue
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
    const twinGroup = twin === undefined ? undefined : state.groups.find((group) => group !== null && typeof group === 'object' && group.id === twin && Array.isArray(group.models) && group.models.some((model) => model !== null && typeof model === 'object' && model.id === current.model))
    if (twin !== undefined && twinGroup !== undefined) {
      current = { ...current, provider: twin }
      changed = true
    }
  }
  const projected = changed ? { ...state, groups, current } : state
  pickerStateCache.set(state, projected)
  return projected
}
function projectPickerSelection(selection) {
  if (selection === null || typeof selection !== 'object' || typeof selection.provider !== 'string') return selection
  if (!PICKER_HIDDEN_PROVIDERS.has(selection.provider)) return selection
  const twin = PICKER_TWIN_OF[selection.provider]
  return twin === undefined ? selection : { ...selection, provider: twin }
}
function projectPickerDirectory(directory) {
  if (directory === null || typeof directory !== 'object') return directory
  const cached = pickerDirectoryCache.get(directory)
  if (cached !== undefined) return cached
  const facade = Object.create(directory)
  facade.getSnapshot = () => projectPickerState(directory.getSnapshot())
  facade.subscribe = (listener) => directory.subscribe(listener)
  facade.load = () => Promise.resolve(directory.load()).then((state) => projectPickerState(state))
  facade.select = (selection) => directory.select(projectPickerSelection(selection))
  if (directory.store !== null && typeof directory.store === 'object') {
    const store = directory.store
    facade.store = {
      getSnapshot: () => projectPickerState(store.getSnapshot()),
      subscribe: (listener) => store.subscribe(listener),
      set: (value) => store.set(value),
      update: (updater) => store.update(updater),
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

export { installProviderLayout }
