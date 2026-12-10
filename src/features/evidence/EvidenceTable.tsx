import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import * as reactiveUtils from '@arcgis/core/core/reactiveUtils.js'
import type Point from '@arcgis/core/geometry/Point.js'
import type FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import type MapView from '@arcgis/core/views/MapView.js'
import { EVIDENCE_ANGLE_FIELD, EVIDENCE_DESCR_MAX, EVIDENCE_HIDDEN_CODE, loadEvidenceLibrary, type EvidenceLibrary } from '../symbols/library'
import {
  getEvidenceWhere,
  queryEvidenceRows,
  saveEvidenceRow,
  type EvidenceRow,
} from './evidenceData'
import SymbolSearch from './SymbolSearch'
import { symbolDisplayName } from './symbolDisplay'
import './evidence.css'

type Props = {
  view: MapView
  layer: FeatureLayer
  taskCode: string
  onSaved: () => void
}

type Draft = { symbol_code: string; symbol_angle: string; legend_decr: string }

type SortKey = 'symbol' | 'angle' | 'descr' | 'category' | 'type' | 'x' | 'y' | 'evidence'
type SortDir = 'asc' | 'desc'
type SortState = { key: SortKey; dir: SortDir }

/** Порожньо — без повороту; інакше число 1–360 (0 — північ, за годинниковою). */
function parseAngle(raw: string): { ok: true; value: number | null } | { ok: false } {
  const text = raw.trim().replace(',', '.')
  if (text === '') return { ok: true, value: null }
  const value = Number(text)
  if (!Number.isFinite(value) || value < 1 || value > 360) return { ok: false }
  return { ok: true, value }
}

const TABLE_MIN_HEIGHT = 132
const TABLE_MAX_HEIGHT = 600
const TABLE_DEFAULT_HEIGHT = 248

function categoryLabel(value: string): string {
  if (value === '1') return 'Direct'
  if (value === '2') return 'Indirect'
  return value || '—'
}

/** Українська форма для кількості записів: 1 запис, 2 записи, 5 записів. */
function recordsLabel(count: number): string {
  const tail10 = count % 10
  const tail100 = count % 100
  if (tail10 === 1 && tail100 !== 11) return `${count} запис`
  if (tail10 >= 2 && tail10 <= 4 && (tail100 < 12 || tail100 > 14)) return `${count} записи`
  return `${count} записів`
}

