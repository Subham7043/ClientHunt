import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Briefcase,
  Camera,
  Download,
  ExternalLink,
  Flag,
  List,
  MapPin,
  Map as MapIcon,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { DEMO_BUSINESS_LEADS, DEMO_HIRING_OPPORTUNITIES } from '../data/demoData';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { apiFetch } from '../lib/apiClient';
import { persistLeadsToFirestore } from '../lib/discoveryPersistence';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  BulkResultLimit,
  BusinessLead,
  BusinessPhoto,
  BusinessPhotoCategory,
  DiscoveryContinuation,
  DiscoveryRunProgress,
  DiscoveryTelemetry,
  HiringOpportunity,
  PaginatedDiscoveryStoreResponse,
  PitchTarget,
} from '../types/domain';
import {
  BulkLimitSelector,
  BulkPaginationFooter,
  BulkProgressBanner,
  BulkTelemetryBar,
} from './BulkSearchControls';
import {
  BusinessCardPhotoPreview,
  BusinessDetailGalleryModal,
  CompanyLogoBadge,
  CompanyPhotoGalleryModal,
  CompanyPhotoStrip,
  hasNamedCompany,
  type CompanyMediaEntity,
} from './BusinessPhotoGalleryModal';
import { LeafletMap } from './LeafletMap';

const BUSINESS_CATEGORIES = [
  'Restaurants and cafes',
  'Cafes and coffee shops',
  'Hotels and hospitality',
  'Resorts',
  'Tourist attractions',
  'Shopping stores and malls',
  'Real estate agencies',
  'Coaching institutes',
  'Colleges and universities',
  'Schools and colleges',
  'Hospitals and clinics',
  'Gyms and fitness centres',
  'Clothing and fashion brands',
  'Startups',
  'E-commerce businesses',
  'Marketing agencies',
  'Local manufacturers',
  'Salons and beauty businesses',
  'Photography studios',
  'Travel agencies',
  'Retail stores',
  'Other local businesses',
];

const JAIPUR_LOCALITIES = [
  'C-Scheme',
  'Malviya Nagar',
  'Vaishali Nagar',
  'Mansarovar',
  'Bani Park',
  'Tonk Road',
  'MI Road',
  'Raja Park',
  'Johari Bazaar',
];

const SERVICE_CATEGORIES = [
  'Social Media Management',
  'Video Editing',
  'Graphic Design',
  'Web Development',
  'App Development',
  'Digital Marketing',
  'SEO',
  'Content Writing',
  'UI/UX Design',
  'AI Automation',
  'Data Analytics',
  'Cloud and DevOps',
  'Cybersecurity',
  'Photography',
  'Other services',
];

