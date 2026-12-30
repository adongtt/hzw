import {
  addressRegion,
  cityCenters,
  cityLabel,
  coastalRegion,
  districtForRoute,
  districtFromAddress,
  knownCityKey,
  regionAnchor,
  type District,
} from '../static/cityCenters';
import gcoord from 'gcoord';
import { WebMercatorViewport } from '@math.gl/web-mercator';
import type { FeatureCollection, LineString, Point, Feature } from 'geojson';
import type { GeoJsonProperties } from 'geojson';
import { decodePolylineWithBBox, historicalCenters } from '@core/polyline';
import { MAPBOX_TOKEN as configuredMapboxToken } from '@core/config';
import type { RPGeometry } from '../static/run_countries';
import worldGeoJsonUrl from '../static/world.zh.json?url';
import { getMapThemeFromCurrentTheme } from '../hooks/useTheme';
import {
  CYCLING_COLOR,
  getMapTileVendorStyles,
  HIKING_COLOR,
  MAIN_COLOR,
  MAP_TILE_STYLE_DARK,
  MAP_TILE_STYLES,
  MAPBOX_TOKEN,
  NEED_FIX_MAP,
  RUN_COLOR_DARK,
  RUN_COLOR_LIGHT,
  RUN_TRAIL_COLOR,
  SWIMMING_COLOR,
  WALKING_COLOR,
} from './const';
import type { Activity } from './utils';
import { locationForRun } from './utils';

export type Coordinate = [number, number];

export interface IViewState {
  longitude?: number;
  latitude?: number;
  zoom?: number;
}

interface CachedRunGeo {
  polyline: string | null | undefined;
  coords: Coordinate[];
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  center: Coordinate | null;
  indoor: boolean;
  district?: District | null;
}

const runGeoCache = new WeakMap<Activity, CachedRunGeo>();
const EMPTY_COORDS: Coordinate[] = [];

function getRunGeo(run: Activity): CachedRunGeo {
  const cached = runGeoCache.get(run);
  if (cached && cached.polyline === run.summary_polyline) return cached;

  let coords: Coordinate[] = EMPTY_COORDS;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  if (run.summary_polyline) {
    const decoded = decodePolylineWithBBox(run.summary_polyline);
    if (decoded) {
      if (!NEED_FIX_MAP) {
        coords = decoded.coords;
        minLng = decoded.minLng;
        minLat = decoded.minLat;
        maxLng = decoded.maxLng;
        maxLat = decoded.maxLat;
      } else {
        coords = decoded.coords.map(([lng, lat]) => {
          const [tx, ty] = gcoord.transform(
            [lng, lat],
            gcoord.GCJ02,
            gcoord.WGS84
          );
          if (tx < minLng) minLng = tx;
          if (tx > maxLng) maxLng = tx;
          if (ty < minLat) minLat = ty;
          if (ty > maxLat) maxLat = ty;
          return [tx, ty] as Coordinate;
        });
      }

      if (
        coords.length === 2 &&
        coords[0][0] === coords[1][0] &&
        coords[0][1] === coords[1][1]
      ) {
        const { coordinate } = locationForRun(run);
        if (coordinate?.[0] && coordinate?.[1]) {
          coords = [coordinate, coordinate];
          minLng = maxLng = coordinate[0];
          minLat = maxLat = coordinate[1];
        }
      }
    }
  }

  const center: Coordinate | null =
    coords.length >= 2 && Number.isFinite(minLng) && Number.isFinite(minLat)
      ? [(minLng + maxLng) / 2, (minLat + maxLat) / 2]
      : null;

  const isIndoorTagged =
    run.subtype === 'indoor' || run.subtype === 'treadmill';
  const indoor = isIndoorTagged
    ? coords.length < 2 ||
      !Number.isFinite(minLng) ||
      Math.max(maxLng - minLng, maxLat - minLat) < 0.003
    : false;

  const entry: CachedRunGeo = {
    polyline: run.summary_polyline,
    coords,
    minLng,
    minLat,
    maxLng,
    maxLat,
    center,
    indoor,
  };
  runGeoCache.set(run, entry);
  return entry;
}

