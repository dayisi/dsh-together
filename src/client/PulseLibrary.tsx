/** Cross-workspace thread history and routing notes. */
import { useState } from 'react'
import {
  IconBranchOutlineRegular,
  IconEditOutlineRegular,
  IconRightUpOutlineRegular,
  IconSearchOutlineRegular,
  IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { isHarness } from '../harness-ids.ts'
import type { PulseCommand, PulseView } from '../pulse/protocol.ts'
import { effortLabel } from './effort-label.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import { PulseRecall } from './PulseRecall.tsx'
import { summarizeOutput } from './PulseFocus.tsx'
import css from './PulsePanel.module.css'

type Thread = PulseView['threads'][number]
interface Props {
  t: (key: FederatedHarnessKey) => string
  page: 'threads' | 'notes'
  data: PulseView
  projectNames: Map<string, string>
  request: (command: PulseCommand) => Promise<boolean>
  open: (id: string) => void
  focus: (thread?: Thread) => void
}

/** Live and waiting threads appear before recent results, preserving update order within each group. */
export const active = (status: Thread['status']) => status === 'running' || status === 'queued' || status === 'stopping'

/** Show cross-workspace collections with optional workspace filter pills when multiple workspaces exist. */
export function PulseLibrary({ t, page, data, projectNames, request, open, focus }: Props) {
  const [history, setHistory] = useState(false)
  const [query, search] = useState('')
  const [scope, setScope] = useState<string>('all')
  const [edit, setEdit] = useState<{ id: string; revision: number; body: string; tags: string }>()
  const [confirm, setConfirm] = useState('')

  const matches = (text: string) => text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const scopeMatches = (project?: string) => {
    if (scope === 'all') return true
    if (scope === '__global__') return !project
    return project === scope
  }

  const previews = new Map<string, string>()
  for (const e of data.entries) {
    if (e.source === 'user') for (const id of e.targets ?? []) previews.set(id, e.text.slice(0, 160))
  }

  const rows = data.threads.filter(th => scopeMatches(th.project)
    && matches([th.title, projectNames.get(th.project), th.route.worker, th.route.model, previews.get(th.id)].join(' ')))
  const notes = data.notes.filter(n => (edit?.id === n.id) || (scopeMatches(n.project)
    && matches([projectNames.get(n.project ?? ''), ...n.tags, n.body].join(' '))))
  const hasGlobal = page === 'notes' ? data.notes.some(n => !n.project) : false
  const showFilters = data.projects.length > 1 || (page !== 'threads' && hasGlobal && data.projects.length > 0)

  const remove = (command: Extract<PulseCommand, { op: 'remove' | 'forget' }>) => (
    <button
      type="button"
      className={confirm === command.id ? css.dangerBtn : css.ghostBtn}
      onClick={() => {
        if (confirm === command.id) { setConfirm(''); void request(command) }
        else setConfirm(command.id)
      }}
      onBlur={() => setConfirm('')}
    >
      <IconTrashOutlineRegular size={14} />
      <span>{t(confirm === command.id ? 'notes.deleteConfirm' : 'notes.delete')}</span>
    </button>
  )

  const group = (live: boolean) => {
    const items = rows.filter(th => active(th.status) === live)
    return items.length > 0 && (
      <section className={css.libraryGroup}>
        <h2 className={css.groupTitle}>{t(live ? 'pulse.working' : 'pulse.recent')}<span>{items.length}</span></h2>
        <div className={css.cardList}>
          {items.map(th => {
            const pinned = data.focus?.pins.includes(th.id)
            const hidden = data.focus?.hidden.includes(th.id)
            const liveThread = data.live?.threads?.[th.id]
            const liveStep = liveThread ? [...liveThread.steps].reverse().find(s => s.state === 'running') : undefined
            const liveSnippet = liveStep
              ? `${liveStep.label}${liveStep.detail ? ` · ${liveStep.detail}` : ''}`
              : liveThread?.text.trim()
                ? summarizeOutput(liveThread.text).headline
                : undefined
            return (
              <article className={css.itemCard} key={th.id} data-active={live || undefined}>
                <button type="button" className={css.itemTopic} onClick={() => focus(th)} disabled={!projectNames.has(th.project)}>
                  <span className={css.itemIcon}>
                    {isHarness(th.route.worker) ? <HarnessModelMark harness={th.route.worker} model={th.route.model} /> : <IconBranchOutlineRegular size={16} />}
                  </span>
                  <strong className={css.itemTitle}>{th.title}</strong>
                  <small className={css.statusPill} data-status={th.status}>{t(`pulse.${th.status}`)}</small>
                </button>
                {liveSnippet ? (
                  <div className={css.itemLiveSnippet}>{liveSnippet}</div>
                ) : previews.has(th.id) ? (
                  <div className={css.itemPreview}>{previews.get(th.id)}</div>
                ) : null}
                <div className={css.itemFooter}>
                  <span className={css.itemMeta}>
                    {[
                      projectNames.get(th.project) ?? t('pulse.missing'),
                      th.route.worker,
                      th.route.model,
                      th.route.effort && `${t('pulse.effort')} ${effortLabel(th.route.effort, t)}`,
                      new Date(th.updated).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
                    ].filter(Boolean).join(' · ')}
                  </span>
                  <div className={css.itemActions}>
                    <button type="button" className={css.ghostBtn} data-pinned={pinned || undefined}
                      onClick={() => void request({ op: 'focus', action: hidden ? 'restore' : pinned ? 'unpin' : 'pin', thread: th.id })}>
                      {t(hidden ? 'pulse.focus.restore' : pinned ? 'pulse.focus.unpin' : 'pulse.focus.pin')}
                    </button>
                    {!hidden && (
                      <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'focus', action: 'hide', thread: th.id })}>
                        {t('pulse.focus.hide')}
                      </button>
                    )}
                    {live && th.status !== 'stopping' && (
                      <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'stop', id: th.id })}>
                        {t('pulse.stop')}
                      </button>
                    )}
                    {projectNames.has(th.project) && (
                      <button type="button" className={css.ghostBtn} onClick={() => focus(th)}>
                        {t('pulse.follow')}
                      </button>
                    )}
                    {th.session && (
                      <button type="button" className={css.ghostBtn} onClick={() => open(th.session!)}>
                        <span>{t('pulse.open')}</span>
                        <IconRightUpOutlineRegular size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </section>
    )
  }

  const header = (
    <div className={css.libraryHead}>
      <div className={css.itemFooter}>
        <h1>{t(`pulse.${page}`)}</h1>
        {page === 'threads' && (
          <div className={css.tabStrip} role="group" aria-label={t('pulse.threads')}>
            <button className={css.tabBtn} type="button" aria-pressed={!history} onClick={() => setHistory(false)}>{t('pulse.history.list')}</button>
            <button className={css.tabBtn} type="button" aria-pressed={history} onClick={() => setHistory(true)}>{t('pulse.history.chats')}</button>
          </div>
        )}
      </div>
      <p>{t(page === 'threads' ? history ? 'pulse.history.hint' : 'pulse.all' : 'pulse.noteHint')}</p>
    </div>
  )
  const totalCount = page === 'threads' ? rows.length : notes.length

  return (
    <div className={css.library}>
      <div className={css.libraryInner}>
        {header}
        {page === 'threads' && history ? (
          <PulseRecall t={t} data={data} projectNames={projectNames} open={open} focus={focus} />
        ) : (
          <>
            <div className={css.libraryToolbar}>
              <label className={css.searchBox}>
                <IconSearchOutlineRegular size={14} />
                <input
                  type="search"
                  value={query}
                  onChange={e => search(e.target.value)}
                  placeholder={t(`pulse.search.${page}`)}
                  aria-label={t(`pulse.search.${page}`)}
                />
              </label>

              {showFilters && (
                <div className={css.filterRow} role="group" aria-label={t('pulse.project')}>
                  <button
                    type="button"
                    className={css.filterPill}
                    data-active={scope === 'all' || undefined}
                    onClick={() => setScope('all')}
                  >
                    {t('pulse.allProjects')}
                  </button>
                  {page !== 'threads' && hasGlobal && (
                    <button
                      type="button"
                      className={css.filterPill}
                      data-active={scope === '__global__' || undefined}
                      onClick={() => setScope('__global__')}
                    >
                      {t('pulse.global')}
                    </button>
                  )}
                  {data.projects.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      className={css.filterPill}
                      data-active={scope === p.id || undefined}
                      onClick={() => setScope(p.id)}
                    >
                      {projectNames.get(p.id) ?? p.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {totalCount === 0 && (
              <div className={css.emptyState}>
                {query.trim() || scope !== 'all' ? t('pulse.noMatch') : t(`pulse.empty.${page}`)}
              </div>
            )}

            {page === 'threads' && <>{group(true)}{group(false)}</>}

            {page === 'notes' && notes.length > 0 && (
              <div className={css.cardList}>
                {notes.map(n => (
                  <article className={css.itemCard} key={n.id}>
                    {edit?.id === n.id ? (
                      <div className={css.editor}>
                        <textarea
                          maxLength={1200}
                          aria-label={t('pulse.notes')}
                          value={edit.body}
                          onChange={e => setEdit({ ...edit, body: e.target.value })}
                        />
                        <input
                          aria-label={t('pulse.tags')}
                          placeholder={t('pulse.tags')}
                          value={edit.tags}
                          onChange={e => setEdit({ ...edit, tags: e.target.value })}
                        />
                        <div className={css.editorActions}>
                          <button
                            type="button"
                            className={css.ghostBtn}
                            onClick={() => setEdit(undefined)}
                          >
                            {t('notes.cancel')}
                          </button>
                          <button
                            type="button"
                            className={css.primaryChipBtn}
                            disabled={!edit.body.trim()}
                            onClick={async () => {
                              if (await request({ ...edit, op: 'edit', tags: edit.tags.split(/[,，]/u).map(x => x.trim()).filter(Boolean) })) {
                                setEdit(previous => previous === edit ? undefined : previous)
                              }
                            }}
                          >
                            {t('notes.save')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className={css.noteBody}>{n.body}</div>
                        <div className={css.itemFooter}>
                          <div className={css.noteMetaRow}>
                            <span className={css.scopeTag}>{n.project ? (projectNames.get(n.project) ?? t('pulse.missing')) : t('pulse.global')}</span>
                            {n.tags.map(tag => <span key={tag} className={css.tagPill}>#{tag}</span>)}
                          </div>
                          <div className={css.itemActions}>
                            <button
                              type="button"
                              className={css.ghostBtn}
                              onClick={() => setEdit({ id: n.id, body: n.body, tags: n.tags.join(', '), revision: n.revision })}
                            >
                              <IconEditOutlineRegular size={14} />
                              <span>{t('notes.edit')}</span>
                            </button>
                            {remove({ op: 'forget', id: n.id, revision: n.revision })}
                          </div>
                        </div>
                      </>
                    )}
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