export default function EvidenceTable({ view, layer, taskCode, onSaved }: Props) {
  const [library, setLibrary] = useState<EvidenceLibrary | null>(null)
  const [total, setTotal] = useState(0)
  const [rows, setRows] = useState<EvidenceRow[]>([])
  const [truncated, setTruncated] = useState(false)
  const [sort, setSort] = useState<SortState | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [tableHeight, setTableHeight] = useState(TABLE_DEFAULT_HEIGHT)
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [savingFid, setSavingFid] = useState<number | null>(null)
  const [rowError, setRowError] = useState<Record<number, string>>({})
  const [selectedFid, setSelectedFid] = useState<number | null>(null)
  const highlightRef = useRef<{ remove(): void } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null)
  // Дзеркало для колбека карти (клік-хендлер підписується один раз).
  const selectedRef = useRef<number | null>(null)
  selectedRef.current = selectedFid
  const pendingScrollRef = useRef<number | null>(null)

  const highlightFid = useCallback(
    async (fid: number) => {
      try {
        const layerView = await view.whenLayerView(layer)
        highlightRef.current?.remove()
        highlightRef.current = (
          layerView as unknown as { highlight: (id: number) => { remove(): void } }
        ).highlight(fid)
      } catch {
        /* підсвітка необовʼязкова */
      }
    },
    [view, layer],
  )

  const scrollToRow = useCallback((fid: number) => {
    scrollRef.current?.querySelector(`[data-fid="${fid}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [])

  /** Вибір кліком по точці на карті: підсвітка + розгорнута таблиця + прокрутка. */
  const revealFromMap = useCallback(
    async (fid: number) => {
      if (selectedRef.current === fid) {
        scrollToRow(fid)
        return
      }
      setCollapsed(false)
      setSelectedFid(fid)
      await highlightFid(fid)
      // Усі рядки завантажені одним списком; pendingScrollRef повторно
      // прокрутить після оновлення rows, якщо рядок ще не в DOM.
      pendingScrollRef.current = fid
      scrollToRow(fid)
    },
    [highlightFid, scrollToRow],
  )

  useEffect(() => {
    setDrafts({})
    setRowError({})
    setSelectedFid(null)
    setSort(null)
    pendingScrollRef.current = null
    highlightRef.current?.remove()
    highlightRef.current = null
  }, [taskCode])

  useEffect(() => {
    let alive = true
    loadEvidenceLibrary().then((lib) => {
      if (alive) setLibrary(lib)
    })
    return () => {
      alive = false
    }
  }, [])

  const loadRows = useCallback(async () => {
    if (!taskCode) {
      setRows([])
      setTotal(0)
      setTruncated(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await queryEvidenceRows(view, layer)
      setRows(result.rows)
      setTotal(result.total)
      setTruncated(result.truncated)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не вдалося завантажити таблицю.')
    } finally {
      setLoading(false)
    }
  }, [view, layer, taskCode])

  useEffect(() => {
    void loadRows()
  }, [loadRows])

  // Таблиця сама стежить за фільтром шару: task змінили будь-де — дані оновились.
  useEffect(() => {
    let alive = true
    let watchHandle: { remove(): void } | undefined
    void view.whenLayerView(layer).then((layerView) => {
      if (!alive) return
      watchHandle = reactiveUtils.watch(
        () =>
          (layerView as unknown as { filter?: { where?: string } | null }).filter?.where ?? '',
        () => {
          void loadRows()
        },
      )
    })
    return () => {
      alive = false
      watchHandle?.remove()
    }
  }, [view, layer, loadRows])

  // Зовнішні правки (карта/Editor) — оновлюємо сторінку.
  useEffect(() => {
    const handle = layer.on('edits', () => {
      void loadRows()
    })
    return () => handle.remove()
  }, [layer, loadRows])

  // Клік по точці evidence на карті — вибрати її рядок у таблиці.
  // Порожній клік вибір не скидає (для цього є кнопка Clear).
  useEffect(() => {
    const normalizeUrl = (url?: string | null) =>
      String(url ?? '').split('?')[0].replace(/\/+$/, '').toLowerCase()

    /** HitTest може віддати шар у result.layer, graphic.layer або graphic.sourceLayer. */
    const sameLayer = (candidate: unknown) => {
      if (!candidate || typeof candidate !== 'object') return false
      if (candidate === layer) return true
      const value = candidate as { id?: string; uid?: string; url?: string }
      if (value.id && layer.id && value.id === layer.id) return true
      if (value.uid && layer.uid && value.uid === layer.uid) return true
      const candidateUrl = normalizeUrl(value.url)
      return !!candidateUrl && candidateUrl === normalizeUrl(layer.url)
    }

    /** ObjectID може прийти числом або рядком; поле — з різним регістром. */
    const fidFromAttributes = (attributes: Record<string, unknown> | undefined) => {
      if (!attributes) return null
      const keys = [layer.objectIdField, 'OBJECTID', 'objectid', 'ObjectID', 'FID', 'fid']
      for (const key of keys) {
        if (!key) continue
        const raw = attributes[key]
        if (raw == null || raw === '') continue
        const value = typeof raw === 'number' ? raw : Number(raw)
        if (Number.isFinite(value)) return value
      }
      return null
    }

    const handle = view.on('click', (event) => {
      void (async () => {
        try {
          const response = await view.hitTest({ x: event.x, y: event.y })
          let sawEvidence = false
          for (const result of response.results) {
            const graphic = (result as { graphic?: { layer?: unknown; sourceLayer?: unknown; attributes?: Record<string, unknown> } }).graphic
            const candidate = (result as { layer?: unknown }).layer ?? graphic?.layer ?? graphic?.sourceLayer
            if (!sameLayer(candidate)) continue
            sawEvidence = true
            const fid = fidFromAttributes(graphic?.attributes)
            if (fid != null) {
              await revealFromMap(fid)
              return
            }
          }
          // Шар у hitTest є, але OID не прочитався — не робимо зайвих запитів.
          if (sawEvidence) return
        } catch {
          /* hitTest необовʼязковий: нижче пробуємо прямий запит */
        }

        // Резервний шлях: hitTest міг не повернути шар (наприклад, LayerView
        // призупинений або ще перестворюється). Шукаємо точку в невеликому
        // екранному боксі з ТИМ САМИМ view-local фільтром завдання.
        try {
          const where = await getEvidenceWhere(view, layer)
          const buffer = 5
          const topLeft = view.toMap({ x: event.x - buffer, y: event.y - buffer })
          const bottomRight = view.toMap({ x: event.x + buffer, y: event.y + buffer })
          if (!topLeft || !bottomRight) return
          const { default: Extent } = await import('@arcgis/core/geometry/Extent.js')
          const extent = new Extent({
            xmin: Math.min(topLeft.x, bottomRight.x),
            ymin: Math.min(topLeft.y, bottomRight.y),
            xmax: Math.max(topLeft.x, bottomRight.x),
            ymax: Math.max(topLeft.y, bottomRight.y),
            spatialReference: view.spatialReference,
          })
          const result = await layer.queryFeatures({
            geometry: extent,
            spatialRelationship: 'intersects',
            where,
            outFields: [layer.objectIdField],
            returnGeometry: false,
            num: 1,
          })
          const fid = fidFromAttributes(result.features[0]?.attributes as Record<string, unknown> | undefined)
          if (fid != null) await revealFromMap(fid)
        } catch {
          /* резервний пошук необовʼязковий */
        }
      })()
    })
    return () => handle.remove()
  }, [view, layer, revealFromMap])

  // Після стрибка на сторінку з карти — прокрутити таблицю до рядка.
  useEffect(() => {
    const fid = pendingScrollRef.current
    if (fid == null) return
    pendingScrollRef.current = null
    scrollToRow(fid)
  }, [rows, scrollToRow])

  useEffect(
    () => () => {
      highlightRef.current?.remove()
      highlightRef.current = null
    },
    [],
  )

  function onResizeStart(event: React.MouseEvent) {
    event.preventDefault()
    dragRef.current = { startY: event.clientY, startHeight: tableHeight }
    document.body.style.userSelect = 'none'
    const onMove = (moveEvent: MouseEvent) => {
      const drag = dragRef.current
      if (!drag) return
      setTableHeight(
        Math.min(TABLE_MAX_HEIGHT, Math.max(TABLE_MIN_HEIGHT, drag.startHeight + (drag.startY - moveEvent.clientY))),
      )
    }
    const onUp = () => {
      dragRef.current = null
      document.body.style.userSelect = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  async function selectRow(fid: number) {
    if (selectedFid === fid) {
      clearSelection()
      return
    }
    setSelectedFid(fid)
    await highlightFid(fid)
  }

  function clearSelection() {
    setSelectedFid(null)
    highlightRef.current?.remove()
    highlightRef.current = null
  }

  async function zoomToSelected() {
    if (selectedFid == null) return
    try {
      const result = await layer.queryFeatures({
        objectIds: [selectedFid],
        outFields: [],
        returnGeometry: true,
      })
      const geometry = result.features[0]?.geometry
      if (!geometry) {
        setError('Не знайдено геометрію вибраного об’єкта.')
        return
      }
      await view.goTo({ center: geometry as Point })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не вдалося наблизити карту.')
    }
  }

  function startEdit(row: EvidenceRow) {
    setRowError((prev) => {
      const next = { ...prev }
      delete next[row.fid]
      return next
    })
    setDrafts((prev) => ({
      ...prev,
      [row.fid]: { symbol_code: row.symbol_code, symbol_angle: row.symbol_angle, legend_decr: row.legend_decr },
    }))
  }

  function cancelEdit(fid: number) {
    setDrafts((prev) => {
      const next = { ...prev }
      delete next[fid]
      return next
    })
    setRowError((prev) => {
      const next = { ...prev }
      delete next[fid]
      return next
    })
  }

  async function saveRow(row: EvidenceRow) {
    const draft = drafts[row.fid]
    if (!draft) return
    const angle = parseAngle(draft.symbol_angle)
    if (!angle.ok) {
      setRowError((prev) => ({
        ...prev,
        [row.fid]: 'Кут — число від 1 до 360 або порожньо (без повороту).',
      }))
      return
    }
    if (draft.symbol_code === row.symbol_code && draft.legend_decr === row.legend_decr && draft.symbol_angle === row.symbol_angle) {
      cancelEdit(row.fid)
      return
    }
    setSavingFid(row.fid)
    try {
      await saveEvidenceRow(layer, row.fid, {
        symbol_code: draft.symbol_code,
        symbol_angle: angle.value,
        legend_decr: draft.legend_decr.slice(0, EVIDENCE_DESCR_MAX),
      })
      cancelEdit(row.fid)
      await loadRows()
      onSaved()
    } catch (err) {
      setRowError((prev) => ({
        ...prev,
        [row.fid]: err instanceof Error ? err.message : 'Не вдалося зберегти.',
      }))
    } finally {
      setSavingFid(null)
    }
  }

  // Випадайка показує лише точкові знаки, дозволені для шару evidence.
  const evidenceSymbols = (library?.symbols ?? []).filter(
    (symbol) => (symbol.geometry ?? 'point') === 'point' && (symbol.layers ?? []).includes('evidence'),
  )
  // Колонки symbol_angle може не бути в старому сервісі — тоді лише перегляд.
  const angleEditable = (layer.fields ?? []).some(
    (field) => field.name.toLowerCase() === EVIDENCE_ANGLE_FIELD,
  )

  const toggleSort = (key: SortKey) => {
    setSort((prev) => (
      prev?.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: 'asc' }
    ))
  }
  const ariaSort = (key: SortKey): 'ascending' | 'descending' | 'none' => (
    sort?.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
  )

  const sortedRows = useMemo(() => {
    if (!sort) return rows
    const dir = sort.dir === 'asc' ? 1 : -1
    const value = (row: EvidenceRow): string => {
      switch (sort.key) {
        case 'symbol':
          return symbolDisplayName(library, row.symbol_code) || row.symbol_code
        case 'angle':
          return row.symbol_angle
        case 'descr':
          return row.legend_decr
        case 'category':
          return categoryLabel(row.category)
        case 'type':
          return row.type_name
        case 'x':
          return row.coord_x
        case 'y':
          return row.coord_y
        case 'evidence':
          return row.evidence
        default:
          return ''
      }
    }
    const numeric = sort.key === 'angle' || sort.key === 'x' || sort.key === 'y'
    return [...rows].sort((left, right) => {
      const a = value(left)
      const b = value(right)
      const aEmpty = a.trim() === ''
      const bEmpty = b.trim() === ''
      // Порожні значення завжди внизу, незалежно від напрямку.
      if (aEmpty || bEmpty) return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1
      if (numeric) {
        const na = Number(a.replace(',', '.'))
        const nb = Number(b.replace(',', '.'))
        if (Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * dir
      }
      return a.localeCompare(b, 'uk', { numeric: true, sensitivity: 'base' }) * dir
    })
  }, [rows, sort, library])

  return (
    <section
      className={`evidence-table${collapsed ? ' collapsed' : ''}`}
      aria-label="Таблиця evidence"
      style={collapsed ? undefined : { height: tableHeight }}
    >
      <div
        className="table-resizer"
        title="Тягнути для зміни висоти таблиці"
        onMouseDown={onResizeStart}
      />
      <header className="evidence-table-head">
        <button
          className="collapse-button"
          aria-label={collapsed ? 'Розгорнути таблицю' : 'Згорнути таблицю'}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? '▲' : '▼'}
        </button>
        <strong>EVIDENCE</strong>
        <span className="evidence-count">
          {loading
            ? 'Завантаження…'
            : total === 0
              ? 'Немає записів'
              : truncated
                ? `показано ${rows.length} з ${recordsLabel(total)}`
                : recordsLabel(total)}
        </span>
        <span className="evidence-pager">
          <button
            className="header-button"
            title="Зблизити карту до вибраного об’єкта"
            disabled={selectedFid == null}
            onClick={() => void zoomToSelected()}
          >
            Zoom to
          </button>
          <button
            className="header-button"
            title="Зняти виділення рядків"
            disabled={selectedFid == null}
            onClick={clearSelection}
          >
            Clear
          </button>
          <button aria-label="Оновити" disabled={loading} onClick={() => void loadRows()}>
            ↻
          </button>
        </span>
      </header>
      {error && <div className="evidence-error">{error}</div>}
      <div className="evidence-scroll" ref={scrollRef}>
        <table>
          <thead>
            <tr>
              <th className="col-actions" />
              <th className="col-symbol" aria-sort={ariaSort('symbol')}>
                <SortHeader label="Умовний знак" active={sort?.key === 'symbol'} dir={sort?.dir} onClick={() => toggleSort('symbol')} />
              </th>
              <th className="col-angle" aria-sort={ariaSort('angle')}>
                <SortHeader label="Кут,°" active={sort?.key === 'angle'} dir={sort?.dir} onClick={() => toggleSort('angle')} />
              </th>
              <th className="col-descr" aria-sort={ariaSort('descr')}>
                <SortHeader label="Підпис в легенді" active={sort?.key === 'descr'} dir={sort?.dir} onClick={() => toggleSort('descr')} />
              </th>
              <th className="col-category" aria-sort={ariaSort('category')}>
                <SortHeader label="Категорія" active={sort?.key === 'category'} dir={sort?.dir} onClick={() => toggleSort('category')} />
              </th>
              <th className="col-type" aria-sort={ariaSort('type')}>
                <SortHeader label="Тип точки" active={sort?.key === 'type'} dir={sort?.dir} onClick={() => toggleSort('type')} />
              </th>
              <th className="col-x" aria-sort={ariaSort('x')}>
                <SortHeader label="X" active={sort?.key === 'x'} dir={sort?.dir} onClick={() => toggleSort('x')} />
              </th>
              <th className="col-y" aria-sort={ariaSort('y')}>
                <SortHeader label="Y" active={sort?.key === 'y'} dir={sort?.dir} onClick={() => toggleSort('y')} />
              </th>
              <th className="col-evidence" aria-sort={ariaSort('evidence')}>
                <SortHeader label="Опис доказу" active={sort?.key === 'evidence'} dir={sort?.dir} onClick={() => toggleSort('evidence')} />
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => {
              const draft = drafts[row.fid]
              const editing = !!draft
              const unknownCode =
                row.symbol_code && !library?.symbols.some((s) => s.code === row.symbol_code)
                  ? row.symbol_code
                  : null
              return (
                <tr
                  key={row.fid}
                  data-fid={row.fid}
                  className={`${editing ? 'editing' : ''}${selectedFid === row.fid ? ' selected' : ''}`}
                  onClick={() => void selectRow(row.fid)}
                >
                  <td className="col-actions" onClick={(event) => event.stopPropagation()}>
                    {editing ? (
                      <>
                        <button
                          className="icon-action primary"
                          title="Зберегти"
                          aria-label="Зберегти"
                          disabled={savingFid === row.fid}
                          onClick={() => void saveRow(row)}
                        >
                          {savingFid === row.fid ? '…' : <CheckGlyph />}
                        </button>
                        <button
                          className="icon-action"
                          title="Скасувати"
                          aria-label="Скасувати"
                          onClick={() => cancelEdit(row.fid)}
                        >
                          <CrossGlyph />
                        </button>
                      </>
                    ) : (
                      <button
                        className="icon-action"
                        title="Редагувати"
                        aria-label="Редагувати"
                        onClick={() => startEdit(row)}
                      >
                        <EditGlyph />
                      </button>
                    )}
                    {rowError[row.fid] && <small className="row-error">{rowError[row.fid]}</small>}
                  </td>
                  <td
                    className="col-symbol"
                    onClick={editing ? (event) => event.stopPropagation() : undefined}
                  >
                    {editing ? (
                      <span className="symbol-edit">
                        <SymbolPreview library={library} code={draft.symbol_code} />
                        <SymbolSearch
                          library={library}
                          symbols={evidenceSymbols}
                          value={draft.symbol_code}
                          unknownCode={unknownCode}
                          onChange={(code) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [row.fid]: { ...draft, symbol_code: code },
                            }))
                          }
                        />
                      </span>
                    ) : (
                      <span className="symbol-view">
                        <SymbolPreview library={library} code={row.symbol_code} />
                        <span className={row.symbol_code === EVIDENCE_HIDDEN_CODE ? 'symbol-code-hidden' : undefined} title={symbolDisplayName(library, row.symbol_code)}>{symbolDisplayName(library, row.symbol_code)}</span>
                      </span>
                    )}
                  </td>
                  <td
                    className="col-angle"
                    title={angleEditable ? 'Кут повороту знака: порожньо — без повороту, 1–360 (0 — північ, за годинниковою)' : 'Поля symbol_angle нема в сервісі'}
                    onClick={editing ? (event) => event.stopPropagation() : undefined}
                  >
                    {editing && angleEditable ? (
                      <input
                        value={draft.symbol_angle}
                        onChange={(event) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [row.fid]: { ...draft, symbol_angle: event.target.value },
                          }))
                        }
                        placeholder="—"
                        inputMode="decimal"
                        aria-label="Кут повороту знака в градусах"
                      />
                    ) : (
                      <span>{row.symbol_angle || '—'}</span>
                    )}
                  </td>
                  <td
                    className="col-descr"
                    onClick={editing ? (event) => event.stopPropagation() : undefined}
                  >
                    {editing ? (
                      <span className="descr-edit">
                        <input
                          value={draft.legend_decr}
                          maxLength={EVIDENCE_DESCR_MAX}
                          placeholder="Підпис до легенди…"
                          onChange={(event) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [row.fid]: {
                                ...draft,
                                legend_decr: event.target.value.slice(0, EVIDENCE_DESCR_MAX),
                              },
                            }))
                          }
                        />
                        <small>
                          {draft.legend_decr.length}/{EVIDENCE_DESCR_MAX}
                        </small>
                      </span>
                    ) : (
                      <span className="descr-view">{row.legend_decr || '—'}</span>
                    )}
                  </td>
                  <td className="col-category">{categoryLabel(row.category)}</td>
                  <td className="col-type">{row.type_name || '—'}</td>
                  <td className="col-x">{row.coord_x || '—'}</td>
                  <td className="col-y">{row.coord_y || '—'}</td>
                  <td className="col-evidence" title={row.evidence || undefined}>
                    <span className="cell-clip">{row.evidence || '—'}</span>
                  </td>
                </tr>
              )
            })}
            {!loading && rows.length === 0 && !error && (
              <tr>
                <td colSpan={8} className="empty-row">
                  {taskCode
                    ? 'Немає об’єктів evidence для цього завдання.'
                    : 'Оберіть завдання, щоб побачити evidence.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function SortHeader({
  label,
  active,
  dir,
  onClick,
}: {
  label: string
  active: boolean
  dir?: 'asc' | 'desc'
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className={`sort-header${active ? ' active' : ''}`}
      onClick={onClick}
      title={`Сортувати за: ${label}`}
    >
      <span>{label}</span>
      <span className="sort-arrow" aria-hidden="true">{active ? (dir === 'asc' ? '▲' : '▼') : '↕'}</span>
    </button>
  )
}

function SymbolPreview({ library, code }: { library: EvidenceLibrary | null; code: string }) {
  const symbol = library?.symbols.find((s) => s.code === code)
  if (!symbol) return <span className="symbol-dot" aria-hidden="true" />
  if (symbol.hidden) return <span className="symbol-ghost" title={symbol.name} aria-hidden="true" />
  if (!symbol.svg) return <span className="symbol-dot" aria-hidden="true" />
  return (
    <img
      className="symbol-img"
      src={`${import.meta.env.BASE_URL}${symbol.svg}`}
      alt={symbol.name}
      title={symbol.name}
    />
  )
}

function EditGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m14 5 5 5M4 20l4.2-.8L19 8.4a2.1 2.1 0 0 0-3-3L5.2 16.2 4 20Z" />
      <path d="M13 20h7" />
    </svg>
  )
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 13 4 4L19 7" />
    </svg>
  )
}

function CrossGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  )
}