export const pathForRun = (run: Activity): Coordinate[] => {
  return getRunGeo(run).coords;
};

export const isIndoorActivity = (
  run: Activity,
  routePoints?: Coordinate[]
): boolean => {
  if (!routePoints) return getRunGeo(run).indoor;
  if (run.subtype !== 'indoor' && run.subtype !== 'treadmill') return false;
  if (routePoints.length < 2) return true;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < routePoints.length; i++) {
    const [x, y] = routePoints[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return true;
  return Math.max(maxX - minX, maxY - minY) < 0.003;
};

const colorForRun = (run: Activity, dark: boolean): string => {
  const dynamicRunColor = dark ? RUN_COLOR_DARK : RUN_COLOR_LIGHT;

  switch (run.type) {
    case 'Run': {
      if (run.subtype === 'trail') {
        return RUN_TRAIL_COLOR;
      }
      return dynamicRunColor;
    }
    case 'cycling':
    case 'Ride':
      return CYCLING_COLOR;
    case 'hiking':
    case 'Hike':
      return HIKING_COLOR;
    case 'walking':
    case 'Walk':
      return WALKING_COLOR;
    case 'swimming':
    case 'Swim':
      return SWIMMING_COLOR;
    default:
      return MAIN_COLOR;
  }
};

const darkFeatureCache = new WeakMap<
  Activity,
  { polyline: string | null | undefined; feature: Feature<LineString> }
>();
const lightFeatureCache = new WeakMap<
  Activity,
  { polyline: string | null | undefined; feature: Feature<LineString> }
>();

export function featureForRun(run: Activity, dark = true): Feature<LineString> {
  const cache = dark ? darkFeatureCache : lightFeatureCache;
  const cached = cache.get(run);
  if (cached && cached.polyline === run.summary_polyline) return cached.feature;

  const geo = getRunGeo(run);
  const feature: Feature<LineString> = {
    type: 'Feature',
    properties: {
      color: colorForRun(run, dark),
      indoor: geo.indoor,
    },
    geometry: {
      type: 'LineString',
      coordinates: geo.coords,
    },
  };
  cache.set(run, { polyline: run.summary_polyline, feature });
  return feature;
}

export const geoJsonForRuns = (
  runs: Activity[],
  dark = true
): FeatureCollection<LineString> => {
  const features = new Array<Feature<LineString>>(runs.length);
  for (let i = 0; i < runs.length; i++) {
    features[i] = featureForRun(runs[i], dark);
  }
  return {
    type: 'FeatureCollection',
    features,
  };
};

let worldGeoJsonPromise: Promise<FeatureCollection<RPGeometry>> | undefined;

const loadWorldGeoJson = () => {
  worldGeoJsonPromise ??= fetch(worldGeoJsonUrl).then((response) => {
    if (!response.ok) {
      throw new Error(`Failed to load world GeoJSON: ${response.status}`);
    }
    return response.json() as Promise<FeatureCollection<RPGeometry>>;
  });
  return worldGeoJsonPromise;
};

export const geoJsonForMap = async (): Promise<
  FeatureCollection<RPGeometry>
> => {
  const [{ chinaGeojson }, worldGeoJson] = await Promise.all([
    import('../static/run_countries'),
    loadWorldGeoJson(),
  ]);

  return {
    type: 'FeatureCollection',
    features: [...worldGeoJson.features, ...chinaGeojson.features] as Feature<
      RPGeometry,
      GeoJsonProperties
    >[],
  };
};

const DEG_TO_RAD = Math.PI / 180;

const distanceKm = (a: Coordinate, b: Coordinate): number => {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLng = (b[0] - a[0]) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLng = Math.sin(dLng * 0.5);
  const h =
    sinLat * sinLat +
    Math.cos(a[1] * DEG_TO_RAD) * Math.cos(b[1] * DEG_TO_RAD) * sinLng * sinLng;
  return 12742 * Math.asin(Math.sqrt(h));
};

interface ExtractedPathMeta {
  coords: Coordinate[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  center: Coordinate;
}

const featureMetaCache = new WeakMap<
  Feature<LineString>,
  ExtractedPathMeta | null
>();

function getFeatureMeta(f: Feature<LineString>): ExtractedPathMeta | null {
  const cached = featureMetaCache.get(f);
  if (cached !== undefined) return cached;

  const raw = f.geometry.coordinates as Coordinate[];
  if (!raw.length) {
    featureMetaCache.set(f, null);
    return null;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let hasInvalid = false;

  for (let i = 0; i < raw.length; i++) {
    const [x, y] = raw[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      hasInvalid = true;
      continue;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    featureMetaCache.set(f, null);
    return null;
  }

  const coords = hasInvalid
    ? raw.filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
    : raw;

  const meta: ExtractedPathMeta = {
    coords,
    minX,
    maxX,
    minY,
    maxY,
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
  };
  featureMetaCache.set(f, meta);
  return meta;
}

const extractRunPaths = (geoData: FeatureCollection<LineString>) => {
  const metas: ExtractedPathMeta[] = [];
  const centers: Coordinate[] = [];

  for (let i = 0; i < geoData.features.length; i++) {
    const meta = getFeatureMeta(geoData.features[i]);
    if (!meta) continue;
    metas.push(meta);
    centers.push(meta.center);
  }
  return { metas, centers };
};

interface RunCluster {
  center: Coordinate;
  indices: number[];
}

// Group into metro-scale clusters so 1-2 stray runs cannot zoom out the whole view,
// while places with meaningful running volume are all included.
const selectOverviewClusters = (centers: Coordinate[]): RunCluster[] => {
  const clusters: RunCluster[] = [];
  for (let i = 0; i < centers.length; i++) {
    const c = centers[i];
    let cluster: RunCluster | undefined;
    for (let k = 0; k < clusters.length; k++) {
      if (distanceKm(clusters[k].center, c) <= 30) {
        cluster = clusters[k];
        break;
      }
    }
    if (cluster) {
      cluster.indices.push(i);
      const n = cluster.indices.length;
      cluster.center = [
        (cluster.center[0] * (n - 1) + c[0]) / n,
        (cluster.center[1] * (n - 1) + c[1]) / n,
      ];
    } else {
      clusters.push({ center: c, indices: [i] });
    }
  }

  const minCount = Math.max(5, Math.ceil(centers.length * 0.03));
  const kept = clusters.filter((cl) => cl.indices.length >= minCount);
  return kept.length
    ? kept
    : clusters.sort((a, b) => b.indices.length - a.indices.length).slice(0, 1);
};

export const overviewClustersForGeoData = (
  geoData: FeatureCollection<LineString>
): FeatureCollection<Point> => {
  const { centers } = extractRunPaths(geoData);
  if (centers.length < 2) return { type: 'FeatureCollection', features: [] };
  const selected = selectOverviewClusters(centers);
  if (selected.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: selected.map((cl) => ({
      type: 'Feature',
      properties: { count: cl.indices.length },
      geometry: { type: 'Point', coordinates: cl.center },
    })),
  };
};

const STREET_OR_LOCAL_RE =
  /(路|街|道|巷|号|村|街道|小区|社区|大厦|广场|公园|中心|丁目|線|タワー)$/;
const EXPLICIT_CITY_RE = /(市|自治州|特别行政区)$/;
const JAPAN_METRO_RE = /(都|府)(\/|$)/;
const ADMIN_DISTRICT_RE = /(区|县|旗)$/;
const PROVINCE_RE = /(省|自治区)$/;

const locationFields = [
  'city',
  'city_district',
  'suburb',
  'region',
  'municipality',
  'district',
  'county',
  'town',
  'province',
  'state',
  'country',
] as const;

function splitLocation(loc: string): string[] {
  const text = loc.trim();
  let parts: string[];
  if (text.startsWith('{')) {
    // 兼容 JSON 和旧记录里的 Python 字典字符串，不执行输入内容。
    let fields: Record<string, unknown>;
    try {
      fields = JSON.parse(text);
    } catch {
      fields = {};
      const field = /'([a-z_]+)'\s*:\s*'([^']*)'/g;
      let match: RegExpExecArray | null;
      while ((match = field.exec(text)) !== null) {
        fields[match[1]] = match[2];
      }
    }
    parts = locationFields
      .map((key) => fields[key])
      .filter((value): value is string => typeof value === 'string');
  } else {
    parts = text.split(/[,，]/);
  }
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== '' && !/^(none|null|undefined)$/i.test(part));
}

function namedCityKey(parts: string[]): string {
  // 先取明确的行政地名，再尝试简称。未知的城市仍可按原名分组。
  const full = parts.find((part) => EXPLICIT_CITY_RE.test(part));
  if (full) return knownCityKey(full) || full;
  for (const part of parts) {
    const known = knownCityKey(part);
    if (known) return known;
  }
  return '';
}

interface CityResolutionContext {
  source: Activity[];
  districtToCity: Map<string, string>;
  anchors: Map<string, Coordinate>;
  explicitKeyCache: Map<string, string>;
}

let cityContextCache: CityResolutionContext | null = null;

const resolveExplicitCityKey = (
  loc: string,
  districtToCity: Map<string, string>,
  cache: Map<string, string>
): string => {
  if (!loc) return '';
  const cached = cache.get(loc);
  if (cached !== undefined) return cached;

  const segs = splitLocation(loc);
  let key = namedCityKey(segs);

  if (!key) {
    const prov = segs.find((s) => PROVINCE_RE.test(s)) || '';
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (ADMIN_DISTRICT_RE.test(s) && !STREET_OR_LOCAL_RE.test(s)) {
        const mapped = districtToCity.get(`${prov}:${s}`);
        if (mapped) {
          key = mapped;
          break;
        }
      }
    }
  }

  if (!key) {
    const metro = segs.find((s) => JAPAN_METRO_RE.test(s));
    if (metro) {
      key = metro.split('/')[0].trim();
    }
  }

  if (!key && segs.includes('日本')) {
    key = segs.find((s) => s.endsWith('町')) || '';
  }

  cache.set(loc, key);
  return key;
};

