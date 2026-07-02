import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  computed,
  signal,
} from '@angular/core';
import * as L from 'leaflet';

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface FireParticle extends LatLngPoint {
  id: string;
  generation: number;
}

export interface FireSimulationState {
  origin: LatLngPoint | null;
  active: FireParticle[];
  burned: FireParticle[];
  seenKeys: Set<string>;
  created: number;
  tick: number;
}

export interface FireModelParameters {
  ignitionPotential: number;
  baseSpreadMeters: number;
  windSpeedKmh: number;
  windDirectionDeg: number;
  humidityPercent: number;
  temperatureCelsius: number;
  fuelLoad: number;
  slopeGradePercent: number;
  slopeAspectDeg: number;
  containmentPercent: number;
  spottingChancePercent: number;
  variabilityPercent: number;
}

export interface ExpansionOptions extends FireModelParameters {
  maxParticles: number;
  maxNewPerTick: number;
}

export interface ModelMetricSnapshot {
  headRateMeters: number;
  flankRateMeters: number;
  backingRateMeters: number;
  ignitionProbabilityPercent: number;
  containmentFactor: number;
}

interface ParameterControl {
  key: keyof FireModelParameters;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  description: string;
}

interface SpreadEvaluation {
  probability: number;
  distanceMeters: number;
  windFactor: number;
  humidityFactor: number;
  fuelFactor: number;
  slopeFactor: number;
  containmentFactor: number;
}

export interface ElevationGrid {
  bounds: { south: number; north: number; west: number; east: number };
  width: number;
  height: number;
  elevMin: number;
  elevMax: number;
  elev:   number[];   // metros s.n.m.
  slope:  number[];   // pendiente en %
  aspect: number[];   // dirección cuesta arriba, grados CW desde Norte
}

function gridIdx(grid: ElevationGrid, point: LatLngPoint): number {
  const { bounds: { south, north, west, east }, width, height } = grid;
  const row = Math.max(0, Math.min(height - 1,
    Math.floor(((north - point.lat) / (north - south)) * height)));
  const col = Math.max(0, Math.min(width - 1,
    Math.floor(((point.lng - west) / (east - west)) * width)));
  return row * width + col;
}

export function getElevationAt(grid: ElevationGrid, point: LatLngPoint): number {
  return grid.elev[gridIdx(grid, point)];
}

export function getSlopeAt(grid: ElevationGrid, point: LatLngPoint): number {
  return grid.slope[gridIdx(grid, point)];
}

export function getAspectAt(grid: ElevationGrid, point: LatLngPoint): number {
  return grid.aspect[gridIdx(grid, point)];
}

// Área unificada: TIF descargado cubre todo el recuadro (incluye extensión Este)
// SO (-65.15, -21.83) · NO (-65.15, -21.27) · NE (-64.805, -21.27) · SE (-64.805, -21.83)
// Centro: lat=-21.55, lng=-64.978
export const SAMA_CENTER: LatLngPoint = { lat: -21.55, lng: -64.978 };

export const TERRAIN_BOUNDS = {
  south: -21.83,
  north: -21.27,
  west:  -65.15,
  east:  -64.805,
} as const;
export const DEFAULT_MODEL_PARAMETERS: FireModelParameters = {
  ignitionPotential: 5,
  baseSpreadMeters: 220,
  windSpeedKmh: 18,
  windDirectionDeg: 245,
  humidityPercent: 34,
  temperatureCelsius: 20,
  fuelLoad: 6.5,
  slopeGradePercent: 18,
  slopeAspectDeg: 80,
  containmentPercent: 0,
  spottingChancePercent: 6,
  variabilityPercent: 34,
};
export const DEFAULT_EXPANSION_OPTIONS: ExpansionOptions = {
  ...DEFAULT_MODEL_PARAMETERS,
  maxParticles: 1200,
  maxNewPerTick: 54,
};

