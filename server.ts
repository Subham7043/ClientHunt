import express from 'express';
import path from 'node:path';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import {
  type AuthenticatedRequest,
  createRateLimiter,
  requireAdmin,
  requireAuth,
} from './server/auth.ts';
import {
  analyzeBusinessWithGemini,
  classifyHiringPosts,
  evaluateScholarshipEligibility,
  extractScholarshipFromPageText,
  generateJobApplicationDraft,
  generatePitchWithGemini,
  getAiTelemetry,
  matchJobToFreelancer,
  parseScholarshipNaturalLanguageQuery,
} from './server/ai.ts';
import {
  cleanJobProse,
  enrichPlaceWithGoogleMapsPlaces,
  fetchGoogleMapsPhotos,
  hydrateCompanyPhotosForJobs,
  hydrateCompanyPhotosForOpportunities,
  resolveCompanyMapsPhotos,
  searchGoogleJobsPaginated,
  searchGoogleJobsUnified,
  searchLinkedInJobs,
  searchLinkedInJobsPaginated,
  searchScrapingdogGoogle,
  searchScrapingdogJobs,
  searchScrapingdogMaps,
  searchScrapingdogMapsPaginated,
  summarizeJobContent,
} from './server/providers/scrapingdog.ts';
import {
  buildFallbackScholarshipFromSignal,
  classifyScholarshipSource,
  discoverScholarshipsViaGoogleSearch,
  fetchOfficialScholarshipPageText,
  type ScholarshipSearchCandidate,
} from './server/providers/scholarships.ts';
import {
  searchBraveWeb,
  searchFoursquarePlaces,
  searchOpenStreetMapBusinesses,
  verifyDomainWithHunter,
} from './server/providers/secondary.ts';
import {
  buildBusinessDiscoveryQueries,
  buildJobDiscoveryQueries,
  buildScholarshipDiscoveryQueries,
  cancelManagedRun,
  clearStoredModuleResults,
  createEmptyContinuation,
  createManagedRun,
  getManagedRunProgress,
  normalizeBulkLimit,
  patchStoredBusinessLead,
  patchStoredJobListing,
  queryStoredModuleResults,
  runBounded,
  sleepAbortable,
  updateManagedRun,
  upsertStoredModuleResults,
} from './server/providers/bulk.ts';
import {
  deduplicateBusinessLeads,
  deduplicateJobListings,
  deduplicateOpportunities,
  deduplicateScholarshipRecords,
  extractDomain,
  getAllProviderHealth,
  getApiBudgetConfig,
  getCachedResult,
  getEffectiveProviderKey,
  getFailedRequestLogs,
  isProviderConfigured,
  isProviderEnabled,
  isSafePublicUrl,
  sanitizeLeadId,
  setApiBudgetCap,
  setCachedResult,
  updateProviderConfig,
} from './server/providers/types.ts';
import type {
  BusinessLead,
  DiscoveryContinuation,
  DiscoveryModule,
  DiscoveryTelemetry,
  EducationInstitution,
  HiringOpportunity,
  JobListing,
  ProviderId,
  ScholarshipRecord,
} from './src/types/domain.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

const discoveryLimiter = createRateLimiter('discovery', 20, 60 * 1000);
const photosLimiter = createRateLimiter('photos', 60, 60 * 1000);
const aiLimiter = createRateLimiter('ai', 25, 60 * 1000);