const medianCenter = (points: Coordinate[]): Coordinate => {
  const xs = points.map((p) => p[0]).sort((a, b) => a - b);
  const ys = points.map((p) => p[1]).sort((a, b) => a - b);
  const m = points.length >> 1;
  return [
    points.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2,
    points.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2,
  ];
};

const getCityResolutionContext = (
  allActivities: Activity[]
): CityResolutionContext => {
  if (cityContextCache?.source === allActivities) return cityContextCache;

  // Pass 1: learn unambiguous (province:district) -> city mappings from full OSM strings
  const districtToCity = new Map<string, string>();
  for (let i = 0; i < allActivities.length; i++) {
    const loc = allActivities[i].location_country || '';
    if (!loc) continue;
    const segs = splitLocation(loc);
    const city = namedCityKey(segs);
    if (!city) continue;
    const prov = segs.find((s) => PROVINCE_RE.test(s)) || '';
    for (let j = 0; j < segs.length; j++) {
      const s = segs[j];
      if (ADMIN_DISTRICT_RE.test(s) && !STREET_OR_LOCAL_RE.test(s)) {
        const k = `${prov}:${s}`;
        const previous = districtToCity.get(k);
        districtToCity.set(
          k,
          previous === undefined || previous === city ? city : ''
        );
      }
    }
  }

  // Prefer a median of local outdoor routes over a generic city center.
  const explicitKeyCache = new Map<string, string>();
  const outdoorByCity = new Map<string, Coordinate[]>();

  for (let i = 0; i < allActivities.length; i++) {
    const r = allActivities[i];
    if (r.subtype === 'indoor' || r.subtype === 'treadmill') continue;
    const center =
      (!NEED_FIX_MAP && historicalCenters.get(r)) || getRunGeo(r).center;
    const key = resolveExplicitCityKey(
      r.location_country || '',
      districtToCity,
      explicitKeyCache
    );
    if (!center || !key) continue;
    const reference = cityCenters.get(key);
    if (reference && distanceKm(center, reference) > 60) continue;
    let list = outdoorByCity.get(key);
    if (!list) {
      list = [];
      outdoorByCity.set(key, list);
    }
    list.push(center);
  }

  const anchors = new Map<string, Coordinate>();
  for (const [key, list] of outdoorByCity) {
    anchors.set(key, medianCenter(list));
  }

  cityContextCache = {
    source: allActivities,
    districtToCity,
    anchors,
    explicitKeyCache,
  };
  return cityContextCache;
};