export function DiscoverLeadsView({
  onAnalyzeLead,
  onPitchLead,
  onSwitchToAdminProviders,
}: {
  onAnalyzeLead: (lead: BusinessLead) => void;
  onPitchLead: (target: PitchTarget) => void;
  onSwitchToAdminProviders?: () => void;
}) {
  const { firebaseUser, isAdmin } = useAuth();
  const { toast } = useToast();

  const [country, setCountry] = useState('India');
  const [state, setState] = useState('Rajasthan');
  const [city, setCity] = useState('Jaipur');
  const [area, setArea] = useState('');
  const [category, setCategory] = useState('Restaurants and cafes');
  const [service, setService] = useState('Social Media Management');
  const [queryText, setQueryText] = useState('');

  // Additional structured filters
  const [businessNameFilter, setBusinessNameFilter] = useState('');
  const [businessSizeFilter, setBusinessSizeFilter] = useState('All');
  const [onlyWebsite, setOnlyWebsite] = useState(false);
  const [onlyInstagram, setOnlyInstagram] = useState(false);
  const [onlyEmail, setOnlyEmail] = useState(false);
  const [onlyPhone, setOnlyPhone] = useState(false);
  const [onlyOpeningHours, setOnlyOpeningHours] = useState(false);
  const [minRating, setMinRating] = useState(0);
  const [minReviews, setMinReviews] = useState(0);
  const [minScore, setMinScore] = useState(0);
  const [includeOsm, setIncludeOsm] = useState(true);
  const [demoMode, setDemoMode] = useState(false);

  const [loading, setLoading] = useState(false);
  const [fetchingMoreLive, setFetchingMoreLive] = useState(false);
  const [loadingMoreStored, setLoadingMoreStored] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [enrichingPlaceId, setEnrichingPlaceId] = useState<string | null>(null);
  const [loadingPhotosLeadId, setLoadingPhotosLeadId] = useState<string | null>(null);
  const [loadingMorePhotos, setLoadingMorePhotos] = useState(false);
  const [galleryInitialIndex, setGalleryInitialIndex] = useState(0);
  const [leads, setLeads] = useState<BusinessLead[]>([]);
  const [providerAlerts, setProviderAlerts] = useState<Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }>>([]);
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [selectedLead, setSelectedLead] = useState<BusinessLead | null>(null);
  const [searchHistory, setSearchHistory] = useState<string[]>([]);

  // Bulk & server-side pagination state
  const [resultLimit, setResultLimit] = useState<BulkResultLimit>(25);
  const [expandQueries, setExpandQueries] = useState(false);
  const [pageSize, setPageSize] = useState<number>(25);
  const [sortBy, setSortBy] = useState<string>('recent');
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalStored, setTotalStored] = useState<number>(0);
  const [totalMatching, setTotalMatching] = useState<number>(0);
  const [hasMoreStored, setHasMoreStored] = useState<boolean>(false);
  const [canFetchMore, setCanFetchMore] = useState<boolean>(false);
  const [telemetry, setTelemetry] = useState<DiscoveryTelemetry | null>(null);
  const [continuation, setContinuation] = useState<DiscoveryContinuation | null>(null);
  const [progress, setProgress] = useState<DiscoveryRunProgress | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('clienthunt_search_history');
      if (saved) setSearchHistory(JSON.parse(saved));
    } catch {
      // ignore
    }
  }, []);

  const fetchStoredPage = useCallback(
    async (targetPage: number, append = false, overridePageSize?: number, overrideSort?: string) => {
      if (!firebaseUser || demoMode) return;
      const effectiveSize = overridePageSize ?? pageSize;
      const effectiveSort = overrideSort ?? sortBy;
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: String(effectiveSize),
        sortBy: effectiveSort,
      });
      if (businessNameFilter.trim()) params.set('search', businessNameFilter.trim());
      if (onlyWebsite) params.set('onlyWebsite', 'true');
      if (onlyEmail) params.set('onlyEmail', 'true');
      if (onlyPhone) params.set('onlyPhone', 'true');
      if (minRating > 0) params.set('minRating', String(minRating));
      if (minReviews > 0) params.set('minReviews', String(minReviews));
      if (minScore > 0) params.set('minScore', String(minScore));

      const res = await apiFetch<PaginatedDiscoveryStoreResponse<BusinessLead>>(
        `/api/discovery/results/businesses?${params.toString()}`
      );
      setLeads((prev) => {
        if (!append) return res.items || [];
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...(res.items || []).filter((x) => !seen.has(x.id))];
      });
      setPage(res.page || 1);
      setTotalPages(res.totalPages || 1);
      setTotalStored(res.totalStored || 0);
      setTotalMatching(res.totalMatching || 0);
      setHasMoreStored(Boolean(res.hasMoreStored));
      if (res.lastTelemetry) setTelemetry(res.lastTelemetry);
    },
    [firebaseUser, demoMode, pageSize, sortBy, businessNameFilter, onlyWebsite, onlyEmail, onlyPhone, minRating, minReviews, minScore]
  );

  useEffect(() => {
    if (!firebaseUser || demoMode) return;
    fetchStoredPage(1, false).catch(() => {
      // ignore initial empty restore
    });
  }, [firebaseUser, demoMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCancelSearch = async () => {
    setCancelling(true);
    const runId = activeRunIdRef.current;
    if (runId) {
      apiFetch(`/api/discovery/cancel/${runId}`, { method: 'POST' }).catch(() => undefined);
    }
    abortControllerRef.current?.abort();
  };

  const executeDiscovery = async (overrideArea?: string, fetchMore = false) => {
    const activeArea = overrideArea !== undefined ? overrideArea : area;
    if (demoMode) {
      setLeads(
        activeArea
          ? DEMO_BUSINESS_LEADS.filter((l) =>
              l.location.toLowerCase().includes(activeArea.toLowerCase())
            )
          : DEMO_BUSINESS_LEADS
      );
      setProviderAlerts([]);
      setTelemetry(null);
      setTotalStored(DEMO_BUSINESS_LEADS.length);
      setTotalMatching(DEMO_BUSINESS_LEADS.length);
      toast(activeArea ? `Filtered Sample Demo leads for ${activeArea}` : 'Loaded Sample Demo leads (Jaipur)', 'info');
      return;
    }

    const runId = `biz_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    activeRunIdRef.current = runId;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setCancelling(false);

    if (fetchMore) setFetchingMoreLive(true);
    else setLoading(true);

    setProgress({
      runId,
      module: 'businesses',
      status: 'running',
      targetLimit: resultLimit,
      currentFetched: 0,
      uniqueCount: 0,
      duplicatesRemoved: 0,
      pagesFetched: 0,
      requestsSent: 0,
      failedRequests: 0,
      totalQueries: 1,
      completedQueries: 0,
      currentStep: fetchMore ? 'Fetching subsequent API pages...' : 'Starting multi-page business discovery...',
      sourcesUsed: [],
      estimatedCreditsConsumed: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const pollTimer = window.setInterval(() => {
      apiFetch<{ progress: DiscoveryRunProgress }>(`/api/discovery/progress/${runId}`)
        .then((res) => {
          if (res?.progress) setProgress(res.progress);
        })
        .catch(() => undefined);
    }, 700);

    try {
      const label = `${category} · ${activeArea ? `${activeArea}, ` : ''}${city} (${service})`;
      const nextHist = [label, ...searchHistory.filter((x) => x !== label)].slice(0, 6);
      setSearchHistory(nextHist);
      window.localStorage.setItem('clienthunt_search_history', JSON.stringify(nextHist));

      const data = await apiFetch<{
        leads: BusinessLead[];
        newlyFetchedLeads?: BusinessLead[];
        page: number;
        pageSize: number;
        totalStored: number;
        totalMatching: number;
        totalPages: number;
        hasMoreStored: boolean;
        canFetchMore: boolean;
        duplicatesRemoved: number;
        flaggedCount: number;
        telemetry: DiscoveryTelemetry;
        continuation: DiscoveryContinuation;
        providers: Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }>;
      }>('/api/discovery/businesses', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          runId,
          query: queryText,
          country,
          state,
          city,
          area: activeArea,
          locality: activeArea,
          category,
          service,
          includeOsm,
          includeFoursquare: true,
          resultLimit,
          expandQueries: expandQueries || resultLimit > 25,
          fetchMore,
          continuation: fetchMore ? continuation : null,
          page: 1,
          pageSize: Math.max(pageSize, resultLimit),
          sortBy,
        }),
      });

      if (fetchMore && data.newlyFetchedLeads?.length) {
        setLeads((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...data.newlyFetchedLeads!.filter((x) => !seen.has(x.id))];
        });
      } else {
        setLeads(data.leads || []);
      }
      setPage(data.page || 1);
      setTotalPages(data.totalPages || 1);
      setTotalStored(data.totalStored || (data.leads || []).length);
      setTotalMatching(data.totalMatching || (data.leads || []).length);
      setHasMoreStored(Boolean(data.hasMoreStored));
      setCanFetchMore(Boolean(data.canFetchMore));
      setTelemetry(data.telemetry || null);
      setContinuation(data.continuation || null);
      setProviderAlerts(data.providers || []);

      const newItems = data.newlyFetchedLeads || data.leads || [];
      if (newItems.length > 0) {
        persistLeadsToFirestore(firebaseUser, newItems).catch(() => undefined);
        toast(
          `Fetched ${data.telemetry?.uniqueResults ?? newItems.length} unique leads (${data.totalStored} stored)`,
          'success'
        );
      } else {
        toast('Search completed with 0 new live results', 'info', 'Check provider configuration or toggle Sample Demo Mode to preview.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        toast('Search cancelled', 'info');
        fetchStoredPage(1, false).catch(() => undefined);
      } else {
        toast('Discovery search failed', 'error', err instanceof Error ? err.message : undefined);
      }
    } finally {
      window.clearInterval(pollTimer);
      setLoading(false);
      setFetchingMoreLive(false);
      setCancelling(false);
      setProgress(null);
      activeRunIdRef.current = null;
      abortControllerRef.current = null;
    }
  };

  const runSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await executeDiscovery(undefined, false);
  };

  const exploreNextLocality = async () => {
    const idx = JAIPUR_LOCALITIES.findIndex((l) => l.toLowerCase() === area.trim().toLowerCase());
    const nextLoc = JAIPUR_LOCALITIES[(idx + 1) % JAIPUR_LOCALITIES.length];
    setCity('Jaipur');
    setState('Rajasthan');
    setCountry('India');
    setArea(nextLoc);
    await executeDiscovery(nextLoc);
  };

  const safeId = (raw: string) =>
    raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 120) || `lead_${Date.now()}`;

  const handleSaveLead = async (lead: BusinessLead) => {
    if (!firebaseUser) return;
    try {
      await addDoc(collection(db, 'savedLeads'), {
        ownerId: firebaseUser.uid,
        leadId: safeId(lead.id),
        businessName: lead.businessName.slice(0, 195),
        category: lead.category.slice(0, 95),
        location: lead.location.slice(0, 195),
        website: (lead.website || '').slice(0, 390),
        publicPhone: (lead.publicPhone || '').slice(0, 55),
        publicEmail: (lead.publicEmail || '').slice(0, 250),
        source: lead.source.slice(0, 75),
        sourceUrl: (lead.sourceUrl || '').slice(0, 590),
        opportunityScore: Math.min(100, Math.max(0, Number(lead.opportunityScore) || 0)),
        suggestedServices: (lead.suggestedServices || []).slice(0, 12),
        isDemo: Boolean(lead.isDemo),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      toast('Lead saved to Saved Leads', 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'savedLeads');
    }
  };

  const handleAddToCrm = async (lead: BusinessLead) => {
    if (!firebaseUser) return;
    try {
      await addDoc(collection(db, 'crmPipelines'), {
        ownerId: firebaseUser.uid,
        leadId: safeId(lead.id),
        businessName: lead.businessName.slice(0, 195),
        category: lead.category.slice(0, 95),
        location: lead.location.slice(0, 195),
        source: lead.source.slice(0, 75),
        status: 'New',
        estimatedValue: 15000,
        notes: (lead.aiExplanation || '').slice(0, 2900),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      toast('Added to CRM Pipeline', 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'crmPipelines');
    }
  };

  const handleReportLead = async (lead: BusinessLead) => {
    if (!firebaseUser) return;
    try {
      await addDoc(collection(db, 'abuseReports'), {
        reporterId: firebaseUser.uid,
        targetType: 'lead',
        targetId: safeId(lead.id),
        reason: 'Inaccurate or outdated business record',
        details: `Reported "${lead.businessName}" from ${lead.source}`.slice(0, 1400),
        status: 'open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      toast('Report submitted for admin review', 'info');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'abuseReports');
    }
  };

  const handleEnrichPlace = async (lead: BusinessLead) => {
    setEnrichingPlaceId(lead.id);
    try {
      const res = await apiFetch<{
        configured: boolean;
        enriched: boolean | Partial<BusinessLead> | null;
        error?: string;
        details?: Partial<BusinessLead> | null;
      }>('/api/discovery/places-enrich', {
        method: 'POST',
        body: JSON.stringify({
          leadId: lead.id,
          providerId: lead.providerId,
          dataId: lead.dataId,
          businessName: lead.businessName,
          city: lead.city || city,
          country: lead.country || country,
        }),
      });
      if (!res.configured) {
        toast('Google Maps Places API not configured', 'info', 'Configure GOOGLE_MAPS_PLACES_API in server secrets or Admin Data Sources.');
        return;
      }
      const enrichedFields =
        res.details ||
        (res.enriched && typeof res.enriched === 'object' ? res.enriched : null);
      if (!enrichedFields) {
        toast('Places enrichment returned no additional fields', 'info', res.error);
        return;
      }
      const mergeLead = (item: BusinessLead): BusinessLead => ({
        ...item,
        dataId: enrichedFields.dataId || item.dataId,
        providerId: enrichedFields.providerId || item.providerId,
        mainPhoto: enrichedFields.mainPhoto || item.mainPhoto,
        address: enrichedFields.address || item.address,
        website: enrichedFields.website || item.website,
        hasWebsite: Boolean(enrichedFields.website || item.website),
        publicPhone: enrichedFields.publicPhone || item.publicPhone,
        rating: enrichedFields.rating ?? item.rating,
        reviewCount: enrichedFields.reviewCount ?? item.reviewCount,
        openingHours: enrichedFields.openingHours?.length ? enrichedFields.openingHours : item.openingHours,
        latitude: enrichedFields.latitude ?? item.latitude,
        longitude: enrichedFields.longitude ?? item.longitude,
        sourceUrl: enrichedFields.sourceUrl || item.sourceUrl,
        placesEnriched: true,
        placesEnrichedAt: enrichedFields.placesEnrichedAt || new Date().toISOString(),
      });
      setLeads((prev) => prev.map((l) => (l.id === lead.id ? mergeLead(l) : l)));
      setSelectedLead((prev) => (prev && prev.id === lead.id ? mergeLead(prev) : prev));
      toast('Business record enriched with verified Places details', 'success');
    } catch (err) {
      toast('Places enrichment failed', 'error', err instanceof Error ? err.message : undefined);
    } finally {
      setEnrichingPlaceId(null);
    }
  };

  const handleFetchLeadPhotos = useCallback(
    async (
      lead: BusinessLead,
      options?: {
        categoryId?: string;
        nextPageToken?: string;
        append?: boolean;
        forceRefresh?: boolean;
      }
    ) => {
      if (lead.isDemo) return;
      const isAppending = Boolean(options?.append && options?.nextPageToken);
      if (isAppending) {
        if (loadingMorePhotos) return;
        setLoadingMorePhotos(true);
      } else {
        if (loadingPhotosLeadId === lead.id) return;
        setLoadingPhotosLeadId(lead.id);
      }

      try {
        const res = await apiFetch<{
          configured: boolean;
          enabled: boolean;
          cached: boolean;
          dataId: string;
          photos: BusinessPhoto[];
          categories: BusinessPhotoCategory[];
          totalPhotos: number | null;
          nextPageToken: string | null;
          error?: string;
          resolvedPlaceDetails?: Partial<BusinessLead>;
        }>('/api/discovery/businesses/photos', {
          method: 'POST',
          body: JSON.stringify({
            leadId: lead.id,
            dataId: lead.dataId,
            providerId: lead.providerId,
            businessName: lead.businessName,
            city: lead.city || city,
            country: lead.country || country,
            categoryId: options?.categoryId,
            nextPageToken: options?.nextPageToken,
            forceRefresh: options?.forceRefresh,
          }),
        });

        const mergePhotosIntoLead = (item: BusinessLead): BusinessLead => {
          const existingPhotos = item.photos || [];
          const incoming = res.photos || [];
          let nextPhotos: BusinessPhoto[];
          if (isAppending) {
            const seen = new Set(existingPhotos.map((p) => p.imageUrl));
            nextPhotos = [...existingPhotos, ...incoming.filter((p) => !seen.has(p.imageUrl))];
          } else {
            nextPhotos = incoming;
          }

          const resolved = res.resolvedPlaceDetails;
          return {
            ...item,
            dataId: res.dataId || resolved?.dataId || item.dataId,
            providerId: resolved?.providerId || item.providerId,
            address: resolved?.address || item.address,
            website: resolved?.website || item.website,
            hasWebsite: Boolean(resolved?.website || item.website),
            publicPhone: resolved?.publicPhone || item.publicPhone,
            rating: resolved?.rating ?? item.rating,
            reviewCount: resolved?.reviewCount ?? item.reviewCount,
            openingHours: resolved?.openingHours?.length ? resolved.openingHours : item.openingHours,
            mainPhoto:
              nextPhotos[0]?.thumbnailUrl ||
              nextPhotos[0]?.imageUrl ||
              resolved?.mainPhoto ||
              item.mainPhoto,
            photos: nextPhotos,
            photoCount: res.totalPhotos ?? Math.max(nextPhotos.length, item.photoCount || 0),
            photoCategories: res.categories?.length ? res.categories : item.photoCategories,
            photosNextPageToken: res.nextPageToken,
            photosCategoryId: options?.categoryId ?? null,
            photosLoaded: true,
            photosFetchedAt: new Date().toISOString(),
            photosError: res.error && nextPhotos.length === 0 ? res.error : undefined,
          };
        };

        setLeads((prev) => prev.map((l) => (l.id === lead.id ? mergePhotosIntoLead(l) : l)));
        setSelectedLead((prev) => (prev && prev.id === lead.id ? mergePhotosIntoLead(prev) : prev));

        if (!res.configured) {
          toast(
            'Google Maps Photos API not configured',
            'info',
            'Configure GOOGLE_MAPS_PHOTOS_API in server secrets or Admin Data Sources.'
          );
        } else if (res.error && res.photos.length === 0) {
          toast('No Google Maps photos returned', 'info', res.error);
        } else if (isAppending && res.photos.length > 0) {
          toast(`Loaded ${res.photos.length} more photos`, 'success');
        }
      } catch (err) {
        toast('Photo lookup failed', 'error', err instanceof Error ? err.message : undefined);
      } finally {
        if (isAppending) {
          setLoadingMorePhotos(false);
        } else {
          setLoadingPhotosLeadId(null);
        }
      }
    },
    [city, country, loadingMorePhotos, loadingPhotosLeadId, toast]
  );

  const openLeadDetails = useCallback(
    (lead: BusinessLead, initialIndex = 0) => {
      setGalleryInitialIndex(initialIndex);
      setSelectedLead(lead);
      if (!lead.isDemo && !lead.photosLoaded) {
        handleFetchLeadPhotos(lead).catch(() => undefined);
      }
    },
    [handleFetchLeadPhotos]
  );

  const handleEnrichEmail = async (lead: BusinessLead) => {
    if (!lead.website) {
      toast('No website available for domain email lookup', 'info');
      return;
    }
    try {
      const res = await apiFetch<{
        configured: boolean;
        emails: Array<{ email: string; verificationStatus: 'verified' | 'unverified' }>;
        error?: string;
      }>('/api/discovery/enrich-email', {
        method: 'POST',
        body: JSON.stringify({ website: lead.website }),
      });
      if (!res.configured) {
        toast('Hunter.io not configured', 'info', 'Configure HUNTER_API_KEY in server secrets or Admin Data Sources.');
        return;
      }
      if (res.emails.length === 0) {
        toast('No verified public emails returned by Hunter.io', 'info');
        return;
      }
      const best = res.emails[0];
      setLeads((prev) =>
        prev.map((item) =>
          item.id === lead.id
            ? { ...item, publicEmail: best.email, emailVerificationStatus: best.verificationStatus }
            : item
        )
      );
      toast(`Found ${best.email} (${best.verificationStatus})`, 'success');
    } catch (err) {
      toast('Email enrichment failed', 'error', err instanceof Error ? err.message : undefined);
    }
  };

  const filtered = leads.filter((l) => {
    if (businessNameFilter.trim() && !l.businessName.toLowerCase().includes(businessNameFilter.trim().toLowerCase())) {
      return false;
    }
    if (businessSizeFilter !== 'All' && (l.businessSize || '').toLowerCase() !== businessSizeFilter.toLowerCase()) {
      return false;
    }
    if (onlyWebsite && !l.hasWebsite) return false;
    if (onlyInstagram && !l.hasInstagram) return false;
    if (onlyEmail && !l.publicEmail) return false;
    if (onlyPhone && !l.publicPhone) return false;
    if (onlyOpeningHours && (!l.openingHours || l.openingHours.length === 0)) return false;
    if (minRating > 0 && (l.rating || 0) < minRating) return false;
    if (minReviews > 0 && (l.reviewCount || 0) < minReviews) return false;
    if (l.opportunityScore < minScore) return false;
    return true;
  });

  const exportCsv = () => {
    if (filtered.length === 0) return;
    const headers = ['Business Name', 'Category', 'Location', 'Website', 'Phone', 'Email', 'Rating', 'Reviews', 'Source', 'Score', 'Demo'];
    const rows = filtered.map((l) => [
      l.businessName,
      l.category,
      l.location,
      l.website || 'Not available',
      l.publicPhone || 'Not available',
      l.publicEmail || 'Not available',
      l.rating != null ? String(l.rating) : 'Not available',
      l.reviewCount != null ? String(l.reviewCount) : 'Not available',
      l.source,
      String(l.opportunityScore),
      String(l.isDemo),
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clienthunt-leads-${city.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
            Type B · Potential Business Leads (Advisory Opportunity Analysis)
          </p>
          <h1 className="text-2xl font-bold text-[#0B1221] dark:text-white mt-0.5">
            Business Lead Discovery Engine
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
            Discover local businesses via Google Maps Search &amp; OpenStreetMap, enrich verified details on demand via Places API, and keep provider facts strictly separate from AI-suggested service opportunities.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={exploreNextLocality}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E] text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Explore Next Locality
          </button>
          <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-xs font-medium cursor-pointer whitespace-nowrap shrink-0">
            <input
              type="checkbox"
              checked={demoMode}
              onChange={(e) => {
                const next = e.target.checked;
                setDemoMode(next);
                if (next) {
                  setLeads(DEMO_BUSINESS_LEADS);
                  setProviderAlerts([]);
                } else {
                  setLeads([]);
                }
              }}
              className="rounded"
            />
            Sample Demo Mode
          </label>
          {filtered.length > 0 && (
            <button
              onClick={exportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          )}
        </div>
      </div>

      {/* Multi-Filter Search Form */}
      <form
        onSubmit={runSearch}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-5 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Country</label>
            <input value={country} onChange={(e) => setCountry(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">State</label>
            <input value={state} onChange={(e) => setState(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">City</label>
            <input value={city} onChange={(e) => setCity(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Neighborhood / Locality</label>
            <input value={area} onChange={(e) => setArea(e.target.value)} placeholder="e.g. C-Scheme, Malviya Nagar" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm" />
          </div>
        </div>

        {/* Locality quick presets */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-500 mr-1">Localities:</span>
          {JAIPUR_LOCALITIES.map((loc) => (
            <button
              key={loc}
              type="button"
              onClick={() => {
                setArea(loc);
                executeDiscovery(loc);
              }}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                area.toLowerCase() === loc.toLowerCase()
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {loc}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Business Category</label>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm">
              {BUSINESS_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Your Freelance Service</label>
            <select value={service} onChange={(e) => setService(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm">
              {SERVICE_CATEGORIES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Search Keyword (Optional)</label>
            <input value={queryText} onChange={(e) => setQueryText(e.target.value)} placeholder="e.g. specialty cafe, boutique" className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Filter by Business Name</label>
            <input value={businessNameFilter} onChange={(e) => setBusinessNameFilter(e.target.value)} placeholder="Filter returned results..." className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm" />
          </div>
        </div>

        <div className="pt-2 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={onlyWebsite} onChange={(e) => setOnlyWebsite(e.target.checked)} className="rounded" /> Has website
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={onlyInstagram} onChange={(e) => setOnlyInstagram(e.target.checked)} className="rounded" /> Has Instagram
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={onlyEmail} onChange={(e) => setOnlyEmail(e.target.checked)} className="rounded" /> Has email
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={onlyPhone} onChange={(e) => setOnlyPhone(e.target.checked)} className="rounded" /> Has phone
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={onlyOpeningHours} onChange={(e) => setOnlyOpeningHours(e.target.checked)} className="rounded" /> Has hours
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={includeOsm} onChange={(e) => setIncludeOsm(e.target.checked)} className="rounded" /> OpenStreetMap
            </label>
            <label className="inline-flex items-center gap-1.5">
              Min Rating:
              <input type="number" step="0.5" min={0} max={5} value={minRating} onChange={(e) => setMinRating(Number(e.target.value) || 0)} className="w-14 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] font-mono tabular-nums" />
            </label>
            <label className="inline-flex items-center gap-1.5">
              Min Reviews:
              <input type="number" min={0} value={minReviews} onChange={(e) => setMinReviews(Number(e.target.value) || 0)} className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] font-mono tabular-nums" />
            </label>
            <label className="inline-flex items-center gap-1.5">
              Min Score:
              <input type="number" min={0} max={100} value={minScore} onChange={(e) => setMinScore(Number(e.target.value) || 0)} className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] font-mono tabular-nums" />
            </label>
            <select
              value={businessSizeFilter}
              onChange={(e) => setBusinessSizeFilter(e.target.value)}
              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221]"
            >
              <option value="All">All Sizes</option>
              <option value="Solo">Solo</option>
              <option value="Growing local institute">Local / Growing</option>
              <option value="Mid-size local hospitality">Mid-size</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${viewMode === 'list' ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white' : 'text-slate-500'}`}
              >
                <List className="w-3.5 h-3.5 inline mr-1" /> List
              </button>
              <button
                type="button"
                onClick={() => setViewMode('map')}
                className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${viewMode === 'map' ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white' : 'text-slate-500'}`}
              >
                <MapIcon className="w-3.5 h-3.5 inline mr-1" /> Map
              </button>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <Search className="w-4 h-4" />
              {loading ? 'Searching...' : demoMode ? 'Load Sample Leads' : 'Discover Businesses'}
            </button>
          </div>
        </div>

        <BulkLimitSelector
          resultLimit={resultLimit}
          onChangeLimit={(nextLim) => {
            setResultLimit(nextLim);
            if (nextLim > pageSize && nextLim <= 100) setPageSize(nextLim);
          }}
          expandQueries={expandQueries}
          onChangeExpandQueries={setExpandQueries}
          pageSize={pageSize}
          onChangePageSize={(sz) => {
            setPageSize(sz);
            if (totalStored > 0 && !demoMode) fetchStoredPage(1, false, sz).catch(() => undefined);
          }}
          sortBy={sortBy}
          onChangeSortBy={(s) => {
            setSortBy(s);
            if (totalStored > 0 && !demoMode) fetchStoredPage(1, false, undefined, s).catch(() => undefined);
          }}
          sortOptions={[
            { value: 'recent', label: 'Most Recent' },
            { value: 'score_desc', label: 'Opportunity Score' },
            { value: 'rating_desc', label: 'Highest Rating' },
            { value: 'reviews_desc', label: 'Most Reviews' },
            { value: 'title_asc', label: 'Name (A-Z)' },
          ]}
        />

        {searchHistory.length > 0 && (
          <div className="pt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>Recent:</span>
            {searchHistory.map((h) => (
              <span key={h} className="text-slate-600 dark:text-slate-300">
                {h} ·
              </span>
            ))}
          </div>
        )}
      </form>

      <BulkProgressBanner
        progress={progress}
        onCancel={handleCancelSearch}
        cancelling={cancelling}
      />

      {!demoMode && (
        <BulkTelemetryBar
          telemetry={telemetry}
          displayedCount={filtered.length}
          totalStored={totalStored}
          totalMatching={totalMatching || filtered.length}
        />
      )}

      {/* Honest Provider Status Alerts */}
      {providerAlerts.some((p) => !p.configured || p.error) && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-2">
          {providerAlerts
            .filter((p) => !p.configured || p.error)
            .map((p) => (
              <div key={p.provider} className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                <span className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <strong>{p.provider}:</strong> {p.error || 'Provider not configured.'}
                </span>
                <div className="flex items-center gap-3">
                  {isAdmin && onSwitchToAdminProviders && (
                    <button onClick={onSwitchToAdminProviders} className="font-semibold underline cursor-pointer">
                      Configure in Admin Data Sources
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setDemoMode(true);
                      setLeads(DEMO_BUSINESS_LEADS);
                      setProviderAlerts([]);
                    }}
                    className="font-semibold underline cursor-pointer"
                  >
                    Preview Sample Demo Data
                  </button>
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Loading / Empty / Results */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-52 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/40 animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A2E] p-10 text-center">
          <Search className="w-8 h-8 text-slate-400 mx-auto" />
          <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
            No Business Leads Loaded Yet
          </h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Click &ldquo;Discover Businesses&rdquo; to query Google Maps Search &amp; OpenStreetMap, or enable Sample Demo Mode to explore Jaipur sample leads.
          </p>
        </div>
      ) : viewMode === 'map' ? (
        <LeafletMap leads={filtered} onSelectLead={(l) => openLeadDetails(l, 0)} heightClass="h-[520px]" />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {filtered.map((lead) => (
            <article
              key={lead.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-5 flex flex-col justify-between"
            >
              <div>
                <BusinessCardPhotoPreview
                  lead={lead}
                  loadingPhotos={loadingPhotosLeadId === lead.id}
                  onOpenGallery={(idx = 0) => openLeadDetails(lead, idx)}
                  onLoadPhotos={() => handleFetchLeadPhotos(lead)}
                />

                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {lead.category} · {lead.source}
                      {lead.placesEnriched ? ' · Places Enriched' : ''}
                      {lead.isDemo ? ' · Sample Demo' : ''}
                      {lead.possibleDuplicate ? ' · Possible Duplicate' : ''}
                    </p>
                    <h3 className="mt-1 text-lg font-bold text-[#0B1221] dark:text-white">
                      {lead.businessName}
                    </h3>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <span className="text-[11px] text-slate-400 block">Opportunity</span>
                    <span className="text-base font-bold text-blue-600 dark:text-blue-400">
                      {lead.opportunityScore}/100
                    </span>
                  </div>
                </div>

                <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                  <span>{lead.address || lead.location}</span>
                </p>

                <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    Website:{' '}
                    {lead.website ? (
                      <a href={lead.website} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">
                        {lead.website}
                      </a>
                    ) : (
                      'Not available'
                    )}
                  </span>
                  <span className="font-mono tabular-nums">Phone: {lead.publicPhone || 'Not available'}</span>
                  {lead.publicEmail && (
                    <span>
                      Email: {lead.publicEmail} {lead.emailVerificationStatus ? `(${lead.emailVerificationStatus})` : ''}
                    </span>
                  )}
                  {lead.rating != null && (
                    <span className="font-mono tabular-nums">
                      Rating: {lead.rating.toFixed(1)} ({lead.reviewCount ?? 0} reviews)
                    </span>
                  )}
                </div>

                {lead.openingHours && lead.openingHours.length > 0 && (
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                    Hours: {lead.openingHours.slice(0, 2).join(' · ')}
                  </p>
                )}

                <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    AI-Suggested Opportunity (Not verified hiring intent)
                  </p>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {lead.aiExplanation}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Suggested Services: {lead.suggestedServices.join(' · ')}
                  </p>
                </div>
              </div>

              <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => onAnalyzeLead(lead)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Analyze with AI
                </button>
                <button
                  onClick={() =>
                    onPitchLead({
                      name: lead.businessName,
                      context: `${lead.category} in ${lead.address || lead.location}. ${
                        lead.website ? `Website: ${lead.website}. ` : 'No website listed. '
                      }${lead.instagramUrl ? `Instagram: ${lead.instagramUrl}. ` : 'No Instagram URL listed. '}${
                        typeof lead.rating === 'number'
                          ? `Rating: ${lead.rating.toFixed(1)} (${lead.reviewCount ?? 0} reviews). `
                          : ''
                      }${lead.aiExplanation}`,
                      service: lead.suggestedServices[0] || service,
                      details: {
                        category: lead.category,
                        location: lead.location,
                        address: lead.address,
                        website: lead.website,
                        instagramUrl: lead.instagramUrl,
                        publicPhone: lead.publicPhone,
                        publicEmail: lead.publicEmail,
                        openingHours: lead.openingHours,
                        rating: lead.rating,
                        reviewCount: lead.reviewCount,
                        photoCount: lead.photos?.length || (lead.mainPhoto ? 1 : 0),
                        source: lead.source,
                        suggestedServices: lead.suggestedServices,
                        aiExplanation: lead.aiExplanation,
                      },
                    })
                  }
                  className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Generate Pitch
                </button>
                {!lead.isDemo && (
                  <button
                    onClick={() => handleEnrichPlace(lead)}
                    disabled={enrichingPlaceId === lead.id}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {enrichingPlaceId === lead.id ? 'Enriching...' : lead.placesEnriched ? 'Re-Enrich Place' : 'Enrich Place'}
                  </button>
                )}
                <button
                  onClick={() => handleSaveLead(lead)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Bookmark className="w-3.5 h-3.5" /> Save
                </button>
                <button
                  onClick={() => handleAddToCrm(lead)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> CRM
                </button>
                <button
                  type="button"
                  onClick={() => openLeadDetails(lead, 0)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" /> View Photos
                </button>
                <button
                  type="button"
                  onClick={() => openLeadDetails(lead, 0)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  View Details
                </button>
                {lead.website && !lead.publicEmail && (
                  <button
                    onClick={() => handleEnrichEmail(lead)}
                    className="px-2.5 py-1.5 text-xs text-violet-600 dark:text-violet-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Find Email
                  </button>
                )}
                {lead.sourceUrl && (
                  <a
                    href={lead.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1.5 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white whitespace-nowrap shrink-0"
                  >
                    Source <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <button
                  onClick={() => handleReportLead(lead)}
                  className="ml-auto p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                  title="Report inaccurate information"
                >
                  <Flag className="w-3.5 h-3.5" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {!demoMode && (
        <BulkPaginationFooter
          page={page}
          totalPages={totalPages}
          totalStored={totalStored}
          totalMatching={totalMatching || filtered.length}
          hasMoreStored={hasMoreStored}
          canFetchMore={canFetchMore}
          loadingMoreStored={loadingMoreStored}
          fetchingMoreLive={fetchingMoreLive}
          onPrevPage={() => {
            if (page > 1) {
              setLoadingMoreStored(true);
              fetchStoredPage(page - 1, false).finally(() => setLoadingMoreStored(false));
            }
          }}
          onNextPage={() => {
            if (page < totalPages) {
              setLoadingMoreStored(true);
              fetchStoredPage(page + 1, false).finally(() => setLoadingMoreStored(false));
            }
          }}
          onLoadMoreStored={() => {
            setLoadingMoreStored(true);
            fetchStoredPage(page + 1, true).finally(() => setLoadingMoreStored(false));
          }}
          onFetchMoreLive={() => executeDiscovery(undefined, true)}
          onClearStored={async () => {
            await apiFetch('/api/discovery/results/businesses', { method: 'DELETE' });
            setLeads([]);
            setTotalStored(0);
            setTotalMatching(0);
            setHasMoreStored(false);
            setCanFetchMore(false);
            setTelemetry(null);
            toast('Cleared stored business leads pool', 'info');
          }}
        />
      )}

      {/* Business Details & Photo Gallery Modal */}
      {selectedLead && (
        <BusinessDetailGalleryModal
          lead={selectedLead}
          initialPhotoIndex={galleryInitialIndex}
          loadingPhotos={loadingPhotosLeadId === selectedLead.id}
          loadingMorePhotos={loadingMorePhotos}
          enrichingPlace={enrichingPlaceId === selectedLead.id}
          onClose={() => setSelectedLead(null)}
          onFetchPhotos={(forceRefresh) => handleFetchLeadPhotos(selectedLead, { forceRefresh })}
          onLoadMorePhotos={(categoryId) =>
            selectedLead.photosNextPageToken
              ? handleFetchLeadPhotos(selectedLead, {
                  categoryId,
                  nextPageToken: selectedLead.photosNextPageToken,
                  append: true,
                })
              : undefined
          }
          onSelectCategory={(categoryId) =>
            handleFetchLeadPhotos(selectedLead, { categoryId, forceRefresh: true })
          }
          onEnrichPlace={handleEnrichPlace}
          onAnalyzeLead={onAnalyzeLead}
        />
      )}
    </div>
  );
}

export function HiringOpportunitiesView({
  onPitchOpportunity,
  onSwitchToAdminProviders,
}: {
  onPitchOpportunity: (target: PitchTarget) => void;
  onSwitchToAdminProviders?: () => void;
}) {
  const { firebaseUser, isAdmin } = useAuth();
  const { toast } = useToast();
  const [keywords, setKeywords] = useState('Looking for a freelance video editor');
  const [location, setLocation] = useState('Jaipur, India');
  const [country, setCountry] = useState('India');
  const [demoMode, setDemoMode] = useState(false);
  const [filterClass, setFilterClass] = useState('All');
  const [loading, setLoading] = useState(false);
  const [opportunities, setOpportunities] = useState<HiringOpportunity[]>([]);
  const [providerAlerts, setProviderAlerts] = useState<Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }>>([]);
  const [expandedOpIds, setExpandedOpIds] = useState<Record<string, boolean>>({});
  const [photoGalleryOp, setPhotoGalleryOp] = useState<HiringOpportunity | null>(null);
  const [photoGalleryInitialIdx, setPhotoGalleryInitialIdx] = useState(0);
  const [loadingOpPhotos, setLoadingOpPhotos] = useState<Record<string, boolean>>({});
  const [loadingMoreOpPhotos, setLoadingMoreOpPhotos] = useState(false);

  const presetKeywords = [
    'Looking for a freelance video editor',
    'Need a freelance web developer',
    'Hiring a graphic designer',
    'Looking for an SEO specialist',
    'Looking for a social media manager',
  ];

  const runSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (demoMode) {
      setOpportunities(DEMO_HIRING_OPPORTUNITIES);
      setProviderAlerts([]);
      toast('Loaded Sample Demo hiring opportunities', 'info');
      return;
    }

    setLoading(true);
    try {
      const data = await apiFetch<{
        opportunities: HiringOpportunity[];
        providers: Array<{ provider: string; configured: boolean; enabled: boolean; error?: string }>;
      }>('/api/discovery/opportunities', {
        method: 'POST',
        body: JSON.stringify({ keywords, location, country, classifyWithAi: true }),
      });
      setOpportunities(data.opportunities || []);
      setProviderAlerts(data.providers || []);
      if (data.opportunities?.length > 0) {
        toast(`Classified ${data.opportunities.length} hiring opportunities`, 'success');
      } else {
        toast('No live listings returned', 'info', 'Verify Scrapingdog configuration or switch to Sample Demo Mode.');
      }
    } catch (err) {
      toast('Opportunity search failed', 'error', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  };

  const toOpCompanyMediaEntity = (op: HiringOpportunity): CompanyMediaEntity => ({
    id: op.id,
    companyName: op.companyName,
    companyLogo: op.companyLogo,
    location: op.location,
    dataId: op.dataId,
    mainPhoto: op.mainPhoto,
    photos: op.photos,
    photoCount: op.photoCount,
    photoCategories: op.photoCategories,
    photosNextPageToken: op.photosNextPageToken,
    photosLoaded: op.photosLoaded,
    photosError: op.photosError,
    companyAddress: op.companyAddress,
    companyRating: op.companyRating,
    companyReviewCount: op.companyReviewCount,
    companyMapsUrl: op.companyMapsUrl,
    isDemo: op.isDemo,
  });

  const handleLoadOpCompanyPhotos = async (
    op: HiringOpportunity,
    options?: {
      categoryId?: string;
      nextPageToken?: string;
      forceRefresh?: boolean;
      openGallery?: boolean;
    }
  ) => {
    if (op.isDemo) return;
    if (!hasNamedCompany(op.companyName) && !op.dataId) {
      toast('No specific agency or company name on this post', 'info');
      return;
    }

    const isPaginating = Boolean(options?.nextPageToken);
    if (isPaginating) setLoadingMoreOpPhotos(true);
    else setLoadingOpPhotos((prev) => ({ ...prev, [op.id]: true }));

    try {
      const res = await apiFetch<{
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
      }>('/api/discovery/company-photos', {
        method: 'POST',
        body: JSON.stringify({
          companyName: op.companyName,
          location: op.location || location,
          country,
          dataId: op.dataId,
          categoryId: options?.categoryId,
          nextPageToken: options?.nextPageToken,
          forceRefresh: options?.forceRefresh,
        }),
      });

      const mergeOp = (current: HiringOpportunity): HiringOpportunity => {
        const mergedPhotos = isPaginating
          ? [
              ...(current.photos || []),
              ...(res.photos || []).filter(
                (p) => !(current.photos || []).some((e) => e.id === p.id || e.imageUrl === p.imageUrl)
              ),
            ]
          : res.photos || [];
        return {
          ...current,
          dataId: res.dataId || current.dataId,
          mainPhoto:
            res.mainPhoto ||
            mergedPhotos[0]?.thumbnailUrl ||
            mergedPhotos[0]?.imageUrl ||
            current.mainPhoto,
          photos: mergedPhotos,
          photoCount: res.totalPhotos ?? (mergedPhotos.length || current.photoCount),
          photoCategories:
            res.categories && res.categories.length > 0 ? res.categories : current.photoCategories,
          photosNextPageToken: res.nextPageToken,
          photosLoaded: true,
          photosError: res.error,
          companyAddress: res.companyAddress || current.companyAddress,
          companyRating: res.companyRating ?? current.companyRating,
          companyReviewCount: res.companyReviewCount ?? current.companyReviewCount,
          companyMapsUrl: res.companyMapsUrl || current.companyMapsUrl,
        };
      };

      const updated = mergeOp(op);
      setOpportunities((prev) => prev.map((item) => (item.id === op.id ? mergeOp(item) : item)));
      setPhotoGalleryOp((prev) => (prev?.id === op.id ? mergeOp(prev) : prev));
      if (options?.openGallery) {
        setPhotoGalleryInitialIdx(0);
        setPhotoGalleryOp(updated);
      }
      if (!res.photos?.length && !res.mainPhoto && res.error) {
        toast('No Google Maps photos found', 'info', res.error);
      }
    } catch (err) {
      toast('Could not load company photos', 'error', err instanceof Error ? err.message : undefined);
    } finally {
      if (isPaginating) setLoadingMoreOpPhotos(false);
      else setLoadingOpPhotos((prev) => ({ ...prev, [op.id]: false }));
    }
  };

  const safeOpId = (raw: string) =>
    raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 120) || `opp_${Date.now()}`;

  const handleSaveOpportunityToCrm = async (op: HiringOpportunity) => {
    if (!firebaseUser) return;
    try {
      await addDoc(collection(db, 'crmPipelines'), {
        ownerId: firebaseUser.uid,
        leadId: safeOpId(op.id),
        businessName: (op.companyName || op.title).slice(0, 195),
        category: op.aiClassification.slice(0, 95),
        location: (op.location || 'Not stated').slice(0, 195),
        source: op.sourceName.slice(0, 75),
        status: 'Interested',
        estimatedValue: 20000,
        notes: op.originalText.slice(0, 800),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      toast('Saved opportunity to CRM', 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'crmPipelines');
    }
  };

  const handleReportOpportunity = async (op: HiringOpportunity) => {
    if (!firebaseUser) return;
    try {
      await addDoc(collection(db, 'abuseReports'), {
        reporterId: firebaseUser.uid,
        targetType: 'opportunity',
        targetId: safeOpId(op.id),
        reason: 'Inaccurate or expired hiring listing',
        details: op.title.slice(0, 1400),
        status: 'open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      toast('Reported listing for review', 'info');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'abuseReports');
    }
  };

  const classifications = ['All', 'Freelance Project', 'Contract Work', 'Full-Time Job', 'Part-Time Job', 'Internship', 'Agency Requirement'];
  const visible = opportunities.filter((o) => filterClass === 'All' || o.aiClassification === filterClass);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0B1221] dark:text-white">
            Explicit Hiring Opportunity Detection
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
            Find people and companies explicitly seeking freelancers, classified by Gemini with source verification links.
          </p>
        </div>
        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-xs font-medium cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={demoMode}
            onChange={(e) => {
              const next = e.target.checked;
              setDemoMode(next);
              setOpportunities(next ? DEMO_HIRING_OPPORTUNITIES : []);
              setProviderAlerts([]);
            }}
            className="rounded"
          />
          Sample Demo Mode
        </label>
      </div>

      <form onSubmit={runSearch} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Hiring Intent Keywords</label>
            <input
              required
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">Location</label>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1221] text-sm"
            />
          </div>
          <div className="md:col-span-3 flex items-end">
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2 px-4 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              {loading ? 'Scanning & Classifying...' : demoMode ? 'Load Sample Posts' : 'Detect Hiring Posts'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Quick intents:</span>
          {presetKeywords.map((kw) => (
            <button
              key={kw}
              type="button"
              onClick={() => setKeywords(kw)}
              className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              {kw}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-x-auto">
          {classifications.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setFilterClass(c)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                filterClass === c ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white' : 'text-slate-500'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </form>

      {providerAlerts.some((p) => !p.configured || p.error) && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-2">
          {providerAlerts
            .filter((p) => !p.configured || p.error)
            .map((p) => (
              <div key={p.provider} className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                <span><strong>{p.provider}:</strong> {p.error}</span>
                <div className="flex items-center gap-3">
                  {isAdmin && onSwitchToAdminProviders && (
                    <button onClick={onSwitchToAdminProviders} className="font-semibold underline cursor-pointer">
                      Admin Provider Setup
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setDemoMode(true);
                      setOpportunities(DEMO_HIRING_OPPORTUNITIES);
                      setProviderAlerts([]);
                    }}
                    className="font-semibold underline cursor-pointer"
                  >
                    Use Sample Demo Data
                  </button>
                </div>
              </div>
            ))}
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111A2E] p-10 text-center">
          <Briefcase className="w-8 h-8 text-slate-400 mx-auto" />
          <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">No Hiring Posts Loaded</h3>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Run a search above or toggle Sample Demo Mode to inspect AI hiring classification.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map((op) => {
            const isExpanded = Boolean(expandedOpIds[op.id]);
            const canExpand = op.originalText.length > 220;
            const summaryOrShort = op.summary || op.originalText;
            const canCheckPhotos = hasNamedCompany(op.companyName) && !op.isDemo;
            const hasAnyPhotos = Boolean(op.mainPhoto || (op.photos && op.photos.length > 0));
            return (
              <article key={op.id} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <div>
                    <span className="font-semibold text-violet-600 dark:text-violet-400">{op.aiClassification}</span>
                    <span className="mx-2">·</span>
                    <span className="font-mono tabular-nums">AI Confidence {op.confidenceScore}%</span>
                    {op.isDemo && <span className="ml-2">· Sample Demo</span>}
                  </div>
                  <span>Source: {op.sourceName} {op.publishedAt ? `· ${op.publishedAt}` : ''}</span>
                </div>

                <div className="mt-2.5 flex items-start gap-3">
                  {(op.companyLogo || hasNamedCompany(op.companyName)) && (
                    <CompanyLogoBadge companyName={op.companyName} logoUrl={op.companyLogo} />
                  )}
                  <div className="min-w-0 flex-1">
                    <h3 className="text-lg font-bold text-[#0B1221] dark:text-white leading-snug">{op.title}</h3>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                      {op.companyName || 'Company not stated'} · {op.location || 'Location not specified'}
                      {op.workMode ? ` · ${op.workMode}` : ''}
                      {op.budget ? ` · Budget: ${op.budget}` : ''}
                      {op.deadline ? ` · Deadline: ${op.deadline}` : ''}
                    </p>
                  </div>
                </div>

                <div className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-[#0B1221] p-3.5 rounded-xl border border-slate-100 dark:border-slate-800">
                  <p className={!isExpanded ? 'line-clamp-3' : 'whitespace-pre-line'}>
                    {isExpanded ? op.originalText : summaryOrShort}
                  </p>
                  {canExpand && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedOpIds((prev) => ({ ...prev, [op.id]: !prev[op.id] }))
                      }
                      className="mt-2 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {isExpanded ? 'Show less' : 'Read full post'}
                    </button>
                  )}
                </div>

                <CompanyPhotoStrip
                  entity={toOpCompanyMediaEntity(op)}
                  loadingPhotos={Boolean(loadingOpPhotos[op.id])}
                  onOpenGallery={(idx = 0) => {
                    setPhotoGalleryInitialIdx(idx);
                    setPhotoGalleryOp(op);
                  }}
                  onFetchPhotos={() => handleLoadOpCompanyPhotos(op)}
                />

                {op.skillsRequired.length > 0 && (
                  <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                    Skills extracted: {op.skillsRequired.slice(0, 6).join(' · ')}
                  </p>
                )}

                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                  <button
                    onClick={() =>
                      onPitchOpportunity({
                        name: op.companyName || op.title,
                        context: `Hiring post (${op.aiClassification}) in ${op.location || location}: ${op.summary || op.originalText.slice(0, 500)}`,
                        service: op.requiredService || keywords,
                        details: {
                          location: op.location || location,
                          classification: op.aiClassification,
                          skillsRequired: op.skillsRequired,
                          budget: op.budget || undefined,
                          workMode: op.workMode || undefined,
                          source: op.sourceName,
                          website: op.sourceUrl,
                        },
                      })
                    }
                    className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Generate Pitch
                  </button>
                  {canCheckPhotos && (
                    <button
                      type="button"
                      onClick={() => {
                        if (hasAnyPhotos) {
                          setPhotoGalleryInitialIdx(0);
                          setPhotoGalleryOp(op);
                        } else {
                          handleLoadOpCompanyPhotos(op, { openGallery: true });
                        }
                      }}
                      disabled={Boolean(loadingOpPhotos[op.id])}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      {hasAnyPhotos ? 'Photos' : loadingOpPhotos[op.id] ? 'Loading...' : 'Agency Photos'}
                    </button>
                  )}
                  <button
                    onClick={() => handleSaveOpportunityToCrm(op)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Add to CRM
                  </button>
                  <a
                    href={op.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                  >
                    Original Listing <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <button
                    onClick={() => handleReportOpportunity(op)}
                    className="ml-auto p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="Report inaccurate opportunity"
                  >
                    <Flag className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {photoGalleryOp && (
        <CompanyPhotoGalleryModal
          entity={toOpCompanyMediaEntity(photoGalleryOp)}
          initialPhotoIndex={photoGalleryInitialIdx}
          loadingPhotos={Boolean(loadingOpPhotos[photoGalleryOp.id])}
          loadingMorePhotos={loadingMoreOpPhotos}
          onClose={() => setPhotoGalleryOp(null)}
          onRefreshPhotos={() => handleLoadOpCompanyPhotos(photoGalleryOp, { forceRefresh: true })}
          onLoadMorePhotos={(categoryId) =>
            photoGalleryOp.photosNextPageToken
              ? handleLoadOpCompanyPhotos(photoGalleryOp, {
                  categoryId,
                  nextPageToken: photoGalleryOp.photosNextPageToken,
                })
              : undefined
          }
          onSelectCategory={(categoryId) =>
            handleLoadOpCompanyPhotos(photoGalleryOp, { categoryId, forceRefresh: true })
          }
        />
      )}
    </div>
  );
}
