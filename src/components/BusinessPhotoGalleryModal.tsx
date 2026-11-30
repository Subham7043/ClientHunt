import React, { useEffect, useState } from 'react';
import {
  Building2,
  Camera,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ImageOff,
  Loader2,
  MapPin,
  RefreshCw,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import type { BusinessLead, BusinessPhoto, BusinessPhotoCategory } from '../types/domain';

export function BusinessCardPhotoPreview({
  lead,
  loadingPhotos,
  onOpenGallery,
  onLoadPhotos,
}: {
  lead: BusinessLead;
  loadingPhotos: boolean;
  onOpenGallery: (initialIndex?: number) => void;
  onLoadPhotos: () => void;
}) {
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});

  const allPhotos: BusinessPhoto[] =
    lead.photos && lead.photos.length > 0
      ? lead.photos
      : lead.mainPhoto
        ? [{ id: `${lead.id}_main`, imageUrl: lead.mainPhoto, thumbnailUrl: lead.mainPhoto, attribution: 'Google Maps' }]
        : [];

  const validPhotos = allPhotos.filter((p) => !brokenUrls[p.thumbnailUrl || p.imageUrl]);
  const primaryPhoto = validPhotos[0];
  const extraThumbs = validPhotos.slice(1, 5);
  const totalAvailable = lead.photoCount ?? validPhotos.length;

  return (
    <div className="mb-3 space-y-2">
      <div className="relative h-44 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#0B1221] group">
        {primaryPhoto ? (
          <button
            type="button"
            onClick={() => onOpenGallery(0)}
            className="block h-full w-full cursor-pointer text-left"
            title={`View photos of ${lead.businessName}`}
          >
            <img
              src={primaryPhoto.thumbnailUrl || primaryPhoto.imageUrl}
              alt={primaryPhoto.caption || `${lead.businessName} photo`}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() =>
                setBrokenUrls((prev) => ({
                  ...prev,
                  [primaryPhoto.thumbnailUrl || primaryPhoto.imageUrl]: true,
                }))
              }
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
            />
          </button>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center px-4 text-center text-slate-400 dark:text-slate-500">
            <Camera className="h-7 w-7 opacity-70" />
            <p className="mt-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
              {lead.isDemo
                ? 'Demo record (live photos unavailable)'
                : lead.photosLoaded
                  ? 'No Google Maps photos available'
                  : 'Photo preview not loaded yet'}
            </p>
            {!lead.isDemo && !lead.photosLoaded && (
              <button
                type="button"
                onClick={onLoadPhotos}
                disabled={loadingPhotos}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-white dark:bg-[#111A2E] border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {loadingPhotos ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" /> Loading Photos...
                  </>
                ) : (
                  <>
                    <Camera className="h-3 w-3" /> Fetch Photos
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {/* Corner info overlays */}
        {primaryPhoto && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-slate-950/75 via-slate-950/30 to-transparent px-3 py-2 text-[11px] text-white">
            <span className="truncate opacity-90">
              {primaryPhoto.attribution || 'Google Maps'}
            </span>
            <span className="ml-2 shrink-0 rounded bg-slate-950/70 px-1.5 py-0.5 font-mono tabular-nums">
              {totalAvailable > 0 ? `${totalAvailable}${lead.photosNextPageToken ? '+' : ''} photos` : 'Gallery'}
            </span>
          </div>
        )}
      </div>

      {/* Additional photo thumbnails row */}
      {extraThumbs.length > 0 && (
        <div className="grid grid-cols-4 gap-1.5">
          {extraThumbs.map((thumb, idx) => (
            <button
              key={thumb.id}
              type="button"
              onClick={() => onOpenGallery(idx + 1)}
              className="relative h-14 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#0B1221] cursor-pointer hover:opacity-90"
              title={`Open photo ${idx + 2}`}
            >
              <img
                src={thumb.thumbnailUrl || thumb.imageUrl}
                alt={thumb.caption || `${lead.businessName} thumbnail ${idx + 2}`}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() =>
                  setBrokenUrls((prev) => ({
                    ...prev,
                    [thumb.thumbnailUrl || thumb.imageUrl]: true,
                  }))
                }
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function BusinessDetailGalleryModal({
  lead,
  initialPhotoIndex = 0,
  loadingPhotos,
  loadingMorePhotos,
  enrichingPlace,
  onClose,
  onFetchPhotos,
  onLoadMorePhotos,
  onSelectCategory,
  onEnrichPlace,
  onAnalyzeLead,
}: {
  lead: BusinessLead;
  initialPhotoIndex?: number;
  loadingPhotos: boolean;
  loadingMorePhotos: boolean;
  enrichingPlace: boolean;
  onClose: () => void;
  onFetchPhotos: (forceRefresh?: boolean) => void;
  onLoadMorePhotos: (categoryId?: string) => void;
  onSelectCategory: (categoryId?: string) => void;
  onEnrichPlace: (lead: BusinessLead) => void;
  onAnalyzeLead: (lead: BusinessLead) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(initialPhotoIndex);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | undefined>(
    lead.photosCategoryId || undefined
  );
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});

  const photos: BusinessPhoto[] =
    lead.photos && lead.photos.length > 0
      ? lead.photos
      : lead.mainPhoto
        ? [{ id: `${lead.id}_main`, imageUrl: lead.mainPhoto, thumbnailUrl: lead.mainPhoto, attribution: 'Google Maps' }]
        : [];

  const categories: BusinessPhotoCategory[] = lead.photoCategories || [];
  const safeIndex = photos.length > 0 ? Math.min(activeIndex, photos.length - 1) : 0;
  const activePhoto = photos[safeIndex];

  useEffect(() => {
    setActiveIndex(initialPhotoIndex);
  }, [lead.id, initialPhotoIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && photos.length > 1) {
        setActiveIndex((prev) => (prev + 1) % photos.length);
      }
      if (e.key === 'ArrowLeft' && photos.length > 1) {
        setActiveIndex((prev) => (prev - 1 + photos.length) % photos.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, photos.length]);

  const handleCategorySwitch = (catId?: string) => {
    setSelectedCategoryId(catId);
    setActiveIndex(0);
    onSelectCategory(catId);
  };

  const activeImgSrc = activePhoto
    ? brokenUrls[activePhoto.imageUrl]
      ? activePhoto.thumbnailUrl
      : activePhoto.imageUrl
    : undefined;
  const isActiveBroken = !activeImgSrc || (brokenUrls[activePhoto?.imageUrl || ''] && brokenUrls[activePhoto?.thumbnailUrl || '']);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto">
      <div className="max-w-4xl w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 sm:p-6 space-y-5 my-auto max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {lead.category} · {lead.source}
              {lead.placesEnriched ? ' · Places Enriched' : ''}
            </p>
            <h3 className="text-xl font-bold text-[#0B1221] dark:text-white mt-0.5">
              {lead.businessName}
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5" /> {lead.address || lead.location || 'Not available'}
              </span>
              {lead.rating != null && (
                <span className="inline-flex items-center gap-1 font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  <Star className="w-3.5 h-3.5 fill-current" /> {lead.rating.toFixed(1)} ({lead.reviewCount ?? 0} reviews)
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Photo Gallery Section */}
        <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B1221] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Camera className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                Business Photo Gallery
              </span>
              {photos.length > 0 && (
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  ({safeIndex + 1} of {photos.length}
                  {lead.photoCount && lead.photoCount > photos.length ? ` · ~${lead.photoCount} total` : ''})
                </span>
              )}
            </div>

            {!lead.isDemo && (
              <button
                type="button"
                onClick={() => onFetchPhotos(true)}
                disabled={loadingPhotos}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E] text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loadingPhotos ? 'animate-spin' : ''}`} />
                {photos.length > 0 ? 'Refresh Photos' : 'Load Photos'}
              </button>
            )}
          </div>

          {/* Category Filter Tabs when returned by provider */}
          {categories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => handleCategorySwitch(undefined)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  !selectedCategoryId
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-[#111A2E] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                All Photos
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.categoryId}
                  type="button"
                  onClick={() => handleCategorySwitch(cat.categoryId)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedCategoryId === cat.categoryId
                      ? 'bg-blue-600 text-white'
                      : 'bg-white dark:bg-[#111A2E] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {cat.name}
                  {typeof cat.count === 'number' ? ` (${cat.count})` : ''}
                </button>
              ))}
            </div>
          )}

          {/* Main Photo Carousel Viewport */}
          <div className="relative h-72 sm:h-80 w-full overflow-hidden rounded-xl bg-slate-200/70 dark:bg-slate-900 flex items-center justify-center">
            {loadingPhotos && photos.length === 0 ? (
              <div className="flex flex-col items-center gap-2 text-slate-500">
                <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
                <p className="text-xs font-medium">Retrieving verified photos from Google Maps Photos API...</p>
              </div>
            ) : activePhoto && !isActiveBroken ? (
              <>
                <img
                  src={activeImgSrc}
                  alt={activePhoto.caption || `${lead.businessName} photo ${safeIndex + 1}`}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    if (activeImgSrc) {
                      setBrokenUrls((prev) => ({ ...prev, [activeImgSrc]: true }));
                    }
                  }}
                  className="h-full w-full object-contain bg-slate-950/90"
                />
                {photos.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveIndex((prev) => (prev - 1 + photos.length) % photos.length)}
                      className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/65 text-white hover:bg-slate-950/90 cursor-pointer"
                      aria-label="Previous photo"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveIndex((prev) => (prev + 1) % photos.length)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/65 text-white hover:bg-slate-950/90 cursor-pointer"
                      aria-label="Next photo"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center px-6 text-center text-slate-500 dark:text-slate-400">
                <ImageOff className="w-8 h-8 opacity-60" />
                <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-200">
                  {lead.photosError || (isActiveBroken && activePhoto ? 'Photo reference expired or unavailable.' : 'No photos available for this place.')}
                </p>
                {!lead.isDemo && (
                  <button
                    type="button"
                    onClick={() => {
                      setBrokenUrls({});
                      onFetchPhotos(true);
                    }}
                    disabled={loadingPhotos}
                    className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingPhotos ? 'animate-spin' : ''}`} />
                    {isActiveBroken && activePhoto ? 'Refresh Expired Photo' : 'Try Loading Photos'}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Active Photo Caption & Attribution */}
          {activePhoto && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span>
                {activePhoto.caption ? <strong>{activePhoto.caption}</strong> : lead.businessName}
                {activePhoto.category ? ` · ${activePhoto.category}` : ''}
                {activePhoto.date ? ` · ${activePhoto.date}` : ''}
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                {activePhoto.attribution || 'Attribution: Google Maps'}
              </span>
            </div>
          )}

          {/* Thumbnail Strip */}
          {photos.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {photos.map((photo, idx) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 cursor-pointer transition-all ${
                    idx === safeIndex
                      ? 'border-blue-600 ring-2 ring-blue-500/30'
                      : 'border-transparent opacity-75 hover:opacity-100'
                  }`}
                >
                  <img
                    src={photo.thumbnailUrl || photo.imageUrl}
                    alt={photo.caption || `Thumbnail ${idx + 1}`}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}

          {/* Load More Photos Pagination */}
          {!lead.isDemo && lead.photosNextPageToken && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => onLoadMorePhotos(selectedCategoryId)}
                disabled={loadingMorePhotos}
                className="inline-flex items-center gap-2 px-4 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-white dark:bg-[#111A2E] text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer disabled:opacity-50"
              >
                {loadingMorePhotos ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading More Photos...
                  </>
                ) : (
                  'Load More Photos'
                )}
              </button>
            </div>
          )}
        </div>

        {/* Verified Provider Facts & AI Opportunity */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-slate-600 dark:text-slate-300">
          <div className="space-y-2 rounded-xl border border-slate-100 dark:border-slate-800 p-4">
            <p className="text-xs font-semibold text-slate-900 dark:text-white">Verified Provider Facts</p>
            <p><strong>Address:</strong> {lead.address || lead.location || 'Not available'}</p>
            <p>
              <strong>Website:</strong>{' '}
              {lead.website ? (
                <a href={lead.website} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline break-all">
                  {lead.website}
                </a>
              ) : (
                'Not available'
              )}
            </p>
            <p><strong>Phone:</strong> {lead.publicPhone || 'Not available'}</p>
            <p><strong>Email:</strong> {lead.publicEmail || 'Not available'}</p>
            <p>
              <strong>Rating &amp; Reviews:</strong>{' '}
              {lead.rating != null ? `${lead.rating.toFixed(1)} (${lead.reviewCount ?? 0} reviews)` : 'Not available'}
            </p>
            {lead.openingHours && lead.openingHours.length > 0 && (
              <div>
                <strong>Opening Hours:</strong>
                <ul className="mt-1 text-xs space-y-0.5 text-slate-500 dark:text-slate-400">
                  {lead.openingHours.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </div>
            )}
            {lead.latitude && lead.longitude && (
              <p className="font-mono text-xs tabular-nums">
                Coordinates: {lead.latitude.toFixed(5)}, {lead.longitude.toFixed(5)}
              </p>
            )}
          </div>

          <div className="space-y-3 rounded-xl border border-slate-100 dark:border-slate-800 p-4 flex flex-col justify-between">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                AI-Suggested Potential Opportunity
              </p>
              <p className="leading-relaxed">{lead.aiExplanation}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Suggested Services: {lead.suggestedServices.join(' · ')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => onAnalyzeLead(lead)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" /> Analyze with AI
              </button>
              {lead.sourceUrl && (
                <a
                  href={lead.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Open Maps <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          {!lead.isDemo && (
            <button
              type="button"
              onClick={() => onEnrichPlace(lead)}
              disabled={enrichingPlace}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {enrichingPlace ? 'Enriching...' : lead.placesEnriched ? 'Re-Enrich Place Details' : 'Enrich via Places API'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="ml-auto px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Company / Agency Media Strip & Gallery Modal for Hiring & Job Discovery
// ============================================================================

export interface CompanyMediaEntity {
  id: string;
  companyName?: string;
  companyLogo?: string;
  location?: string;
  dataId?: string;
  mainPhoto?: string;
  photos?: BusinessPhoto[];
  photoCount?: number;
  photoCategories?: BusinessPhotoCategory[];
  photosNextPageToken?: string | null;
  photosLoaded?: boolean;
  photosError?: string;
  companyAddress?: string;
  companyRating?: number;
  companyReviewCount?: number;
  companyMapsUrl?: string;
  isDemo?: boolean;
}

const GENERIC_COMPANY_NAME_RE = /^(company\s+not\s+specified|company\s+not\s+stated|not\s+stated|not\s+specified|confidential|freelance|hiring\s+organization|self[\s-]employed|unknown|anonymous|n\/a)$/i;

export function hasNamedCompany(name?: string): boolean {
  const clean = (name || '').trim();
  return Boolean(clean && !GENERIC_COMPANY_NAME_RE.test(clean));
}

export function CompanyLogoBadge({
  companyName,
  logoUrl,
}: {
  companyName?: string;
  logoUrl?: string;
}) {
  const [broken, setBroken] = useState(false);

  if (logoUrl && !broken) {
    return (
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-white flex items-center justify-center p-1">
        <img
          src={logoUrl}
          alt={companyName ? `${companyName} logo` : 'Company logo'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="h-full w-full object-contain"
        />
      </div>
    );
  }

  return (
    <div
      className="h-10 w-10 shrink-0 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1221] flex items-center justify-center text-slate-400 dark:text-slate-500"
      aria-hidden="true"
    >
      <Building2 className="h-4 w-4" />
    </div>
  );
}

export function CompanyPhotoStrip({
  entity,
  loadingPhotos,
  onOpenGallery,
  onFetchPhotos,
}: {
  entity: CompanyMediaEntity;
  loadingPhotos: boolean;
  onOpenGallery: (initialIndex?: number) => void;
  onFetchPhotos: () => void;
}) {
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});

  const allPhotos: BusinessPhoto[] =
    entity.photos && entity.photos.length > 0
      ? entity.photos
      : entity.mainPhoto
        ? [{ id: `${entity.id}_main`, imageUrl: entity.mainPhoto, thumbnailUrl: entity.mainPhoto, attribution: 'Google Maps' }]
        : [];

  const validPhotos = allPhotos.filter((p) => !brokenUrls[p.thumbnailUrl || p.imageUrl]);
  const primary = validPhotos[0];
  const extras = validPhotos.slice(1, 4);
  const canLookup = hasNamedCompany(entity.companyName) && !entity.isDemo;

  if (!primary && !canLookup) return null;

  if (!primary) {
    return (
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B1221] px-3 py-2">
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {entity.photosLoaded
            ? entity.photosError || `No Google Maps photos listed for ${entity.companyName}`
            : `Check Google Maps office & agency photos for ${entity.companyName}`}
        </span>
        {!entity.photosLoaded && (
          <button
            type="button"
            onClick={onFetchPhotos}
            disabled={loadingPhotos}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E] px-2.5 py-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            {loadingPhotos ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" /> Loading...
              </>
            ) : (
              <>
                <Camera className="h-3 w-3" /> Agency Photos
              </>
            )}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-1.5">
      <div className="grid grid-cols-4 gap-1.5">
        <button
          type="button"
          onClick={() => onOpenGallery(0)}
          className={`${extras.length > 0 ? 'col-span-2 sm:col-span-2' : 'col-span-4'} relative h-24 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#0B1221] cursor-pointer group text-left`}
          title={`View photos of ${entity.companyName || 'Company'}`}
        >
          <img
            src={primary.thumbnailUrl || primary.imageUrl}
            alt={primary.caption || `${entity.companyName || 'Company'} photo`}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() =>
              setBrokenUrls((prev) => ({
                ...prev,
                [primary.thumbnailUrl || primary.imageUrl]: true,
              }))
            }
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-slate-950/75 via-slate-950/30 to-transparent px-2.5 py-1.5 text-[10px] text-white">
            <span className="truncate opacity-90">{entity.companyAddress || 'Google Maps'}</span>
            <span className="ml-2 shrink-0 rounded bg-slate-950/75 px-1.5 py-0.5 font-mono tabular-nums">
              {entity.photoCount && entity.photoCount > 0 ? `${entity.photoCount} photos` : 'Gallery'}
            </span>
          </div>
        </button>

        {extras.length > 0 && (
          <div className="col-span-2 grid grid-cols-3 gap-1.5">
            {extras.map((thumb, idx) => (
              <button
                key={thumb.id}
                type="button"
                onClick={() => onOpenGallery(idx + 1)}
                className="relative h-24 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-[#0B1221] cursor-pointer hover:opacity-90"
                title={`Open photo ${idx + 2}`}
              >
                <img
                  src={thumb.thumbnailUrl || thumb.imageUrl}
                  alt={thumb.caption || `${entity.companyName || 'Company'} thumbnail ${idx + 2}`}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() =>
                    setBrokenUrls((prev) => ({
                      ...prev,
                      [thumb.thumbnailUrl || thumb.imageUrl]: true,
                    }))
                  }
                  className="h-full w-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function CompanyPhotoGalleryModal({
  entity,
  initialPhotoIndex = 0,
  loadingPhotos,
  loadingMorePhotos,
  onClose,
  onRefreshPhotos,
  onLoadMorePhotos,
  onSelectCategory,
}: {
  entity: CompanyMediaEntity;
  initialPhotoIndex?: number;
  loadingPhotos: boolean;
  loadingMorePhotos: boolean;
  onClose: () => void;
  onRefreshPhotos: () => void;
  onLoadMorePhotos: (categoryId?: string) => void;
  onSelectCategory: (categoryId?: string) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(initialPhotoIndex);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | undefined>(undefined);
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});

  const photos: BusinessPhoto[] =
    entity.photos && entity.photos.length > 0
      ? entity.photos
      : entity.mainPhoto
        ? [{ id: `${entity.id}_main`, imageUrl: entity.mainPhoto, thumbnailUrl: entity.mainPhoto, attribution: 'Google Maps' }]
        : [];

  const categories = entity.photoCategories || [];
  const safeIndex = photos.length > 0 ? Math.min(activeIndex, photos.length - 1) : 0;
  const activePhoto = photos[safeIndex];

  useEffect(() => {
    setActiveIndex(initialPhotoIndex);
  }, [entity.id, initialPhotoIndex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && photos.length > 1) {
        setActiveIndex((prev) => (prev + 1) % photos.length);
      }
      if (e.key === 'ArrowLeft' && photos.length > 1) {
        setActiveIndex((prev) => (prev - 1 + photos.length) % photos.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, photos.length]);

  const activeImgSrc = activePhoto
    ? brokenUrls[activePhoto.imageUrl]
      ? activePhoto.thumbnailUrl
      : activePhoto.imageUrl
    : undefined;
  const isActiveBroken =
    !activeImgSrc || (brokenUrls[activePhoto?.imageUrl || ''] && brokenUrls[activePhoto?.thumbnailUrl || '']);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
      <div className="max-w-3xl w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 sm:p-6 space-y-4 my-auto max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Agency / Company Visual Profile · Google Maps Photos
            </p>
            <h3 className="text-xl font-bold text-[#0B1221] dark:text-white mt-0.5">
              {entity.companyName || 'Hiring Organization'}
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
              {(entity.companyAddress || entity.location) && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" /> {entity.companyAddress || entity.location}
                </span>
              )}
              {entity.companyRating != null && (
                <span className="inline-flex items-center gap-1 font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  <Star className="w-3.5 h-3.5 fill-current" /> {entity.companyRating.toFixed(1)} ({entity.companyReviewCount ?? 0} reviews)
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B1221] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Camera className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                Company Photo Gallery
              </span>
              {photos.length > 0 && (
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  ({safeIndex + 1} of {photos.length}
                  {entity.photoCount && entity.photoCount > photos.length ? ` · ~${entity.photoCount} total` : ''})
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onRefreshPhotos}
              disabled={loadingPhotos}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111A2E] text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${loadingPhotos ? 'animate-spin' : ''}`} />
              {photos.length > 0 ? 'Refresh' : 'Load Photos'}
            </button>
          </div>

          {categories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategoryId(undefined);
                  setActiveIndex(0);
                  onSelectCategory(undefined);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  !selectedCategoryId
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-[#111A2E] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                All Photos
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.categoryId}
                  type="button"
                  onClick={() => {
                    setSelectedCategoryId(cat.categoryId);
                    setActiveIndex(0);
                    onSelectCategory(cat.categoryId);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedCategoryId === cat.categoryId
                      ? 'bg-blue-600 text-white'
                      : 'bg-white dark:bg-[#111A2E] border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {cat.name}
                  {typeof cat.count === 'number' ? ` (${cat.count})` : ''}
                </button>
              ))}
            </div>
          )}

          <div className="relative h-72 w-full overflow-hidden rounded-xl bg-slate-200/70 dark:bg-slate-900 flex items-center justify-center">
            {loadingPhotos && photos.length === 0 ? (
              <div className="flex flex-col items-center gap-2 text-slate-500">
                <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
                <p className="text-xs font-medium">Searching Google Maps photos for {entity.companyName}...</p>
              </div>
            ) : activePhoto && !isActiveBroken ? (
              <>
                <img
                  src={activeImgSrc}
                  alt={activePhoto.caption || `${entity.companyName || 'Company'} photo ${safeIndex + 1}`}
                  referrerPolicy="no-referrer"
                  onError={() => {
                    if (activeImgSrc) setBrokenUrls((prev) => ({ ...prev, [activeImgSrc]: true }));
                  }}
                  className="h-full w-full object-contain bg-slate-950/90"
                />
                {photos.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveIndex((prev) => (prev - 1 + photos.length) % photos.length)}
                      className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/65 text-white hover:bg-slate-950/90 cursor-pointer"
                      aria-label="Previous photo"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveIndex((prev) => (prev + 1) % photos.length)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-slate-950/65 text-white hover:bg-slate-950/90 cursor-pointer"
                      aria-label="Next photo"
                    >
                      <ChevronRight className="w-5 h-5" />
                    </button>
                  </>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center px-6 text-center text-slate-500 dark:text-slate-400">
                <ImageOff className="w-8 h-8 opacity-60" />
                <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-200">
                  {entity.photosError || 'No Google Maps photos available for this organization.'}
                </p>
              </div>
            )}
          </div>

          {activePhoto && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
              <span>{activePhoto.caption || entity.companyName}</span>
              <span className="text-slate-500 dark:text-slate-400">
                {activePhoto.attribution || 'Attribution: Google Maps'}
              </span>
            </div>
          )}

          {photos.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {photos.map((photo, idx) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 cursor-pointer transition-all ${
                    idx === safeIndex
                      ? 'border-blue-600 ring-2 ring-blue-500/30'
                      : 'border-transparent opacity-75 hover:opacity-100'
                  }`}
                >
                  <img
                    src={photo.thumbnailUrl || photo.imageUrl}
                    alt={photo.caption || `Thumbnail ${idx + 1}`}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}

          {!entity.isDemo && entity.photosNextPageToken && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => onLoadMorePhotos(selectedCategoryId)}
                disabled={loadingMorePhotos}
                className="inline-flex items-center gap-2 px-4 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-white dark:bg-[#111A2E] text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer disabled:opacity-50"
              >
                {loadingMorePhotos ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading More Photos...
                  </>
                ) : (
                  'Load More Photos'
                )}
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          {entity.companyMapsUrl ? (
            <a
              href={entity.companyMapsUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
            >
              View Agency on Google Maps <ExternalLink className="w-3.5 h-3.5" />
            </a>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
