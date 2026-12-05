/** This hook lives in the permanent selector, never in its conditional menu portal. */
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Button, Modal, Switch, Toast, Tooltip, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-agent-team/client'
import type {} from '@deepseek-ai/dsh-agent'
import { createTeamController, teamDecision, teamChild, canRestoreTeamFocus, type TeamCapability, type TeamContext, type Failure } from './team-mode-control.ts'
import css from './TeamModeControl.module.css'

type Props = PropsRuntime<'conversation.input.model'> & PropsLocale<'federatedHarness'> & {
  teamCapability: TeamCapability
  dismiss: () => void
  trigger: () => HTMLButtonElement | null
}

export function useTeamModeControl(props: Props) {
  const { sessionId, useSession, useSessions, useProjection, teamCapability, t } = props
  const addressedChild = useSession(snapshot => snapshot.subagent !== null)
  const listedOrigin = useSessions(snapshot => snapshot.byId[sessionId]?.origin)
  const mode = useProjection('agentTeam')
  const selection = useProjection('modelSelection')
  const service = useSyncExternalStore(teamCapability.subscribe, teamCapability.getSnapshot)
  const context: TeamContext = { sessionId, child: teamChild(addressedChild, listedOrigin), mode,
    modelReady: selection !== undefined, hasLastUsed: selection !== undefined && selection.lastUsed !== null,
    locked: props.locked }
  const latest = useRef({ props, context })
  latest.current = { props, context }
  const origin = useRef<{ sessionId: string; element: HTMLButtonElement | null } | null>(null)
  const controller = useMemo(() => createTeamController({
    sessionId, capability: teamCapability, context: () => latest.current.context,
    dismiss: () => {
      origin.current = { sessionId, element: latest.current.props.trigger() }
      latest.current.props.dismiss()
    },
    restoreFocus: () => {
      const target = origin.current
      if (target !== null && target.element !== null && canRestoreTeamFocus(target.sessionId,
        latest.current.context.sessionId, latest.current.context.child,
        target.element === latest.current.props.trigger(), target.element.isConnected, target.element.disabled)) target.element.focus()
      origin.current = null
    },
  }), [sessionId, teamCapability])
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  useLayoutEffect(() => { controller.activate(); return controller.deactivate }, [controller])
  useLayoutEffect(controller.syncCapability, [controller, service, context.child, mode === undefined])
  const decision = teamDecision(context, service, state.pending)
  const failureText = (failure: Failure) => t('teamMode.failed', {
    message: failure.kind === 'unavailable' ? t('teamMode.unavailable') : failure.message,
  })
  const row = !decision.visible ? null : (
    <div className={css.row}>
      <Tooltip label={t('teamMode.description')} side="top" portal>
        <span>{t('teamMode.label')}</span>
      </Tooltip>
      <Switch checked={mode?.enabled === true} label={t('teamMode.label')}
        disabled={decision.disabled} onChange={controller.select} />
    </div>
  )
  const overlays = <>
    {state.confirming && decision.visible && (
      <Modal open tone="warning" title={t('teamMode.disableTitle')} closeLabel={t('teamMode.close')}
        onClose={controller.cancel} footer={<>
          <Button variant="outline" data-modal-autofocus disabled={state.pending} onClick={controller.cancel}>{t('teamMode.cancel')}</Button>
          <Button variant="primary" disabled={decision.disabled} onClick={controller.confirm}>{t('teamMode.confirm')}</Button>
        </>}>
        <p>{t('teamMode.disableDescription')}</p>
        <p>{t('teamMode.disableWarning')}</p>
        {state.failure !== null && <p key={state.failureSeq} role="alert" className={css.error}>{failureText(state.failure)}</p>}
      </Modal>
    )}
    {state.toast !== null && <Toast key={state.toast.seq} text={failureText(state.toast.failure)}
      icon={<IconWarningOutlineRegular />} anchor={props.trigger()?.closest<HTMLElement>('[data-composer-card]') ?? null}
      onDone={() => { controller.clearToast(state.toast!.seq) }} />}
  </>
  return { row, overlays }
}