// Solo variables climáticas — el resto se deduce en deriveFromClimate()
const PARAMETER_CONTROLS: ParameterControl[] = [
  {
    key: 'temperatureCelsius',
    label: 'Temperatura',
    unit: '°C',
    min: 5,
    max: 50,
    step: 1,
    description: 'Temperatura ambiente. ≥ 30°C activa la regla 30-30-30.',
  },
  {
    key: 'windSpeedKmh',
    label: 'Velocidad del viento',
    unit: 'km/h',
    min: 0,
    max: 80,
    step: 1,
    description: 'Intensidad del viento que impulsa el frente de fuego.',
  },
  {
    key: 'windDirectionDeg',
    label: 'Direccion del viento',
    unit: 'deg',
    min: 0,
    max: 359,
    step: 1,
    description: 'Rumbo (CW desde Norte) hacia donde sopla el viento.',
  },
  {
    key: 'humidityPercent',
    label: 'Humedad relativa',
    unit: '%',
    min: 5,
    max: 95,
    step: 1,
    description: 'Controla la aridez del ambiente y la disponibilidad de combustible.',
  },
];

const EARTH_RADIUS_METERS = 6371000;
const FIRE_CELL_RADIUS_METERS = 85;
const FIRE_CELL_AREA_HECTARES =
  (Math.PI * FIRE_CELL_RADIUS_METERS * FIRE_CELL_RADIUS_METERS) / 10000;

