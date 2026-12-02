/** Вибір підкладу для вкладки редагування (чисті константи — без SDK, можна статично імпортувати). */
export const BASEMAP_OPTIONS = [
  { id: 'hybrid', label: 'Imagery Hybrid' },
  { id: 'osm', label: 'OpenStreetMap' },
  { id: 'topo-vector', label: 'Topographic' },
] as const

export type BasemapId = (typeof BASEMAP_OPTIONS)[number]['id']

/** Підклад інсет-карт LM/BM: окрім звичайних, можна взагалі без підкладу. */
export const INSET_BASEMAP_OPTIONS = [
  { id: 'none', label: 'Без базової карти' },
  ...BASEMAP_OPTIONS,
] as const

export type InsetBasemapId = (typeof INSET_BASEMAP_OPTIONS)[number]['id']

/** Стартовий підклад редагування (детерміновано замість авторського з WebMap). */
export const DEFAULT_BASEMAP_ID: BasemapId = 'topo-vector'

/** Інсети LM/BM за замовчуванням без підкладу — лише топо-обʼєкти користувача. */
export const DEFAULT_INSET_BASEMAP_ID: InsetBasemapId = 'none'
