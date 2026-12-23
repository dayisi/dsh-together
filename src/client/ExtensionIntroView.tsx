/** Rich-text extension introduction view with safe inline formatting and zoomable illustrations. */
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { getExtensionIntro, type RichBlock } from './extension-intro.ts'
import type { IntroLocale } from './extension-illustrations.ts'
import { isExperimentalExtension, type Extension } from './extension-manager.ts'
import { IntelligentUiExample } from './IntelligentUiExample.tsx'
import { uiExamples } from './locales.ts'
import css from './ExtensionIntroView.module.css'
import rows from './SettingsRows.module.css'

const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/gu

/** Safely render inline rich text (`**bold**`, `` `code` ``, `*italic*`) as React elements. */
export function renderInlineRichText(text: string): ReactNode {
  const parts = text.split(INLINE_TOKEN_RE)
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={index} className={css.inlineCode}>{part.slice(1, -1)}</code>
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={index}>{part.slice(1, -1)}</em>
    }
    return <Fragment key={index}>{part}</Fragment>
  })
}

function renderBlock(block: RichBlock, index: number): ReactNode {
  switch (block.kind) {
    case 'heading':
      return <h4 key={index} className={css.heading}>{block.text}</h4>
    case 'paragraph':
      return <p key={index} className={css.paragraph}>{renderInlineRichText(block.text)}</p>
    case 'highlights':
      return (
        <div key={index} className={css.highlights}>
          {block.items.map((item, i) => (
            <div key={i} className={css.card}>
              <div className={css.cardTitle}>{item.title}</div>
              <div className={css.cardDesc}>{renderInlineRichText(item.description)}</div>
            </div>
          ))}
        </div>
      )
    case 'steps':
      return (
        <ol key={index} className={css.steps}>
          {block.items.map((item, i) => (
            <li key={i} className={css.step}>
              <span className={css.stepIndex} aria-hidden="true">{i + 1}</span>
              <div>
                <div className={css.stepTitle}>{item.title}</div>
                <div className={css.stepDetail}>{renderInlineRichText(item.detail)}</div>
              </div>
            </li>
          ))}
        </ol>
      )
    case 'table':
      return (
        <div key={index} className={css.tableWrap}>
          <table className={css.table}>
            <thead>
              <tr>
                <th>{block.headers[0]}</th>
                <th>{block.headers[1]}</th>
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i}>
                  <td>{renderInlineRichText(row[0])}</td>
                  <td>{renderInlineRichText(row[1])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'callout':
      return (
        <aside key={index} className={css.callout} data-tone={block.tone}>
          <div className={css.calloutTitle}>{block.title}</div>
          <p className={css.calloutText}>{renderInlineRichText(block.text)}</p>
        </aside>
      )
  }
}

export interface ExtensionIntroViewProps {
  readonly extension: Extension
  readonly title: string
  readonly packageLabel: string
  readonly icon: ReactNode
  readonly t: PropsLocale<'federatedHarness'>['t']
}

/** Render a curated extension's rich-text documentation and interactive illustration gallery. */
export function ExtensionIntroView({
  extension,
  title,
  packageLabel,
  icon,
  t,
}: ExtensionIntroViewProps) {
  const locale: IntroLocale = t('locale.code') === 'zh' ? 'zh' : 'en'
  const doc = getExtensionIntro(extension, locale)
  const [selectedFigure, setSelectedFigure] = useState(0)
  const [values, setValues] = useState<Record<string, number>>({})
  const [zoomed, setZoomed] = useState(false)

  useEffect(() => {
    setSelectedFigure(0)
    setZoomed(false)
  }, [extension])

  useEffect(() => {
    if (!zoomed) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setZoomed(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [zoomed])

  const activeFigure = doc.gallery[selectedFigure] ?? doc.gallery[0]

  const demo = activeFigure && 'range' in activeFigure ? activeFigure : undefined
  const value = demo ? values[demo.id] ?? demo.range.initial : 0
  const figure = demo ? (
    <span className={css.svgFrame}><IntelligentUiExample id={demo.id} locale={locale} value={value} /></span>
  ) : activeFigure && 'svg' in activeFigure ? (
    // Only bundled static diagrams are inserted as markup.
    <span className={css.svgFrame} dangerouslySetInnerHTML={{ __html: activeFigure.svg }} />
  ) : null
  const display = demo?.id === 'traffic' ? uiExamples[locale].traffic.days[value]
    : demo?.id === 'moon' ? uiExamples[locale].moon.phases[value % 8]
      : `${value}${demo?.id === 'budget' ? '%' : '°'}`
  const control = demo && (
    <label className={css.demoControl}>
      {demo.control}
      <input type="range" aria-label={demo.control} aria-valuetext={display}
        min={demo.range.min} max={demo.range.max} value={value}
        onChange={event => setValues({ ...values, [demo.id]: event.currentTarget.valueAsNumber })} />
      <output data-example={demo.id}>{display}</output>
    </label>
  )

  return (
    <div className={css.root} data-extension-intro-body={extension}>
      <section className={css.hero}>
        <div className={css.heroTop}>
          {icon}
          <div className={css.heroMeta}>
            <div className={css.heroTitleRow}>
              <span className={css.heroTitle}>{title}</span>
              {isExperimentalExtension(extension) && (
                <span className={rows.experimentTag}>{t('settings.experiments.tag')}</span>
              )}
              <span className={css.pkgTag}>{packageLabel}</span>
            </div>
            <div className={css.tagline}>{doc.tagline}</div>
          </div>
        </div>
        <p className={css.summary}>{renderInlineRichText(doc.summary)}</p>
        <div className={css.badges}>
          {doc.badges.map((badge, i) => (
            <span key={i} className={css.badge}>{badge}</span>
          ))}
        </div>
      </section>

      {activeFigure && (
        <section className={css.gallery} aria-label={t('extensions.gallery')}>
          <div className={css.galleryHeader}>
            <div className={css.galleryTabs} role="tablist" aria-label={t('extensions.gallery')}>
              {doc.gallery.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === selectedFigure}
                  className={`${css.galleryTab}${idx === selectedFigure ? ` ${css.galleryTabActive}` : ''}`}
                  onClick={() => setSelectedFigure(idx)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={css.zoomBtn}
              onClick={() => setZoomed(true)}
            >
              {t('extensions.zoom')}
            </button>
          </div>
          <button
            type="button"
            className={css.figureButton}
            aria-label={`${title} · ${activeFigure.label} (${t('extensions.zoom')})`}
            onClick={() => setZoomed(true)}
          >
            {figure}
          </button>
          {control}
          <p className={css.caption}>{activeFigure.caption}</p>
        </section>
      )}

      <div className={css.body}>
        {doc.blocks.map((block, index) => renderBlock(block, index))}
      </div>

      {zoomed && activeFigure && (
        <div
          className={css.lightbox}
          role="dialog"
          aria-modal="true"
          aria-label={`${title} · ${activeFigure.label}`}
          onClick={event => {
            if (event.target === event.currentTarget) setZoomed(false)
          }}
        >
          <div className={css.lightboxCard}>
            <div className={css.lightboxHeader}>
              <span className={css.lightboxTitle}>{title} · {activeFigure.label}</span>
              <button
                type="button"
                className={css.lightboxClose}
                onClick={() => setZoomed(false)}
              >
                {t('extensions.closePreview')}
              </button>
            </div>
            {figure}
            {control}
            <p className={css.caption}>{activeFigure.caption}</p>
          </div>
        </div>
      )}
    </div>
  )
}
