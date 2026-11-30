import type {
  BusinessLead,
  BusinessPhoto,
  BusinessPhotoCategory,
  HiringOpportunity,
  JobEmploymentType,
  JobListing,
  JobWorkMode,
  ProviderId,
} from '../../src/types/domain.ts';
import { fetchWithRetry, resolveLocationCoordinates, sleepAbortable } from './bulk.ts';
import {
  canConsumeQuota,
  deterministicDocId,
  getCachedResult,
  getEffectiveProviderKey,
  isProviderConfigured,
  isProviderEnabled,
  isSafePublicUrl,
  parseCredentialFormat,
  recordProviderUsage,
  setCachedResult,
} from './types.ts';

interface ScrapingdogMapsResult {
  title?: string;
  place_id?: string;
  data_id?: string;
  ludocid?: string;
  rating?: number;
  reviews?: number;
  type?: string;
  types?: string[];
  address?: string;
  phone?: string;
  website?: string;
  thumbnail?: string;
  photo?: string;
  image?: string;
  google_maps_url?: string;
  open_state?: string;
  hours?: string | string[];
  gps_coordinates?: {
    latitude?: number;
    longitude?: number;
  };
}

interface ScrapingdogGoogleResult {
  position?: number;
  title?: string;
  link?: string;
  snippet?: string;
  displayed_link?: string;
}

interface ScrapingdogJobResult {
  job_id?: string;
  title?: string;
  company_name?: string;
  location?: string;
  via?: string;
  thumbnail?: string;
  company_logo?: string;
  logo?: string;
  description?: string;
  source_link?: string;
  share_link?: string;
  extensions?: string[];
  detected_extensions?: {
    posted_at?: string;
    schedule_type?: string;
    salary?: string;
    work_from_home?: boolean;
  };
  job_highlights?: Array<{ title?: string; items?: string[] }>;
  apply_options?: Array<{ title?: string; link?: string }>;
}

interface ScrapingdogLinkedInJobResult {
  job_position?: string;
  job_link?: string;
  job_id?: string;
  company_name?: string;
  company_profile?: string;
  job_location?: string;
  job_posting_date?: string;
  company_logo_url?: string;
  employment_type?: string;
  seniority_level?: string;
  job_description?: string;
  salary?: string;
}

const MAPS_PAGE_OFFSETS = [0, 20, 40, 60, 80, 100] as const;

function getCountryParams(country: string): {
  countryCode: string;
  googleDomain: string;
  linkedinGeoId: string;
} {
  const lower = (country || 'India').toLowerCase();
  if (lower.includes('india')) return { countryCode: 'in', googleDomain: 'google.co.in', linkedinGeoId: '102713980' };
  if (lower.includes('united kingdom') || lower === 'uk') {
    return { countryCode: 'uk', googleDomain: 'google.co.uk', linkedinGeoId: '101165590' };
  }
  if (lower.includes('canada')) return { countryCode: 'ca', googleDomain: 'google.ca', linkedinGeoId: '101174742' };
  if (lower.includes('australia')) return { countryCode: 'au', googleDomain: 'google.com.au', linkedinGeoId: '101452733' };
  if (lower.includes('germany')) return { countryCode: 'de', googleDomain: 'google.de', linkedinGeoId: '101282230' };
  if (lower.includes('singapore')) return { countryCode: 'sg', googleDomain: 'google.com.sg', linkedinGeoId: '102454443' };
  return { countryCode: 'us', googleDomain: 'google.com', linkedinGeoId: '103644278' };
}

const SCRAPINGDOG_TIMEOUT_MS = 40000;

function formatProviderError(label: string, err: unknown, fallback: string): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError' || /cancelled by user/i.test(err.message)) {
      return `${label} cancelled by user.`;
    }
    if (err.name === 'TimeoutError' || /timeout|aborted/i.test(err.message)) {
      return `${label} timed out after 40s while fetching live results. Please retry or narrow your query.`;
    }
    return err.message;
  }
  return fallback;
}

function extractConfirmedCredits(res: Response): number | null {
  const headerVal =
    res.headers.get('x-credits-remaining') ||
    res.headers.get('x-remaining-credits') ||
    res.headers.get('ratelimit-remaining');
  if (!headerVal) return null;
  const num = Number(headerVal);
  return Number.isFinite(num) ? num : null;
}

function parseEstimatedTotal(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const cleaned = Number(raw.replace(/[^0-9]/g, ''));
    if (Number.isFinite(cleaned) && cleaned > 0) return cleaned;
  }
  return null;
}

// ============================================================================
// A. GOOGLE_MAPS_SEARCH_API — Single Page & Documented Multi-Page Pagination
// ============================================================================