const findNearestCityKey = (
  coord: Coordinate | null,
  anchors: ReadonlyMap<string, Coordinate>
): string => {
  if (
    !coord ||
    !Number.isFinite(coord[0]) ||
    !Number.isFinite(coord[1]) ||
    Math.abs(coord[0]) > 180 ||
    Math.abs(coord[1]) > 90
  ) {
    return '';
  }

  let bestKey = '';
  let bestDist = Infinity;
  const search = (centers: ReadonlyMap<string, Coordinate>, radius: number) => {
    for (const [key, center] of centers) {
      // 一度纬差约 111 公里，先跳过明显超出搜索范围的城市。
      const minKm = Math.abs(center[1] - coord[1]) * 111;
      if (minKm > radius || minKm >= bestDist) continue;
      const d = distanceKm(coord, center);
      if (d <= radius && d < bestDist) {
        bestDist = d;
        bestKey = key;
      }
    }
  };
  // 首次到访的城市可能紧邻历史城市。比较两者距离，等距时保留历史城市。
  search(anchors, 60);
  search(cityCenters, 50);
  return bestKey;
};

const resolveCityKeyForRun = (
  run: Activity,
  coord: Coordinate | null,
  ctx: CityResolutionContext
): string => {
  const loc = run.location_country || '';
  const explicit = resolveExplicitCityKey(
    loc,
    ctx.districtToCity,
    ctx.explicitKeyCache
  );
  if (explicit) return explicit;

  const nearest = findNearestCityKey(coord, ctx.anchors);
  if (nearest) return nearest;

  if (!loc) return '';
  const segs = splitLocation(loc);
  const adminFallback = segs.find(
    (s) => /(区|县|旗|町|郡|県|府)$/.test(s) && !STREET_OR_LOCAL_RE.test(s)
  );
  if (adminFallback) return adminFallback;
  const nonStreet = segs.find(
    (s) =>
      !STREET_OR_LOCAL_RE.test(s) &&
      !/^\d[\d-]*$/.test(s) &&
      !/^(中国|日本)$/.test(s)
  );
  return nonStreet || '';
};

