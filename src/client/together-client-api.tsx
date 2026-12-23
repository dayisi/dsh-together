/**
 * Public Cordis Client service exposed by `dsh-harness-together` so companion
 * extensions (such as `@harness-together/orbit`) can reuse Together's shared
 * Harness + Model picker, composite brand marks, and localized effort labels
 * without duplicating UI bundles.
 * @module dsh-together/client/together-client-api
 */
import type { ComponentType } from 'react'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { isExternalHarness, isHarness } from '../harness-ids.ts'
import { effortLabel } from './effort-label.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import { SharedModelPicker, type PickerCatalog } from './HarnessSelector.tsx'
import type { FederatedHarnessKey } from './locales.ts'

type DshModelCatalogGroup = ModelDirectoryState['groups'][number]

declare module '@deepseek-ai/cordis' {
  interface Context {
    togetherClient: TogetherClientApi
  }
}

/** Provider row accepted by Together's shared standalone model picker. */
export interface TogetherClientPickerProvider {
  readonly id: string
  readonly models: readonly {
    readonly id: string
    readonly name: string
    readonly reasoningEfforts?: readonly { readonly id: string; readonly name: string }[]
    readonly defaultReasoningEffort?: string
  }[]
  readonly defaultModel?: string
}

/** Props for rendering Together's shared model picker outside a DSH chat composer. */
export interface TogetherClientModelPickerProps {
  readonly sessionId?: string
  readonly selected: {
    readonly harness: string
    readonly model?: string
    readonly effort?: string
  }
  readonly providers: readonly TogetherClientPickerProvider[]
  readonly groups: readonly DshModelCatalogGroup[]
  readonly current: ModelSelection | null
  readonly automatic: boolean
  readonly disabled?: boolean
  readonly onSelect: (
    harness: string,
    model?: { readonly id: string; readonly provider?: { readonly id: string } },
    effort?: string,
  ) => Promise<boolean>
}

/** Props for Together's composite model + harness brand mark. */
export interface TogetherClientModelMarkProps {
  readonly harness: string
  readonly model?: string | undefined
  readonly modelName?: string | undefined
  readonly className?: string | undefined
}

/** Client capability facade provided by `dsh-harness-together` to companion extensions. */
export interface TogetherClientApi {
  readonly apiVersion: 1
  /** Shared Harness + Model picker bound to an external controller (no conversation commands). */
  readonly ModelPicker: ComponentType<TogetherClientModelPickerProps>
  /** Composite brand mark showing model family with Harness badge overlay. */
  readonly HarnessModelMark: ComponentType<TogetherClientModelMarkProps>
  /** Format a reasoning effort id using Together's active locale. */
  readonly effortLabel: (id: string, fallback?: string) => string
}

/**
 * Create the Client UI capability facade exposed as the Cordis `togetherClient` service.
 * @param catalog - Together's live model/quota catalog callbacks.
 * @param translate - Together's bound locale translator.
 * @returns Frozen `TogetherClientApi` facade.
 */
export function createTogetherClientApi(
  catalog: PickerCatalog,
  translate: (key: FederatedHarnessKey) => string,
): TogetherClientApi {
  function ModelPicker({
    sessionId = 'orbit',
    selected,
    providers,
    groups,
    current,
    automatic,
    disabled,
    onSelect,
  }: TogetherClientModelPickerProps) {
    const harness = isHarness(selected.harness) ? selected.harness : 'dsh'
    const normalizedProviders = providers.flatMap(provider =>
      isExternalHarness(provider.id)
        ? [{
            id: provider.id,
            models: provider.models.map(model => ({
              id: model.id,
              name: model.name,
              ...(model.reasoningEfforts ? { reasoningEfforts: model.reasoningEfforts } : {}),
              ...(model.defaultReasoningEffort ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
            })),
            ...(provider.defaultModel !== undefined ? { defaultModel: provider.defaultModel } : {}),
          }]
        : [],
    )
    return (
      <SharedModelPicker
        t={translate}
        sessionId={sessionId}
        locked={!!disabled}
        modelEfforts={{}}
        {...catalog}
        projection={{
          selected: {
            harness,
            mode: 'default',
            ...(selected.model ? { model: selected.model } : {}),
            ...(selected.effort ? { effort: selected.effort } : {}),
          },
          providers: normalizedProviders,
        }}
        orbit={{
          groups,
          automatic,
          current,
          select: (next, item, level) => onSelect(next, item, level),
        }}
      />
    )
  }

  function SafeHarnessModelMark({ harness, model, modelName, className }: TogetherClientModelMarkProps) {
    const resolved = isHarness(harness) ? harness : 'dsh'
    return <HarnessModelMark harness={resolved} model={model} modelName={modelName} className={className} />
  }

  return Object.freeze({
    apiVersion: 1 as const,
    ModelPicker,
    HarnessModelMark: SafeHarnessModelMark,
    effortLabel: (id: string, fallback?: string) => effortLabel(id, translate, fallback),
  })
}