export async function searchScrapingdogMaps(params: {
  query: string;
  country: string;
  city: string;
  state?: string;
  locality?: string;
  category: string;
  service: string;
  pageOffset?: number;
  ll?: string;
  pageToken?: string;
  signal?: AbortSignal;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  leads: BusinessLead[];
  rawCount: number;
  nextPageOffset: number | null;
  nextPageToken?: string | null;
  estimatedTotalResults?: number | null;
  llUsed?: string;
  error?: string;
}> {
  if (!isProviderEnabled('google_maps_search') && !isProviderEnabled('scrapingdog')) {
    return {
      configured: isProviderConfigured('google_maps_search') || isProviderConfigured('scrapingdog'),
      enabled: false,
      leads: [],
      rawCount: 0,
      nextPageOffset: null,
      error: 'Google Maps Search provider is disabled by admin.',
    };
  }

  const { key: rawKey, resolvedFrom } = getEffectiveProviderKey('google_maps_search', ['scrapingdog']);
  if (!rawKey) {
    return {
      configured: false,
      enabled: true,
      leads: [],
      rawCount: 0,
      nextPageOffset: null,
      error: 'GOOGLE_MAPS_SEARCH_API is not configured. Add it in server secrets or Admin Data Sources.',
    };
  }
  if (!canConsumeQuota(resolvedFrom)) {
    return {
      configured: true,
      enabled: true,
      leads: [],
      rawCount: 0,
      nextPageOffset: null,
      error: 'Daily quota or budget cap reached for Google Maps Search.',
    };
  }

  const cred = parseCredentialFormat(rawKey);
  const localityPart = params.locality ? `${params.locality}, ` : '';
  const fullQuery = `${params.query || params.category} in ${localityPart}${params.city}${params.state ? `, ${params.state}` : ''}, ${params.country}`;

  // Branch 1: Official Google Places API (New) if secret is AIza...
  if (cred.mode === 'google_official') {
    try {
      const bodyPayload: Record<string, any> = {
        textQuery: fullQuery,
        maxResultCount: 20,
      };
      if (params.pageToken) {
        bodyPayload.pageToken = params.pageToken;
      }
      const res = await fetchWithRetry(
        'https://places.googleapis.com/v1/places:searchText',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': cred.apiKey,
            'X-Goog-FieldMask':
              'nextPageToken,places.id,places.displayName,places.formattedAddress,places.websiteUri,places.nationalPhoneNumber,places.googleMapsUri,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.location',
          },
          body: JSON.stringify(bodyPayload),
        },
        { timeoutMs: SCRAPINGDOG_TIMEOUT_MS, maxRetries: 2, signal: params.signal, label: 'Google Maps Places Search' }
      );
      if (!res.ok) {
        const text = await res.text();
        const msg = `Google Maps Places Search HTTP ${res.status}: ${text.slice(0, 160)}`;
        recordProviderUsage(resolvedFrom, false, 0, msg, { endpoint: 'places:searchText' });
        return { configured: true, enabled: true, leads: [], rawCount: 0, nextPageOffset: null, error: msg };
      }
      const data = (await res.json()) as { places?: any[]; nextPageToken?: string };
      recordProviderUsage(resolvedFrom, true, 5, undefined, {
        endpoint: 'places:searchText',
        confirmedRemainingCredits: extractConfirmedCredits(res),
      });
      const now = new Date().toISOString();
      const rawPlaces = Array.isArray(data.places) ? data.places : [];
      const leads: BusinessLead[] = rawPlaces.map((p, idx) => {
        const website = p.websiteUri ? String(p.websiteUri).slice(0, 390) : undefined;
        const phone = p.nationalPhoneNumber ? String(p.nationalPhoneNumber).slice(0, 55) : undefined;
        const hasWebsite = Boolean(website);
        const seed = p.id || `${p.displayName?.text || ''}_${p.formattedAddress || idx}`;
        return {
          id: deterministicDocId('gm_search', String(seed)),
          businessName: String(p.displayName?.text || 'Unnamed Business').slice(0, 190),
          category: String(p.primaryTypeDisplayName?.text || params.category || 'Business').slice(0, 95),
          location: `${localityPart}${params.city}${params.state ? `, ${params.state}` : ''}`.slice(0, 190),
          address: p.formattedAddress ? String(p.formattedAddress).slice(0, 390) : undefined,
          country: params.country,
          state: params.state,
          city: params.city,
          locality: params.locality,
          website,
          publicPhone: phone,
          source: 'Google Maps Search',
          sourceUrl: p.googleMapsUri ? String(p.googleMapsUri).slice(0, 590) : undefined,
          providerId: p.id ? String(p.id).slice(0, 130) : undefined,
          latitude: p.location?.latitude,
          longitude: p.location?.longitude,
          rating: p.rating,
          reviewCount: p.userRatingCount,
          hasWebsite,
          hasInstagram: false,
          opportunityScore: computeInitialHeuristicScore({
            hasWebsite,
            hasPhone: Boolean(phone),
            rating: p.rating,
            reviews: p.userRatingCount,
          }),
          confidenceScore: p.formattedAddress ? 88 : 70,
          suggestedServices: params.service ? [params.service] : ['Digital Presence Audit'],
          aiExplanation: hasWebsite
            ? `Listed on Google Maps Search with website (${website}). Potential client lead for ${params.service || 'digital optimization'} (not confirmed hiring).`
            : `Listed on Google Maps Search without a linked website. Potential client lead for ${params.service || 'web & digital presence'} (not confirmed hiring).`,
          isDemo: false,
          status: 'active',
          discoveredAt: now,
          lastVerifiedAt: now,
        };
      });
      return {
        configured: true,
        enabled: true,
        leads,
        rawCount: rawPlaces.length,
        nextPageOffset: null,
        nextPageToken: data.nextPageToken || null,
      };
    } catch (err) {
      const msg = formatProviderError('Google Maps Search', err, 'Google Maps Search request failed');
      recordProviderUsage(resolvedFrom, false, 0, msg, { endpoint: 'places:searchText' });
      return { configured: true, enabled: true, leads: [], rawCount: 0, nextPageOffset: null, error: msg };
    }
  }

  // Branch 2: Scrapingdog Google Maps endpoint (supports page offsets 0, 20, 40, 60, 80, 100 + ll coordinates)
  const pageOffset = Math.max(0, Math.min(100, Number(params.pageOffset) || 0));
  const ll =
    params.ll ||
    (await resolveLocationCoordinates(params.city, params.state, params.country, params.locality, params.signal));

  const { countryCode, googleDomain } = getCountryParams(params.country);
  const endpointBase = cred.baseUrl || 'https://api.scrapingdog.com/google_maps';

  const buildMapsUrl = (useExtraGeo: boolean) => {
    const u = new URL(endpointBase);
    u.searchParams.set('api_key', cred.apiKey);
    u.searchParams.set('query', fullQuery);
    u.searchParams.set('country', countryCode);
    if (useExtraGeo) {
      u.searchParams.set('domain', googleDomain);
      u.searchParams.set('language', 'en');
      if (ll) {
        u.searchParams.set('ll', ll);
      }
    }
    if (pageOffset > 0) {
      u.searchParams.set('page', String(pageOffset));
    }
    return u;
  };

  try {
    let res = await fetchWithRetry(
      buildMapsUrl(true).toString(),
      {},
      { timeoutMs: 22000, maxRetries: 1, signal: params.signal, label: 'Google Maps Search' }
    );

    // Self-heal on first-page HTTP 400 by retrying with minimal query+country (omitting domain/ll)
    if (!res.ok && res.status === 400 && pageOffset === 0) {
      res = await fetchWithRetry(
        buildMapsUrl(false).toString(),
        {},
        { timeoutMs: 22000, maxRetries: 0, signal: params.signal, label: 'Google Maps Search Fallback' }
      );
    }

    if (!res.ok) {
      const text = await res.text();
      const safeText = text.replace(/api_key=[^&\s"']+/gi, 'api_key=[REDACTED]').slice(0, 160);
      const msg = `Google Maps Search HTTP ${res.status}: ${safeText}`;
      recordProviderUsage(resolvedFrom, false, 0, msg, { endpoint: 'google_maps' });
      return {
        configured: true,
        enabled: true,
        leads: [],
        rawCount: 0,
        nextPageOffset: null,
        llUsed: ll,
        error: msg,
      };
    }
    const data = (await res.json()) as {
      search_results?: ScrapingdogMapsResult[];
      local_results?: ScrapingdogMapsResult[];
      search_information?: { total_results?: number | string };
      message?: string;
    };
    if (data.message && !data.search_results && !data.local_results) {
      recordProviderUsage(resolvedFrom, false, 0, data.message, { endpoint: 'google_maps' });
      return {
        configured: true,
        enabled: true,
        leads: [],
        rawCount: 0,
        nextPageOffset: null,
        llUsed: ll,
        error: data.message,
      };
    }
    recordProviderUsage(resolvedFrom, true, 5, undefined, {
      endpoint: 'google_maps',
      confirmedRemainingCredits: extractConfirmedCredits(res),
    });

    const now = new Date().toISOString();
    const raw = Array.isArray(data.search_results)
      ? data.search_results
      : Array.isArray(data.local_results)
        ? data.local_results
        : [];

    const leads: BusinessLead[] = raw.map((item, idx) => {
      const hasWebsite = Boolean(item.website && item.website.trim().length > 0);
      const baseScore = computeInitialHeuristicScore({
        hasWebsite,
        hasPhone: Boolean(item.phone),
        rating: item.rating,
        reviews: item.reviews,
      });
      const fallbackMapsUrl = item.place_id
        ? `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(item.place_id)}`
        : undefined;
      const uniqueSeed =
        item.place_id ||
        item.data_id ||
        item.ludocid ||
        `${item.title || 'biz'}_${item.address || ''}_${params.city}_${pageOffset}_${idx}`;

      const rawThumb = item.thumbnail || item.photo || item.image;
      const safeThumb = rawThumb && isSafePublicUrl(rawThumb) ? String(rawThumb).slice(0, 600) : undefined;

      return {
        id: deterministicDocId('gm_maps', String(uniqueSeed)),
        businessName: (item.title || 'Unnamed Business').slice(0, 190),
        category: (item.type || item.types?.[0] || params.category || 'Business').slice(0, 95),
        location: `${localityPart}${params.city}${params.state ? `, ${params.state}` : ''}`.slice(0, 190),
        address: item.address ? item.address.slice(0, 390) : undefined,
        country: params.country,
        state: params.state,
        city: params.city,
        locality: params.locality,
        website: item.website ? item.website.slice(0, 390) : undefined,
        publicPhone: item.phone ? item.phone.slice(0, 55) : undefined,
        source: 'Google Maps Search',
        sourceUrl: (item.google_maps_url || fallbackMapsUrl || '').slice(0, 590) || undefined,
        providerId: (item.place_id || item.data_id) ? String(item.place_id || item.data_id).slice(0, 130) : undefined,
        dataId: item.data_id ? String(item.data_id).slice(0, 140) : undefined,
        mainPhoto: safeThumb,
        latitude: item.gps_coordinates?.latitude,
        longitude: item.gps_coordinates?.longitude,
        rating: item.rating,
        reviewCount: item.reviews,
        openingHours: Array.isArray(item.hours) ? item.hours.slice(0, 7) : item.open_state ? [item.open_state] : undefined,
        hasWebsite,
        hasInstagram: false,
        opportunityScore: baseScore,
        confidenceScore: item.address ? 82 : 65,
        suggestedServices: params.service ? [params.service] : ['Digital Presence Audit'],
        aiExplanation: hasWebsite
          ? `Listed on Google Maps Search with website (${item.website}). Potential candidate for ${params.service || 'freelance'} optimization.`
          : `Listed on Google Maps Search without a linked website. Potential opportunity for ${params.service || 'web & digital presence'} services.`,
        isDemo: false,
        status: 'active',
        discoveredAt: now,
        lastVerifiedAt: now,
      };
    });

    const nextOffsetCandidate = pageOffset + 20;
    const nextPageOffset = raw.length > 0 && nextOffsetCandidate <= 100 ? nextOffsetCandidate : null;

    return {
      configured: true,
      enabled: true,
      leads,
      rawCount: raw.length,
      nextPageOffset,
      estimatedTotalResults: parseEstimatedTotal(data.search_information?.total_results),
      llUsed: ll,
    };
  } catch (err) {
    const msg = formatProviderError('Google Maps Search', err, 'Google Maps Search request failed');
    recordProviderUsage(resolvedFrom, false, 0, msg, { endpoint: 'google_maps' });
    return {
      configured: true,
      enabled: true,
      leads: [],
      rawCount: 0,
      nextPageOffset: null,
      llUsed: ll,
      error: msg,
    };
  }
}

export async function searchScrapingdogMapsPaginated(params: {
  query: string;
  country: string;
  city: string;
  state?: string;
  locality?: string;
  category: string;
  service: string;
  targetCount: number;
  startOffset?: number;
  startPageToken?: string | null;
  maxPages?: number;
  signal?: AbortSignal;
  onPageFetched?: (info: {
    pageOffset: number;
    leadsOnPage: number;
    cumulativeUnique: number;
    pagesFetched: number;
  }) => void;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  leads: BusinessLead[];
  rawCount: number;
  pagesFetched: number;
  requestsSent: number;
  failedRequests: number;
  estimatedCredits: number;
  estimatedTotalResults: number | null;
  nextOffset: number | null;
  nextPageToken: string | null;
  exhausted: boolean;
  llUsed?: string;
  errors: string[];
}> {
  const maxPages = Math.min(MAPS_PAGE_OFFSETS.length, Math.max(1, params.maxPages ?? MAPS_PAGE_OFFSETS.length));
  const ll = await resolveLocationCoordinates(
    params.city,
    params.state,
    params.country,
    params.locality,
    params.signal
  );

  const collected: BusinessLead[] = [];
  const seenKeys = new Set<string>();
  let rawCount = 0;
  let pagesFetched = 0;
  let requestsSent = 0;
  let failedRequests = 0;
  let estimatedTotalResults: number | null = null;
  let currentOffset: number | null = params.startOffset ?? 0;
  let currentToken: string | null = params.startPageToken ?? null;
  let exhausted = false;
  const errors: string[] = [];
  let configured = true;
  let enabled = true;

  for (let p = 0; p < maxPages; p++) {
    if (params.signal?.aborted) break;
    if (collected.length >= params.targetCount) break;
    if (currentOffset === null && !currentToken) {
      exhausted = true;
      break;
    }

    requestsSent += 1;
    const pageRes = await searchScrapingdogMaps({
      query: params.query,
      country: params.country,
      city: params.city,
      state: params.state,
      locality: params.locality,
      category: params.category,
      service: params.service,
      pageOffset: currentOffset ?? 0,
      ll,
      pageToken: currentToken || undefined,
      signal: params.signal,
    });

    configured = pageRes.configured;
    enabled = pageRes.enabled;

    if (!pageRes.configured || !pageRes.enabled) {
      if (pageRes.error) errors.push(pageRes.error);
      failedRequests += 1;
      exhausted = true;
      break;
    }

    if (pageRes.error) {
      // On subsequent pages when results already exist, treat provider 400 / no-more-results cleanly as exhausted
      if (p > 0 && collected.length > 0 && /HTTP 400|no.*result|not found/i.test(pageRes.error)) {
        currentOffset = null;
        currentToken = null;
        exhausted = true;
        break;
      }
      failedRequests += 1;
      errors.push(pageRes.error);
      break;
    }

    pagesFetched += 1;
    rawCount += pageRes.rawCount;
    if (pageRes.estimatedTotalResults && !estimatedTotalResults) {
      estimatedTotalResults = pageRes.estimatedTotalResults;
    }

    let newOnThisPage = 0;
    for (const lead of pageRes.leads) {
      const k =
        lead.providerId ||
        lead.dataId ||
        `${lead.businessName.toLowerCase()}::${(lead.address || '').toLowerCase()}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      collected.push(lead);
      newOnThisPage += 1;
    }

    params.onPageFetched?.({
      pageOffset: currentOffset ?? 0,
      leadsOnPage: pageRes.leads.length,
      cumulativeUnique: collected.length,
      pagesFetched,
    });

    // Stop if provider returned empty page or repeated identical items
    if (pageRes.rawCount === 0 || newOnThisPage === 0) {
      currentOffset = null;
      currentToken = null;
      exhausted = true;
      break;
    }

    if (pageRes.nextPageToken) {
      currentToken = pageRes.nextPageToken;
      currentOffset = null;
    } else if (pageRes.nextPageOffset !== null && pageRes.nextPageOffset <= 100) {
      currentOffset = pageRes.nextPageOffset;
      currentToken = null;
    } else {
      currentOffset = null;
      currentToken = null;
      exhausted = true;
      break;
    }

    if (collected.length >= params.targetCount) break;
    await sleepAbortable(250, params.signal);
  }

  return {
    configured,
    enabled,
    leads: collected,
    rawCount,
    pagesFetched,
    requestsSent,
    failedRequests,
    estimatedCredits: pagesFetched * 5,
    estimatedTotalResults,
    nextOffset: currentOffset,
    nextPageToken: currentToken,
    exhausted,
    llUsed: ll,
    errors,
  };
}

// ============================================================================
// B. GOOGLE_MAPS_PLACES_API — Selective Business Enrichment (24h Cached)
// ============================================================================

export async function enrichPlaceWithGoogleMapsPlaces(params: {
  leadId?: string;
  providerId?: string;
  dataId?: string;
  businessName: string;
  city?: string;
  country?: string;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  cached: boolean;
  enriched: Partial<BusinessLead> | null;
  error?: string;
}> {
  if (!isProviderEnabled('google_maps_places')) {
    return {
      configured: isProviderConfigured('google_maps_places'),
      enabled: false,
      cached: false,
      enriched: null,
      error: 'Google Maps Places API is disabled by admin.',
    };
  }

  const cacheKey = `places_enrich:${params.dataId || params.providerId || params.businessName}:${params.city || ''}`;
  const cached = getCachedResult<Partial<BusinessLead>>(cacheKey);
  if (cached) {
    return { configured: true, enabled: true, cached: true, enriched: cached };
  }

  const { key: rawKey, resolvedFrom } = getEffectiveProviderKey('google_maps_places', [
    'google_maps_search',
    'scrapingdog',
  ]);
  if (!rawKey) {
    return {
      configured: false,
      enabled: true,
      cached: false,
      enriched: null,
      error: 'GOOGLE_MAPS_PLACES_API is not configured.',
    };
  }
  if (!canConsumeQuota('google_maps_places')) {
    return {
      configured: true,
      enabled: true,
      cached: false,
      enriched: null,
      error: 'Daily quota or budget cap reached for Google Maps Places API.',
    };
  }

  const cred = parseCredentialFormat(rawKey);
  const trackId: ProviderId = resolvedFrom === 'google_maps_places' ? 'google_maps_places' : resolvedFrom;

  // Branch 1: Official Google Places API (New)
  if (cred.mode === 'google_official') {
    const placeId = params.providerId;
    if (!placeId) {
      return {
        configured: true,
        enabled: true,
        cached: false,
        enriched: null,
        error: 'No Google Place ID available on this record for Places API lookup.',
      };
    }
    try {
      const res = await fetchWithRetry(
        `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
        {
          headers: {
            'X-Goog-Api-Key': cred.apiKey,
            'X-Goog-FieldMask':
              'id,displayName,formattedAddress,nationalPhoneNumber,internationalPhoneNumber,websiteUri,googleMapsUri,primaryTypeDisplayName,regularOpeningHours,rating,userRatingCount,location',
          },
        },
        { timeoutMs: SCRAPINGDOG_TIMEOUT_MS, maxRetries: 1, label: 'Google Places' }
      );
      if (!res.ok) {
        const text = await res.text();
        const msg = `Google Places API HTTP ${res.status}: ${text.slice(0, 160)}`;
        recordProviderUsage(trackId, false, 0, msg, { endpoint: 'places/details' });
        return { configured: true, enabled: true, cached: false, enriched: null, error: msg };
      }
      const p = (await res.json()) as any;
      recordProviderUsage(trackId, true, 5, undefined, {
        endpoint: 'places/details',
        confirmedRemainingCredits: extractConfirmedCredits(res),
      });
      const now = new Date().toISOString();
      const enriched: Partial<BusinessLead> = {
        businessName: p.displayName?.text || params.businessName,
        address: p.formattedAddress || undefined,
        publicPhone: p.internationalPhoneNumber || p.nationalPhoneNumber || undefined,
        website: p.websiteUri || undefined,
        hasWebsite: Boolean(p.websiteUri),
        sourceUrl: p.googleMapsUri || undefined,
        category: p.primaryTypeDisplayName?.text || undefined,
        openingHours: Array.isArray(p.regularOpeningHours?.weekdayDescriptions)
          ? p.regularOpeningHours.weekdayDescriptions.slice(0, 7)
          : undefined,
        rating: typeof p.rating === 'number' ? p.rating : undefined,
        reviewCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : undefined,
        latitude: p.location?.latitude,
        longitude: p.location?.longitude,
        source: 'Google Maps Places',
        placesEnriched: true,
        placesEnrichedAt: now,
        lastVerifiedAt: now,
      };
      setCachedResult(cacheKey, enriched, 24 * 60 * 60 * 1000);
      return { configured: true, enabled: true, cached: false, enriched };
    } catch (err) {
      const msg = formatProviderError('Google Maps Places', err, 'Places lookup failed');
      recordProviderUsage(trackId, false, 0, msg, { endpoint: 'places/details' });
      return { configured: true, enabled: true, cached: false, enriched: null, error: msg };
    }
  }

  // Branch 2: Scrapingdog /google_maps/places (resolve data_id/place_id via Maps Search if missing or non-Google ID)
  let resolvedDataId = params.dataId;
  const rawPid = (params.providerId || '').trim();
  let resolvedProviderId = rawPid && !/^(osm_|fsq_)/i.test(rawPid) ? rawPid : undefined;
  if (!resolvedDataId && !resolvedProviderId && params.businessName) {
    const lookup = await searchScrapingdogMaps({
      query: params.businessName,
      country: params.country || 'India',
      city: params.city || 'Jaipur',
      category: 'Business',
      service: '',
    });
    const matched = lookup.leads.find((l) => Boolean(l.dataId) || Boolean(l.providerId)) || lookup.leads[0];
    if (matched) {
      resolvedDataId = matched.dataId;
      resolvedProviderId = matched.providerId;
    }
  }

  const { countryCode } = getCountryParams(params.country || 'India');
  const url = new URL(cred.baseUrl || 'https://api.scrapingdog.com/google_maps/places');
  url.searchParams.set('api_key', cred.apiKey);
  if (resolvedDataId) {
    url.searchParams.set('data_id', resolvedDataId);
  } else if (resolvedProviderId) {
    url.searchParams.set('place_id', resolvedProviderId);
  } else {
    return {
      configured: true,
      enabled: true,
      cached: false,
      enriched: null,
      error: 'Place identifier (place_id or data_id) is missing on this record.',
    };
  }
  url.searchParams.set('country', countryCode);

  try {
    const res = await fetchWithRetry(
      url.toString(),
      {},
      { timeoutMs: 22000, maxRetries: 1, label: 'Google Maps Places' }
    );
    if (!res.ok) {
      const text = await res.text();
      const msg = `Google Maps Places HTTP ${res.status}: ${text.slice(0, 160)}`;
      recordProviderUsage(trackId, false, 0, msg, { endpoint: 'google_maps/places' });
      return { configured: true, enabled: true, cached: false, enriched: null, error: msg };
    }
    const data = (await res.json()) as any;
    const place = data.place_results || data.local_results?.[0] || data;
    if (!place || data.message) {
      const msg = data.message || 'No detailed Places record returned by provider.';
      recordProviderUsage(trackId, false, 0, msg, { endpoint: 'google_maps/places' });
      return { configured: true, enabled: true, cached: false, enriched: null, error: msg };
    }
    recordProviderUsage(trackId, true, 5, undefined, {
      endpoint: 'google_maps/places',
      confirmedRemainingCredits: extractConfirmedCredits(res),
    });
    const now = new Date().toISOString();
    const hoursRaw = place.hours || place.operating_hours || place.opening_hours;
    const openingHours: string[] | undefined = Array.isArray(hoursRaw)
      ? hoursRaw.map(String).slice(0, 7)
      : typeof hoursRaw === 'object' && hoursRaw !== null
        ? Object.entries(hoursRaw).map(([d, h]) => `${d}: ${String(h)}`).slice(0, 7)
        : typeof place.open_state === 'string'
          ? [place.open_state]
          : undefined;

    const placeThumbRaw = place.thumbnail || place.photo || place.image;
    const placeThumb =
      placeThumbRaw && isSafePublicUrl(String(placeThumbRaw))
        ? String(placeThumbRaw).slice(0, 600)
        : undefined;

    const enriched: Partial<BusinessLead> = {
      businessName: place.title || params.businessName,
      address: place.address || undefined,
      publicPhone: place.phone || undefined,
      website: place.website || undefined,
      hasWebsite: Boolean(place.website),
      sourceUrl: place.google_maps_url || place.link || undefined,
      category: place.type || (Array.isArray(place.types) ? place.types[0] : undefined),
      dataId: place.data_id ? String(place.data_id).slice(0, 140) : resolvedDataId,
      providerId: place.place_id ? String(place.place_id).slice(0, 130) : resolvedProviderId,
      mainPhoto: placeThumb,
      openingHours,
      rating: typeof place.rating === 'number' ? place.rating : undefined,
      reviewCount: typeof place.reviews === 'number' ? place.reviews : undefined,
      latitude: place.gps_coordinates?.latitude,
      longitude: place.gps_coordinates?.longitude,
      source: 'Google Maps Places',
      placesEnriched: true,
      placesEnrichedAt: now,
      lastVerifiedAt: now,
    };
    setCachedResult(cacheKey, enriched, 24 * 60 * 60 * 1000);
    return { configured: true, enabled: true, cached: false, enriched };
  } catch (err) {
    const msg = formatProviderError('Google Maps Places', err, 'Places lookup failed');
    recordProviderUsage(trackId, false, 0, msg, { endpoint: 'google_maps/places' });
    return { configured: true, enabled: true, cached: false, enriched: null, error: msg };
  }
}

// ============================================================================
// B2. GOOGLE_MAPS_PHOTOS_API — On-Demand & Paginated Place Photos Adapter
// ============================================================================

export interface GoogleMapsPhotosResponse {
  configured: boolean;
  enabled: boolean;
  cached: boolean;
  dataId: string;
  photos: BusinessPhoto[];
  categories: BusinessPhotoCategory[];
  totalPhotos: number | null;
  nextPageToken: string | null;
  requestsSent: number;
  estimatedCredits: number;
  error?: string;
}

const inFlightPhotoRequests = new Map<string, Promise<GoogleMapsPhotosResponse>>();

export async function fetchGoogleMapsPhotos(params: {
  dataId: string;
  categoryId?: string;
  nextPageToken?: string;
  language?: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<GoogleMapsPhotosResponse> {
  const cleanDataId = String(params.dataId || '').trim().slice(0, 180);
  const cleanCategoryId = params.categoryId ? String(params.categoryId).trim().slice(0, 160) : '';
  const cleanPageToken = params.nextPageToken ? String(params.nextPageToken).trim().slice(0, 1000) : '';
  const cleanLang = (params.language || 'en').replace(/[^a-zA-Z-]/g, '').slice(0, 10) || 'en';

  if (!cleanDataId) {
    return {
      configured: isProviderConfigured('google_maps_photos'),
      enabled: isProviderEnabled('google_maps_photos'),
      cached: false,
      dataId: '',
      photos: [],
      categories: [],
      totalPhotos: null,
      nextPageToken: null,
      requestsSent: 0,
      estimatedCredits: 0,
      error: 'Missing place data_id. Enrich the business with Places API first to obtain a valid data_id.',
    };
  }

  if (!isProviderEnabled('google_maps_photos')) {
    return {
      configured: isProviderConfigured('google_maps_photos'),
      enabled: false,
      cached: false,
      dataId: cleanDataId,
      photos: [],
      categories: [],
      totalPhotos: null,
      nextPageToken: null,
      requestsSent: 0,
      estimatedCredits: 0,
      error: 'Google Maps Photos API is disabled by admin.',
    };
  }

  const cacheKey = `gm_photos:${cleanDataId}:${cleanCategoryId || 'all'}:${cleanPageToken || 'first'}:${cleanLang}`;
  if (!params.forceRefresh) {
    const cached = getCachedResult<GoogleMapsPhotosResponse>(cacheKey);
    if (cached) {
      return { ...cached, cached: true, requestsSent: 0, estimatedCredits: 0 };
    }
    const pending = inFlightPhotoRequests.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const { key: rawKey } = getEffectiveProviderKey('google_maps_photos', [
    'google_maps_places',
    'google_maps_search',
    'scrapingdog',
  ]);

  if (!rawKey) {
    return {
      configured: false,
      enabled: true,
      cached: false,
      dataId: cleanDataId,
      photos: [],
      categories: [],
      totalPhotos: null,
      nextPageToken: null,
      requestsSent: 0,
      estimatedCredits: 0,
      error: 'GOOGLE_MAPS_PHOTOS_API is not configured. Add it in server secrets or Admin Data Sources.',
    };
  }

  if (!canConsumeQuota('google_maps_photos')) {
    return {
      configured: true,
      enabled: true,
      cached: false,
      dataId: cleanDataId,
      photos: [],
      categories: [],
      totalPhotos: null,
      nextPageToken: null,
      requestsSent: 0,
      estimatedCredits: 0,
      error: 'Daily quota or budget cap reached for Google Maps Photos API.',
    };
  }

  const cred = parseCredentialFormat(rawKey);
  const endpointUrl = new URL(cred.baseUrl || 'https://api.scrapingdog.com/google_maps/photos');
  endpointUrl.searchParams.set('api_key', cred.apiKey);
  endpointUrl.searchParams.set('data_id', cleanDataId);
  endpointUrl.searchParams.set('language', cleanLang);
  if (cleanCategoryId) {
    endpointUrl.searchParams.set('category_id', cleanCategoryId);
  }
  if (cleanPageToken) {
    endpointUrl.searchParams.set('next_page_token', cleanPageToken);
  }

  const runRequest = async (): Promise<GoogleMapsPhotosResponse> => {
    try {
      const res = await fetchWithRetry(
        endpointUrl.toString(),
        {},
        {
          timeoutMs: SCRAPINGDOG_TIMEOUT_MS,
          maxRetries: 2,
          signal: params.signal,
          label: 'Google Maps Photos API',
        }
      );

      if (!res.ok) {
        const text = await res.text();
        const safeText = text.replace(/api_key=[^&\s"']+/gi, 'api_key=[REDACTED]').slice(0, 160);
        const msg =
          res.status === 401 || res.status === 403
            ? `Google Maps Photos API authorization failed (HTTP ${res.status}). Check GOOGLE_MAPS_PHOTOS_API.`
            : res.status === 429
              ? 'Google Maps Photos API rate limit reached. Please retry shortly.'
              : `Google Maps Photos HTTP ${res.status}: ${safeText}`;
        recordProviderUsage('google_maps_photos', false, 0, msg, { endpoint: 'google_maps/photos' });
        return {
          configured: true,
          enabled: true,
          cached: false,
          dataId: cleanDataId,
          photos: [],
          categories: [],
          totalPhotos: null,
          nextPageToken: null,
          requestsSent: 1,
          estimatedCredits: 0,
          error: msg,
        };
      }

      const data = (await res.json()) as {
        total_photos?: number | string;
        photos_count?: number | string;
        categories?: Array<{ category_id?: string; id?: string; name?: string; title?: string; count?: number }>;
        topics?: Array<{ category_id?: string; id?: string; name?: string; title?: string; count?: number }>;
        photos?: Array<Record<string, any>>;
        photos_results?: Array<Record<string, any>>;
        images?: Array<Record<string, any>>;
        next_page_token?: string;
        nextPageToken?: string;
        scrapingdog_pagination?: { next_page_token?: string; next?: string };
        serpapi_pagination?: { next_page_token?: string };
        pagination?: { next_page_token?: string };
        message?: string;
        error?: string;
      };

      const rawPhotosList = Array.isArray(data.photos)
        ? data.photos
        : Array.isArray(data.photos_results)
          ? data.photos_results
          : Array.isArray(data.images)
            ? data.images
            : [];

      if ((data.message || data.error) && rawPhotosList.length === 0) {
        const errText = String(data.message || data.error).slice(0, 200);
        // "No photos found" is an empty result rather than a fatal crash, but surface cleanly
        const isNoPhotos = /no photos|not found|empty/i.test(errText);
        recordProviderUsage('google_maps_photos', isNoPhotos, isNoPhotos ? 5 : 0, isNoPhotos ? undefined : errText, {
          endpoint: 'google_maps/photos',
          confirmedRemainingCredits: extractConfirmedCredits(res),
        });
        return {
          configured: true,
          enabled: true,
          cached: false,
          dataId: cleanDataId,
          photos: [],
          categories: [],
          totalPhotos: 0,
          nextPageToken: null,
          requestsSent: 1,
          estimatedCredits: isNoPhotos ? 5 : 0,
          error: isNoPhotos ? undefined : errText,
        };
      }

      recordProviderUsage('google_maps_photos', true, 5, undefined, {
        endpoint: 'google_maps/photos',
        confirmedRemainingCredits: extractConfirmedCredits(res),
      });

      const seenUrls = new Set<string>();
      const photos: BusinessPhoto[] = [];

      for (let idx = 0; idx < rawPhotosList.length; idx++) {
        const p = rawPhotosList[idx];
        if (!p || typeof p !== 'object') continue;
        const candidateImage = p.image || p.original || p.url || p.photo_url || p.thumbnail;
        const candidateThumb = p.thumbnail || p.small_image || candidateImage;
        if (!candidateImage || typeof candidateImage !== 'string' || !isSafePublicUrl(candidateImage)) {
          continue;
        }
        const safeImg = candidateImage.trim().slice(0, 1000);
        if (seenUrls.has(safeImg)) continue;
        seenUrls.add(safeImg);

        const safeThumb =
          typeof candidateThumb === 'string' && isSafePublicUrl(candidateThumb)
            ? candidateThumb.trim().slice(0, 1000)
            : safeImg;

        const submittedByRaw =
          typeof p.submitted_by === 'string'
            ? p.submitted_by
            : typeof p.user?.name === 'string'
              ? p.user.name
              : typeof p.author === 'string'
                ? p.author
                : undefined;

        const photoIdRaw = p.photo_id || p.id || `${cleanDataId}_${idx}_${safeImg.slice(-18)}`;
        photos.push({
          id: deterministicDocId('gm_photo', String(photoIdRaw)),
          imageUrl: safeImg,
          thumbnailUrl: safeThumb,
          caption: p.caption || p.title ? String(p.caption || p.title).slice(0, 220) : undefined,
          category: p.category || p.category_name ? String(p.category || p.category_name).slice(0, 80) : undefined,
          submittedBy: submittedByRaw ? submittedByRaw.slice(0, 120) : undefined,
          date: p.date ? String(p.date).slice(0, 60) : undefined,
          attribution: submittedByRaw ? `Photo by ${submittedByRaw.slice(0, 90)} · Google Maps` : 'Google Maps',
        });
      }

      const rawCats = Array.isArray(data.categories)
        ? data.categories
        : Array.isArray(data.topics)
          ? data.topics
          : [];
      const categories: BusinessPhotoCategory[] = rawCats
        .filter((c) => c && (c.category_id || c.id) && (c.name || c.title))
        .map((c) => ({
          categoryId: String(c.category_id || c.id).slice(0, 160),
          name: String(c.name || c.title).slice(0, 80),
          count: typeof c.count === 'number' ? c.count : undefined,
        }))
        .slice(0, 16);

      let tokenFromNextUrl: string | null = null;
      if (data.scrapingdog_pagination?.next) {
        try {
          tokenFromNextUrl = new URL(data.scrapingdog_pagination.next).searchParams.get('next_page_token');
        } catch {
          tokenFromNextUrl = null;
        }
      }

      const extractedNextToken =
        data.next_page_token ||
        data.scrapingdog_pagination?.next_page_token ||
        data.serpapi_pagination?.next_page_token ||
        data.pagination?.next_page_token ||
        data.nextPageToken ||
        tokenFromNextUrl ||
        null;

      const parsedTotal = parseEstimatedTotal(data.total_photos ?? data.photos_count);

      const responsePayload: GoogleMapsPhotosResponse = {
        configured: true,
        enabled: true,
        cached: false,
        dataId: cleanDataId,
        photos,
        categories,
        totalPhotos: parsedTotal ?? (photos.length > 0 ? photos.length : 0),
        nextPageToken: extractedNextToken ? String(extractedNextToken) : null,
        requestsSent: 1,
        estimatedCredits: 5,
      };

      // Cache photo metadata for 30 minutes (refs may expire after longer durations; refresh supported)
      setCachedResult(cacheKey, responsePayload, 30 * 60 * 1000);
      return responsePayload;
    } catch (err) {
      const rawMsg = formatProviderError('Google Maps Photos API', err, 'Google Maps Photos request failed');
      const msg = rawMsg.replace(/api_key=[^&\s"']+/gi, 'api_key=[REDACTED]');
      recordProviderUsage('google_maps_photos', false, 0, msg, { endpoint: 'google_maps/photos' });
      return {
        configured: true,
        enabled: true,
        cached: false,
        dataId: cleanDataId,
        photos: [],
        categories: [],
        totalPhotos: null,
        nextPageToken: null,
        requestsSent: 1,
        estimatedCredits: 0,
        error: msg,
      };
    } finally {
      inFlightPhotoRequests.delete(cacheKey);
    }
  };

  const promise = runRequest();
  if (!params.forceRefresh) {
    inFlightPhotoRequests.set(cacheKey, promise);
  }
  return promise;
}

// ============================================================================
// PRESERVED EXISTING GOOGLE SEARCH SCRAPER (Reused for Scholarship Discovery)
// ============================================================================

export async function searchScrapingdogGoogle(params: {
  query: string;
  country: string;
  page?: number;
  signal?: AbortSignal;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  results: ScrapingdogGoogleResult[];
  rawCount: number;
  estimatedTotalResults?: number | null;
  error?: string;
}> {
  if (!isProviderEnabled('scrapingdog')) {
    return {
      configured: isProviderConfigured('scrapingdog'),
      enabled: false,
      results: [],
      rawCount: 0,
      error: 'Scrapingdog Google Search provider is disabled.',
    };
  }
  const { key: rawKey } = getEffectiveProviderKey('scrapingdog');
  if (!rawKey) {
    return {
      configured: false,
      enabled: true,
      results: [],
      rawCount: 0,
      error: 'SCRAPINGDOG_API_KEY is not configured.',
    };
  }
  if (!canConsumeQuota('scrapingdog')) {
    return {
      configured: true,
      enabled: true,
      results: [],
      rawCount: 0,
      error: 'Daily Scrapingdog quota or budget cap reached.',
    };
  }

  const cred = parseCredentialFormat(rawKey);
  const { countryCode, googleDomain } = getCountryParams(params.country);
  const url = new URL('https://api.scrapingdog.com/google');
  url.searchParams.set('api_key', cred.apiKey);
  url.searchParams.set('query', params.query);
  url.searchParams.set('country', countryCode);
  url.searchParams.set('domain', googleDomain);
  url.searchParams.set('page', String(params.page ?? 0));

  try {
    const res = await fetchWithRetry(
      url.toString(),
      {},
      { timeoutMs: SCRAPINGDOG_TIMEOUT_MS, maxRetries: 2, signal: params.signal, label: 'Scrapingdog Google Search' }
    );
    if (!res.ok) {
      const text = await res.text();
      const msg = `Scrapingdog Search HTTP ${res.status}: ${text.slice(0, 160)}`;
      recordProviderUsage('scrapingdog', false, 0, msg, { endpoint: 'google' });
      return { configured: true, enabled: true, results: [], rawCount: 0, error: msg };
    }
    const data = (await res.json()) as {
      organic_results?: ScrapingdogGoogleResult[];
      search_information?: { total_results?: number | string };
      message?: string;
    };
    if (data.message && !data.organic_results) {
      recordProviderUsage('scrapingdog', false, 0, data.message, { endpoint: 'google' });
      return { configured: true, enabled: true, results: [], rawCount: 0, error: data.message };
    }
    recordProviderUsage('scrapingdog', true, 5, undefined, {
      endpoint: 'google',
      confirmedRemainingCredits: extractConfirmedCredits(res),
    });
    const list = Array.isArray(data.organic_results) ? data.organic_results : [];
    return {
      configured: true,
      enabled: true,
      results: list,
      rawCount: list.length,
      estimatedTotalResults: parseEstimatedTotal(data.search_information?.total_results),
    };
  } catch (err) {
    const msg = formatProviderError('Scrapingdog Google Search', err, 'Scrapingdog Search failed');
    recordProviderUsage('scrapingdog', false, 0, msg, { endpoint: 'google' });
    return { configured: true, enabled: true, results: [], rawCount: 0, error: msg };
  }
}

// ============================================================================
// C. GOOGLE_JOBS_API — Token-Paginated Job Discovery + Clean Content Formatting
// ============================================================================

const GOOGLE_JOBS_TIMEOUT_MS = 24000;

export function cleanJobProse(raw: string, maxChars = 1500): string {
  if (!raw) return '';
  let text = String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/[\u2022\u25AA\u25CF\u25E6\u25B8]/g, '- ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^(job\s*description|about\s*(the\s*)?(role|job|position)|overview)\s*[:\-]?\s*/i, '')
    .trim();

  if (text.length <= maxChars) return text;
  const sliced = text.slice(0, maxChars);
  const lastPeriod = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf('\n'));
  if (lastPeriod > maxChars * 0.55) {
    return `${sliced.slice(0, lastPeriod + 1).trim()}..`.replace(/\.\.$/, '');
  }
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 80 ? sliced.slice(0, lastSpace) : sliced).trim()}...`;
}

export function summarizeJobContent(raw: string, maxChars = 200): string {
  if (!raw) return '';
  let flat = String(raw)
    .replace(/^(company|location|budget|salary)\s*:[^.\n]+\.?\s*/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\u2022\u25AA\u25CF\u25E6\u25B8•]/g, ' ')
    .replace(/^(job\s*description|about\s*(the\s*)?(role|job|position)|overview|responsibilities|qualifications)\s*[:\-]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (flat.length <= maxChars) return flat;
  const slice = flat.slice(0, maxChars);
  const sentenceEnd = slice.search(/[.!?]\s+[A-Z]/);
  if (sentenceEnd >= 60 && sentenceEnd < maxChars - 10) {
    return slice.slice(0, sentenceEnd + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(' ');
  return `${(lastSpace > 60 ? slice.slice(0, lastSpace) : slice).trim()}...`;
}

function buildCleanGoogleJobsQuery(rawQuery: string, location?: string): string {
  // Remove conversational filler phrases that trigger timeouts / 400 on Google Jobs
  const cleanedRole = String(rawQuery || '')
    .replace(/^(looking\s+for\s+(an?|the)?|need\s+(an?|the)?|hiring\s+(an?|the)?|want\s+to\s+hire\s+(an?|the)?)\s+/i, '')
    .replace(/[(),]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanedLoc = String(location || '')
    .replace(/[(),]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanedLoc) return cleanedRole;
  const firstLocToken = cleanedLoc.split(' ')[0]?.toLowerCase() || '';
  if (firstLocToken && cleanedRole.toLowerCase().includes(firstLocToken)) {
    return cleanedRole;
  }
  return `${cleanedRole} ${cleanedLoc}`.trim();
}

function normalizeEmploymentType(raw: string): JobEmploymentType {
  const s = raw.toLowerCase();
  if (s.includes('intern')) return 'Internship';
  if (s.includes('freelance')) return 'Freelance';
  if (s.includes('contract')) return 'Contract';
  if (s.includes('part-time') || s.includes('part time')) return 'Part-time';
  if (s.includes('full-time') || s.includes('full time')) return 'Full-time';
  return 'Not specified';
}

function normalizeWorkMode(raw: string, wfh?: boolean): JobWorkMode {
  if (wfh) return 'Remote';
  const s = raw.toLowerCase();
  if (s.includes('remote') || s.includes('work from home')) return 'Remote';
  if (s.includes('hybrid')) return 'Hybrid';
  if (s.includes('on-site') || s.includes('onsite') || s.includes('in-office')) return 'On-site';
  return 'Not specified';
}

function extractSkillsHeuristic(text: string): string[] {
  const known = [
    'React', 'Next.js', 'TypeScript', 'JavaScript', 'Node.js', 'Python', 'Tailwind CSS',
    'UI/UX', 'Figma', 'Adobe Premiere', 'After Effects', 'Photoshop', 'Illustrator',
    'SEO', 'Google Ads', 'Social Media', 'Content Writing', 'Cybersecurity', 'AWS',
    'Docker', 'Kubernetes', 'DevOps', 'Machine Learning', 'Data Analytics', 'SQL',
    'Flutter', 'React Native', 'Java', 'Go', 'GraphQL',
  ];
  const lower = text.toLowerCase();
  return known.filter((k) => lower.includes(k.toLowerCase())).slice(0, 10);
}

export async function searchGoogleJobsUnified(params: {
  query: string;
  country: string;
  location?: string;
  category?: string;
  nextPageToken?: string;
  signal?: AbortSignal;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  jobs: JobListing[];
  rawCount: number;
  nextPageToken: string | null;
  estimatedTotalResults?: number | null;
  httpStatus?: number;
  error?: string;
}> {
  if (!isProviderEnabled('google_jobs')) {
    return {
      configured: isProviderConfigured('google_jobs'),
      enabled: false,
      jobs: [],
      rawCount: 0,
      nextPageToken: null,
      error: 'Google Jobs API is disabled by admin.',
    };
  }
  const { key: rawKey, resolvedFrom } = getEffectiveProviderKey('google_jobs', ['scrapingdog']);
  if (!rawKey) {
    return {
      configured: false,
      enabled: true,
      jobs: [],
      rawCount: 0,
      nextPageToken: null,
      error: 'GOOGLE_JOBS_API is not configured. Add it in server secrets or Admin Data Sources.',
    };
  }
  if (!canConsumeQuota('google_jobs')) {
    return {
      configured: true,
      enabled: true,
      jobs: [],
      rawCount: 0,
      nextPageToken: null,
      error: 'Daily quota or budget cap reached for Google Jobs API.',
    };
  }

  const cred = parseCredentialFormat(rawKey);
  const trackId: ProviderId = resolvedFrom === 'google_jobs' ? 'google_jobs' : resolvedFrom;
  const { countryCode } = getCountryParams(params.country);
  const primaryQuery = buildCleanGoogleJobsQuery(params.query, params.location);

  const executeGoogleJobsFetch = async (queryText: string, includeLang: boolean) => {
    const url = new URL(cred.baseUrl || 'https://api.scrapingdog.com/google_jobs');
    url.searchParams.set('api_key', cred.apiKey);
    url.searchParams.set('query', queryText);
    if (countryCode) {
      url.searchParams.set('country', countryCode);
    }
    if (includeLang) {
      url.searchParams.set('language', 'en');
    }
    if (params.nextPageToken) {
      url.searchParams.set('next_page_token', params.nextPageToken);
    }
    return fetchWithRetry(
      url.toString(),
      {},
      { timeoutMs: GOOGLE_JOBS_TIMEOUT_MS, maxRetries: 1, signal: params.signal, label: 'Google Jobs API' }
    );
  };

  try {
    let res = await executeGoogleJobsFetch(primaryQuery, true);

    // Self-healing fallback: if first page returns HTTP 400 with "something went wrong", retry once with simplified query & no extra params
    if (!res.ok && res.status === 400 && !params.nextPageToken) {
      const simplifiedQuery = buildCleanGoogleJobsQuery(params.query).split(' ').slice(0, 5).join(' ');
      if (simplifiedQuery && simplifiedQuery !== primaryQuery) {
        res = await executeGoogleJobsFetch(simplifiedQuery, false);
      }
    }

    if (!res.ok) {
      const text = await res.text();
      const safeMsg = text.replace(/api_key=[^&\s"']+/gi, 'api_key=[REDACTED]').slice(0, 160);
      const msg = `Google Jobs HTTP ${res.status}: ${safeMsg}`;
      // Don't pollute provider failure logs when a pagination token on page 2+ simply expires/ends
      if (!params.nextPageToken || res.status !== 400) {
        recordProviderUsage(trackId, false, 0, msg, { endpoint: 'google_jobs' });
      }
      return {
        configured: true,
        enabled: true,
        jobs: [],
        rawCount: 0,
        nextPageToken: null,
        httpStatus: res.status,
        error: msg,
      };
    }

    const data = (await res.json()) as {
      jobs_results?: ScrapingdogJobResult[];
      next_page_token?: string;
      nextPageToken?: string;
      scrapingdog_pagination?: { next_page_token?: string; next?: string };
      serpapi_pagination?: { next_page_token?: string };
      pagination?: { next_page_token?: string };
      search_information?: { total_results?: number | string };
      message?: string;
    };
    if (data.message && !data.jobs_results) {
      if (!params.nextPageToken) {
        recordProviderUsage(trackId, false, 0, data.message, { endpoint: 'google_jobs' });
      }
      return {
        configured: true,
        enabled: true,
        jobs: [],
        rawCount: 0,
        nextPageToken: null,
        error: data.message,
      };
    }

    recordProviderUsage(trackId, true, 5, undefined, {
      endpoint: 'google_jobs',
      confirmedRemainingCredits: extractConfirmedCredits(res),
    });

    const now = new Date().toISOString();
    const raw = Array.isArray(data.jobs_results) ? data.jobs_results : [];
    let tokenFromNextUrl: string | null = null;
    if (data.scrapingdog_pagination?.next) {
      try {
        tokenFromNextUrl = new URL(data.scrapingdog_pagination.next).searchParams.get('next_page_token');
      } catch {
        tokenFromNextUrl = null;
      }
    }
    const extractedNextToken =
      data.scrapingdog_pagination?.next_page_token ||
      data.next_page_token ||
      data.serpapi_pagination?.next_page_token ||
      data.pagination?.next_page_token ||
      data.nextPageToken ||
      tokenFromNextUrl ||
      null;

    const jobs: JobListing[] = raw.map((job, idx) => {
      const applyLink = job.apply_options?.[0]?.link || job.source_link || job.share_link || '';
      const originalLink = job.source_link || job.share_link || applyLink;
      const cleanedDesc = cleanJobProse(job.description || job.title || '', 1600);
      const summary = summarizeJobContent(cleanedDesc || job.title || '', 205);
      const schedule = job.detected_extensions?.schedule_type || '';
      const rawLogo = job.thumbnail || job.company_logo || job.logo;
      const companyLogo =
        typeof rawLogo === 'string' && isSafePublicUrl(rawLogo) ? rawLogo.trim().slice(0, 600) : undefined;
      const requirements = (job.job_highlights || [])
        .flatMap((h) => h.items || [])
        .map((item) => cleanJobProse(String(item), 180))
        .filter(Boolean)
        .slice(0, 6);
      const seed =
        job.job_id ||
        `${job.title || 'job'}_${job.company_name || ''}_${job.location || ''}_${idx}`;
      return {
        id: deterministicDocId('gj', String(seed)),
        externalJobId: job.job_id ? String(job.job_id).slice(0, 120) : undefined,
        title: (job.title || 'Job Opportunity').slice(0, 220),
        company: (job.company_name || 'Company not specified').slice(0, 150),
        companyLogo,
        summary,
        description: cleanedDesc,
        requirements,
        skills: extractSkillsHeuristic(`${job.title || ''} ${cleanedDesc}`),
        category: params.category || undefined,
        location: (job.location || params.location || 'Not specified').slice(0, 150),
        country: params.country,
        employmentType: normalizeEmploymentType(`${schedule} ${job.title || ''}`),
        workMode: normalizeWorkMode(
          `${job.location || ''} ${cleanedDesc}`,
          job.detected_extensions?.work_from_home
        ),
        salary: job.detected_extensions?.salary ? job.detected_extensions.salary.slice(0, 110) : 'Not specified',
        postedDate: job.detected_extensions?.posted_at || 'Not specified',
        deadline: 'Not specified',
        sourceProvider: 'Google Jobs',
        originalUrl: (originalLink || '').slice(0, 590) || 'Not available',
        applicationUrl: (applyLink || originalLink || '').slice(0, 590) || 'Not available',
        lastVerifiedAt: now,
        status: 'active',
        isDemo: false,
      };
    });

    return {
      configured: true,
      enabled: true,
      jobs,
      rawCount: raw.length,
      nextPageToken: extractedNextToken ? String(extractedNextToken) : null,
      estimatedTotalResults: parseEstimatedTotal(data.search_information?.total_results),
    };
  } catch (err) {
    const msg = formatProviderError('Google Jobs API', err, 'Google Jobs request failed');
    recordProviderUsage(trackId, false, 0, msg, { endpoint: 'google_jobs' });
    return { configured: true, enabled: true, jobs: [], rawCount: 0, nextPageToken: null, error: msg };
  }
}

export async function searchGoogleJobsPaginated(params: {
  query: string;
  country: string;
  location?: string;
  category?: string;
  targetCount: number;
  startToken?: string | null;
  maxPages?: number;
  signal?: AbortSignal;
  onPageFetched?: (info: { pageNumber: number; jobsOnPage: number; cumulativeUnique: number }) => void;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  jobs: JobListing[];
  rawCount: number;
  pagesFetched: number;
  requestsSent: number;
  failedRequests: number;
  estimatedCredits: number;
  estimatedTotalResults: number | null;
  nextPageToken: string | null;
  exhausted: boolean;
  errors: string[];
}> {
  const maxPages = Math.min(10, Math.max(1, params.maxPages ?? 8));
  const collected: JobListing[] = [];
  const seenKeys = new Set<string>();
  const usedTokens = new Set<string>();

  let currentToken: string | null = params.startToken || null;
  let rawCount = 0;
  let pagesFetched = 0;
  let requestsSent = 0;
  let failedRequests = 0;
  let estimatedTotalResults: number | null = null;
  let exhausted = false;
  const errors: string[] = [];
  let configured = true;
  let enabled = true;

  for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
    if (params.signal?.aborted) break;
    if (collected.length >= params.targetCount) break;
    if (pageIdx > 0 && !currentToken) {
      exhausted = true;
      break;
    }
    if (currentToken && usedTokens.has(currentToken)) {
      exhausted = true;
      break;
    }
    if (currentToken) usedTokens.add(currentToken);

    requestsSent += 1;
    const res = await searchGoogleJobsUnified({
      query: params.query,
      country: params.country,
      location: params.location,
      category: params.category,
      nextPageToken: currentToken || undefined,
      signal: params.signal,
    });

    configured = res.configured;
    enabled = res.enabled;

    if (!res.configured || !res.enabled) {
      if (res.error) errors.push(res.error);
      failedRequests += 1;
      exhausted = true;
      break;
    }
    if (res.error) {
      // Scrapingdog Google Jobs often returns 400 when a page 2+ pagination token has no more pages
      if (pageIdx > 0 && collected.length > 0 && res.httpStatus === 400) {
        exhausted = true;
        currentToken = null;
        break;
      }
      failedRequests += 1;
      errors.push(res.error);
      break;
    }

    pagesFetched += 1;
    rawCount += res.rawCount;
    if (res.estimatedTotalResults && !estimatedTotalResults) {
      estimatedTotalResults = res.estimatedTotalResults;
    }

    let addedHere = 0;
    for (const j of res.jobs) {
      const k =
        j.externalJobId ||
        `${j.title.toLowerCase()}::${j.company.toLowerCase()}::${j.location.toLowerCase()}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      collected.push(j);
      addedHere += 1;
    }

    params.onPageFetched?.({
      pageNumber: pageIdx + 1,
      jobsOnPage: res.jobs.length,
      cumulativeUnique: collected.length,
    });

    currentToken = res.nextPageToken && !usedTokens.has(res.nextPageToken) ? res.nextPageToken : null;
    if (res.rawCount === 0 || addedHere === 0 || !currentToken) {
      if (!currentToken) exhausted = true;
      break;
    }

    if (collected.length >= params.targetCount) break;
    await sleepAbortable(250, params.signal);
  }

  return {
    configured,
    enabled,
    jobs: collected,
    rawCount,
    pagesFetched,
    requestsSent,
    failedRequests,
    estimatedCredits: pagesFetched * 5,
    estimatedTotalResults,
    nextPageToken: currentToken,
    exhausted: exhausted || !currentToken,
    errors,
  };
}

// Legacy wrapper preserved for existing HiringOpportunitiesView (`/api/discovery/opportunities`)
export async function searchScrapingdogJobs(params: {
  query: string;
  country: string;
  signal?: AbortSignal;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  opportunities: HiringOpportunity[];
  error?: string;
}> {
  const res = await searchGoogleJobsPaginated({
    query: params.query,
    country: params.country,
    targetCount: 20,
    maxPages: 2,
    signal: params.signal,
  });
  const opportunities: HiringOpportunity[] = res.jobs.map((j) => ({
    id: j.id,
    title: j.title,
    summary: j.summary || summarizeJobContent(j.description, 200),
    originalText: cleanJobProse(j.description, 900),
    companyName: j.company !== 'Company not specified' ? j.company : undefined,
    companyLogo: j.companyLogo,
    skillsRequired: j.skills,
    budget: j.salary !== 'Not specified' ? j.salary : undefined,
    location: j.location !== 'Not specified' ? j.location : undefined,
    workMode: j.workMode !== 'Not specified' ? j.workMode : undefined,
    publishedAt: j.postedDate !== 'Not specified' ? j.postedDate : undefined,
    sourceName: j.sourceProvider,
    sourceUrl: j.originalUrl,
    aiClassification:
      j.employmentType === 'Freelance'
        ? 'Freelance Project'
        : j.employmentType === 'Contract'
          ? 'Contract Work'
          : j.employmentType === 'Internship'
            ? 'Internship'
            : j.employmentType === 'Part-time'
              ? 'Part-Time Job'
              : 'Full-Time Job',
    confidenceScore: 76,
    isDemo: false,
    discoveredAt: j.lastVerifiedAt,
  }));
  return {
    configured: res.configured,
    enabled: res.enabled,
    opportunities,
    error: res.jobs.length > 0 ? undefined : res.errors[0],
  };
}

// ============================================================================
// D. LINKEDIN_JOBS_API — Sequential Page-Based Pagination (page=1, 2, 3...)
// ============================================================================

export async function searchLinkedInJobs(params: {
  query: string;
  country: string;
  location?: string;
  category?: string;
  page?: number;
  signal?: AbortSignal;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  jobs: JobListing[];
  rawCount: number;
  nextPage: number | null;
  hasMore: boolean;
  error?: string;
}> {
  if (!isProviderEnabled('linkedin_jobs')) {
    return {
      configured: isProviderConfigured('linkedin_jobs'),
      enabled: false,
      jobs: [],
      rawCount: 0,
      nextPage: null,
      hasMore: false,
      error: 'LinkedIn Jobs API is disabled by admin.',
    };
  }
  const { key: rawKey, resolvedFrom } = getEffectiveProviderKey('linkedin_jobs', ['scrapingdog']);
  if (!rawKey) {
    return {
      configured: false,
      enabled: true,
      jobs: [],
      rawCount: 0,
      nextPage: null,
      hasMore: false,
      error: 'LINKEDIN_JOBS_API is not configured. Add it in server secrets or Admin Data Sources.',
    };
  }
  if (!canConsumeQuota('linkedin_jobs')) {
    return {
      configured: true,
      enabled: true,
      jobs: [],
      rawCount: 0,
      nextPage: null,
      hasMore: false,
      error: 'Daily quota or budget cap reached for LinkedIn Jobs API.',
    };
  }

  const cred = parseCredentialFormat(rawKey);
  const trackId: ProviderId = resolvedFrom === 'linkedin_jobs' ? 'linkedin_jobs' : resolvedFrom;
  const { linkedinGeoId } = getCountryParams(params.country);
  const currentPage = Math.max(1, Number(params.page) || 1);

  const url = new URL(cred.baseUrl || 'https://api.scrapingdog.com/linkedinjobs/');
  url.searchParams.set('api_key', cred.apiKey);
  url.searchParams.set('field', params.query);
  url.searchParams.set('geoid', linkedinGeoId);
  if (params.location) {
    url.searchParams.set('location', params.location);
  }
  url.searchParams.set('page', String(currentPage));

  try {
    const res = await fetchWithRetry(
      url.toString(),
      {},
      { timeoutMs: SCRAPINGDOG_TIMEOUT_MS, maxRetries: 2, signal: params.signal, label: 'LinkedIn Jobs API' }
    );
    if (!res.ok) {
      const text = await res.text();
      const msg = `LinkedIn Jobs HTTP ${res.status}: ${text.slice(0, 160)}`;
      recordProviderUsage(trackId, false, 0, msg, { endpoint: 'linkedinjobs' });
      return { configured: true, enabled: true, jobs: [], rawCount: 0, nextPage: null, hasMore: false, error: msg };
    }
    const payload = (await res.json()) as
      | ScrapingdogLinkedInJobResult[]
      | { jobs?: ScrapingdogLinkedInJobResult[]; data?: ScrapingdogLinkedInJobResult[]; message?: string };

    if (!Array.isArray(payload) && payload.message && !payload.jobs && !payload.data) {
      recordProviderUsage(trackId, false, 0, payload.message, { endpoint: 'linkedinjobs' });
      return {
        configured: true,
        enabled: true,
        jobs: [],
        rawCount: 0,
        nextPage: null,
        hasMore: false,
        error: payload.message,
      };
    }

    recordProviderUsage(trackId, true, 5, undefined, {
      endpoint: 'linkedinjobs',
      confirmedRemainingCredits: extractConfirmedCredits(res),
    });

    const rawList: ScrapingdogLinkedInJobResult[] = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.jobs)
        ? payload.jobs
        : Array.isArray(payload.data)
          ? payload.data
          : [];

    const now = new Date().toISOString();
    const jobs: JobListing[] = rawList.map((item, idx) => {
      const title = (item.job_position || 'LinkedIn Job Opportunity').slice(0, 220);
      const cleanedDesc = cleanJobProse(
        item.job_description || `${title} at ${item.company_name || 'Hiring Organization'}`,
        1600
      );
      const summary = summarizeJobContent(cleanedDesc, 205);
      const link = (item.job_link || '').slice(0, 590);
      const companyLogo =
        item.company_logo_url && isSafePublicUrl(item.company_logo_url)
          ? item.company_logo_url.trim().slice(0, 600)
          : undefined;
      const seed =
        item.job_id ||
        item.job_link ||
        `${title}_${item.company_name || ''}_${item.job_location || ''}_${currentPage}_${idx}`;
      return {
        id: deterministicDocId('li_job', String(seed)),
        externalJobId: item.job_id ? String(item.job_id).slice(0, 120) : undefined,
        title,
        company: (item.company_name || 'Company not specified').slice(0, 150),
        companyLogo,
        summary,
        description: cleanedDesc,
        requirements: [],
        skills: extractSkillsHeuristic(`${title} ${cleanedDesc}`),
        category: params.category || undefined,
        location: (item.job_location || params.location || 'Not specified').slice(0, 150),
        country: params.country,
        employmentType: normalizeEmploymentType(`${item.employment_type || ''} ${title}`),
        workMode: normalizeWorkMode(`${item.job_location || ''} ${title} ${cleanedDesc}`),
        experienceLevel: item.seniority_level || undefined,
        salary: item.salary ? String(item.salary).slice(0, 110) : 'Not specified',
        postedDate: item.job_posting_date || 'Not specified',
        deadline: 'Not specified',
        sourceProvider: 'LinkedIn Jobs',
        originalUrl: link || 'Not available',
        applicationUrl: link || 'Not available',
        lastVerifiedAt: now,
        status: 'active',
        isDemo: false,
      };
    });

    const hasMore = rawList.length > 0;
    return {
      configured: true,
      enabled: true,
      jobs,
      rawCount: rawList.length,
      nextPage: hasMore ? currentPage + 1 : null,
      hasMore,
    };
  } catch (err) {
    const msg = formatProviderError('LinkedIn Jobs API', err, 'LinkedIn Jobs request failed');
    recordProviderUsage(trackId, false, 0, msg, { endpoint: 'linkedinjobs' });
    return { configured: true, enabled: true, jobs: [], rawCount: 0, nextPage: null, hasMore: false, error: msg };
  }
}

export async function searchLinkedInJobsPaginated(params: {
  query: string;
  country: string;
  location?: string;
  category?: string;
  targetCount: number;
  startPage?: number;
  maxPages?: number;
  signal?: AbortSignal;
  onPageFetched?: (info: { pageNumber: number; jobsOnPage: number; cumulativeUnique: number }) => void;
}): Promise<{
  configured: boolean;
  enabled: boolean;
  jobs: JobListing[];
  rawCount: number;
  pagesFetched: number;
  requestsSent: number;
  failedRequests: number;
  estimatedCredits: number;
  nextPage: number | null;
  exhausted: boolean;
  errors: string[];
}> {
  const maxPages = Math.min(12, Math.max(1, params.maxPages ?? 8));
  const collected: JobListing[] = [];
  const seenKeys = new Set<string>();
  let currentPage: number | null = Math.max(1, params.startPage ?? 1);
  let rawCount = 0;
  let pagesFetched = 0;
  let requestsSent = 0;
  let failedRequests = 0;
  let exhausted = false;
  const errors: string[] = [];
  let configured = true;
  let enabled = true;

  for (let idx = 0; idx < maxPages; idx++) {
    if (params.signal?.aborted) break;
    if (collected.length >= params.targetCount) break;
    if (currentPage === null) {
      exhausted = true;
      break;
    }

    requestsSent += 1;
    const res = await searchLinkedInJobs({
      query: params.query,
      country: params.country,
      location: params.location,
      category: params.category,
      page: currentPage,
      signal: params.signal,
    });

    configured = res.configured;
    enabled = res.enabled;

    if (!res.configured || !res.enabled) {
      if (res.error) errors.push(res.error);
      failedRequests += 1;
      exhausted = true;
      break;
    }
    if (res.error) {
      failedRequests += 1;
      errors.push(res.error);
      break;
    }

    pagesFetched += 1;
    rawCount += res.rawCount;

    let addedHere = 0;
    for (const j of res.jobs) {
      const k =
        j.externalJobId ||
        `${j.originalUrl}::${j.title.toLowerCase()}::${j.company.toLowerCase()}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      collected.push(j);
      addedHere += 1;
    }

    params.onPageFetched?.({
      pageNumber: currentPage,
      jobsOnPage: res.jobs.length,
      cumulativeUnique: collected.length,
    });

    if (res.rawCount === 0 || addedHere === 0 || !res.hasMore) {
      currentPage = null;
      exhausted = true;
      break;
    }

    currentPage = res.nextPage;
    if (collected.length >= params.targetCount) break;
    await sleepAbortable(250, params.signal);
  }

  return {
    configured,
    enabled,
    jobs: collected,
    rawCount,
    pagesFetched,
    requestsSent,
    failedRequests,
    estimatedCredits: pagesFetched * 5,
    nextPage: currentPage,
    exhausted: exhausted || currentPage === null,
    errors,
  };
}

function computeInitialHeuristicScore(input: {
  hasWebsite: boolean;
  hasPhone: boolean;
  rating?: number;
  reviews?: number;
}): number {
  let score = 45;
  if (!input.hasWebsite) score += 22;
  if (input.hasPhone) score += 10;
  if (typeof input.reviews === 'number' && input.reviews < 40) score += 12;
  else if (typeof input.reviews === 'number' && input.reviews >= 40) score += 6;
  if (typeof input.rating === 'number' && input.rating >= 3.5 && input.rating <= 4.4) score += 8;
  return Math.min(96, Math.max(20, score));
}

// ============================================================================
// E. AGENCY / COMPANY MAPS PHOTOS ENRICHMENT FOR HIRING & JOB LISTINGS
// ============================================================================

const GENERIC_COMPANY_RE = /^(company\s+not\s+specified|not\s+stated|not\s+specified|confidential|freelance|hiring\s+organization|self[\s-]employed|unknown|anonymous|n\/a)$/i;

export interface CompanyPhotosResolution {
  configured: boolean;
  enabled: boolean;
  cached: boolean;
  dataId: string;
  photos: BusinessPhoto[];
  categories: BusinessPhotoCategory[];
  totalPhotos: number | null;
  nextPageToken: string | null;
  companyAddress?: string;
  companyRating?: number;
  companyReviewCount?: number;
  companyMapsUrl?: string;
  mainPhoto?: string;
  error?: string;
}

export async function resolveCompanyMapsPhotos(params: {
  companyName: string;
  location?: string;
  country?: string;
  dataId?: string;
  categoryId?: string;
  nextPageToken?: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<CompanyPhotosResolution> {
  const cleanCompany = String(params.companyName || '').trim().slice(0, 140);
  if (!cleanCompany || GENERIC_COMPANY_RE.test(cleanCompany)) {
    return {
      configured: isProviderConfigured('google_maps_photos'),
      enabled: isProviderEnabled('google_maps_photos'),
      cached: false,
      dataId: '',
      photos: [],
      categories: [],
      totalPhotos: 0,
      nextPageToken: null,
      error: 'Company or agency name is not specified for this listing.',
    };
  }

  let dataId = params.dataId ? String(params.dataId).trim().slice(0, 180) : '';
  let companyAddress: string | undefined;
  let companyRating: number | undefined;
  let companyReviewCount: number | undefined;
  let companyMapsUrl: string | undefined;
  let fallbackMainPhoto: string | undefined;

  const cleanCity = (params.location || '')
    .split(',')[0]
    .replace(/\b(remote|anywhere|hybrid|on-?site|india)\b/gi, '')
    .trim() || 'Jaipur';
  const cleanCountry = params.country || 'India';
  const shortCompany =
    cleanCompany
      .replace(/\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|inc\.?|llc|llp)\b/gi, '')
      .replace(/[,.]+$/, '')
      .trim() || cleanCompany;
  const mapLookupKey = `company_maps_place:${shortCompany.toLowerCase()}::${cleanCity.toLowerCase()}::${cleanCountry.toLowerCase()}`;

  if (!dataId) {
    const cachedPlace = !params.forceRefresh
      ? getCachedResult<{ lead: BusinessLead | null }>(mapLookupKey)
      : null;
    let matchedLead: BusinessLead | null = cachedPlace ? cachedPlace.lead : null;

    if (!cachedPlace) {
      const mapsRes = await searchScrapingdogMaps({
        query: shortCompany,
        country: cleanCountry,
        city: cleanCity,
        category: 'Agency / Company',
        service: '',
        signal: params.signal,
      });
      const normComp = shortCompany.toLowerCase().replace(/[^a-z0-9]/g, '');
      matchedLead =
        mapsRes.leads.find((l) => {
          const normLead = l.businessName.toLowerCase().replace(/[^a-z0-9]/g, '');
          return Boolean(l.dataId) && (normLead.includes(normComp.slice(0, 7)) || normComp.includes(normLead.slice(0, 7)));
        }) ||
        mapsRes.leads.find((l) => Boolean(l.dataId)) ||
        null;
      setCachedResult(mapLookupKey, { lead: matchedLead }, 30 * 60 * 1000);
    }

    if (matchedLead?.dataId) {
      dataId = matchedLead.dataId;
      companyAddress = matchedLead.address || matchedLead.location;
      companyRating = matchedLead.rating;
      companyReviewCount = matchedLead.reviewCount;
      companyMapsUrl = matchedLead.sourceUrl;
      fallbackMainPhoto = matchedLead.mainPhoto;
    }
  }

  if (!dataId) {
    return {
      configured: isProviderConfigured('google_maps_photos'),
      enabled: isProviderEnabled('google_maps_photos'),
      cached: false,
      dataId: '',
      photos: [],
      categories: [],
      totalPhotos: 0,
      nextPageToken: null,
      error: `No Google Maps profile found for "${cleanCompany}".`,
    };
  }

  const photoRes = await fetchGoogleMapsPhotos({
    dataId,
    categoryId: params.categoryId,
    nextPageToken: params.nextPageToken,
    forceRefresh: params.forceRefresh,
    signal: params.signal,
  });

  const mainPhoto =
    photoRes.photos[0]?.thumbnailUrl || photoRes.photos[0]?.imageUrl || fallbackMainPhoto;

  return {
    configured: photoRes.configured,
    enabled: photoRes.enabled,
    cached: photoRes.cached,
    dataId,
    photos: photoRes.photos,
    categories: photoRes.categories,
    totalPhotos: photoRes.totalPhotos,
    nextPageToken: photoRes.nextPageToken,
    companyAddress,
    companyRating,
    companyReviewCount,
    companyMapsUrl,
    mainPhoto,
    error: photoRes.error,
  };
}

export async function hydrateCompanyPhotosForJobs(
  jobs: JobListing[],
  country: string,
  maxCompanies = 3
): Promise<void> {
  if (!isProviderEnabled('google_maps_photos')) return;
  const { key } = getEffectiveProviderKey('google_maps_photos', ['google_maps_places', 'google_maps_search', 'scrapingdog']);
  if (!key || jobs.length === 0) return;

  const uniqueTargets: Array<{ company: string; location: string }> = [];
  const seenCompanies = new Set<string>();
  for (const job of jobs) {
    const comp = (job.company || '').trim();
    if (!comp || GENERIC_COMPANY_RE.test(comp)) continue;
    const norm = comp.toLowerCase();
    if (seenCompanies.has(norm)) continue;
    seenCompanies.add(norm);
    uniqueTargets.push({ company: comp, location: job.location });
    if (uniqueTargets.length >= maxCompanies) break;
  }

  if (uniqueTargets.length === 0) return;

  const resolvedMap = new Map<string, CompanyPhotosResolution>();
  const batchController = new AbortController();
  const timer = setTimeout(() => batchController.abort(), 16000);

  try {
    await Promise.all(
      uniqueTargets.map(async (t) => {
        try {
          const res = await resolveCompanyMapsPhotos({
            companyName: t.company,
            location: t.location,
            country,
            signal: batchController.signal,
          });
          if (res.photos.length > 0 || res.mainPhoto) {
            resolvedMap.set(t.company.toLowerCase(), res);
          }
        } catch {
          // Non-fatal: company photos never block job results
        }
      })
    );
  } finally {
    clearTimeout(timer);
  }

  for (const job of jobs) {
    const match = resolvedMap.get((job.company || '').trim().toLowerCase());
    if (!match) continue;
    job.dataId = match.dataId;
    job.mainPhoto = match.mainPhoto;
    job.photos = match.photos.slice(0, 6);
    job.photoCount = match.totalPhotos ?? match.photos.length;
    job.photoCategories = match.categories;
    job.photosNextPageToken = match.nextPageToken;
    job.photosLoaded = true;
    if (match.companyAddress) job.companyAddress = match.companyAddress;
    if (match.companyRating != null) job.companyRating = match.companyRating;
    if (match.companyReviewCount != null) job.companyReviewCount = match.companyReviewCount;
    if (match.companyMapsUrl) job.companyMapsUrl = match.companyMapsUrl;
  }
}

export async function hydrateCompanyPhotosForOpportunities(
  opportunities: HiringOpportunity[],
  country: string,
  maxCompanies = 3
): Promise<void> {
  if (!isProviderEnabled('google_maps_photos')) return;
  const { key } = getEffectiveProviderKey('google_maps_photos', ['google_maps_places', 'google_maps_search', 'scrapingdog']);
  if (!key || opportunities.length === 0) return;

  const uniqueTargets: Array<{ company: string; location: string }> = [];
  const seenCompanies = new Set<string>();
  for (const op of opportunities) {
    const comp = (op.companyName || '').trim();
    if (!comp || GENERIC_COMPANY_RE.test(comp)) continue;
    const norm = comp.toLowerCase();
    if (seenCompanies.has(norm)) continue;
    seenCompanies.add(norm);
    uniqueTargets.push({ company: comp, location: op.location || '' });
    if (uniqueTargets.length >= maxCompanies) break;
  }

  if (uniqueTargets.length === 0) return;

  const resolvedMap = new Map<string, CompanyPhotosResolution>();
  const batchController = new AbortController();
  const timer = setTimeout(() => batchController.abort(), 16000);

  try {
    await Promise.all(
      uniqueTargets.map(async (t) => {
        try {
          const res = await resolveCompanyMapsPhotos({
            companyName: t.company,
            location: t.location,
            country,
            signal: batchController.signal,
          });
          if (res.photos.length > 0 || res.mainPhoto) {
            resolvedMap.set(t.company.toLowerCase(), res);
          }
        } catch {
          // Non-fatal
        }
      })
    );
  } finally {
    clearTimeout(timer);
  }

  for (const op of opportunities) {
    const match = resolvedMap.get((op.companyName || '').trim().toLowerCase());
    if (!match) continue;
    op.dataId = match.dataId;
    op.mainPhoto = match.mainPhoto;
    op.photos = match.photos.slice(0, 6);
    op.photoCount = match.totalPhotos ?? match.photos.length;
    op.photoCategories = match.categories;
    op.photosNextPageToken = match.nextPageToken;
    op.photosLoaded = true;
    if (match.companyAddress) op.companyAddress = match.companyAddress;
    if (match.companyRating != null) op.companyRating = match.companyRating;
    if (match.companyReviewCount != null) op.companyReviewCount = match.companyReviewCount;
    if (match.companyMapsUrl) op.companyMapsUrl = match.companyMapsUrl;
  }
}
