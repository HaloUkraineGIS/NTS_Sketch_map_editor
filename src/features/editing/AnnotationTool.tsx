import { useCallback, useEffect, useRef, useState } from 'react'
import * as reactiveUtils from '@arcgis/core/core/reactiveUtils.js'
import Graphic from '@arcgis/core/Graphic.js'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer.js'
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol.js'
import type FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import type MapView from '@arcgis/core/views/MapView.js'
import type Point from '@arcgis/core/geometry/Point.js'
import type Editor from '@arcgis/core/widgets/Editor.js'
import type SketchViewModel from '@arcgis/core/widgets/Sketch/SketchViewModel.js'
import {
  ANNOTATION_MAX_LENGTH,
  ANNOTATION_SYMBOL_CODE,
  annotationSymbolField,
  annotationTaskField,
  annotationTextField,
} from '../../arcgis/annotations'
import './annotations.css'

type Props = {
  view: MapView
  layer: FeatureLayer | null
  taskCode: string
  editor: Editor | null
  /** У прихованій вкладці малювання заборонене — активний скетч скасовуємо. */
  suspended: boolean
  onError: (message: string) => void
  onSaved?: () => void
}

type Draft = { geometry: Point; text: string }

/**
 * «Додати підпис»: користувач ставить точку на карті й вводить короткий текст.
 * Обʼєкт пишеться в topoPoint з symbol_code = TOPO_ANNOTATION; на карті він
 * невидимий, а текст показує LabelClass (див. applyLibraryRenderers).
 */
