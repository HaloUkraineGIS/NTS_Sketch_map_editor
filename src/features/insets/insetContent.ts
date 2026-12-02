import type FeatureLayer from '@arcgis/core/layers/FeatureLayer.js'
import type MapView from '@arcgis/core/views/MapView.js'
import type { LayerKey } from '../../arcgis/mapSession'

/**
 * Вміст інсет-карт LM/BM: полігони завдання, одна LM/BM-точка, Surveyed line
 * і ВСІ топо-шари. Топо-обʼєкти потрібні, бо на базових картах біля точки
 * може бракувати ситуації — користувач домальовує її схематично.
 * Evidence, task, polygonGeopoint та imsmaPolygons в інсетах зайві.
 */

/** Шари, видимі в інсетах (решта ховається — лише в цій вʼю). */
const INSET_VISIBLE_KEYS: LayerKey[] = [
  'taskPolygon',
  'taskGeopoint',
  'surveyedLine',
  'topoPoint',
  'topoLines',
  'topoPolygons',
]

/**
 * Залишає в інсеті видимими полігони завдання, топо-шари й ОДНУ точку
 * (LM або конкретну BM), решту шарів ховає. Викликати після filterLayersByTask
 * (звужує її фільтр taskGeopoint до oid точки). Інші вʼю не чіпає.
 */
export async function applyInsetContent(
  view: MapView,
  layers: Partial<Record<LayerKey, FeatureLayer>>,
  pointOid: number,
): Promise<void> {
  const jobs: Promise<unknown>[] = []
  for (const [key, layer] of Object.entries(layers)) {
    if (!layer) continue
    const keep = (INSET_VISIBLE_KEYS as string[]).includes(key)
    jobs.push((async () => {
      try {
        const layerView = await view.whenLayerView(layer)
        if (key === 'taskGeopoint' && 'filter' in layerView) {
          layerView.filter = { where: `${layer.objectIdField} = ${pointOid}` }
        }
        layerView.visible = keep
      } catch {
        /* LayerView ще нема — застосують пізніше */
      }
    })())
  }
  await Promise.all(jobs)
}
