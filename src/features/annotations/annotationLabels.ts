import Graphic from '@arcgis/core/Graphic.js'
import TextSymbol from '@arcgis/core/symbols/TextSymbol.js'
import type FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import type MapView from '@arcgis/core/views/MapView.js'
import {
  ANNOTATION_SYMBOL_CODE,
  annotationSymbolField,
  annotationTaskField,
  annotationTextField,
} from '../../arcgis/annotations'
import type { EvidenceLibrary } from '../symbols/library'

/**
 * Підписи користувача (topoPoint + annotation) малюються як графіка, а не
 * через LabelClass шару. Причина: під час редагування Editor ховає label
 * вибраного обʼєкта, і текст зникає. Графіка живе незалежно від редагування,
 * тому під час редагування та після нього текст стоїть в одному й тому ж
 * місці — лівим краєм рівно на точці.
 */

/** Графіка підписів, додана застосунком у конкретний view (щоб прибрати лише її). */
const labelsByView = new WeakMap<MapView, Graphic[]>()

function sqlLiteral(value: unknown): string {
  return `'${String(value).replaceAll("'", "''")}'`
}

/** WHERE для видимих підписів поточного завдання або null, якщо полів немає. */
export function annotationLabelWhere(layer: FeatureLayer, taskCode: string): string | null {
  const symbolField = annotationSymbolField(layer)
  const textField = annotationTextField(layer)
  if (!symbolField || !textField) return null
  const parts = [
    `${symbolField} = '${ANNOTATION_SYMBOL_CODE}'`,
    `${textField} IS NOT NULL`,
    `${textField} <> ''`,
  ]
  const taskField = annotationTaskField(layer)
  const code = String(taskCode ?? '').trim()
  // Підписи без завдання лишаються глобальними — як у фільтрі taskFilter.
  if (taskField && code) parts.push(`(${taskField} = ${sqlLiteral(code)} OR ${taskField} IS NULL)`)
  return parts.join(' AND ')
}

function clearView(view: MapView): void {
  const previous = labelsByView.get(view)
  if (!previous?.length) return
  labelsByView.delete(view)
  try {
    view.graphics.removeMany(previous)
  } catch {
    /* вʼю знищено */
  }
}

/**
 * Перебудовує текстові підписи у вказаних view. Один і той самий TextSymbol
 * для редагування й друку: чорний текст без halo, лівий край на точці,
 * вертикально по центру рядка.
 */
export async function rebuildAnnotationLabels(
  views: MapView[],
  layer: FeatureLayer | null,
  library: EvidenceLibrary | null,
  taskCode: string,
): Promise<void> {
  for (const view of views) clearView(view)
  if (!layer) return
  const where = annotationLabelWhere(layer, taskCode)
  const textField = annotationTextField(layer)
  if (!where || !textField) return

  const labelSymbol = library?.symbols.find(
    (symbol) => symbol.labelField && symbol.layers?.includes('topoPoint'),
  )
  const style = labelSymbol?.label ?? {}
  const result = await layer.queryFeatures({
    where,
    outFields: [textField],
    returnGeometry: true,
    num: 2000,
  }).catch(() => null)

  const graphics: Graphic[] = []
  for (const feature of result?.features ?? []) {
    const attributes = feature.attributes as Record<string, unknown>
    const text = String(attributes[textField] ?? '')
    if (!feature.geometry || !text) continue
    graphics.push(
      new Graphic({
        geometry: feature.geometry,
        symbol: new TextSymbol({
          text,
          color: style.color ?? '#000000',
          font: { size: style.size ?? 8, family: 'Arial', weight: 'normal' },
          horizontalAlignment: 'left',
          verticalAlignment: 'middle',
          xoffset: 0,
          yoffset: 0,
        }),
      }),
    )
  }
  if (!graphics.length) return

  for (const view of views) {
    try {
      const clones = graphics.map((graphic) => graphic.clone())
      view.graphics.addMany(clones)
      labelsByView.set(view, clones)
    } catch {
      /* вʼю знищено */
    }
  }
}