export default function AnnotationTool({
  view,
  layer,
  taskCode,
  editor,
  suspended,
  onError,
  onSaved,
}: Props) {
  const [placing, setPlacing] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const sketchRef = useRef<SketchViewModel | null>(null)
  const sketchLayerRef = useRef<GraphicsLayer | null>(null)
  /** Чи є активна постановка/незавершений діалог — щоб ефект не смикав стан дарма. */
  const activeRef = useRef(false)
  /** Графіка підсвітки вибраного підпису (щоб прибрати саме її, не чіпаючи бейджі). */
  const highlightRef = useRef<Graphic[]>([])
  /** Підпис із відкритої форми Editor: поки він є, підсвітку не чистимо. */
  const editingFeatureRef = useRef<Graphic | null>(null)

  const symbolField = layer ? annotationSymbolField(layer) : undefined
  const textField = layer ? annotationTextField(layer) : undefined
  const taskField = layer ? annotationTaskField(layer) : undefined
  const available = !!layer && !!symbolField && !!textField

  function cancelPlacement() {
    activeRef.current = false
    setPlacing(false)
    try {
      sketchRef.current?.cancel()
    } catch {
      /* ignore */
    }
  }

  const clearHighlight = useCallback(() => {
    const graphics = highlightRef.current
    if (!graphics.length) return
    highlightRef.current = []
    try {
      view.graphics.removeMany(graphics)
    } catch {
      /* вʼю знищено */
    }
  }, [view])

  const highlightAnnotation = useCallback(
    (graphic: Graphic) => {
      const geometry = graphic.geometry as Point | null | undefined
      if (!geometry) return
      clearHighlight()
      // Компактне кільце на точці — лише індикатор вибору. Текст підпису
      // малюється окремою графікою (annotationLabels.ts) і не залежить від
      // редагування, тому дублювати його тут не потрібно.
      const graphics: Graphic[] = [
        new Graphic({
          geometry,
          symbol: new SimpleMarkerSymbol({
            style: 'circle',
            color: [255, 167, 38, 0.16],
            size: 10,
            outline: { color: [230, 81, 0, 1], width: 1.2 },
          }),
        }),
      ]
      try {
        view.graphics.addMany(graphics)
        highlightRef.current = graphics
      } catch {
        /* вʼю знищено */
      }
    },
    [view, clearHighlight],
  )

  // Підсвітка вибраного/редагованого підпису. Поки в Editor відкрита форма
  // підпису, кільце живе постійно: клік по карті його не знімає, доки
  // редагування не завершено. Текст підпису малює annotationLabels.ts.
  useEffect(() => {
    if (!available || !layer || !symbolField) return
    const isAnnotation = (graphic: Graphic | null | undefined) => {
      const attributes = graphic?.attributes as Record<string, unknown> | undefined
      return attributes?.[symbolField] === ANNOTATION_SYMBOL_CODE
    }

    const clickHandle = view.on('click', (event) => {
      // Під час редагування клік по карті не має приховувати підпис.
      if (editingFeatureRef.current) return
      void (async () => {
        try {
          const hit = await view.hitTest(event, { include: [layer] })
          const graphic = hit.results
            .map((result) => (result.type === 'graphic' ? result.graphic : null))
            .find((candidate): candidate is Graphic => !!candidate && isAnnotation(candidate))
          // Текст підпису малює окрема графіка (annotationLabels.ts);
          // тут — лише кільце навколо точки.
          if (graphic) highlightAnnotation(graphic)
          else clearHighlight()
        } catch {
          /* hitTest необовʼязковий */
        }
      })()
    })

    let editorHandle: { remove: () => void } | null = null
    const editorWithEvents = editor as unknown as {
      on?: (type: string, listener: (event: unknown) => void) => { remove: () => void }
    } | null
    if (editorWithEvents?.on) {
      editorHandle = editorWithEvents.on('sketch-update', (event: unknown) => {
        const detail = (event as {
          detail?: { state?: unknown; graphics?: Graphic[] }
        }).detail
        if (!detail) return
        const editing = editingFeatureRef.current
        if (editing) {
          // Форма відкрита — підсвітку не знімаємо; лише ведемо за новою
          // геометрією скетчу, поки користувач тягне точку.
          const sketchGraphic = (detail.graphics ?? [])[0]
          if (detail.state === 'cancel' || !sketchGraphic?.geometry) {
            highlightAnnotation(editing)
          } else {
            highlightAnnotation(new Graphic({ geometry: sketchGraphic.geometry }))
          }
          return
        }
        if (detail.state === 'complete' || detail.state === 'cancel') {
          clearHighlight()
          return
        }
        const graphic = (detail.graphics ?? []).find((candidate) => isAnnotation(candidate))
        if (graphic) highlightAnnotation(graphic)
      })
    }

    // Форма Editor — джерело істини: поки в ній є підпис, підсвітка живе.
    let formWatch: { remove: () => void } | null = null
    const editorViewModel = editor?.viewModel
    if (editorViewModel) {
      // 5.x має і formViewModel, і (сумісний) featureFormViewModel —
      // беремо feature з того, що заповнений.
      const asFeature = (vm: unknown): Graphic | null => {
        const candidate = (vm as { feature?: Graphic | null } | null | undefined)?.feature
        return candidate ?? null
      }
      const readFeature = () =>
        asFeature(editorViewModel.formViewModel) ??
        editorViewModel.featureFormViewModel?.feature ??
        null
      formWatch = reactiveUtils.watch(
        () => [editorViewModel.state, readFeature()] as const,
        () => {
          const feature = readFeature()
          // 'ready' = Editor вільний, форму закрито. Будь-який інший стан
          // із підписом у формі вважаємо активним редагуванням.
          if (feature && isAnnotation(feature) && editorViewModel.state !== 'ready') {
            editingFeatureRef.current = feature
            highlightAnnotation(feature)
          } else {
            editingFeatureRef.current = null
            clearHighlight()
          }
        },
        { initial: true },
      )
    }

    return () => {
      clickHandle.remove()
      editorHandle?.remove()
      formWatch?.remove()
      editingFeatureRef.current = null
    }
  }, [
    available,
    layer,
    symbolField,
    view,
    editor,
    highlightAnnotation,
    clearHighlight,
  ])

  // Вкладку приховано (друк) — гасимо малювання, підсвітку й незавершений діалог.
  // Повертаємось у редагування — відновлюємо підсвітку відкритої форми.
  useEffect(() => {
    if (!suspended) {
      if (editingFeatureRef.current) highlightAnnotation(editingFeatureRef.current)
      return
    }
    clearHighlight()
    if (!activeRef.current) return
    activeRef.current = false
    try {
      sketchRef.current?.cancel()
    } catch {
      /* ignore */
    }
    // Синхронізація UI зі станом зовнішньої системи (скетч/діалог).
    setPlacing(false)
    setDraft(null)
    setError(null)
  }, [suspended, clearHighlight, highlightAnnotation])

  useEffect(
    () => () => {
      clearHighlight()
      try {
        sketchRef.current?.cancel()
      } catch {
        /* ignore */
      }
      try {
        sketchRef.current?.destroy()
      } catch {
        /* ignore */
      }
      sketchRef.current = null
      const sketchLayer = sketchLayerRef.current
      sketchLayerRef.current = null
      if (sketchLayer) {
        try {
          view.map?.remove(sketchLayer)
        } catch {
          /* ignore */
        }
        try {
          sketchLayer.destroy()
        } catch {
          /* ignore */
        }
      }
    },
    [view, clearHighlight],
  )

  async function ensureSketch(): Promise<SketchViewModel> {
    if (sketchRef.current) return sketchRef.current
    const { default: SketchViewModel } = await import('@arcgis/core/widgets/Sketch/SketchViewModel.js')
    const sketchLayer = new GraphicsLayer({ listMode: 'hide' })
    view.map?.add(sketchLayer)
    sketchLayerRef.current = sketchLayer
    const sketch = new SketchViewModel({
      view,
      layer: sketchLayer,
      snappingOptions: { enabled: true, featureEnabled: true, selfEnabled: false },
    })
    sketch.on('create', (event) => {
      if (event.state === 'cancel') {
        activeRef.current = false
        setPlacing(false)
        return
      }
      if (event.state !== 'complete') return
      const geometry = event.graphic?.geometry as Point | null | undefined
      sketchLayer.removeAll()
      activeRef.current = !!geometry
      setPlacing(false)
      if (!geometry) return
      setDraft({ geometry, text: '' })
    })
    sketchRef.current = sketch
    return sketch
  }

  async function start() {
    setError(null)
    if (placing) {
      cancelPlacement()
      return
    }
    if (!available || !layer || !symbolField || !textField) {
      onError('У шарі topoPoint немає полів symbol_code/annotation — підписи недоступні.')
      return
    }
    if (layer.editingEnabled === false) {
      onError('Шар topoPoint недоступний для редагування з вашими правами.')
      return
    }
    try {
      editor?.cancelWorkflow()
    } catch {
      /* ignore */
    }
    try {
      const sketch = await ensureSketch()
      sketch.cancel()
      // Під час постановки точку видно: після створення вона стане невидимою
      // (лишиться тільки текст). Хрестик — звичайний курсор-орієнтир.
      sketch.pointSymbol = new SimpleMarkerSymbol({
        style: 'cross',
        color: '#d35400',
        size: 14,
        outline: { color: '#ffffff', width: 1 },
      })
      setPlacing(true)
      activeRef.current = true
      sketch.create('point')
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Не вдалося почати постановку підпису.'
      setError(message)
      onError(message)
      setPlacing(false)
    }
  }

  async function save() {
    if (!draft || !layer || !symbolField || !textField || saving) return
    const text = draft.text.trim().slice(0, ANNOTATION_MAX_LENGTH)
    if (!text) {
      setError('Введіть текст підпису.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const attributes: Record<string, unknown> = {
        [symbolField]: ANNOTATION_SYMBOL_CODE,
        [textField]: text,
      }
      const code = taskCode.trim()
      if (taskField && code) attributes[taskField] = code
      const result = await layer.applyEdits({
        addFeatures: [new Graphic({ geometry: draft.geometry, attributes })],
      })
      const first = result.addFeatureResults?.[0]
      const editError = first?.error as { message?: string } | undefined
      if (!first || editError) {
        throw new Error(editError?.message ?? 'Сервіс відхилив створення підпису.')
      }
      activeRef.current = false
      setDraft(null)
      onSaved?.()
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Не вдалося зберегти підпис.'
      setError(message)
      onError(message)
    } finally {
      setSaving(false)
    }
  }

  if (!layer) return null

  return (
    <section className="annotation-tool" aria-label="Підписи на карті">
      <button
        className={`button ${placing ? 'button-primary' : 'button-secondary'}`}
        onClick={() => void start()}
        disabled={!available || saving}
        title={available
          ? 'Поставити точку на карті й додати короткий текст (до 100 символів)'
          : 'У шарі topoPoint немає поля annotation — підписи недоступні'}
      >
        {placing ? '✕ Скасувати підпис' : '✎ Додати підпис/текст до карти'}
      </button>

      {!available && (
        <p className="annotation-hint annotation-warning">
          У шарі topoPoint немає поля <code>annotation</code> — додайте String(100) у сервісі.
        </p>
      )}
      {placing && (
        <p className="annotation-hint">Клацніть на карті, щоб поставити підпис. Esc — скасувати.</p>
      )}

      {draft && (
        <div className="annotation-dialog">
          <label htmlFor="annotation-text">Текст підпису</label>
          <textarea
            id="annotation-text"
            autoFocus
            value={draft.text}
            maxLength={ANNOTATION_MAX_LENGTH}
            placeholder="Короткий підпис (до 100 символів)"
            onChange={(event) => {
              setDraft({ ...draft, text: event.target.value })
              if (error) setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                activeRef.current = false
                setDraft(null)
              } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                void save()
              }
            }}
          />
          <div className="annotation-counter">{draft.text.length}/{ANNOTATION_MAX_LENGTH}</div>
          <div className="annotation-actions">
            <button className="button button-primary" onClick={() => void save()} disabled={saving || !draft.text.trim()}>
              {saving ? <span className="spinner" /> : 'Додати'}
            </button>
            <button
              className="button button-secondary"
              onClick={() => {
                activeRef.current = false
                setDraft(null)
              }}
              disabled={saving}
            >
              Скасувати
            </button>
          </div>
        </div>
      )}

      {error && <div className="template-error">{error}</div>}
    </section>
  )
}