@Component({
  selector: 'app-root',
  imports: [],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements AfterViewInit, OnDestroy {
  @ViewChild('map', { static: true })
  private readonly mapContainer?: ElementRef<HTMLDivElement>;

  protected readonly parameterControls = PARAMETER_CONTROLS;
  protected readonly modelParameters = signal<FireModelParameters>({
    ...DEFAULT_MODEL_PARAMETERS,
    ...deriveFromClimate(
      DEFAULT_MODEL_PARAMETERS.windSpeedKmh,
      DEFAULT_MODEL_PARAMETERS.humidityPercent,
      DEFAULT_MODEL_PARAMETERS.temperatureCelsius,
    ),
  });
  protected readonly derivedParams = computed(() => {
    const p = this.modelParameters();
    return {
      ignitionPotential:     p.ignitionPotential,
      baseSpreadMeters:      Math.round(p.baseSpreadMeters),
      fuelLoad:              p.fuelLoad,
      spottingChancePercent: p.spottingChancePercent,
      variabilityPercent:    Math.round(p.variabilityPercent),
    };
  });

  /** Regla 30-30-30: las tres condiciones de peligro extremo de incendio. */
  protected readonly rule303030 = computed(() => {
    const p = this.modelParameters();
    const temp = p.temperatureCelsius >= 30;
    const hum  = p.humidityPercent    <= 30;
    const wind = p.windSpeedKmh       >= 30;
    return { temp, hum, wind, all: temp && hum && wind };
  });
  protected readonly isRunning = signal(false);
  protected readonly hasOrigin = signal(false);
  protected readonly speedMs = signal(420);
  protected readonly activeCount = signal(0);
  protected readonly burnedCount = signal(0);
  protected readonly totalCells = signal(0);
  protected readonly originText = signal('Sin punto inicial');
  protected readonly statusText = signal('Esperando foco inicial');
  protected readonly speedLabel = computed(() => `${this.speedMs()} ms`);
  protected readonly estimatedArea = computed(() =>
    (this.totalCells() * FIRE_CELL_AREA_HECTARES).toFixed(1),
  );
  protected readonly terrainLoaded = signal(false);
  protected readonly showVisualizaciones = signal(false);
  protected readonly originElevation = signal<number | null>(null);
  protected readonly originSlope     = signal<number | null>(null);
  protected readonly originAspect    = signal<number | null>(null);

  protected readonly originElevText = computed(() => {
    const e = this.originElevation();
    return e !== null ? `${Math.round(e)} m s.n.m.` : null;
  });
  protected readonly originTerrainText = computed(() => {
    const s = this.originSlope();
    const a = this.originAspect();
    if (s === null || a === null) return null;
    const dirs = ['N','NE','E','SE','S','SO','O','NO'];
    const dir  = dirs[Math.round(a / 45) % 8];
    return `${s.toFixed(1)} %  ·  ${dir} (${Math.round(a)}°)`;
  });

  protected readonly modelMetrics = computed(() => {
    const params = this.modelParameters();
    const s = this.originSlope();
    const a = this.originAspect();
    if (s !== null && a !== null) {
      return calculateModelMetrics({ ...params, slopeGradePercent: s, slopeAspectDeg: a });
    }
    return calculateModelMetrics(params);
  });
  protected readonly spreadRatio = computed(() => {
    const metrics = this.modelMetrics();
    return (metrics.headRateMeters / Math.max(metrics.backingRateMeters, 1)).toFixed(1);
  });

  /** Marcas de la brújula — calculadas una sola vez, no reactivas. */
  protected readonly compassTicks = (() => {
    const cx = 100, cy = 100;
    return Array.from({ length: 24 }, (_, i) => {
      const deg = i * 15;
      const isMajor  = i % 6 === 0;
      const isMedium = i % 3 === 0 && !isMajor;
      const r0 = isMajor ? 69 : isMedium ? 77 : 83;
      const rad = (deg - 90) * Math.PI / 180;
      return {
        x1: +(cx + Math.cos(rad) * r0).toFixed(1),
        y1: +(cy + Math.sin(rad) * r0).toFixed(1),
        x2: +(cx + Math.cos(rad) * 91).toFixed(1),
        y2: +(cy + Math.sin(rad) * 91).toFixed(1),
        isMajor, isMedium,
      };
    });
  })();

  /** Posición del punto activo sobre el aro exterior de la brújula. */
  protected readonly windDot = computed(() => {
    const rad = (this.modelParameters().windDirectionDeg - 90) * Math.PI / 180;
    return {
      cx: +(100 + Math.cos(rad) * 91).toFixed(1),
      cy: +(100 + Math.sin(rad) * 91).toFixed(1),
    };
  });

  /** Etiqueta de 16 rumbos para la dirección del viento. */
  protected readonly windDirLabel = computed(() => {
    const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE',
                  'S','SSO','SO','OSO','O','ONO','NO','NNO'];
    return dirs[Math.round(this.modelParameters().windDirectionDeg / 22.5) % 16];
  });

  private compassDrag = false;

  compassDown(event: PointerEvent): void {
    this.compassDrag = true;
    (event.currentTarget as SVGElement).setPointerCapture(event.pointerId);
    this.applyCompassAngle(event);
  }

  compassMove(event: PointerEvent): void {
    if (this.compassDrag) this.applyCompassAngle(event);
  }

  compassUp(): void { this.compassDrag = false; }

  /** Valores pre-calculados para el SVG de sección transversal de la pendiente. */
  protected readonly slopeVisual = computed(() => {
    const g   = Math.max(0, this.originSlope() ?? 0);
    const gs  = Math.min(g, 70);                    // clamp a 70 % para visualización
    const sx  = 28, gy = 80, run = 148, arcR = 30;
    const rise     = +(run * (gs / 100) * 0.78).toFixed(1);
    const x2       = sx + run;
    const y2       = +(gy - rise).toFixed(1);
    const angRad   = Math.atan(gs / 100);
    const angDeg   = +(angRad * 180 / Math.PI).toFixed(1);
    const arcX     = +(sx + arcR * Math.cos(angRad)).toFixed(1);
    const arcY     = +(gy  - arcR * Math.sin(angRad)).toFixed(1);
    const arcPath  = `M ${sx + arcR},${gy} A ${arcR},${arcR},0,0,0,${arcX},${arcY}`;
    const polyPts  = `${sx},${gy} ${x2},${y2} ${x2},100 ${sx},100`;
    return { grade: g, x2, y2, gy, sx, angDeg, arcPath, polyPts };
  });

  /** Posición del punto activo en el mini-compass de aspecto. */
  protected readonly slopeAspectDot = computed(() => {
    const rad = ((this.originAspect() ?? 0) - 90) * Math.PI / 180;
    return {
      cx: +(50 + Math.cos(rad) * 37).toFixed(1),
      cy: +(50 + Math.sin(rad) * 37).toFixed(1),
    };
  });

  /** Rumbo de 16 puntos para el aspecto (dirección cuesta arriba). */
  protected readonly slopeAspectLabel = computed(() => {
    const a = this.originAspect();
    if (a === null) return '–';
    const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE',
                  'S','SSO','SO','OSO','O','ONO','NO','NNO'];
    return dirs[Math.round(a / 22.5) % 16];
  });

  private applyCompassAngle(event: PointerEvent): void {
    const rect = (event.currentTarget as SVGElement).getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width  / 2);
    const dy = event.clientY - (rect.top  + rect.height / 2);
    let deg = Math.round(Math.atan2(dx, -dy) * 180 / Math.PI);
    if (deg < 0) deg += 360;
    this.setModelParameter('windDirectionDeg', deg);
  }

  private map?: L.Map;
  private osmLayer?: L.TileLayer;
  private fireLayer?: L.LayerGroup;
  private timerId?: ReturnType<typeof setInterval>;
  private simulationState = createEmptyFireState();
  private elevationGrid?: ElevationGrid;

  constructor(private readonly zone: NgZone) {}

  ngAfterViewInit(): void {
    const mapElement = this.mapContainer?.nativeElement;

    if (!mapElement || !this.canUseLeaflet()) {
      return;
    }

    this.zone.runOutsideAngular(() => {
      this.map = L.map(mapElement, {
        attributionControl: true,
        zoomControl: false,
      }).setView([SAMA_CENTER.lat, SAMA_CENTER.lng], 11);

      L.control.zoom({ position: 'bottomright' }).addTo(this.map);
      this.osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 18,
      });
      this.osmLayer.addTo(this.map);

      const { south, north, west, east } = TERRAIN_BOUNDS;
      L.rectangle(
        [[south, west], [north, east]],
        {
          color: '#34d399',
          weight: 2,
          opacity: 0.85,
          fillColor: '#6ee7b7',
          fillOpacity: 0.07,
          interactive: false,
        },
      ).addTo(this.map);

      this.fireLayer = L.layerGroup().addTo(this.map);
      this.map.on('click', (event: L.LeafletMouseEvent) => {
        this.zone.run(() => this.startSimulationAt(event.latlng));
      });

      setTimeout(() => this.map?.invalidateSize(), 0);
      this.loadTerrainLayer();
    });
  }

  ngOnDestroy(): void {
    this.stopTimer();
    this.map?.off();
    this.map?.remove();
  }

  startSimulationAt(point: LatLngPoint): void {
    if (!withinTerrainBounds(point)) {
      this.statusText.set('Selecciona un punto dentro del area de simulacion');
      return;
    }
    this.stopTimer();
    this.simulationState = createInitialFireState(point);
    this.isRunning.set(true);
    const eg = this.elevationGrid;
    this.originElevation.set(eg ? getElevationAt(eg, point) : null);
    this.originSlope.set(eg ? getSlopeAt(eg, point) : null);
    this.originAspect.set(eg ? getAspectAt(eg, point) : null);
    this.syncStats('Propagacion activa');
    this.renderFire();
    this.startTimer();
  }

  toggleSimulation(): void {
    if (!this.hasOrigin()) {
      this.statusText.set('Selecciona un punto en el mapa');
      return;
    }

    if (this.isRunning()) {
      this.isRunning.set(false);
      this.stopTimer();
      this.syncStats('Simulacion pausada');
      return;
    }

    this.isRunning.set(true);
    this.syncStats('Propagacion activa');
    this.startTimer();
  }

  resetSimulation(): void {
    this.stopTimer();
    this.isRunning.set(false);
    this.simulationState = resetFireState();
    this.originElevation.set(null);
    this.originSlope.set(null);
    this.originAspect.set(null);
    this.fireLayer?.clearLayers();
    this.syncStats('Esperando foco inicial');
  }

  setSpeed(value: number): void {
    this.speedMs.set(clamp(Math.round(value), 120, 900));

    if (this.isRunning()) {
      this.startTimer();
    }
  }

  setModelParameter(key: keyof FireModelParameters, value: number): void {
    const control = PARAMETER_CONTROLS.find((item) => item.key === key);

    if (!control) {
      return;
    }

    const nextValue = clamp(value, control.min, control.max);
    this.modelParameters.update((params) => {
      const wind = key === 'windSpeedKmh'       ? nextValue : params.windSpeedKmh;
      const hum  = key === 'humidityPercent'    ? nextValue : params.humidityPercent;
      const temp = key === 'temperatureCelsius' ? nextValue : params.temperatureCelsius;
      return { ...params, [key]: nextValue, ...deriveFromClimate(wind, hum, temp) };
    });
  }

  parameterValue(key: keyof FireModelParameters): number {
    return this.modelParameters()[key];
  }

  formatParameterValue(key: keyof FireModelParameters): string {
    const value = this.parameterValue(key);
    if (key === 'fuelLoad' || key === 'ignitionPotential') return value.toFixed(1);
    return Math.round(value).toString();
  }

  climateCardClass(key: keyof FireModelParameters): string {
    const map: Partial<Record<keyof FireModelParameters, string>> = {
      temperatureCelsius: 'border-orange-500/20 bg-orange-950/20',
      windSpeedKmh:       'border-sky-500/20 bg-sky-950/20',
      windDirectionDeg:   'border-indigo-500/20 bg-indigo-950/20',
      humidityPercent:    'border-cyan-500/20 bg-cyan-950/20',
    };
    return map[key] ?? 'border-stone-800 bg-stone-900/40';
  }

  climateIconClass(key: keyof FireModelParameters): string {
    const map: Partial<Record<keyof FireModelParameters, string>> = {
      temperatureCelsius: 'bg-orange-500/15 text-orange-400',
      windSpeedKmh:       'bg-sky-500/15 text-sky-400',
      windDirectionDeg:   'bg-indigo-500/15 text-indigo-400',
      humidityPercent:    'bg-cyan-500/15 text-cyan-400',
    };
    return map[key] ?? 'bg-stone-800 text-stone-400';
  }

  climateValueClass(key: keyof FireModelParameters): string {
    const map: Partial<Record<keyof FireModelParameters, string>> = {
      temperatureCelsius: 'bg-orange-500/10 text-orange-300',
      windSpeedKmh:       'bg-sky-500/10 text-sky-300',
      windDirectionDeg:   'bg-indigo-500/10 text-indigo-300',
      humidityPercent:    'bg-cyan-500/10 text-cyan-300',
    };
    return map[key] ?? 'bg-stone-800 text-stone-300';
  }

  private loadTerrainLayer(): void {
    fetch('relieve_elev.json')
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status} al cargar relieve_elev.json`);
        return r.json() as Promise<ElevationGrid>;
      })
      .then((grid) => {
        this.elevationGrid = grid;
        this.zone.run(() => this.terrainLoaded.set(true));

        const { south, north, west, east } = TERRAIN_BOUNDS;
        const terrainLayer = L.imageOverlay(
          'relieve.png',
          [[south, west], [north, east]],
          { opacity: 0.85, zIndex: 1, interactive: false },
        );

        L.control.layers(
          { 'Mapa OSM': this.osmLayer!, 'Relieve DEM': terrainLayer },
          {},
          { position: 'bottomleft', collapsed: false },
        ).addTo(this.map!);

        terrainLayer.addTo(this.map!);
      })
      .catch((err: unknown) => {
        console.error('[Terreno] No se pudo cargar el DEM:', err);
      });
  }

  private startTimer(): void {
    this.stopTimer();

    if (!this.hasOrigin()) {
      return;
    }

    this.timerId = setInterval(() => this.advanceFire(), this.speedMs());
  }

  private stopTimer(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = undefined;
    }
  }

  private advanceFire(): void {
    this.simulationState = expandFireFront(
      this.simulationState,
      {
        ...DEFAULT_EXPANSION_OPTIONS,
        ...this.modelParameters(),
      },
      Math.random,
      this.elevationGrid,
    );

    this.renderFire();

    if (this.simulationState.active.length === 0) {
      this.isRunning.set(false);
      this.stopTimer();
      this.syncStats(
        this.simulationState.created >= DEFAULT_EXPANSION_OPTIONS.maxParticles
          ? 'Limite de analisis alcanzado'
          : 'Propagacion detenida',
      );
      return;
    }

    this.syncStats('Propagacion activa');
  }

  private renderFire(): void {
    if (!this.fireLayer) {
      return;
    }

    this.fireLayer.clearLayers();

    for (const particle of this.simulationState.burned) {
      L.circle([particle.lat, particle.lng], {
        radius: FIRE_CELL_RADIUS_METERS,
        stroke: false,
        fillColor: '#1f2937',
        fillOpacity: 0.34,
        className: 'fire-cell',
      }).addTo(this.fireLayer);
    }

    for (const particle of this.simulationState.active) {
      L.circle([particle.lat, particle.lng], {
        radius: FIRE_CELL_RADIUS_METERS * 1.65,
        stroke: false,
        fillColor: '#dc2626',
        fillOpacity: 0.28,
        className: 'fire-cell',
      }).addTo(this.fireLayer);

      L.circle([particle.lat, particle.lng], {
        radius: FIRE_CELL_RADIUS_METERS * 0.72,
        color: '#fde68a',
        weight: 1,
        opacity: 0.75,
        fillColor: '#f97316',
        fillOpacity: 0.92,
        className: 'fire-cell',
      }).addTo(this.fireLayer);
    }
  }

  private syncStats(message?: string): void {
    const { origin, active, burned } = this.simulationState;

    this.hasOrigin.set(Boolean(origin));
    this.activeCount.set(active.length);
    this.burnedCount.set(burned.length);
    this.totalCells.set(active.length + burned.length);

    if (origin) {
      this.originText.set(`${origin.lat.toFixed(4)}, ${origin.lng.toFixed(4)}`);
    } else {
      this.originText.set('Sin punto inicial');
    }

    if (message) {
      this.statusText.set(message);
    }
  }

  private canUseLeaflet(): boolean {
    return typeof window !== 'undefined' && 'ResizeObserver' in window;
  }
}

export function createEmptyFireState(): FireSimulationState {
  return {
    origin: null,
    active: [],
    burned: [],
    seenKeys: new Set<string>(),
    created: 0,
    tick: 0,
  };
}

export function resetFireState(): FireSimulationState {
  return createEmptyFireState();
}

export function createInitialFireState(origin: LatLngPoint): FireSimulationState {
  const firstParticle = createFireParticle(origin, 0, 1);
  return {
    origin: { lat: origin.lat, lng: origin.lng },
    active: [firstParticle],
    burned: [],
    seenKeys: new Set([fireGridKey(firstParticle)]),
    created: 1,
    tick: 0,
  };
}

function withinTerrainBounds(point: LatLngPoint): boolean {
  return (
    point.lat >= TERRAIN_BOUNDS.south &&
    point.lat <= TERRAIN_BOUNDS.north &&
    point.lng >= TERRAIN_BOUNDS.west  &&
    point.lng <= TERRAIN_BOUNDS.east
  );
}

export function expandFireFront(
  state: FireSimulationState,
  options: ExpansionOptions,
  random: () => number = Math.random,
  elevationGrid?: ElevationGrid,
): FireSimulationState {
  if (!state.origin || state.active.length === 0) {
    return {
      ...state,
      active: [],
      burned: [...state.burned, ...state.active],
      seenKeys: new Set(state.seenKeys),
      tick: state.tick + 1,
    };
  }

  const seenKeys = new Set(state.seenKeys);
  const burned = [...state.burned, ...state.active];
  const nextActive: FireParticle[] = [];
  const maxNew = Math.min(options.maxNewPerTick, options.maxParticles - state.created);
  const attemptsLimit = Math.max(maxNew * 12, options.ignitionPotential * 18);
  let attempts = 0;

  while (nextActive.length < maxNew && attempts < attemptsLimit) {
    attempts += 1;

    const source = state.active[Math.floor(random() * state.active.length)] ?? state.active[0];
    const isSpotting = random() * 100 < options.spottingChancePercent;
    const angle = isSpotting ? spottingBearing(options, random) : random() * Math.PI * 2;

    let spreadParams: FireModelParameters = options;
    if (elevationGrid) {
      spreadParams = {
        ...options,
        slopeGradePercent: getSlopeAt(elevationGrid, source),
        slopeAspectDeg:    getAspectAt(elevationGrid, source),
      };
    }

    const evaluation = evaluateSpread(angle, spreadParams, random());

    if (random() > evaluation.probability) {
      continue;
    }

    const spottingMultiplier = isSpotting ? 2.2 + random() * 3.2 : 1;
    const point = movePoint(source, evaluation.distanceMeters * spottingMultiplier, angle);

    if (!withinTerrainBounds(point)) {
      continue;
    }

    const key = fireGridKey(point);

    if (seenKeys.has(key)) {
      continue;
    }

    seenKeys.add(key);
    nextActive.push(
      createFireParticle(point, source.generation + 1, state.created + nextActive.length + 1),
    );
  }

  return {
    origin: { ...state.origin },
    active: nextActive,
    burned,
    seenKeys,
    created: state.created + nextActive.length,
    tick: state.tick + 1,
  };
}

export function calculateModelMetrics(parameters: FireModelParameters): ModelMetricSnapshot {
  const head = evaluateSpread(toRadians(parameters.windDirectionDeg), parameters, 0.5);
  const flank = evaluateSpread(toRadians(parameters.windDirectionDeg + 90), parameters, 0.5);
  const backing = evaluateSpread(toRadians(parameters.windDirectionDeg + 180), parameters, 0.5);

  return {
    headRateMeters: head.distanceMeters,
    flankRateMeters: flank.distanceMeters,
    backingRateMeters: backing.distanceMeters,
    ignitionProbabilityPercent: head.probability * 100,
    containmentFactor: head.containmentFactor,
  };
}

export function fireGridKey(point: LatLngPoint): string {
  return `${point.lat.toFixed(4)}:${point.lng.toFixed(4)}`;
}

function evaluateSpread(
  bearingRadians: number,
  parameters: FireModelParameters,
  randomValue: number,
): SpreadEvaluation {
  const windAlignment = Math.cos(bearingRadians - toRadians(parameters.windDirectionDeg));
  const slopeAlignment = Math.cos(bearingRadians - toRadians(parameters.slopeAspectDeg));
  const ignitionFactor = clamp(0.16 + parameters.ignitionPotential * 0.065, 0.2, 0.86);
  const fuelFactor = clamp(0.38 + parameters.fuelLoad * 0.132, 0.5, 1.72);
  const humidityFactor = clamp(1.26 - parameters.humidityPercent / 100, 0.24, 1.18);
  const windFactor = clamp(1 + (parameters.windSpeedKmh / 48) * windAlignment, 0.38, 2.55);
  const slopeFactor = clamp(
    1 + (parameters.slopeGradePercent / 62) * Math.max(0, slopeAlignment),
    0.88,
    2.05,
  );
  const containmentFactor = clamp(1 - parameters.containmentPercent * 0.0092, 0.12, 1);
  const variability = parameters.variabilityPercent / 100;
  const variabilityFactor = clamp(1 - variability + randomValue * variability * 2, 0.35, 1.85);
  const probability = clamp(
    ignitionFactor * fuelFactor * humidityFactor * windFactor * slopeFactor * containmentFactor,
    0.02,
    0.96,
  );
  const distanceMeters = Math.max(
    18,
    parameters.baseSpreadMeters *
      fuelFactor *
      humidityFactor *
      windFactor *
      slopeFactor *
      containmentFactor *
      variabilityFactor,
  );

  return {
    probability,
    distanceMeters,
    windFactor,
    humidityFactor,
    fuelFactor,
    slopeFactor,
    containmentFactor,
  };
}

function spottingBearing(parameters: FireModelParameters, random: () => number): number {
  const spreadRadians = toRadians(42);
  return toRadians(parameters.windDirectionDeg) + (random() - 0.5) * spreadRadians;
}

function createFireParticle(
  point: LatLngPoint,
  generation: number,
  sequence: number,
): FireParticle {
  return {
    id: `fire-${generation}-${sequence}-${fireGridKey(point)}`,
    lat: point.lat,
    lng: point.lng,
    generation,
  };
}

function movePoint(
  point: LatLngPoint,
  distanceMetersValue: number,
  bearingRadians: number,
): LatLngPoint {
  const angularDistance = distanceMetersValue / EARTH_RADIUS_METERS;
  const lat1 = toRadians(point.lat);
  const lng1 = toRadians(point.lng);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearingRadians),
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearingRadians) * Math.sin(angularDistance) * Math.cos(lat1),
      Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
    );

  return { lat: toDegrees(lat2), lng: toDegrees(lng2) };
}

function distanceMeters(from: LatLngPoint, to: LatLngPoint): number {
  const latDistance = toRadians(to.lat - from.lat);
  const lngDistance = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const haversine =
    Math.sin(latDistance / 2) * Math.sin(latDistance / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(lngDistance / 2) * Math.sin(lngDistance / 2);

  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function toDegrees(value: number): number {
  return (value * 180) / Math.PI;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Deduce los parámetros del modelo de propagación a partir de las variables
 * climáticas (viento + humedad). Pendiente y aspecto vienen del DEM (.tif).
 *
 * Fórmulas calibradas para que a los valores por defecto
 * (wind=18 km/h, humidity=34 %) los resultados coincidan con los parámetros
 * originales del modelo.
 */
/**
 * Deduce los parámetros del modelo a partir de las variables climáticas.
 * Pendiente y aspecto vienen del DEM (.tif) — no se calculan aquí.
 *
 * Regla 30-30-30 (peligro extremo): T≥30°C, HR≤30%, V≥30 km/h.
 * La temperatura eleva el potencial de ignición y la propagación base
 * por encima de su umbral de 20°C.
 *
 * Calibración: a los valores por defecto (T=20°C, wind=18, HR=34%)
 * los resultados reproducen los parámetros originales del modelo.
 */
export function deriveFromClimate(
  windSpeedKmh: number,
  humidityPercent: number,
  temperatureCelsius: number,
): Pick<FireModelParameters,
    'ignitionPotential' | 'baseSpreadMeters' | 'fuelLoad' |
    'spottingChancePercent' | 'variabilityPercent' | 'containmentPercent'> {
  const dry   = clamp(1 - humidityPercent / 100, 0, 1);   // 0=húmedo, 1=seco
  const windN = clamp(windSpeedKmh / 80, 0, 1);
  // tempN = 0 a 20°C (neutro); sube hasta +1 a 50°C, baja a -0.5 a 5°C
  const tempN = clamp((temperatureCelsius - 20) / 30, -0.5, 1);

  return {
    ignitionPotential:     clamp(0.5 + dry * 6    + windN * 3    + tempN * 1.5,  1,  10),
    baseSpreadMeters:      clamp(60  + dry * 180   + windSpeedKmh * 2.2 + tempN * 40, 60, 620),
    fuelLoad:              clamp(1.5 + dry * 7.5   + tempN * 0.5,                 1,  10),
    spottingChancePercent: clamp(windSpeedKmh * 0.5 * dry * (1 + tempN * 0.4),    0,  35),
    variabilityPercent:    clamp(windSpeedKmh * 1.5 + dry * 10,                   0,  80),
    containmentPercent:    0,
  };
}