function sanitizeRunId(raw: unknown, prefix: string): string {
  const s = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return s || `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // Public provider readiness flags (never exposes keys)
  app.get('/api/providers/public-status', (_req, res) => {
    res.json({
      googleMapsSearchConfigured:
        (isProviderConfigured('google_maps_search') && isProviderEnabled('google_maps_search')) ||
        (isProviderConfigured('scrapingdog') && isProviderEnabled('scrapingdog')),
      googleMapsPlacesConfigured:
        (isProviderConfigured('google_maps_places') && isProviderEnabled('google_maps_places')) ||
        (isProviderConfigured('google_maps_search') && isProviderEnabled('google_maps_search')) ||
        (isProviderConfigured('scrapingdog') && isProviderEnabled('scrapingdog')),
      googleMapsPhotosConfigured:
        (isProviderConfigured('google_maps_photos') && isProviderEnabled('google_maps_photos')) ||
        (isProviderConfigured('google_maps_places') && isProviderEnabled('google_maps_places')) ||
        (isProviderConfigured('google_maps_search') && isProviderEnabled('google_maps_search')) ||
        (isProviderConfigured('scrapingdog') && isProviderEnabled('scrapingdog')),
      googleJobsConfigured:
        (isProviderConfigured('google_jobs') && isProviderEnabled('google_jobs')) ||
        (isProviderConfigured('scrapingdog') && isProviderEnabled('scrapingdog')),
      linkedinJobsConfigured:
        (isProviderConfigured('linkedin_jobs') && isProviderEnabled('linkedin_jobs')) ||
        (isProviderConfigured('scrapingdog') && isProviderEnabled('scrapingdog')),
      scrapingdogConfigured: isProviderConfigured('scrapingdog') && isProviderEnabled('scrapingdog'),
      openstreetmapEnabled: isProviderEnabled('openstreetmap'),
      foursquareConfigured: isProviderConfigured('foursquare') && isProviderEnabled('foursquare'),
      hunterConfigured: isProviderConfigured('hunter') && isProviderEnabled('hunter'),
      braveConfigured: isProviderConfigured('brave') && isProviderEnabled('brave'),
      geminiConfigured: isProviderConfigured('gemini') && isProviderEnabled('gemini'),
    });
  });

  // =========================================================================
  // 0. REAL-TIME PROGRESS, CANCELLATION & SERVER-SIDE PAGINATED STORE
  // =========================================================================
  app.get('/api/discovery/progress/:runId', requireAuth, (req: AuthenticatedRequest, res) => {
    const progress = getManagedRunProgress(req.params.runId, req.user!.uid);
    if (!progress) {
      res.status(404).json({ error: 'Discovery run not found or expired.' });
      return;
    }
    res.json({ progress });
  });

  app.post('/api/discovery/cancel/:runId', requireAuth, (req: AuthenticatedRequest, res) => {
    const cancelled = cancelManagedRun(req.params.runId, req.user!.uid);
    res.json({ ok: cancelled });
  });

  app.get('/api/discovery/results/:module', requireAuth, (req: AuthenticatedRequest, res) => {
    const mod = req.params.module as DiscoveryModule;
    if (mod !== 'businesses' && mod !== 'jobs' && mod !== 'scholarships') {
      res.status(400).json({ error: 'Invalid discovery module.' });
      return;
    }
    const q = req.query;
    const response = queryStoredModuleResults(req.user!.uid, mod, {
      page: Number(q.page) || 1,
      pageSize: Number(q.pageSize) || 50,
      search: q.search ? String(q.search) : '',
      sortBy: q.sortBy ? String(q.sortBy) : 'recent',
      filters: {
        onlyWebsite: q.onlyWebsite === 'true',
        onlyEmail: q.onlyEmail === 'true',
        onlyPhone: q.onlyPhone === 'true',
        minRating: q.minRating ? Number(q.minRating) : undefined,
        minReviews: q.minReviews ? Number(q.minReviews) : undefined,
        minScore: q.minScore ? Number(q.minScore) : undefined,
        category: q.category ? String(q.category) : undefined,
        workMode: q.workMode ? String(q.workMode) : undefined,
        employmentType: q.employmentType ? String(q.employmentType) : undefined,
        sourceProvider: q.sourceProvider ? String(q.sourceProvider) : undefined,
        salaryPresentOnly: q.salaryPresentOnly === 'true',
        fundingType: q.fundingType ? String(q.fundingType) : undefined,
        educationLevel: q.educationLevel ? String(q.educationLevel) : undefined,
      },
    });
    res.json(response);
  });

  app.delete('/api/discovery/results/:module', requireAuth, (req: AuthenticatedRequest, res) => {
    const mod = req.params.module as DiscoveryModule;
    if (mod !== 'businesses' && mod !== 'jobs' && mod !== 'scholarships') {
      res.status(400).json({ error: 'Invalid discovery module.' });
      return;
    }
    clearStoredModuleResults(req.user!.uid, mod);
    res.json({ ok: true });
  });

  // =========================================================================
  // 1. BUSINESS LEAD DISCOVERY & SELECTIVE PLACES ENRICHMENT
  // =========================================================================
  app.post('/api/discovery/businesses', requireAuth, discoveryLimiter, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const body = req.body || {};
    const runId = sanitizeRunId(body.runId, 'biz');

    try {
      const {
        query = '',
        country = 'India',
        state = 'Rajasthan',
        city = 'Jaipur',
        area = '',
        locality = '',
        category = 'Restaurants',
        service = 'Social Media Management',
        includeOsm = true,
        includeFoursquare = false,
        includePhotos = true,
        resultLimit = 25,
        expandQueries = false,
        fetchMore = false,
        continuation = null,
        page = 1,
        pageSize,
        replacePool = false,
        sortBy = 'recent',
      } = body;

      const cleanCity = String(city).trim().slice(0, 80) || 'Jaipur';
      const cleanCategory = String(category).trim().slice(0, 80) || 'Businesses';
      const cleanService = String(service).trim().slice(0, 100);
      const cleanLocality = String(locality || area).trim().slice(0, 80);
      const searchQuery = String(query).trim().slice(0, 120) || cleanCategory;
      const targetLimit = normalizeBulkLimit(resultLimit);
      const useExpand = Boolean(expandQueries) || targetLimit > 25;
      const effectivePageSize = Math.min(500, Math.max(10, Number(pageSize) || targetLimit));

      const subQueries = buildBusinessDiscoveryQueries({
        query: searchQuery,
        category: cleanCategory,
        service: cleanService,
        city: cleanCity,
        state: String(state),
        country: String(country),
        locality: cleanLocality || undefined,
        resultLimit: targetLimit,
        expandQueries: useExpand,
      });

      const incomingContinuation: DiscoveryContinuation =
        fetchMore && continuation && typeof continuation === 'object'
          ? continuation
          : createEmptyContinuation({ query: searchQuery, city: cleanCity, category: cleanCategory });

      const { controller } = createManagedRun({
        runId,
        ownerId: uid,
        module: 'businesses',
        targetLimit,
        totalQueries: subQueries.length,
      });

      res.on('close', () => {
        if (!res.writableFinished) {
          cancelManagedRun(runId, uid);
        }
      });

      const pagesPerSubQuery =
        targetLimit >= 500 ? 6 :
        targetLimit >= 250 ? 5 :
        targetLimit >= 100 ? 4 :
        targetLimit >= 50 ? 3 : 2;

      const providerMessages: Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }> = [];
      let allLeads: BusinessLead[] = [];
      let totalFetched = 0;
      let pagesFetched = 0;
      let requestsSent = 0;
      let failedRequests = 0;
      let estimatedCreditsConsumed = 0;
      let providerEstimatedTotal: number | null = null;
      const sourcesUsed = new Set<string>();
      const queriesExecuted: string[] = [];
      const nextContinuation: DiscoveryContinuation = {
        queryCursors: { ...(incomingContinuation.queryCursors || {}) },
        lastSearchParams: { query: searchQuery, city: cleanCity, category: cleanCategory, resultLimit: targetLimit },
      };

      const perQueryTarget = Math.max(20, Math.ceil((targetLimit * 1.2) / Math.max(1, subQueries.length)));
      let completedQueries = 0;
      let mapsConfigured = true;
      let mapsEnabled = true;
      let firstMapsError: string | undefined;

      // Controlled parallel batches across independent queries; sequential page offsets inside each query
      await runBounded(
        subQueries,
        3,
        async (sq) => {
          if (controller.signal.aborted) return;
          if (allLeads.length >= targetLimit * 1.3 && !fetchMore) return;

          const cursorKey = `maps:${sq.queryText.toLowerCase()}::${(sq.locality || cleanCity).toLowerCase()}`;
          const prevCursor = incomingContinuation.queryCursors?.[cursorKey];
          if (fetchMore && prevCursor?.exhausted) return;

          const label = sq.locality ? `${sq.queryText} (${sq.locality}, ${cleanCity})` : `${sq.queryText} (${cleanCity})`;
          queriesExecuted.push(label);
          updateManagedRun(runId, {
            currentStep: `Fetching Google Maps pages for "${label}"...`,
          });

          const mapsRes = await searchScrapingdogMapsPaginated({
            query: sq.queryText,
            country: String(country),
            state: String(state),
            city: cleanCity,
            locality: sq.locality,
            category: cleanCategory,
            service: cleanService,
            targetCount: fetchMore ? Math.max(40, perQueryTarget) : perQueryTarget,
            startOffset: fetchMore ? (prevCursor?.nextOffset ?? 0) : 0,
            startPageToken: fetchMore ? (prevCursor?.nextPageToken ?? null) : null,
            maxPages: fetchMore ? 2 : pagesPerSubQuery,
            signal: controller.signal,
            onPageFetched: (info) => {
              updateManagedRun(runId, {
                currentStep: `Maps "${sq.queryText}" offset ${info.pageOffset}: +${info.leadsOnPage} leads`,
                currentFetched: totalFetched + info.cumulativeUnique,
                pagesFetched: pagesFetched + info.pagesFetched,
              });
            },
          });

          mapsConfigured = mapsConfigured && mapsRes.configured;
          mapsEnabled = mapsEnabled && mapsRes.enabled;
          if (!firstMapsError && mapsRes.errors.length > 0) firstMapsError = mapsRes.errors[0];

          totalFetched += mapsRes.rawCount;
          pagesFetched += mapsRes.pagesFetched;
          requestsSent += mapsRes.requestsSent;
          failedRequests += mapsRes.failedRequests;
          estimatedCreditsConsumed += mapsRes.estimatedCredits;
          if (mapsRes.estimatedTotalResults && !providerEstimatedTotal) {
            providerEstimatedTotal = mapsRes.estimatedTotalResults;
          }
          if (mapsRes.leads.length > 0) sourcesUsed.add('Google Maps Search');

          allLeads = allLeads.concat(mapsRes.leads);
          nextContinuation.queryCursors[cursorKey] = {
            nextOffset: mapsRes.nextOffset,
            nextPageToken: mapsRes.nextPageToken,
            exhausted: mapsRes.exhausted,
          };

          completedQueries += 1;
          updateManagedRun(runId, {
            completedQueries,
            currentFetched: totalFetched,
            uniqueCount: allLeads.length,
            pagesFetched,
            requestsSent,
            failedRequests,
            estimatedCreditsConsumed,
            sourcesUsed: Array.from(sourcesUsed),
          });
        },
        controller.signal
      );

      providerMessages.push({
        provider: 'Google Maps Search',
        configured: mapsConfigured,
        enabled: mapsEnabled,
        error: allLeads.length === 0 ? firstMapsError : undefined,
      });

      // Supplementary OSM & Foursquare on initial run (rate-limit safe, non-blocking)
      if (!fetchMore && !controller.signal.aborted && includeOsm) {
        const osmQueries = subQueries.slice(0, targetLimit >= 100 ? 2 : 1);
        for (const oq of osmQueries) {
          if (controller.signal.aborted) break;
          const locCity = oq.locality ? `${oq.locality}, ${cleanCity}` : cleanCity;
          requestsSent += 1;
          const osmRes = await searchOpenStreetMapBusinesses({
            query: oq.queryText,
            city: locCity,
            state: String(state),
            country: String(country),
            category: cleanCategory,
            service: cleanService,
          });
          if (osmRes.error) failedRequests += 1;
          else if (osmRes.leads.length > 0) {
            pagesFetched += 1;
            totalFetched += osmRes.leads.length;
            sourcesUsed.add('OpenStreetMap');
            allLeads = allLeads.concat(osmRes.leads);
          }
          if (oq === osmQueries[0]) {
            providerMessages.push({
              provider: 'OpenStreetMap',
              configured: osmRes.configured,
              enabled: osmRes.enabled,
              error: osmRes.error,
            });
          }
          if (osmQueries.length > 1) await sleepAbortable(1050, controller.signal);
        }
      }

      if (!fetchMore && !controller.signal.aborted && includeFoursquare && isProviderConfigured('foursquare')) {
        requestsSent += 1;
        const locCity = cleanLocality ? `${cleanLocality}, ${cleanCity}` : cleanCity;
        const fsqRes = await searchFoursquarePlaces({
          query: searchQuery,
          city: locCity,
          country: String(country),
          category: cleanCategory,
          service: cleanService,
        });
        providerMessages.push({
          provider: 'Foursquare',
          configured: fsqRes.configured,
          enabled: fsqRes.enabled,
          error: fsqRes.error,
        });
        if (fsqRes.error) failedRequests += 1;
        else if (fsqRes.leads.length > 0) {
          pagesFetched += 1;
          totalFetched += fsqRes.leads.length;
          sourcesUsed.add('Foursquare');
          allLeads = allLeads.concat(fsqRes.leads);
        }
      }

      const deduped = deduplicateBusinessLeads(allLeads);

      // Bounded initial photo hydration: retrieve small initial photo previews for up to 6 top results with dataId
      // Failures are strictly non-fatal so business search results always load cleanly.
      const hasPhotosKey = Boolean(
        getEffectiveProviderKey('google_maps_photos', ['google_maps_places', 'google_maps_search', 'scrapingdog']).key
      );
      const shouldHydrateInitialPhotos =
        includePhotos !== false &&
        !fetchMore &&
        !controller.signal.aborted &&
        isProviderEnabled('google_maps_photos') &&
        hasPhotosKey;

      if (shouldHydrateInitialPhotos) {
        const candidates = deduped.results
          .filter((lead) => Boolean(lead.dataId) && !lead.photosLoaded)
          .slice(0, 6);

        if (candidates.length > 0) {
          updateManagedRun(runId, {
            currentStep: `Retrieving initial business photos (${candidates.length} places)...`,
          });
          const photoTimeoutController = new AbortController();
          const photoTimer = setTimeout(() => photoTimeoutController.abort(), 12000);
          const onUserCancel = () => photoTimeoutController.abort();
          controller.signal.addEventListener('abort', onUserCancel, { once: true });

          try {
            await runBounded(
              candidates,
              3,
              async (lead) => {
                if (photoTimeoutController.signal.aborted || !lead.dataId) return;
                try {
                  const photoRes = await fetchGoogleMapsPhotos({
                    dataId: lead.dataId,
                    signal: photoTimeoutController.signal,
                  });
                  requestsSent += photoRes.requestsSent;
                  estimatedCreditsConsumed += photoRes.estimatedCredits;
                  if (photoRes.photos.length > 0) {
                    sourcesUsed.add('Google Maps Photos');
                    const previewPhotos = photoRes.photos.slice(0, 6);
                    lead.mainPhoto =
                      lead.mainPhoto ||
                      previewPhotos[0]?.thumbnailUrl ||
                      previewPhotos[0]?.imageUrl;
                    lead.photos = previewPhotos;
                    lead.photoCount = photoRes.totalPhotos ?? photoRes.photos.length;
                    lead.photoCategories = photoRes.categories;
                    lead.photosNextPageToken = photoRes.nextPageToken;
                    lead.photosLoaded = true;
                    lead.photosFetchedAt = new Date().toISOString();
                  } else if (photoRes.error) {
                    lead.photosError = photoRes.error;
                  }
                } catch {
                  // Non-fatal: business lead still displays normally
                }
              },
              photoTimeoutController.signal
            );
          } finally {
            clearTimeout(photoTimer);
            controller.signal.removeEventListener('abort', onUserCancel);
          }
        }
      }

      const wasCancelled = controller.signal.aborted;
      const hasMoreProviders = Object.values(nextContinuation.queryCursors).some((c) => !c.exhausted);

      const telemetry: DiscoveryTelemetry = {
        totalFetched,
        uniqueResults: deduped.results.length,
        duplicatesRemoved: deduped.duplicatesRemoved,
        flaggedDuplicates: deduped.flaggedCount,
        pagesFetched,
        requestsSent,
        failedRequests,
        sourcesUsed: Array.from(sourcesUsed),
        estimatedCreditsConsumed,
        providerEstimatedTotal,
        queriesExecuted,
        cached: false,
        stoppedReason: wasCancelled
          ? 'Cancelled by user'
          : !hasMoreProviders
            ? 'Provider pages exhausted'
            : undefined,
      };

      const stored = upsertStoredModuleResults(
        uid,
        'businesses',
        deduped.results,
        telemetry,
        Boolean(replacePool) && !fetchMore
      );

      const paginated = queryStoredModuleResults<BusinessLead>(uid, 'businesses', {
        page: fetchMore ? 1 : Number(page) || 1,
        pageSize: effectivePageSize,
        sortBy: String(sortBy || 'recent'),
      });

      updateManagedRun(runId, {
        status: wasCancelled ? 'cancelled' : 'completed',
        currentFetched: totalFetched,
        uniqueCount: deduped.results.length,
        duplicatesRemoved: deduped.duplicatesRemoved,
        pagesFetched,
        requestsSent,
        failedRequests,
        estimatedCreditsConsumed,
        sourcesUsed: Array.from(sourcesUsed),
        currentStep: wasCancelled ? 'Search cancelled (partial results saved)' : 'Discovery completed',
      });

      res.json({
        leads: paginated.items,
        newlyFetchedLeads: deduped.results,
        page: paginated.page,
        pageSize: paginated.pageSize,
        totalStored: stored.totalStored,
        totalMatching: paginated.totalMatching,
        totalPages: paginated.totalPages,
        hasMoreStored: paginated.hasMoreStored,
        canFetchMore: hasMoreProviders,
        duplicatesRemoved: deduped.duplicatesRemoved,
        flaggedCount: deduped.flaggedCount,
        telemetry,
        continuation: nextContinuation,
        providers: providerMessages,
        runId,
        cached: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Business discovery failed.';
      updateManagedRun(runId, { status: 'error', error: msg, currentStep: msg });
      res.status(500).json({ error: msg, runId });
    }
  });

  // Selective Places enrichment (conserves API credits by running on user-selected leads only)
  app.post('/api/discovery/places-enrich', requireAuth, discoveryLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const { leadId, providerId, dataId, businessName, city, country } = req.body || {};
      if (!businessName) {
        res.status(400).json({ error: 'Business name is required for Places enrichment.' });
        return;
      }
      const result = await enrichPlaceWithGoogleMapsPlaces({
        leadId: leadId ? String(leadId) : undefined,
        providerId: providerId ? String(providerId) : undefined,
        dataId: dataId ? String(dataId) : undefined,
        businessName: String(businessName).slice(0, 180),
        city: city ? String(city).slice(0, 80) : undefined,
        country: country ? String(country).slice(0, 80) : undefined,
      });
      if (result.enriched && leadId) {
        patchStoredBusinessLead(req.user!.uid, String(leadId), result.enriched);
      }
      res.json({
        ...result,
        details: result.enriched,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Places enrichment failed.',
      });
    }
  });

  // On-demand & paginated Google Maps Photos retrieval (Search -> Places -> Photos)
  app.post('/api/discovery/businesses/photos', requireAuth, photosLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const {
        leadId,
        dataId,
        providerId,
        businessName,
        city,
        country,
        categoryId,
        nextPageToken,
        language,
        forceRefresh,
      } = req.body || {};

      let effectiveDataId = dataId ? String(dataId).trim().slice(0, 180) : '';
      let resolvedProviderId = providerId ? String(providerId).trim().slice(0, 140) : undefined;
      let placesEnrichedPatch: Partial<BusinessLead> | null = null;

      // Connected workflow: if data_id is missing, resolve via Google Maps Search / Places first
      if (!effectiveDataId && businessName) {
        const placeLookup = await enrichPlaceWithGoogleMapsPlaces({
          leadId: leadId ? String(leadId) : undefined,
          providerId: resolvedProviderId,
          businessName: String(businessName).slice(0, 180),
          city: city ? String(city).slice(0, 80) : undefined,
          country: country ? String(country).slice(0, 80) : undefined,
        });
        if (placeLookup.enriched?.dataId) {
          effectiveDataId = placeLookup.enriched.dataId;
          resolvedProviderId = placeLookup.enriched.providerId || resolvedProviderId;
          placesEnrichedPatch = placeLookup.enriched;
        }
      }

      if (!effectiveDataId) {
        res.json({
          configured: isProviderConfigured('google_maps_photos'),
          enabled: isProviderEnabled('google_maps_photos'),
          cached: false,
          dataId: '',
          photos: [],
          categories: [],
          totalPhotos: 0,
          nextPageToken: null,
          requestsSent: 0,
          estimatedCredits: 0,
          error: 'This business record does not have a Google Maps data_id. Click "Enrich Place" or search via Google Maps Search.',
        });
        return;
      }

      const photoRes = await fetchGoogleMapsPhotos({
        dataId: effectiveDataId,
        categoryId: categoryId ? String(categoryId).slice(0, 160) : undefined,
        nextPageToken: nextPageToken ? String(nextPageToken).slice(0, 1000) : undefined,
        language: language ? String(language).slice(0, 10) : 'en',
        forceRefresh: Boolean(forceRefresh),
      });

      // Persist retrieved photo metadata onto the exact stored business record for reload consistency
      if (leadId && !nextPageToken && !categoryId && photoRes.photos.length > 0) {
        const now = new Date().toISOString();
        patchStoredBusinessLead(uid, String(leadId), {
          ...(placesEnrichedPatch || {}),
          dataId: effectiveDataId,
          providerId: resolvedProviderId,
          mainPhoto: photoRes.photos[0]?.thumbnailUrl || photoRes.photos[0]?.imageUrl,
          photos: photoRes.photos.slice(0, 16),
          photoCount: photoRes.totalPhotos ?? photoRes.photos.length,
          photoCategories: photoRes.categories,
          photosNextPageToken: photoRes.nextPageToken,
          photosLoaded: true,
          photosFetchedAt: now,
          photosError: undefined,
        });
      } else if (leadId && placesEnrichedPatch) {
        patchStoredBusinessLead(uid, String(leadId), placesEnrichedPatch);
      }

      res.json({
        ...photoRes,
        resolvedPlaceDetails: placesEnrichedPatch || undefined,
      });
    } catch (err) {
      res.status(500).json({
        configured: true,
        enabled: true,
        cached: false,
        dataId: '',
        photos: [],
        categories: [],
        totalPhotos: null,
        nextPageToken: null,
        error: err instanceof Error ? err.message : 'Google Maps Photos lookup failed.',
      });
    }
  });

  // On-demand & paginated Agency / Company Photos for Hiring & Job Discovery
  app.post('/api/discovery/company-photos', requireAuth, photosLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.user!.uid;
      const {
        jobId,
        companyName,
        location,
        country = 'India',
        dataId,
        categoryId,
        nextPageToken,
        forceRefresh,
      } = req.body || {};

      if (!companyName && !dataId) {
        res.status(400).json({ error: 'Company or agency name (or dataId) is required.' });
        return;
      }

      const result = await resolveCompanyMapsPhotos({
        companyName: String(companyName || '').slice(0, 140),
        location: location ? String(location).slice(0, 120) : undefined,
        country: String(country || 'India').slice(0, 60),
        dataId: dataId ? String(dataId).slice(0, 180) : undefined,
        categoryId: categoryId ? String(categoryId).slice(0, 160) : undefined,
        nextPageToken: nextPageToken ? String(nextPageToken).slice(0, 1000) : undefined,
        forceRefresh: Boolean(forceRefresh),
      });

      if (jobId && !nextPageToken && !categoryId && (result.photos.length > 0 || result.dataId)) {
        patchStoredJobListing(uid, String(jobId), {
          dataId: result.dataId || undefined,
          mainPhoto: result.mainPhoto,
          photos: result.photos.slice(0, 16),
          photoCount: result.totalPhotos ?? result.photos.length,
          photoCategories: result.categories,
          photosNextPageToken: result.nextPageToken,
          photosLoaded: true,
          photosError: result.error,
          companyAddress: result.companyAddress,
          companyRating: result.companyRating,
          companyReviewCount: result.companyReviewCount,
          companyMapsUrl: result.companyMapsUrl,
        });
      }

      res.json(result);
    } catch (err) {
      res.status(500).json({
        configured: true,
        enabled: true,
        cached: false,
        dataId: '',
        photos: [],
        categories: [],
        totalPhotos: null,
        nextPageToken: null,
        error: err instanceof Error ? err.message : 'Company photo lookup failed.',
      });
    }
  });

  // =========================================================================
  // 2. PRESERVED HIRING OPPORTUNITY DETECTION ENGINE
  // =========================================================================
  app.post('/api/discovery/opportunities', requireAuth, discoveryLimiter, async (req, res) => {
    try {
      const {
        keywords = 'Looking for a freelance video editor',
        location = 'Jaipur, India',
        country = 'India',
        classifyWithAi = true,
      } = req.body || {};

      const cleanKeywords = String(keywords).trim().slice(0, 140);
      if (!cleanKeywords) {
        res.status(400).json({ error: 'Search keywords are required.' });
        return;
      }
      const cleanLocation = String(location).trim().slice(0, 100);
      const sdState = `${isProviderConfigured('scrapingdog')}:${isProviderEnabled('scrapingdog')}:${isProviderConfigured('google_jobs')}:${isProviderConfigured('google_maps_photos')}`;
      const cacheKey = `opp:v2:${sdState}:${country}:${cleanLocation}:${cleanKeywords}:${classifyWithAi}`;
      const cached = getCachedResult<any>(cacheKey);
      if (cached) {
        res.json({ ...cached, cached: true });
        return;
      }

      const providerMessages: Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }> = [];
      let opportunities: HiringOpportunity[] = [];
      const rawPostsForAi: Array<{
        title: string;
        snippet: string;
        cleanBody: string;
        link: string;
        sourceName: string;
        companyName?: string;
        companyLogo?: string;
        location?: string;
        budget?: string;
        workMode?: string;
        publishedAt?: string;
      }> = [];

      const [jobsRes, searchRes, searchPage2Res, braveRes] = await Promise.all([
        searchScrapingdogJobs({
          query: `${cleanKeywords} ${cleanLocation}`.trim(),
          country: String(country),
        }),
        searchScrapingdogGoogle({
          query: `"${cleanKeywords}" ${cleanLocation} (freelance OR contract OR project)`.trim(),
          country: String(country),
          page: 0,
        }),
        searchScrapingdogGoogle({
          query: `"${cleanKeywords}" ${cleanLocation} (freelance OR contract OR project)`.trim(),
          country: String(country),
          page: 1,
        }),
        isProviderConfigured('brave') && isProviderEnabled('brave')
          ? searchBraveWeb(`${cleanKeywords} ${cleanLocation} freelance`)
          : Promise.resolve(null),
      ]);

      providerMessages.push({
        provider: 'Google Jobs',
        configured: jobsRes.configured,
        enabled: jobsRes.enabled,
        error: jobsRes.error,
      });
      for (const job of jobsRes.opportunities) {
        const cleanBody = cleanJobProse(job.originalText, 900);
        rawPostsForAi.push({
          title: job.title,
          snippet: `${job.companyName ? `Company: ${job.companyName}. ` : ''}${job.location ? `Location: ${job.location}. ` : ''}${job.budget ? `Budget: ${job.budget}. ` : ''}${cleanBody.slice(0, 600)}`,
          cleanBody,
          link: job.sourceUrl,
          sourceName: job.sourceName,
          companyName: job.companyName,
          companyLogo: job.companyLogo,
          location: job.location,
          budget: job.budget,
          workMode: job.workMode,
          publishedAt: job.publishedAt,
        });
      }

      providerMessages.push({
        provider: 'Scrapingdog Google Search',
        configured: searchRes.configured,
        enabled: searchRes.enabled,
        error: searchRes.error,
      });
      for (const r of [...searchRes.results, ...searchPage2Res.results]) {
        if (r.title && r.link) {
          const cleanBody = cleanJobProse(r.snippet || r.title, 700);
          rawPostsForAi.push({
            title: r.title,
            snippet: cleanBody,
            cleanBody,
            link: r.link,
            sourceName: r.displayed_link || 'Google Search',
          });
        }
      }

      if (braveRes) {
        providerMessages.push({
          provider: 'Brave Search',
          configured: braveRes.configured,
          enabled: braveRes.enabled ?? true,
          error: braveRes.error,
        });
        for (const r of braveRes.results) {
          const cleanBody = cleanJobProse(r.description || r.title, 700);
          rawPostsForAi.push({
            title: r.title,
            snippet: cleanBody,
            cleanBody,
            link: r.url,
            sourceName: 'Brave Search',
          });
        }
      }

      const now = new Date().toISOString();
      if (rawPostsForAi.length > 0 && classifyWithAi && isProviderConfigured('gemini') && isProviderEnabled('gemini')) {
        try {
          const toClassify = rawPostsForAi.slice(0, 20);
          const classified = await classifyHiringPosts(toClassify);
          const classifiedOpps: HiringOpportunity[] = toClassify.map((raw, i) => {
            const c = classified[i];
            const cleanBody = raw.cleanBody || cleanJobProse(raw.snippet, 900);
            return {
              id: sanitizeLeadId('opp', `${raw.title}_${i}`, i),
              title: c?.title || raw.title,
              summary: summarizeJobContent(cleanBody, 200),
              originalText: cleanBody,
              companyName: c?.companyName || raw.companyName || undefined,
              companyLogo: raw.companyLogo,
              requiredService: c?.requiredService || cleanKeywords,
              skillsRequired: Array.isArray(c?.skillsRequired) ? c.skillsRequired.slice(0, 10) : [],
              budget: c?.budget || raw.budget || undefined,
              location: c?.location || raw.location || undefined,
              workMode: c?.workMode || raw.workMode || undefined,
              deadline: c?.deadline || undefined,
              publishedAt: raw.publishedAt,
              sourceName: raw.sourceName,
              sourceUrl: raw.link,
              aiClassification: c?.aiClassification || 'Freelance Project',
              confidenceScore: Math.min(100, Math.max(0, Number(c?.confidenceScore) || 70)),
              isDemo: false,
              discoveredAt: now,
            };
          });
          // Preserve overflow raw posts so results are never silently discarded
          const overflowOpps: HiringOpportunity[] = rawPostsForAi.slice(20).map((raw, idx) => {
            const cleanBody = raw.cleanBody || cleanJobProse(raw.snippet, 900);
            return {
              id: sanitizeLeadId('opp_extra', `${raw.title}_${idx}`, idx + 20),
              title: raw.title,
              summary: summarizeJobContent(cleanBody, 200),
              originalText: cleanBody,
              companyName: raw.companyName || undefined,
              companyLogo: raw.companyLogo,
              requiredService: cleanKeywords,
              skillsRequired: [],
              budget: raw.budget,
              location: raw.location,
              workMode: raw.workMode,
              publishedAt: raw.publishedAt,
              sourceName: raw.sourceName,
              sourceUrl: raw.link,
              aiClassification: 'Freelance Project',
              confidenceScore: 68,
              isDemo: false,
              discoveredAt: now,
            };
          });
          opportunities = [...classifiedOpps, ...overflowOpps];
        } catch {
          opportunities = jobsRes.opportunities;
        }
      } else {
        opportunities = jobsRes.opportunities;
      }

      const deduped = deduplicateOpportunities(opportunities);
      await hydrateCompanyPhotosForOpportunities(deduped, String(country), 4).catch(() => undefined);

      const payload = {
        opportunities: deduped,
        providers: providerMessages,
        cached: false,
      };
      if (deduped.length > 0) {
        setCachedResult(cacheKey, payload);
      }
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Opportunity discovery failed.',
      });
    }
  });

  // =========================================================================
  // 3. UNIFIED JOB & PROJECT DISCOVERY (Google Jobs Token + LinkedIn Page)
  // =========================================================================
  app.post('/api/discovery/jobs', requireAuth, discoveryLimiter, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const body = req.body || {};
    const runId = sanitizeRunId(body.runId, 'job');

    try {
      const {
        query = 'Web Development',
        category = '',
        country = 'India',
        location = 'Jaipur, India',
        workMode = 'All',
        employmentType = 'All',
        includeGoogleJobs = true,
        includeLinkedInJobs = true,
        resultLimit = 25,
        expandQueries = false,
        fetchMore = false,
        continuation = null,
        page = 1,
        pageSize,
        replacePool = false,
        sortBy = 'recent',
      } = body;

      const cleanQuery = String(query || category).trim().slice(0, 140);
      if (!cleanQuery) {
        res.status(400).json({ error: 'Job title, skill, or category is required.' });
        return;
      }
      const cleanLocation = String(location).trim().slice(0, 100);
      const cleanCountry = String(country).trim().slice(0, 60) || 'India';
      const targetLimit = normalizeBulkLimit(resultLimit);
      const useExpand = Boolean(expandQueries) || targetLimit > 25;
      const effectivePageSize = Math.min(500, Math.max(10, Number(pageSize) || targetLimit));

      const subQueries = buildJobDiscoveryQueries({
        query: cleanQuery,
        category: category ? String(category) : undefined,
        workMode: String(workMode),
        employmentType: String(employmentType),
        resultLimit: targetLimit,
        expandQueries: useExpand,
      });

      const incomingContinuation: DiscoveryContinuation =
        fetchMore && continuation && typeof continuation === 'object'
          ? continuation
          : createEmptyContinuation({ query: cleanQuery, location: cleanLocation, country: cleanCountry });

      const { controller } = createManagedRun({
        runId,
        ownerId: uid,
        module: 'jobs',
        targetLimit,
        totalQueries: subQueries.length,
      });

      res.on('close', () => {
        if (!res.writableFinished) {
          cancelManagedRun(runId, uid);
        }
      });

      const pagesPerSubQuery =
        targetLimit >= 500 ? 7 :
        targetLimit >= 250 ? 5 :
        targetLimit >= 100 ? 4 :
        targetLimit >= 50 ? 3 : 2;

      let allJobs: JobListing[] = [];
      let totalFetched = 0;
      let pagesFetched = 0;
      let requestsSent = 0;
      let failedRequests = 0;
      let estimatedCreditsConsumed = 0;
      let providerEstimatedTotal: number | null = null;
      const sourcesUsed = new Set<string>();
      const queriesExecuted: string[] = [];
      const nextContinuation: DiscoveryContinuation = {
        queryCursors: { ...(incomingContinuation.queryCursors || {}) },
        lastSearchParams: { query: cleanQuery, location: cleanLocation, country: cleanCountry, resultLimit: targetLimit },
      };

      let googleConfigured = true;
      let googleEnabled = true;
      let googleError: string | undefined;
      let linkedinConfigured = true;
      let linkedinEnabled = true;
      let linkedinError: string | undefined;

      const perQueryTarget = Math.max(20, Math.ceil((targetLimit * 1.2) / Math.max(1, subQueries.length)));
      let completedQueries = 0;

      await runBounded(
        subQueries,
        3,
        async (sq) => {
          if (controller.signal.aborted) return;
          if (allJobs.length >= targetLimit * 1.3 && !fetchMore) return;

          queriesExecuted.push(sq);
          updateManagedRun(runId, {
            currentStep: `Searching Google Jobs & LinkedIn for "${sq}"...`,
          });

          const gjKey = `gj:${sq.toLowerCase()}`;
          const liKey = `li:${sq.toLowerCase()}`;
          const gjCursor = incomingContinuation.queryCursors?.[gjKey];
          const liCursor = incomingContinuation.queryCursors?.[liKey];

          const [gRes, lRes] = await Promise.all([
            includeGoogleJobs && !(fetchMore && gjCursor?.exhausted)
              ? searchGoogleJobsPaginated({
                  query: sq,
                  country: cleanCountry,
                  location: cleanLocation,
                  category: category ? String(category) : undefined,
                  targetCount: fetchMore ? 30 : Math.ceil(perQueryTarget * 0.6),
                  startToken: fetchMore ? (gjCursor?.nextPageToken ?? null) : null,
                  maxPages: fetchMore ? 2 : pagesPerSubQuery,
                  signal: controller.signal,
                })
              : Promise.resolve(null),
            includeLinkedInJobs && !(fetchMore && liCursor?.exhausted)
              ? searchLinkedInJobsPaginated({
                  query: sq,
                  country: cleanCountry,
                  location: cleanLocation,
                  category: category ? String(category) : undefined,
                  targetCount: fetchMore ? 30 : Math.ceil(perQueryTarget * 0.6),
                  startPage: fetchMore ? (liCursor?.nextPage ?? 1) : 1,
                  maxPages: fetchMore ? 2 : pagesPerSubQuery,
                  signal: controller.signal,
                })
              : Promise.resolve(null),
          ]);

          if (gRes) {
            googleConfigured = googleConfigured && gRes.configured;
            googleEnabled = googleEnabled && gRes.enabled;
            if (!googleError && gRes.errors.length > 0) googleError = gRes.errors[0];
            totalFetched += gRes.rawCount;
            pagesFetched += gRes.pagesFetched;
            requestsSent += gRes.requestsSent;
            failedRequests += gRes.failedRequests;
            estimatedCreditsConsumed += gRes.estimatedCredits;
            if (gRes.estimatedTotalResults && !providerEstimatedTotal) {
              providerEstimatedTotal = gRes.estimatedTotalResults;
            }
            if (gRes.jobs.length > 0) sourcesUsed.add('Google Jobs');
            allJobs = allJobs.concat(gRes.jobs);
            nextContinuation.queryCursors[gjKey] = {
              nextPageToken: gRes.nextPageToken,
              exhausted: gRes.exhausted,
            };
          }

          if (lRes) {
            linkedinConfigured = linkedinConfigured && lRes.configured;
            linkedinEnabled = linkedinEnabled && lRes.enabled;
            if (!linkedinError && lRes.errors.length > 0) linkedinError = lRes.errors[0];
            totalFetched += lRes.rawCount;
            pagesFetched += lRes.pagesFetched;
            requestsSent += lRes.requestsSent;
            failedRequests += lRes.failedRequests;
            estimatedCreditsConsumed += lRes.estimatedCredits;
            if (lRes.jobs.length > 0) sourcesUsed.add('LinkedIn Jobs');
            allJobs = allJobs.concat(lRes.jobs);
            nextContinuation.queryCursors[liKey] = {
              nextPage: lRes.nextPage,
              exhausted: lRes.exhausted,
            };
          }

          completedQueries += 1;
          updateManagedRun(runId, {
            completedQueries,
            currentFetched: totalFetched,
            uniqueCount: allJobs.length,
            pagesFetched,
            requestsSent,
            failedRequests,
            estimatedCreditsConsumed,
            sourcesUsed: Array.from(sourcesUsed),
          });
        },
        controller.signal
      );

      const providers: Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }> = [];
      if (includeGoogleJobs) {
        providers.push({
          provider: 'Google Jobs',
          configured: googleConfigured,
          enabled: googleEnabled,
          error: allJobs.some((j) => j.sourceProvider === 'Google Jobs') ? undefined : googleError,
        });
      }
      if (includeLinkedInJobs) {
        providers.push({
          provider: 'LinkedIn Jobs',
          configured: linkedinConfigured,
          enabled: linkedinEnabled,
          error: allJobs.some((j) => j.sourceProvider === 'LinkedIn Jobs') ? undefined : linkedinError,
        });
      }

      const deduped = deduplicateJobListings(allJobs);
      if (!controller.signal.aborted && deduped.results.length > 0) {
        await hydrateCompanyPhotosForJobs(deduped.results, cleanCountry, 4).catch(() => undefined);
      }
      const wasCancelled = controller.signal.aborted;
      const hasMoreProviders = Object.values(nextContinuation.queryCursors).some((c) => !c.exhausted);

      const telemetry: DiscoveryTelemetry = {
        totalFetched,
        uniqueResults: deduped.results.length,
        duplicatesRemoved: deduped.duplicatesRemoved,
        flaggedDuplicates: deduped.flaggedCount,
        pagesFetched,
        requestsSent,
        failedRequests,
        sourcesUsed: Array.from(sourcesUsed),
        estimatedCreditsConsumed,
        providerEstimatedTotal,
        queriesExecuted,
        cached: false,
        stoppedReason: wasCancelled
          ? 'Cancelled by user'
          : !hasMoreProviders
            ? 'Provider pages exhausted'
            : undefined,
      };

      const stored = upsertStoredModuleResults(
        uid,
        'jobs',
        deduped.results,
        telemetry,
        Boolean(replacePool) && !fetchMore
      );

      const paginated = queryStoredModuleResults<JobListing>(uid, 'jobs', {
        page: fetchMore ? 1 : Number(page) || 1,
        pageSize: effectivePageSize,
        sortBy: String(sortBy || 'recent'),
      });

      updateManagedRun(runId, {
        status: wasCancelled ? 'cancelled' : 'completed',
        currentFetched: totalFetched,
        uniqueCount: deduped.results.length,
        duplicatesRemoved: deduped.duplicatesRemoved,
        pagesFetched,
        requestsSent,
        failedRequests,
        estimatedCreditsConsumed,
        sourcesUsed: Array.from(sourcesUsed),
        currentStep: wasCancelled ? 'Job search cancelled' : 'Job discovery completed',
      });

      res.json({
        jobs: paginated.items,
        newlyFetchedJobs: deduped.results,
        page: paginated.page,
        pageSize: paginated.pageSize,
        totalStored: stored.totalStored,
        totalMatching: paginated.totalMatching,
        totalPages: paginated.totalPages,
        hasMoreStored: paginated.hasMoreStored,
        canFetchMore: hasMoreProviders,
        duplicatesRemoved: deduped.duplicatesRemoved,
        flaggedCount: deduped.flaggedCount,
        telemetry,
        continuation: nextContinuation,
        providers,
        runId,
        cached: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unified job discovery failed.';
      updateManagedRun(runId, { status: 'error', error: msg, currentStep: msg });
      res.status(500).json({ error: msg, runId });
    }
  });

  // =========================================================================
  // 4. SCHOLARSHIP DISCOVERY (Strictly reuses Scrapingdog Google Search Scraper)
  // =========================================================================
  app.post('/api/discovery/scholarships', requireAuth, discoveryLimiter, async (req: AuthenticatedRequest, res) => {
    const uid = req.user!.uid;
    const body = req.body || {};
    const runId = sanitizeRunId(body.runId, 'sch');

    try {
      const {
        naturalQuery = '',
        query = '',
        country = 'India',
        state = 'All',
        category = '',
        educationLevel = 'All',
        degree = '',
        verifyOfficialPages = true,
        studentProfile = null,
        resultLimit = 25,
        expandQueries = false,
        fetchMore = false,
        continuation = null,
        page = 1,
        pageSize,
        replacePool = false,
        sortBy = 'recent',
      } = body;

      let parsedNlq = null;
      let effectiveQuery = String(query).trim().slice(0, 160);
      let effectiveCountry = String(country).trim().slice(0, 60) || 'India';
      let effectiveState = String(state).trim().slice(0, 60) || 'All';

      if (naturalQuery && String(naturalQuery).trim()) {
        parsedNlq = await parseScholarshipNaturalLanguageQuery(
          String(naturalQuery).trim().slice(0, 300),
          studentProfile
        );
        effectiveQuery = parsedNlq.targetedQuery || String(naturalQuery).trim().slice(0, 160);
        effectiveCountry = parsedNlq.country || effectiveCountry;
        effectiveState = parsedNlq.state || effectiveState;
      }

      if (!effectiveQuery) {
        effectiveQuery = 'government merit postgraduate scholarships';
      }

      const targetLimit = normalizeBulkLimit(resultLimit);
      const useExpand = Boolean(expandQueries) || targetLimit > 25;
      const effectivePageSize = Math.min(500, Math.max(10, Number(pageSize) || targetLimit));

      const subQueries = buildScholarshipDiscoveryQueries({
        query: effectiveQuery,
        country: effectiveCountry,
        state: effectiveState,
        category: category ? String(category) : undefined,
        educationLevel: educationLevel ? String(educationLevel) : undefined,
        degree: degree ? String(degree) : undefined,
        resultLimit: targetLimit,
        expandQueries: useExpand,
      });

      const incomingContinuation: DiscoveryContinuation =
        fetchMore && continuation && typeof continuation === 'object'
          ? continuation
          : createEmptyContinuation({ query: effectiveQuery, country: effectiveCountry, state: effectiveState });

      const { controller } = createManagedRun({
        runId,
        ownerId: uid,
        module: 'scholarships',
        targetLimit,
        totalQueries: subQueries.length,
      });

      res.on('close', () => {
        if (!res.writableFinished) {
          cancelManagedRun(runId, uid);
        }
      });

      const pagesPerSubQuery =
        targetLimit >= 500 ? 6 :
        targetLimit >= 250 ? 5 :
        targetLimit >= 100 ? 4 :
        targetLimit >= 50 ? 3 : 2;

      const perQueryCandidatesCap = Math.max(15, Math.ceil((targetLimit * 1.25) / Math.max(1, subQueries.length)));
      let allCandidates: ScholarshipSearchCandidate[] = [];
      let totalFetched = 0;
      let pagesFetched = 0;
      let requestsSent = 0;
      let failedRequests = 0;
      let estimatedCreditsConsumed = 0;
      let providerEstimatedTotal: number | null = null;
      const queriesExecuted: string[] = [];
      const nextContinuation: DiscoveryContinuation = {
        queryCursors: { ...(incomingContinuation.queryCursors || {}) },
        lastSearchParams: { query: effectiveQuery, country: effectiveCountry, state: effectiveState, resultLimit: targetLimit },
      };

      let sdConfigured = true;
      let sdEnabled = true;
      let sdError: string | undefined;
      let completedQueries = 0;

      await runBounded(
        subQueries,
        3,
        async (sq) => {
          if (controller.signal.aborted) return;
          if (allCandidates.length >= targetLimit * 1.35 && !fetchMore) return;

          const cursorKey = `sch:${sq.toLowerCase()}`;
          const prevCursor = incomingContinuation.queryCursors?.[cursorKey];
          if (fetchMore && prevCursor?.exhausted) return;

          queriesExecuted.push(sq);
          updateManagedRun(runId, {
            currentStep: `Searching official portals & SERP pages for "${sq}"...`,
          });

          const dRes = await discoverScholarshipsViaGoogleSearch({
            query: sq,
            country: effectiveCountry,
            state: effectiveState,
            category: category ? String(category) : undefined,
            startPage: fetchMore ? (prevCursor?.nextPage ?? 0) : 0,
            maxPages: fetchMore ? 2 : pagesPerSubQuery,
            maxCandidates: fetchMore ? 25 : perQueryCandidatesCap,
            signal: controller.signal,
            onPageFetched: (info) => {
              updateManagedRun(runId, {
                currentStep: `Scholarships "${sq}" page ${info.pageNumber + 1}: +${info.resultsOnPage} signals`,
                currentFetched: totalFetched + info.cumulativeCandidates,
                pagesFetched: pagesFetched + info.pageNumber + 1,
              });
            },
          });

          sdConfigured = sdConfigured && dRes.configured;
          sdEnabled = sdEnabled && dRes.enabled;
          if (!sdError && dRes.error) sdError = dRes.error;

          totalFetched += dRes.rawCount;
          pagesFetched += dRes.pagesFetched;
          requestsSent += dRes.requestsSent;
          failedRequests += dRes.failedRequests;
          estimatedCreditsConsumed += dRes.estimatedCredits;
          if (dRes.estimatedTotalResults && !providerEstimatedTotal) {
            providerEstimatedTotal = dRes.estimatedTotalResults;
          }

          allCandidates = allCandidates.concat(dRes.candidates);
          nextContinuation.queryCursors[cursorKey] = {
            nextPage: dRes.nextPage,
            exhausted: dRes.exhausted,
          };

          completedQueries += 1;
          updateManagedRun(runId, {
            completedQueries,
            currentFetched: totalFetched,
            uniqueCount: allCandidates.length,
            pagesFetched,
            requestsSent,
            failedRequests,
            estimatedCreditsConsumed,
            sourcesUsed: ['Scrapingdog Google Search Scraper'],
          });
        },
        controller.signal
      );

      const providers = [
        {
          provider: 'Scrapingdog Google Search Scraper',
          configured: sdConfigured,
          enabled: sdEnabled,
          error: allCandidates.length === 0 ? sdError : undefined,
        },
      ];

      // Deduplicate URLs across multi-query candidates before optional page verification
      const seenCandidateUrl = new Set<string>();
      const uniqueCandidates: ScholarshipSearchCandidate[] = [];
      for (const c of allCandidates) {
        const key = c.link.toLowerCase();
        if (seenCandidateUrl.has(key)) continue;
        seenCandidateUrl.add(key);
        uniqueCandidates.push(c);
      }

      const geminiReady = isProviderConfigured('gemini') && isProviderEnabled('gemini');
      const now = new Date().toISOString();
      let officialVerifiedCount = 0;

      const scholarshipsRaw: ScholarshipRecord[] = await runBounded(
        uniqueCandidates,
        3,
        async (cand, idx) => {
          const fallback = buildFallbackScholarshipFromSignal(
            cand,
            {
              country: effectiveCountry,
              state: effectiveState !== 'All' ? effectiveState : undefined,
              category: (category as ScholarshipRecord['category']) || undefined,
            },
            idx
          );

          const isOfficial =
            cand.sourceType !== 'Secondary Source' && cand.sourceType !== 'Unverified Source';
          const shouldFetchOfficial =
            !controller.signal.aborted &&
            verifyOfficialPages &&
            isOfficial &&
            officialVerifiedCount < 8;

          if (!shouldFetchOfficial) {
            return fallback;
          }
          officialVerifiedCount += 1;

          const pageContent = await fetchOfficialScholarshipPageText(cand.link);
          if (!pageContent.ok || !pageContent.text || !geminiReady) {
            return fallback;
          }

          try {
            const extracted = await extractScholarshipFromPageText({
              url: cand.link,
              pageTitle: pageContent.title || cand.title,
              pageText: pageContent.text,
              sourceType: cand.sourceType,
              countryHint: effectiveCountry,
              stateHint: effectiveState,
            });
            return {
              ...fallback,
              ...extracted,
              id: fallback.id,
              officialApplicationUrl: cand.link,
              sourceUrl: cand.link,
              sourceType: cand.sourceType,
              sourceVerificationStatus:
                cand.sourceType === 'Official Government Portal' ||
                cand.sourceType === 'Official University Source' ||
                cand.sourceType === 'Official Scholarship Provider'
                  ? 'Verified'
                  : 'Pending Review',
              lastVerifiedAt: now,
              aiMatchReason: parsedNlq?.intentExplanation || undefined,
              isDemo: false,
            };
          } catch {
            return fallback;
          }
        },
        controller.signal
      );

      const deduped = deduplicateScholarshipRecords(scholarshipsRaw.filter(Boolean));
      const wasCancelled = controller.signal.aborted;
      const hasMoreProviders = Object.values(nextContinuation.queryCursors).some((c) => !c.exhausted);

      const telemetry: DiscoveryTelemetry = {
        totalFetched,
        uniqueResults: deduped.results.length,
        duplicatesRemoved: deduped.duplicatesRemoved + Math.max(0, allCandidates.length - uniqueCandidates.length),
        flaggedDuplicates: deduped.flaggedCount,
        pagesFetched,
        requestsSent,
        failedRequests,
        sourcesUsed: uniqueCandidates.length > 0 ? ['Scrapingdog Google Search Scraper'] : [],
        estimatedCreditsConsumed,
        providerEstimatedTotal,
        queriesExecuted,
        cached: false,
        stoppedReason: wasCancelled
          ? 'Cancelled by user'
          : !hasMoreProviders
            ? 'Provider pages exhausted'
            : undefined,
      };

      const stored = upsertStoredModuleResults(
        uid,
        'scholarships',
        deduped.results,
        telemetry,
        Boolean(replacePool) && !fetchMore
      );

      const paginated = queryStoredModuleResults<ScholarshipRecord>(uid, 'scholarships', {
        page: fetchMore ? 1 : Number(page) || 1,
        pageSize: effectivePageSize,
        sortBy: String(sortBy || 'recent'),
      });

      updateManagedRun(runId, {
        status: wasCancelled ? 'cancelled' : 'completed',
        currentFetched: totalFetched,
        uniqueCount: deduped.results.length,
        duplicatesRemoved: telemetry.duplicatesRemoved,
        pagesFetched,
        requestsSent,
        failedRequests,
        estimatedCreditsConsumed,
        sourcesUsed: telemetry.sourcesUsed,
        currentStep: wasCancelled ? 'Scholarship search cancelled' : 'Scholarship discovery completed',
      });

      res.json({
        scholarships: paginated.items,
        newlyFetchedScholarships: deduped.results,
        parsedNlq,
        page: paginated.page,
        pageSize: paginated.pageSize,
        totalStored: stored.totalStored,
        totalMatching: paginated.totalMatching,
        totalPages: paginated.totalPages,
        hasMoreStored: paginated.hasMoreStored,
        canFetchMore: hasMoreProviders,
        telemetry,
        continuation: nextContinuation,
        providers,
        runId,
        cached: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Scholarship discovery failed.';
      updateManagedRun(runId, { status: 'error', error: msg, currentStep: msg });
      res.status(500).json({ error: msg, runId });
    }
  });

  // On-demand single official source verification
  app.post('/api/scholarships/verify-source', requireAuth, discoveryLimiter, async (req, res) => {
    try {
      const rawUrl = String(req.body?.url || '').trim();
      if (!rawUrl || !isSafePublicUrl(rawUrl)) {
        res.status(400).json({ error: 'A valid public https/http official scholarship URL is required.' });
        return;
      }
      const cls = classifyScholarshipSource(rawUrl);
      const page = await fetchOfficialScholarshipPageText(rawUrl);
      if (!page.ok || !page.text) {
        res.json({
          ok: false,
          sourceType: cls.sourceType,
          verificationStatus: 'Unverified',
          error: page.error || 'Could not read page content.',
        });
        return;
      }

      let extracted: Partial<ScholarshipRecord> = {};
      if (isProviderConfigured('gemini') && isProviderEnabled('gemini')) {
        extracted = await extractScholarshipFromPageText({
          url: rawUrl,
          pageTitle: page.title || 'Scholarship Portal',
          pageText: page.text,
          sourceType: cls.sourceType,
        });
      }

      res.json({
        ok: true,
        sourceType: cls.sourceType,
        verificationStatus:
          cls.sourceType === 'Official Government Portal' ||
          cls.sourceType === 'Official University Source' ||
          cls.sourceType === 'Official Scholarship Provider'
            ? 'Verified'
            : 'Pending Review',
        extracted,
        lastVerifiedAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Source verification failed.',
      });
    }
  });

  // Educational Institution Directory lookup (uses Google Maps Search ONLY for institutions, never as scholarship listings)
  app.post('/api/discovery/institutions', requireAuth, discoveryLimiter, async (req, res) => {
    try {
      const { query = 'Universities and Colleges', city = 'Jaipur', state = 'Rajasthan', country = 'India' } =
        req.body || {};
      const mapsRes = await searchScrapingdogMaps({
        query: String(query).slice(0, 100),
        country: String(country),
        city: String(city),
        state: String(state),
        category: 'Schools and colleges',
        service: 'Education Institution Lookup',
      });
      const institutions: EducationInstitution[] = mapsRes.leads.map((l, idx) => ({
        id: sanitizeLeadId('edu_inst', l.providerId, idx),
        name: l.businessName,
        category: l.category,
        address: l.address,
        city: l.city || String(city),
        country: l.country || String(country),
        website: l.website,
        source: l.source,
        sourceUrl: l.sourceUrl,
        rating: l.rating,
      }));
      res.json({
        institutions,
        configured: mapsRes.configured,
        error: mapsRes.error,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Institution lookup failed.',
      });
    }
  });

  // Optional Hunter.io email verification enrichment
  app.post('/api/discovery/enrich-email', requireAuth, discoveryLimiter, async (req, res) => {
    try {
      const domain = extractDomain(String(req.body?.website || req.body?.domain || ''));
      if (!domain) {
        res.status(400).json({ error: 'A valid business website or domain is required.' });
        return;
      }
      const result = await verifyDomainWithHunter(domain);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Email enrichment failed.' });
    }
  });

  // =========================================================================
  // 5. AI OPPORTUNITY ENGINE ENDPOINTS
  // =========================================================================
  app.post('/api/ai/analyze-business', requireAuth, aiLimiter, async (req, res) => {
    try {
      const { lead, service = 'Digital & Creative Services' } = req.body || {};
      if (!lead || !lead.businessName) {
        res.status(400).json({ error: 'Business lead payload is required.' });
        return;
      }
      const analysis = await analyzeBusinessWithGemini(lead, String(service).slice(0, 120));
      res.json({ analysis });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI business analysis failed.',
      });
    }
  });

  app.post('/api/ai/generate-pitch', requireAuth, aiLimiter, async (req, res) => {
    try {
      const {
        targetName,
        targetContext,
        targetDetails,
        service,
        skills = [],
        portfolioLink = '',
        freelancerName = '',
        freelancerHeadline = '',
        freelancerBio = '',
        channel = 'Email',
        tone = 'Professional',
        language = 'English',
      } = req.body || {};

      if (!targetName || !service) {
        res.status(400).json({ error: 'Target name and freelancer service are required.' });
        return;
      }

      const draft = await generatePitchWithGemini({
        targetName: String(targetName).slice(0, 200),
        targetContext: String(targetContext || '').slice(0, 2500),
        targetDetails: targetDetails && typeof targetDetails === 'object' ? targetDetails : undefined,
        service: String(service).slice(0, 120),
        skills: Array.isArray(skills) ? skills.map(String).slice(0, 15) : [],
        portfolioLink: String(portfolioLink).slice(0, 400),
        freelancerName: String(freelancerName || '').slice(0, 120),
        freelancerHeadline: String(freelancerHeadline || '').slice(0, 200),
        freelancerBio: String(freelancerBio || '').slice(0, 600),
        channel,
        tone,
        language,
      });
      res.json(draft);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Pitch generation failed.',
      });
    }
  });

  app.post('/api/ai/scholarship-eligibility', requireAuth, aiLimiter, async (req, res) => {
    try {
      const { studentProfile, scholarship } = req.body || {};
      if (!scholarship || !scholarship.title) {
        res.status(400).json({ error: 'Scholarship record is required for eligibility evaluation.' });
        return;
      }
      const result = await evaluateScholarshipEligibility(studentProfile || {}, scholarship);
      res.json({ result });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Eligibility check failed.',
      });
    }
  });

  app.post('/api/ai/match-job', requireAuth, aiLimiter, async (req, res) => {
    try {
      const { profile, job } = req.body || {};
      if (!job || !job.title) {
        res.status(400).json({ error: 'Job listing is required.' });
        return;
      }
      const match = await matchJobToFreelancer(profile || {}, job);
      res.json({ match });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Job match analysis failed.',
      });
    }
  });

  app.post('/api/ai/job-application-draft', requireAuth, aiLimiter, async (req, res) => {
    try {
      const { profile, job, format = 'Cover Letter' } = req.body || {};
      if (!job || !job.title) {
        res.status(400).json({ error: 'Job listing is required.' });
        return;
      }
      const draft = await generateJobApplicationDraft(profile || {}, job, format);
      res.json(draft);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Job draft generation failed.',
      });
    }
  });

  // =========================================================================
  // 6. ADMIN PROVIDER MANAGEMENT, BUDGET CONTROLS & FAILED LOGS
  // =========================================================================
  app.get('/api/admin/providers', requireAuth, requireAdmin, (_req, res) => {
    res.json({
      providers: getAllProviderHealth(),
      budget: getApiBudgetConfig(),
      failedLogs: getFailedRequestLogs(),
    });
  });

  app.post('/api/admin/budget', requireAuth, requireAdmin, (req, res) => {
    const cap = Number(req.body?.dailyEstimatedCreditCap);
    if (!Number.isFinite(cap) || cap < 50 || cap > 100000) {
      res.status(400).json({ error: 'Budget cap must be between 50 and 100,000 credits.' });
      return;
    }
    const updated = setApiBudgetCap(cap);
    res.json({ dailyEstimatedCreditCap: updated, budget: getApiBudgetConfig() });
  });

  app.post('/api/admin/providers/:id', requireAuth, requireAdmin, (req, res) => {
    const id = req.params.id as ProviderId;
    const validIds: ProviderId[] = [
      'google_maps_search',
      'google_maps_places',
      'google_maps_photos',
      'google_jobs',
      'linkedin_jobs',
      'scrapingdog',
      'gemini',
      'openstreetmap',
      'foursquare',
      'hunter',
      'brave',
    ];
    if (!validIds.includes(id)) {
      res.status(400).json({ error: 'Unknown provider ID.' });
      return;
    }
    const { enabled, apiKey, dailyQuotaLimit } = req.body || {};
    const updated = updateProviderConfig(id, { enabled, apiKey, dailyQuotaLimit });
    res.json({ provider: updated });
  });

  app.post('/api/admin/providers/:id/test', requireAuth, requireAdmin, async (req, res) => {
    const id = req.params.id as ProviderId;
    try {
      if (id === 'google_maps_search') {
        const result = await searchScrapingdogMaps({
          query: 'Cafe',
          country: 'India',
          city: 'Jaipur',
          state: 'Rajasthan',
          category: 'Cafes',
          service: 'Social Media Management',
        });
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.leads.length,
          error: result.error,
        });
        return;
      }
      if (id === 'google_maps_places') {
        const searchFirst = await searchScrapingdogMaps({
          query: 'Hawa Mahal Cafe',
          country: 'India',
          city: 'Jaipur',
          state: 'Rajasthan',
          category: 'Cafes',
          service: 'Web Development',
        });
        const sample = searchFirst.leads[0];
        if (!sample || (!sample.providerId && !sample.dataId)) {
          res.json({
            ok: isProviderConfigured('google_maps_places'),
            configured: isProviderConfigured('google_maps_places'),
            count: 0,
            error: searchFirst.error || 'Could not obtain a sample Place ID to test Places enrichment.',
          });
          return;
        }
        const enriched = await enrichPlaceWithGoogleMapsPlaces({
          providerId: sample.providerId,
          dataId: sample.dataId,
          businessName: sample.businessName,
          city: 'Jaipur',
          country: 'India',
        });
        res.json({
          ok: enriched.configured && !enriched.error,
          configured: enriched.configured,
          count: enriched.enriched ? 1 : 0,
          error: enriched.error,
        });
        return;
      }
      if (id === 'google_maps_photos') {
        const searchFirst = await searchScrapingdogMaps({
          query: 'Hotel Rambagh Palace',
          country: 'India',
          city: 'Jaipur',
          state: 'Rajasthan',
          category: 'Hotels',
          service: 'Photography',
        });
        const sample = searchFirst.leads.find((l) => Boolean(l.dataId)) || searchFirst.leads[0];
        if (!sample?.dataId) {
          res.json({
            ok: isProviderConfigured('google_maps_photos'),
            configured: isProviderConfigured('google_maps_photos'),
            count: 0,
            error: searchFirst.error || 'Could not obtain a sample data_id from Maps Search to test Photos API.',
          });
          return;
        }
        const photoResult = await fetchGoogleMapsPhotos({ dataId: sample.dataId });
        res.json({
          ok: photoResult.configured && !photoResult.error,
          configured: photoResult.configured,
          count: photoResult.photos.length,
          error: photoResult.error,
        });
        return;
      }
      if (id === 'google_jobs') {
        const result = await searchGoogleJobsUnified({
          query: 'Web Developer',
          country: 'India',
          location: 'Jaipur, India',
        });
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.jobs.length,
          error: result.error,
        });
        return;
      }
      if (id === 'linkedin_jobs') {
        const result = await searchLinkedInJobs({
          query: 'Software Engineer',
          country: 'India',
          location: 'Jaipur',
        });
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.jobs.length,
          error: result.error,
        });
        return;
      }
      if (id === 'scrapingdog') {
        const result = await searchScrapingdogGoogle({
          query: 'Government scholarships India official portal',
          country: 'India',
        });
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.results.length,
          error: result.error,
        });
        return;
      }
      if (id === 'openstreetmap') {
        const result = await searchOpenStreetMapBusinesses({
          query: 'Cafe',
          city: 'Jaipur',
          state: 'Rajasthan',
          country: 'India',
          category: 'Cafes',
          service: 'SEO',
        });
        res.json({ ok: !result.error, configured: true, count: result.leads.length, error: result.error });
        return;
      }
      if (id === 'gemini') {
        const configured = isProviderConfigured('gemini');
        res.json({
          ok: configured,
          configured,
          error: configured ? null : 'GEMINI_API_KEY not set in server environment.',
        });
        return;
      }
      if (id === 'foursquare') {
        const result = await searchFoursquarePlaces({
          query: 'Restaurant',
          city: 'Jaipur',
          country: 'India',
          category: 'Restaurants',
          service: 'Photography',
        });
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.leads.length,
          error: result.error,
        });
        return;
      }
      if (id === 'hunter') {
        const result = await verifyDomainWithHunter('scrapingdog.com');
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.emails.length,
          error: result.error,
        });
        return;
      }
      if (id === 'brave') {
        const result = await searchBraveWeb('Jaipur restaurants');
        res.json({
          ok: result.configured && !result.error,
          configured: result.configured,
          count: result.results.length,
          error: result.error,
        });
        return;
      }
      res.status(400).json({ error: 'Unknown provider ID.' });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Test failed.' });
    }
  });

  app.get('/api/admin/ai-telemetry', requireAuth, requireAdmin, (_req, res) => {
    res.json({ telemetry: getAiTelemetry() });
  });

  // Frontend Vite middleware (dev) or static dist (prod)
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClientHunt AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ClientHunt AI server:', err);
  process.exit(1);
});
