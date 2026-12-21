/** Together experiments are opt-in even when a profile contains old Orbit data. */
export interface ExperimentSettings {
  readonly expEnabled?: boolean
  readonly expOrbitEnabled?: boolean
}

/** @param value Stored settings or a confirmed patch merged onto them. @returns Effective switches, with children reset when the parent is off. */
export function experiments(value: object): Required<ExperimentSettings> {
  const expEnabled = 'expEnabled' in value && value.expEnabled === true
  return { expEnabled, expOrbitEnabled: expEnabled && 'expOrbitEnabled' in value && value.expOrbitEnabled === true }
}

/** @param patch A Together settings patch. @returns Whether it changes a local experimental feature. */
export function editsExperiments(patch: ExperimentSettings): boolean {
  return patch.expEnabled !== undefined || patch.expOrbitEnabled !== undefined
}
