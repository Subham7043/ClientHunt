import fs from 'node:fs';
import path from 'node:path';
import type {
  BulkResultLimit,
  BusinessLead,
  DiscoveryContinuation,
  DiscoveryModule,
  DiscoveryRunProgress,
  DiscoveryTelemetry,
  JobListing,
  PaginatedDiscoveryStoreResponse,
  ScholarshipRecord,
} from '../../src/types/domain.ts';
import {
  deduplicateBusinessLeads,
  deduplicateJobListings,
  deduplicateScholarshipRecords,
} from './types.ts';

// ============================================================================
// 1. Abortable Sleep & Exponential Backoff Retry Wrapper
// ============================================================================

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Operation aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Operation aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function mergeAbortSignals(signals: Array<AbortSignal | undefined>): AbortSignal {
  const valid = signals.filter(Boolean) as AbortSignal[];
  if (valid.length === 1) return valid[0];
  return AbortSignal.any(valid);
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: {
    timeoutMs?: number;
    maxRetries?: number;
    signal?: AbortSignal;
    label?: string;
  } = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 40000;
  const maxRetries = options.maxRetries ?? 2;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Request cancelled by user', 'AbortError');
    }

    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const combinedSignal = options.signal ? mergeAbortSignals([options.signal, timeoutSig]) : timeoutSig;

    try {
      const res = await fetch(url, { ...init, signal: combinedSignal });
      if (res.ok) return res;

      // Retry on transient rate-limit, 5xx responses, or Scrapingdog transient 400 hiccups
      if (attempt < maxRetries) {
        let shouldRetry = res.status === 429 || res.status >= 500;
        if (!shouldRetry && res.status === 400) {
          try {
            const snippet = (await res.clone().text()).slice(0, 300).toLowerCase();
            if (snippet.includes('something went wrong') || snippet.includes('try again')) {
              shouldRetry = true;
            }
          } catch {
            // ignore clone errors
          }
        }
        if (shouldRetry) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const baseDelay = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(10000, retryAfter * 1000)
            : 900 * Math.pow(2, attempt) + Math.floor(Math.random() * 350);
          await sleepAbortable(baseDelay, options.signal);
          continue;
        }
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (options.signal?.aborted) {
        throw new DOMException('Request cancelled by user', 'AbortError');
      }
      if (attempt < maxRetries) {
        const baseDelay = 900 * Math.pow(2, attempt) + Math.floor(Math.random() * 350);
        await sleepAbortable(baseDelay, options.signal);
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${options.label || 'Request'} failed after retries`);
}

// ============================================================================
// 2. Bounded Concurrency Runner (For Independent Sub-Queries)
// ============================================================================

export async function runBounded<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => next());
  await Promise.all(workers);
  return results;
}

// ============================================================================
// 3. Geographic Coordinate Resolution (`ll` for GOOGLE_MAPS_SEARCH_API)
// ============================================================================

const PRESET_COORDINATES: Record<string, string> = {
  // Jaipur & Localities
  'jaipur': '@26.9124,75.7873,13z',
  'c-scheme, jaipur': '@26.9056,75.7985,15z',
  'c scheme, jaipur': '@26.9056,75.7985,15z',
  'malviya nagar, jaipur': '@26.8549,75.8243,15z',
  'vaishali nagar, jaipur': '@26.9124,75.7438,15z',
  'mansarovar, jaipur': '@26.8682,75.7606,15z',
  'bani park, jaipur': '@26.9248,75.7885,15z',
  'tonk road, jaipur': '@26.8511,75.8051,14z',
  'mi road, jaipur': '@26.9154,75.8147,15z',
  'raja park, jaipur': '@26.8994,75.8295,15z',
  'johari bazaar, jaipur': '@26.9197,75.8270,15z',
  'jagatpura, jaipur': '@26.8277,75.8543,14z',
  'sitapura, jaipur': '@26.7834,75.8473,14z',
  // Major Indian Cities
  'delhi': '@28.6139,77.2090,12z',
  'new delhi': '@28.6139,77.2090,12z',
  'mumbai': '@19.0760,72.8777,12z',
  'bengaluru': '@12.9716,77.5946,12z',
  'bangalore': '@12.9716,77.5946,12z',
  'hyderabad': '@17.3850,78.4867,12z',
  'pune': '@18.5204,73.8567,12z',
  'chennai': '@13.0827,80.2707,12z',
  'kolkata': '@22.5726,88.3639,12z',
  'ahmedabad': '@23.0225,72.5714,12z',
  'gurugram': '@28.4595,77.0266,13z',
  'gurgaon': '@28.4595,77.0266,13z',
  'noida': '@28.5355,77.3910,13z',
  'udaipur': '@24.5854,73.7125,13z',
  'jodhpur': '@26.2389,73.0243,13z',
  'kota': '@25.2138,75.8648,13z',
  'indore': '@22.7196,75.8577,13z',
  'chandigarh': '@30.7333,76.7794,13z',
  // Global Hubs
  'london': '@51.5072,-0.1276,12z',
  'new york': '@40.7128,-74.0060,12z',
  'san francisco': '@37.7749,-122.4194,12z',
  'austin': '@30.2672,-97.7431,12z',
  'toronto': '@43.6532,-79.3832,12z',
  'singapore': '@1.3521,103.8198,12z',
  'dubai': '@25.2048,55.2708,12z',
  'sydney': '@-33.8688,151.2093,12z',
  'berlin': '@52.5200,13.4050,12z',
};

const geocodeCache = new Map<string, string>();
let lastGeocodeAt = 0;

export async function resolveLocationCoordinates(
  city: string,
  state?: string,
  country?: string,
  locality?: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  const cleanCity = (city || '').trim();
  const cleanLocality = (locality || '').trim();
  const locCityKey = cleanLocality ? `${cleanLocality}, ${cleanCity}`.toLowerCase() : cleanCity.toLowerCase();

  if (PRESET_COORDINATES[locCityKey]) return PRESET_COORDINATES[locCityKey];
  if (geocodeCache.has(locCityKey)) return geocodeCache.get(locCityKey);

  const cityKey = cleanCity.toLowerCase();
  if (!cleanLocality && PRESET_COORDINATES[cityKey]) return PRESET_COORDINATES[cityKey];

  // Fallback to Nominatim geocode (respecting 1.1s public throttle)
  const queryParts = [cleanLocality, cleanCity, state, country].filter(Boolean).join(', ');
  if (!queryParts) return PRESET_COORDINATES[cityKey] || undefined;

  if (geocodeCache.has(queryParts.toLowerCase())) {
    return geocodeCache.get(queryParts.toLowerCase());
  }

  try {
    const waitMs = Math.max(0, 1100 - (Date.now() - lastGeocodeAt));
    if (waitMs > 0) await sleepAbortable(waitMs, signal);
    lastGeocodeAt = Date.now();

    const u = new URL('https://nominatim.openstreetmap.org/search');
    u.searchParams.set('q', queryParts);
    u.searchParams.set('format', 'jsonv2');
    u.searchParams.set('limit', '1');
    const res = await fetch(u.toString(), {
      headers: { 'User-Agent': 'ClientHuntAI/1.0 (https://clienthunt.ai)', Accept: 'application/json' },
      signal: signal ? mergeAbortSignals([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
    });
    if (res.ok) {
      const rows = (await res.json()) as Array<{ lat?: string; lon?: string }>;
      const lat = Number(rows?.[0]?.lat);
      const lon = Number(rows?.[0]?.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const zoom = cleanLocality ? '15z' : '13z';
        const ll = `@${lat.toFixed(4)},${lon.toFixed(4)},${zoom}`;
        geocodeCache.set(locCityKey, ll);
        geocodeCache.set(queryParts.toLowerCase(), ll);
        return ll;
      }
    }
  } catch {
    // Fallback cleanly to city preset if available
  }
  return PRESET_COORDINATES[cityKey] || undefined;
}

// ============================================================================
// 4. Multi-Query Discovery Generators (No Repeated Identical Queries)
// ============================================================================

export function normalizeBulkLimit(raw: unknown): BulkResultLimit {
  const n = Number(raw);
  if (n >= 500) return 500;
  if (n >= 250) return 250;
  if (n >= 100) return 100;
  if (n >= 50) return 50;
  return 25;
}

function dedupeQueries(list: string[], maxCount: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const clean = item.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
}

export interface BusinessSubQuery {
  queryText: string;
  locality?: string;
}

export function buildBusinessDiscoveryQueries(params: {
  query: string;
  category: string;
  service: string;
  city: string;
  state?: string;
  country: string;
  locality?: string;
  resultLimit: BulkResultLimit;
  expandQueries: boolean;
}): BusinessSubQuery[] {
  const baseTerm = (params.query || params.category || 'Businesses').trim();
  const city = params.city.trim() || 'Jaipur';
  const loc = (params.locality || '').trim();

  const items: BusinessSubQuery[] = [{ queryText: baseTerm, locality: loc || undefined }];

  if (!params.expandQueries && params.resultLimit <= 25) {
    return items;
  }

  const maxQueries =
    params.resultLimit >= 500 ? 10 :
    params.resultLimit >= 250 ? 7 :
    params.resultLimit >= 100 ? 5 :
    params.resultLimit >= 50 ? 3 : 2;

  const lowerCombined = `${baseTerm} ${params.category} ${params.service}`.toLowerCase();

  // Category & intent expansions
  const expandedTerms: string[] = [];
  if (/(web|website|app|software|tech|startup|it|digital|saas|seo|marketing|social media)/i.test(lowerCombined)) {
    expandedTerms.push(
      'Web development companies',
      'Website development agencies',
      'Digital agencies',
      'Startups',
      'E-commerce businesses',
      'Small businesses',
      'Software companies',
      'Marketing agencies'
    );
  } else {
    expandedTerms.push(baseTerm);
    if (params.category && params.category.toLowerCase() !== baseTerm.toLowerCase()) {
      expandedTerms.push(params.category);
    }
    // Add high-signal business subcategories related to user's category
    if (/restaurant|cafe/i.test(lowerCombined)) {
      expandedTerms.push('Cafes and coffee shops', 'Restaurants', 'Bakery and dessert shops', 'Cloud kitchens', 'Boutique dining');
    } else if (/hotel|hospitality/i.test(lowerCombined)) {
      expandedTerms.push('Boutique hotels', 'Resorts', 'Guest houses', 'Travel and hospitality');
    } else if (/real estate/i.test(lowerCombined)) {
      expandedTerms.push('Real estate agencies', 'Property consultants', 'Real estate developers');
    } else if (/coach|school|college|edu/i.test(lowerCombined)) {
      expandedTerms.push('Coaching institutes', 'Training centers', 'Educational academies', 'Colleges');
    } else if (/clinic|hospital|health/i.test(lowerCombined)) {
      expandedTerms.push('Clinics', 'Dental clinics', 'Diagnostic centers', 'Healthcare wellness');
    } else if (/salon|beauty/i.test(lowerCombined)) {
      expandedTerms.push('Beauty salons', 'Spas and wellness', 'Makeup studios');
    } else if (/clothing|fashion|retail/i.test(lowerCombined)) {
      expandedTerms.push('Boutiques', 'Fashion brands', 'Retail stores', 'Apparel showrooms');
    } else {
      expandedTerms.push('Small businesses', 'Startups', 'Local businesses');
    }
  }

  // Locality rotation for Jaipur or multi-term variations for any city
  const jaipurLocalities = ['C-Scheme', 'Malviya Nagar', 'Vaishali Nagar', 'Mansarovar', 'Bani Park', 'MI Road', 'Raja Park', 'Tonk Road'];
  const isJaipur = city.toLowerCase().includes('jaipur');

  const seenKeys = new Set<string>([`${baseTerm.toLowerCase()}::${loc.toLowerCase()}`]);

  // Add expanded terms first in the active locality/city
  for (const term of expandedTerms) {
    if (items.length >= maxQueries) break;
    const k = `${term.toLowerCase()}::${loc.toLowerCase()}`;
    if (!seenKeys.has(k)) {
      seenKeys.add(k);
      items.push({ queryText: term, locality: loc || undefined });
    }
  }

  // If still below maxQueries and no single locality was locked (or limit >= 100), spread across neighborhoods
  if (items.length < maxQueries && isJaipur) {
    for (const nbr of jaipurLocalities) {
      if (items.length >= maxQueries) break;
      const k = `${baseTerm.toLowerCase()}::${nbr.toLowerCase()}`;
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        items.push({ queryText: baseTerm, locality: nbr });
      }
    }
  }

  return items.slice(0, maxQueries);
}

export function buildJobDiscoveryQueries(params: {
  query: string;
  category?: string;
  workMode?: string;
  employmentType?: string;
  resultLimit: BulkResultLimit;
  expandQueries: boolean;
}): string[] {
  const base = (params.query || params.category || 'Software Developer').trim();
  if (!params.expandQueries && params.resultLimit <= 25) {
    return [base];
  }

  const maxQueries =
    params.resultLimit >= 500 ? 8 :
    params.resultLimit >= 250 ? 6 :
    params.resultLimit >= 100 ? 4 :
    params.resultLimit >= 50 ? 3 : 2;

  const candidates: string[] = [base];
  if (params.category && params.category !== 'All Categories' && params.category.toLowerCase() !== base.toLowerCase()) {
    candidates.push(params.category);
  }

  const lower = base.toLowerCase();
  if (/(web|frontend|react|next|full\s*stack|javascript|typescript)/i.test(lower)) {
    candidates.push('Frontend Developer', 'Full Stack Developer', 'React Developer', 'Software Engineer', 'UI Developer', 'Node.js Developer');
  } else if (/(video|editor|premiere|motion)/i.test(lower)) {
    candidates.push('Video Editor', 'Motion Graphics Designer', 'Content Creator Video', 'YouTube Video Editor', 'Post Production Editor');
  } else if (/(design|ui|ux|graphic|figma)/i.test(lower)) {
    candidates.push('UI UX Designer', 'Product Designer', 'Graphic Designer', 'Brand Designer', 'Visual Designer');
  } else if (/(seo|marketing|social media|content|growth)/i.test(lower)) {
    candidates.push('Digital Marketing Specialist', 'SEO Specialist', 'Social Media Manager', 'Performance Marketing', 'Content Strategist');
  } else if (/(cyber|security|infosec|soc)/i.test(lower)) {
    candidates.push('Cybersecurity Analyst', 'Information Security Engineer', 'SOC Analyst', 'Security Engineer');
  } else if (/(data|ai|ml|machine learning|analytics)/i.test(lower)) {
    candidates.push('Data Analyst', 'AI Engineer', 'Machine Learning Engineer', 'Business Intelligence Analyst');
  } else {
    candidates.push(`${base} Remote`, `${base} Contract`, `Senior ${base}`, `Junior ${base}`);
  }

  if (params.workMode === 'Remote' && !lower.includes('remote')) {
    candidates.splice(1, 0, `Remote ${base}`);
  }
  if (params.employmentType && params.employmentType !== 'All' && !lower.includes(params.employmentType.toLowerCase())) {
    candidates.splice(1, 0, `${base} ${params.employmentType}`);
  }

  return dedupeQueries(candidates, maxQueries);
}

export function buildScholarshipDiscoveryQueries(params: {
  query: string;
  country: string;
  state?: string;
  category?: string;
  educationLevel?: string;
  degree?: string;
  resultLimit: BulkResultLimit;
  expandQueries: boolean;
}): string[] {
  const country = (params.country || 'India').trim();
  const state = params.state && params.state !== 'All' ? params.state.trim() : '';
  const base = (params.query || 'government merit scholarships').trim();

  if (!params.expandQueries && params.resultLimit <= 25) {
    return [base];
  }

  const maxQueries =
    params.resultLimit >= 500 ? 8 :
    params.resultLimit >= 250 ? 6 :
    params.resultLimit >= 100 ? 4 :
    params.resultLimit >= 50 ? 3 : 2;

  const candidates: string[] = [base];
  candidates.push(`Government scholarships ${country}`);
  if (state) candidates.push(`${state} scholarships`);
  if (params.degree) candidates.push(`${params.degree} scholarships ${country}`);
  if (params.educationLevel && params.educationLevel !== 'All') {
    candidates.push(`${params.educationLevel} scholarships ${country}`);
  }
  if (params.category && params.category !== 'All Categories') {
    candidates.push(`${params.category} scholarships ${country}`);
  }
  if (/mca|computer|cyber|tech|engineer|stem/i.test(`${base} ${params.degree || ''}`)) {
    candidates.push('MCA scholarships', 'Cybersecurity scholarships', 'STEM postgraduate scholarships');
  }
  if (/postgrad|master|international|uk|usa|abroad|fellow/i.test(`${base} ${params.educationLevel || ''} ${params.category || ''}`)) {
    candidates.push('Postgraduate scholarships', "International master's scholarships", 'Fully funded fellowships');
  }
  candidates.push(`Merit cum means scholarships ${country}`);

  return dedupeQueries(candidates, maxQueries);
}

// ============================================================================
// 5. Real-Time Discovery Run Progress & Cancellation Manager
// ============================================================================

interface ManagedRun {
  ownerId: string;
  controller: AbortController;
  progress: DiscoveryRunProgress;
  expiresAt: number;
}

const activeRuns = new Map<string, ManagedRun>();

function pruneRuns() {
  const now = Date.now();
  for (const [id, run] of activeRuns.entries()) {
    if (run.expiresAt < now) activeRuns.delete(id);
  }
}

export function createManagedRun(params: {
  runId: string;
  ownerId: string;
  module: DiscoveryModule;
  targetLimit: number;
  totalQueries: number;
}): { controller: AbortController; progress: DiscoveryRunProgress } {
  pruneRuns();
  const nowIso = new Date().toISOString();
  const controller = new AbortController();
  const progress: DiscoveryRunProgress = {
    runId: params.runId,
    module: params.module,
    status: 'running',
    targetLimit: params.targetLimit,
    currentFetched: 0,
    uniqueCount: 0,
    duplicatesRemoved: 0,
    pagesFetched: 0,
    requestsSent: 0,
    failedRequests: 0,
    totalQueries: params.totalQueries,
    completedQueries: 0,
    currentStep: 'Initializing discovery queries...',
    sourcesUsed: [],
    estimatedCreditsConsumed: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
  };
  activeRuns.set(params.runId, {
    ownerId: params.ownerId,
    controller,
    progress,
    expiresAt: Date.now() + 30 * 60 * 1000,
  });
  return { controller, progress };
}

export function updateManagedRun(runId: string, patch: Partial<DiscoveryRunProgress>): void {
  const entry = activeRuns.get(runId);
  if (!entry) return;
  entry.progress = {
    ...entry.progress,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
}

export function getManagedRunProgress(runId: string, ownerId: string): DiscoveryRunProgress | null {
  const entry = activeRuns.get(runId);
  if (!entry || entry.ownerId !== ownerId) return null;
  return { ...entry.progress };
}

export function cancelManagedRun(runId: string, ownerId: string): boolean {
  const entry = activeRuns.get(runId);
  if (!entry || entry.ownerId !== ownerId) return false;
  entry.progress.status = 'cancelled';
  entry.progress.currentStep = 'Cancelled by user';
  entry.progress.updatedAt = new Date().toISOString();
  entry.controller.abort(new DOMException('Cancelled by user', 'AbortError'));
  return true;
}

// ============================================================================
// 6. Persistent Per-User Discovery Store & Server-Side Pagination / Filtering
// ============================================================================

interface UserModuleBucket<T> {
  items: T[];
  lastTelemetry: DiscoveryTelemetry | null;
  lastUpdatedAt: string;
}

interface PersistedDiscoveryShape {
  users: Record<
    string,
    {
      businesses?: UserModuleBucket<BusinessLead>;
      jobs?: UserModuleBucket<JobListing>;
      scholarships?: UserModuleBucket<ScholarshipRecord>;
    }
  >;
}

const STORE_DIR = path.resolve(process.cwd(), '.data');
const STORE_FILE = path.join(STORE_DIR, 'discovery-store.json');

let storeState: PersistedDiscoveryShape = { users: {} };
let storeLoaded = false;
let flushTimer: NodeJS.Timeout | null = null;

function ensureStoreLoaded() {
  if (storeLoaded) return;
  storeLoaded = true;
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedDiscoveryShape;
      if (parsed && typeof parsed.users === 'object') {
        storeState = parsed;
      }
    }
  } catch {
    storeState = { users: {} };
  }
}

function scheduleStoreFlush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    try {
      fs.mkdirSync(STORE_DIR, { recursive: true });
      fs.writeFileSync(STORE_FILE, JSON.stringify(storeState), 'utf-8');
    } catch {
      // non-fatal disk write guard
    }
  }, 250);
}

export function upsertStoredModuleResults(
  uid: string,
  module: 'businesses',
  newItems: BusinessLead[],
  telemetry: DiscoveryTelemetry,
  replacePool?: boolean
): { allItems: BusinessLead[]; totalStored: number; newlyAdded: number; duplicatesSkipped: number };
export function upsertStoredModuleResults(
  uid: string,
  module: 'jobs',
  newItems: JobListing[],
  telemetry: DiscoveryTelemetry,
  replacePool?: boolean
): { allItems: JobListing[]; totalStored: number; newlyAdded: number; duplicatesSkipped: number };
export function upsertStoredModuleResults(
  uid: string,
  module: 'scholarships',
  newItems: ScholarshipRecord[],
  telemetry: DiscoveryTelemetry,
  replacePool?: boolean
): { allItems: ScholarshipRecord[]; totalStored: number; newlyAdded: number; duplicatesSkipped: number };
export function upsertStoredModuleResults(
  uid: string,
  module: DiscoveryModule,
  newItems: any[],
  telemetry: DiscoveryTelemetry,
  replacePool = false
): { allItems: any[]; totalStored: number; newlyAdded: number; duplicatesSkipped: number } {
  ensureStoreLoaded();
  if (!storeState.users[uid]) storeState.users[uid] = {};
  const existingBucket = storeState.users[uid][module] as UserModuleBucket<any> | undefined;
  const existingItems = replacePool ? [] : existingBucket?.items || [];

  // Put newly fetched items first so freshest items lead while preserving historical DB records
  const combined = [...newItems, ...existingItems];

  let dedupedResults: any[] = [];
  let duplicatesRemoved = 0;

  if (module === 'businesses') {
    const d = deduplicateBusinessLeads(combined as BusinessLead[]);
    dedupedResults = d.results;
    duplicatesRemoved = d.duplicatesRemoved;
  } else if (module === 'jobs') {
    const d = deduplicateJobListings(combined as JobListing[]);
    dedupedResults = d.results;
    duplicatesRemoved = d.duplicatesRemoved;
  } else {
    const d = deduplicateScholarshipRecords(combined as ScholarshipRecord[]);
    dedupedResults = d.results;
    duplicatesRemoved = d.duplicatesRemoved;
  }

  // Cap per-user per-module store cleanly at 2500 records to protect memory/disk
  if (dedupedResults.length > 2500) {
    dedupedResults = dedupedResults.slice(0, 2500);
  }

  storeState.users[uid][module] = {
    items: dedupedResults,
    lastTelemetry: telemetry,
    lastUpdatedAt: new Date().toISOString(),
  } as any;
  scheduleStoreFlush();

  const newlyAdded = Math.max(0, dedupedResults.length - existingItems.length);
  return {
    allItems: dedupedResults,
    totalStored: dedupedResults.length,
    newlyAdded,
    duplicatesSkipped: duplicatesRemoved,
  };
}

export function clearStoredModuleResults(uid: string, module: DiscoveryModule): void {
  ensureStoreLoaded();
  if (storeState.users[uid]) {
    delete storeState.users[uid][module];
    scheduleStoreFlush();
  }
}

export function patchStoredBusinessLead(
  uid: string,
  leadId: string,
  patch: Partial<BusinessLead>
): boolean {
  ensureStoreLoaded();
  const bucket = storeState.users[uid]?.businesses as UserModuleBucket<BusinessLead> | undefined;
  if (!bucket || !Array.isArray(bucket.items)) return false;
  const idx = bucket.items.findIndex((item) => item.id === leadId);
  if (idx === -1) return false;
  bucket.items[idx] = { ...bucket.items[idx], ...patch };
  bucket.lastUpdatedAt = new Date().toISOString();
  scheduleStoreFlush();
  return true;
}

export function patchStoredJobListing(
  uid: string,
  jobId: string,
  patch: Partial<JobListing>
): boolean {
  ensureStoreLoaded();
  const bucket = storeState.users[uid]?.jobs as UserModuleBucket<JobListing> | undefined;
  if (!bucket || !Array.isArray(bucket.items)) return false;
  const idx = bucket.items.findIndex((item) => item.id === jobId);
  if (idx === -1) return false;
  bucket.items[idx] = { ...bucket.items[idx], ...patch };
  bucket.lastUpdatedAt = new Date().toISOString();
  scheduleStoreFlush();
  return true;
}

export function queryStoredModuleResults<T = any>(
  uid: string,
  module: DiscoveryModule,
  options: {
    page?: number;
    pageSize?: number;
    search?: string;
    sortBy?: string;
    filters?: Record<string, string | number | boolean | undefined>;
  } = {}
): PaginatedDiscoveryStoreResponse<T> {
  ensureStoreLoaded();
  const bucket = storeState.users[uid]?.[module] as UserModuleBucket<any> | undefined;
  const all = bucket?.items || [];
  const filters = options.filters || {};
  const q = String(options.search || '').trim().toLowerCase();

  let filtered = all.filter((item) => {
    if (module === 'businesses') {
      const l = item as BusinessLead;
      if (q) {
        const hay = `${l.businessName} ${l.category} ${l.location} ${l.address || ''} ${l.website || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filters.onlyWebsite && !l.hasWebsite) return false;
      if (filters.onlyEmail && !l.publicEmail) return false;
      if (filters.onlyPhone && !l.publicPhone) return false;
      if (filters.minRating && Number(filters.minRating) > 0 && (l.rating || 0) < Number(filters.minRating)) return false;
      if (filters.minReviews && Number(filters.minReviews) > 0 && (l.reviewCount || 0) < Number(filters.minReviews)) return false;
      if (filters.minScore && Number(filters.minScore) > 0 && l.opportunityScore < Number(filters.minScore)) return false;
      if (filters.category && filters.category !== 'All' && l.category.toLowerCase() !== String(filters.category).toLowerCase()) {
        // soft match for category filter if user explicitly filters stored items
        if (!l.category.toLowerCase().includes(String(filters.category).toLowerCase())) return false;
      }
      return true;
    }

    if (module === 'jobs') {
      const j = item as JobListing;
      if (q) {
        const hay = `${j.title} ${j.company} ${j.location} ${j.description} ${j.skills.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filters.workMode && filters.workMode !== 'All' && j.workMode !== filters.workMode) return false;
      if (filters.employmentType && filters.employmentType !== 'All' && j.employmentType !== filters.employmentType) return false;
      if (filters.sourceProvider && filters.sourceProvider !== 'All' && j.sourceProvider !== filters.sourceProvider) return false;
      if (filters.salaryPresentOnly && (!j.salary || j.salary === 'Not specified')) return false;
      return true;
    }

    const s = item as ScholarshipRecord;
    if (q) {
      const hay = `${s.title} ${s.provider} ${s.description} ${s.country} ${s.courses.join(' ')} ${s.subjects.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filters.category && filters.category !== 'All Categories' && filters.category !== 'All' && s.category !== filters.category) {
      return false;
    }
    if (filters.fundingType && filters.fundingType !== 'All' && s.fundingType !== filters.fundingType) return false;
    if (filters.educationLevel && filters.educationLevel !== 'All' && s.educationLevels.length > 0 && !s.educationLevels.includes(String(filters.educationLevel))) {
      return false;
    }
    return true;
  });

  const sortBy = options.sortBy || 'recent';
  if (sortBy === 'score_desc' && module === 'businesses') {
    filtered = [...filtered].sort((a, b) => (b.opportunityScore || 0) - (a.opportunityScore || 0));
  } else if (sortBy === 'rating_desc' && module === 'businesses') {
    filtered = [...filtered].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  } else if (sortBy === 'reviews_desc' && module === 'businesses') {
    filtered = [...filtered].sort((a, b) => (b.reviewCount || 0) - (a.reviewCount || 0));
  } else if (sortBy === 'title_asc') {
    filtered = [...filtered].sort((a, b) =>
      String(a.businessName || a.title || '').localeCompare(String(b.businessName || b.title || ''))
    );
  } else if (sortBy === 'company_asc' && module === 'jobs') {
    filtered = [...filtered].sort((a, b) => String(a.company || '').localeCompare(String(b.company || '')));
  } else if (sortBy === 'deadline_asc' && module === 'scholarships') {
    filtered = [...filtered].sort((a, b) => String(a.deadline || 'zzz').localeCompare(String(b.deadline || 'zzz')));
  }

  const pageSize = Math.min(500, Math.max(10, Number(options.pageSize) || 50));
  const totalMatching = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalMatching / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(options.page) || 1));
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  return {
    items,
    page,
    pageSize,
    totalStored: all.length,
    totalMatching,
    totalPages,
    hasMoreStored: page < totalPages,
    lastTelemetry: bucket?.lastTelemetry || null,
  };
}

export function createEmptyContinuation(params?: Record<string, any>): DiscoveryContinuation {
  return { queryCursors: {}, lastSearchParams: params };
}