const formatCityLabel = (key: string): string => {
  return cityLabel(key) || '地方';
};

export interface CityClusterGroup {
  center: Coordinate;
  city: string;
  districtCode?: string;
  districtName?: string;
  parentName?: string;
  firstVisit: string;
  runs: Activity[];
  trackRuns: Activity[];
  view: IViewState;
}

const getMapContainerEl = (): HTMLElement | null => {
  if (typeof document === 'undefined') return null;
  return document.querySelector(
    '#map-container .maplibregl-map, #map-container .mapboxgl-map'
  ) as HTMLElement | null;
};

export const groupRunsByCityAnchor = (
  runs: Activity[],
  allActivities: Activity[]
): CityClusterGroup[] => {
  const ctx = getCityResolutionContext(allActivities);
  // Resolve each activity before considering proximity. A reused polyline
  // must never rename an entire cluster or displace another city's routes.
  const groups = new Map<string, Omit<CityClusterGroup, 'view'>>();
  const unnamed: Omit<CityClusterGroup, 'view'>[] = [];
  for (const run of runs) {
    const geo = getRunGeo(run);
    const gps = geo.center;
    // 部分历史记录只有预存的中心坐标。可用它识别城市，但不生成虚假轨迹。
    const location =
      gps ?? (NEED_FIX_MAP ? null : (historicalCenters.get(run) ?? null));
    if (geo.district === undefined) {
      geo.district = districtForRoute(location, geo.coords) ?? null;
    }
    const spatial = geo.district ?? undefined;
    const parts = splitLocation(run.location_country || '');
    const region =
      addressRegion(parts) || (!spatial ? coastalRegion(location) : '');
    const named = districtFromAddress(parts, spatial);
    // 同一次跨区活动只计一次。优先采用轨迹多数点，缺少轨迹时使用地址。
    // 明确写有港澳或境外国家的记录不回退到邻近的内地城市。
    const regionConflict = !!region && !!spatial && spatial.province !== region;
    const writtenCity = namedCityKey(parts);
    const cityRef = cityCenters.get(writtenCity);
    const reused = !!(
      spatial &&
      location &&
      cityRef &&
      !/^81|^82|^MY-|^SG$/.test(spatial.code) &&
      spatial.parent !== writtenCity &&
      spatial.name !== writtenCity &&
      distanceKm(location, cityRef) > 60
    );
    const district = regionConflict || reused ? named : (spatial ?? named);
    const fallbackKey = district
      ? ''
      : region || resolveCityKeyForRun(run, location, ctx);
    const key = district ? 'district:' + district.code : fallbackKey;
    const cityCenter = cityCenters.get(fallbackKey);
    const reference =
      district?.center ?? ctx.anchors.get(fallbackKey) ?? cityCenter;
    const center =
      region && !district
        ? (location ?? regionAnchor(region))
        : (reference ?? location);
    if (!center) continue;

    let group = key
      ? groups.get(key)
      : unnamed.find((other) => distanceKm(other.center, center) <= 30);
    if (!group) {
      group = {
        city: district?.label ?? formatCityLabel(fallbackKey),
        ...(district
          ? {
              districtCode: district.code,
              districtName: district.name,
              parentName: district.parent,
            }
          : {}),
        center,
        firstVisit: run.start_date_local,
        runs: [],
        trackRuns: [],
      };
      if (key) groups.set(key, group);
      else unnamed.push(group);
    }
    if (run.start_date_local < group.firstVisit)
      group.firstVisit = run.start_date_local;
    group.runs.push(run);
    // Count distance even when the route is missing or belongs elsewhere.
    // Never translate an unrelated route onto the city's coordinates.
    if (gps) {
      // 区县边界已匹配的轨迹不再受距离市中心 60 公里的限制。
      const valid = district
        ? spatial
          ? spatial.code === district.code
          : distanceKm(gps, district.center) <= 60
        : !!region ||
          !reference ||
          distanceKm(gps, reference) <= 60 ||
          (cityCenter && distanceKm(gps, cityCenter) <= 60);
      if (valid) group.trackRuns.push(run);
    }
  }

  return [...groups.values(), ...unnamed]
    .map((group) => {
      // Keep lifetime anchors for city resolution and route validation, but
      // place the marker (and connecting line) using the selected outdoor runs.
      const selectedCenters = group.trackRuns
        .filter(
          (run) => run.subtype !== 'indoor' && run.subtype !== 'treadmill'
        )
        .map((run) => getRunGeo(run).center)
        .filter((center): center is Coordinate => center !== null);
      const center = selectedCenters.length
        ? medianCenter(selectedCenters)
        : group.center;

      return {
        ...group,
        center,
        view: group.trackRuns.length
          ? fitMapView(geoJsonForRuns(group.trackRuns), !!group.districtCode)
          : { longitude: center[0], latitude: center[1], zoom: 10 },
      };
    })
    .sort((a, b) => b.runs.length - a.runs.length);
};

