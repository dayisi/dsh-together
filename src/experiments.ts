/** Together experiments are opt-in and unlock experimental extensions such as Orbit. */
export interface ExperimentSettings {
  readonly expEnabled?: boolean
}

/** @param value Stored settings or a confirmed patch merged onto them. @returns Effective switches. */
export function experiments(value: object): Required<ExperimentSettings> {
  const expEnabled = 'expEnabled' in value && value.expEnabled === true
  return { expEnabled }
}

/** @param patch A Together settings patch. @returns Whether it changes a local experimental feature. */
export function editsExperiments(patch: ExperimentSettings): boolean {
  return patch.expEnabled !== undefined
}
