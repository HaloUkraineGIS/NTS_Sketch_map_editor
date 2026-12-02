import type FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import type { Edits } from '@arcgis/core/editing/types.js'

/**
 * Підписи користувача (анотації) живуть у topoPoint як звичайні обʼєкти:
 * symbol_code = TOPO_ANNOTATION, текст — у полі annotation (String(100)),
 * привʼязка до завдання — у task_code.
 *
 * Схема сервісу (додається один раз у Portal / ArcGIS Pro):
 *   annotation — String(100), nullable
 *   task_code  — String(...), nullable (якщо потрібна привʼязка до завдання)
 */
export const ANNOTATION_SYMBOL_CODE = 'TOPO_ANNOTATION'
export const ANNOTATION_TEXT_FIELD = 'annotation'
export const ANNOTATION_TASK_FIELD = 'task_code'
export const ANNOTATION_MAX_LENGTH = 100

/** Слухач «після applyEdits»: застосунок перебудовує тексти підписів. */
let onEditsApplied: (() => void) | null = null

export function setAnnotationEditsListener(listener: (() => void) | null): void {
  onEditsApplied = listener
}

function fieldName(layer: FeatureLayer, wanted: string): string | undefined {
  return layer.fields?.find((field) => field.name.toLowerCase() === wanted.toLowerCase())?.name
}

/** Реальне імʼя поля symbol_code у шарі. */
export function annotationSymbolField(layer: FeatureLayer): string | undefined {
  return fieldName(layer, 'symbol_code')
}

/** Реальне імʼя поля annotation у шарі (регістр може відрізнятися). */
export function annotationTextField(layer: FeatureLayer): string | undefined {
  return fieldName(layer, ANNOTATION_TEXT_FIELD)
}

/** Реальне імʼя поля task_code у шарі. */
export function annotationTaskField(layer: FeatureLayer): string | undefined {
  return fieldName(layer, ANNOTATION_TASK_FIELD)
}

function stampAnnotations(
  features: Edits['addFeatures'] | Edits['updateFeatures'],
  symbolField: string,
  taskField: string,
  taskCode: string,
): void {
  if (!features) return
  const list = Array.isArray(features) ? features : features.toArray()
  for (const graphic of list) {
    const attributes = graphic.attributes as Record<string, unknown> | undefined
    if (!attributes || attributes[symbolField] !== ANNOTATION_SYMBOL_CODE) continue
    graphic.attributes = { ...attributes, [taskField]: taskCode }
  }
}

/**
 * Автозапис вибраного task_code у підписи topoPoint.
 *
 * Обгортка layer.applyEdits спрацьовує до відправки на сервер і чіпає лише
 * обʼєкти з symbol_code = TOPO_ANNOTATION: решта топо-точок лишається
 * глобальною, як і була. Порожній вибір завдання нічого не перезаписує.
 */
export function wireAnnotationTaskCode(
  layer: FeatureLayer,
  getTaskCode: () => string,
): void {
  const symbolField = annotationSymbolField(layer)
  const taskField = annotationTaskField(layer)
  if (!symbolField || !taskField) return
  const originalApplyEdits = layer.applyEdits.bind(layer)
  layer.applyEdits = (edits, options) => {
    const taskCode = String(getTaskCode() ?? '').trim()
    if (taskCode) {
      stampAnnotations(edits.addFeatures, symbolField, taskField, taskCode)
      stampAnnotations(edits.updateFeatures, symbolField, taskField, taskCode)
    }
    return originalApplyEdits(edits, options).then((result) => {
      try {
        onEditsApplied?.()
      } catch {
        /* слухач необовʼязковий */
      }
      return result
    })
  }
}