export const getBoundsForGeoData = (
  geoData: FeatureCollection<LineString>
): IViewState => fitMapView(geoData, false);

const fitMapView = (
  geoData: FeatureCollection<LineString>,
  includeAll: boolean
): IViewState => {
  const { metas, centers } = extractRunPaths(geoData);
  if (!centers.length) {
    return { longitude: 20, latitude: 20, zoom: 3 };
  }

  const container = getMapContainerEl();
  const width = container?.clientWidth || 800;
  const height = container?.clientHeight || 600;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  let maxZoom = 17.5;
  const padding = 80;

  if (metas.length > 1 && !includeAll) {
    const selected = selectOverviewClusters(centers);
    for (let c = 0; c < selected.length; c++) {
      const indices = selected[c].indices;
      for (let k = 0; k < indices.length; k++) {
        const m = metas[indices[k]];
        if (m.minX < minLng) minLng = m.minX;
        if (m.maxX > maxLng) maxLng = m.maxX;
        if (m.minY < minLat) minLat = m.minY;
        if (m.maxY > maxLat) maxLat = m.maxY;
      }
    }
    maxZoom = 13;
  } else {
    // 区县视图内的轨迹已做过边界校验，把远离主城区的少量轨迹一并纳入。
    for (const m of metas) {
      minLng = Math.min(minLng, m.minX);
      maxLng = Math.max(maxLng, m.maxX);
      minLat = Math.min(minLat, m.minY);
      maxLat = Math.max(maxLat, m.maxY);
    }
    if (metas.length > 1) maxZoom = 13;
  }

  if (minLng === maxLng && minLat === maxLat) {
    return {
      longitude: minLng,
      latitude: minLat,
      zoom: metas.length > 1 ? 13 : 15,
    };
  }

  const cornersLongLat: [Coordinate, Coordinate] = [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
  const viewState = new WebMercatorViewport({
    width,
    height,
  }).fitBounds(cornersLongLat, { padding, maxZoom });
  const { longitude, latitude, zoom } = viewState;
  return { longitude, latitude, zoom };
};

export const getMapStyle = (
  vendor: string,
  styleName: string,
  token: string
) => {
  const styles = getMapTileVendorStyles(vendor);
  if (!styles) return MAP_TILE_STYLES.mapcn['osm-bright'];
  const style = styles[styleName] ?? Object.values(styles)[0];
  if (vendor === 'mapbox' && style.startsWith('mapbox://styles/')) {
    const id = style.slice('mapbox://styles/'.length);
    const accessToken = token || configuredMapboxToken || MAPBOX_TOKEN;
    return `https://api.mapbox.com/styles/v1/${id}?access_token=${encodeURIComponent(accessToken)}`;
  }
  if (vendor === 'maptiler' || vendor === 'stadiamaps') {
    return style + encodeURIComponent(token);
  }
  return style;
};

export const isTouchDevice = () => {
  if (typeof window === 'undefined') return false;
  return (
    'ontouchstart' in window ||
    navigator.maxTouchPoints > 0 ||
    window.innerWidth <= 768
  );
};

export const getMapTheme = (): string => {
  if (typeof window === 'undefined') return MAP_TILE_STYLE_DARK;

  const dataTheme = document.documentElement.getAttribute('data-theme') as
    'light' | 'dark' | null;
  const savedTheme = localStorage.getItem('theme') as 'light' | 'dark' | null;

  if (dataTheme) {
    return getMapThemeFromCurrentTheme(dataTheme);
  }
  if (savedTheme) {
    return getMapThemeFromCurrentTheme(savedTheme);
  }
  return getMapThemeFromCurrentTheme('dark');
};
