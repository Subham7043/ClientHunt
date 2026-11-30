import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Camera,
  Check,
  ExternalLink,
  List,
  MapPin,
  Map as MapIcon,
  Search,
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  DEMO_BUSINESS_LEADS,
  DEMO_HIRING_OPPORTUNITIES,
  DEMO_SAMPLE_PROJECTS,
  DEMO_SCHOLARSHIPS,
} from '../data/demoData';
import type {
  BusinessLead,
  HiringOpportunity,
  MarketplaceProject,
  ScholarshipRecord,
} from '../types/domain';
import { LeafletMap } from './LeafletMap';
import type { PublicPageRoute } from './PublicHeader';

interface PublicPagesProps {
  page: PublicPageRoute;
  onNavigate: (page: PublicPageRoute) => void;
  onOpenAuth: (mode: 'login' | 'register', role?: 'student' | 'freelancer' | 'business') => void;
  onEnterDashboard: () => void;
  isSignedIn: boolean;
}

export function PublicPages({
  page,
  onNavigate,
  onOpenAuth,
  onEnterDashboard,
  isSignedIn,
}: PublicPagesProps) {
  if (page === 'opportunities') {
    return <PublicOpportunitiesView onOpenAuth={onOpenAuth} isSignedIn={isSignedIn} onEnterDashboard={onEnterDashboard} />;
  }
  if (page === 'businesses') {
    return <PublicBusinessesView onOpenAuth={onOpenAuth} isSignedIn={isSignedIn} onEnterDashboard={onEnterDashboard} />;
  }
  if (page === 'projects') {
    return <PublicProjectsView onOpenAuth={onOpenAuth} isSignedIn={isSignedIn} onEnterDashboard={onEnterDashboard} />;
  }
  if (page === 'scholarships') {
    return <PublicScholarshipsView onOpenAuth={onOpenAuth} isSignedIn={isSignedIn} onEnterDashboard={onEnterDashboard} />;
  }
  if (page === 'terms' || page === 'privacy') {
    return <LegalPage type={page} onBack={() => onNavigate('home')} />;
  }
  return (
    <HomePage
      onNavigate={onNavigate}
      onOpenAuth={onOpenAuth}
      onEnterDashboard={onEnterDashboard}
      isSignedIn={isSignedIn}
    />
  );
}

function HomePage({
  onNavigate,
  onOpenAuth,
  onEnterDashboard,
  isSignedIn,
}: {
  onNavigate: (page: PublicPageRoute) => void;
  onOpenAuth: (mode: 'login' | 'register', role?: 'student' | 'freelancer' | 'business') => void;
  onEnterDashboard: () => void;
  isSignedIn: boolean;
}) {
  const [heroTab, setHeroTab] = useState<'maps' | 'hiring' | 'pitch'>('maps');
  const [heroLocality, setHeroLocality] = useState<'All Jaipur' | 'Malviya Nagar' | 'C-Scheme'>('All Jaipur');
  const [pitchChannel, setPitchChannel] = useState<'Email' | 'Instagram DM' | 'WhatsApp'>('Email');
  const [bentoCategory, setBentoCategory] = useState<'Hotels & Resorts' | 'Cafes & Dining' | 'Retail & Malls' | 'Coaching & EdTech'>('Hotels & Resorts');
  const [imgErrorHero, setImgErrorHero] = useState(false);
  const [imgErrorHospitality, setImgErrorHospitality] = useState(false);

  const sampleLeads = DEMO_BUSINESS_LEADS.filter((lead) =>
    heroLocality === 'All Jaipur'
      ? true
      : lead.location.toLowerCase().includes(heroLocality.toLowerCase())
  ).slice(0, 3);

  const sampleHiring = DEMO_HIRING_OPPORTUNITIES.slice(0, 3);

  const pitchDraftByChannel: Record<'Email' | 'Instagram DM' | 'WhatsApp', { subject: string; body: string }> = {
    Email: {
      subject: 'Online enquiry flow & local search photos for Vidyapeeth Apex Coaching',
      body: 'Hi team — noticed your Malviya Nagar listing holds a 4.7 rating across 312 reviews, while prospective students currently have no dedicated inquiry landing page. I put together a 2-page batch calendar & inquiry concept tailored for Jaipur admissions.',
    },
    'Instagram DM': {
      subject: 'Direct Message · Malviya Nagar Coaching Lead',
      body: 'Hello Vidyapeeth team! Saw your strong student reviews in Malviya Nagar. If you are planning admissions reels or a quick inquiry page before the next batch, happy to share 3 concrete content ideas.',
    },
    WhatsApp: {
      subject: 'WhatsApp Follow-up · Verified Public Listing',
      body: 'Hi — reaching out after reviewing your public Google listing in Malviya Nagar. We help Jaipur institutes turn high map ratings into direct student demo bookings without ad bloat. Would a 5-minute walkthrough help?',
    },
  };

  const categoryInsights: Record<
    'Hotels & Resorts' | 'Cafes & Dining' | 'Retail & Malls' | 'Coaching & EdTech',
    { scope: string; signal: string; route: PublicPageRoute }
  > = {
    'Hotels & Resorts': {
      scope: 'Pulls Maps listings, verified Places hours, and paginated property photo galleries via data_id.',
      signal: 'Spot properties with strong guest reviews but outdated booking websites or missing visual storytelling.',
      route: 'businesses',
    },
    'Cafes & Dining': {
      scope: 'Covers C-Scheme, Vaishali Nagar, Raja Park, and MI Road eateries with storefront photo previews.',
      signal: 'Identify fast-growing hospitality spots ready for short-form video reels, menu sites, or local SEO.',
      route: 'businesses',
    },
    'Retail & Malls': {
      scope: 'Surfaces regional shopping centers, boutiques, and jewelry showrooms with direct contact filters.',
      signal: 'Filter storefronts with phone numbers and zero active e-commerce or catalog landing pages.',
      route: 'businesses',
    },
    'Coaching & EdTech': {
      scope: 'Maps local test-prep institutes, colleges, and training centers across Jaipur and India.',
      signal: 'Pair public rating momentum with admission-season outreach for web, branding, and lead forms.',
      route: 'businesses',
    },
  };

  return (
    <div className="bg-[#FAFAFC] dark:bg-[#080B14] text-slate-900 dark:text-slate-100">
      {/* 1. Architectural Hero + Interactive Product-As-Hero Workbench */}
      <section className="relative overflow-hidden border-b border-slate-200/80 dark:border-white/[0.08]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-arch-grid [mask-image:radial-gradient(ellipse_80%_70%_at_50%_15%,#000_55%,transparent_100%)]"
        />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 pt-12 pb-16 lg:pt-20 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            {/* Left Editorial Proposition */}
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium tracking-wide text-blue-600 dark:text-blue-400">
                Jaipur · Rajasthan · India &amp; Global Discovery Engine
              </p>

              <h1 className="mt-4 font-display text-[clamp(2.35rem,4.2vw,3.85rem)] font-extrabold tracking-tight leading-[1.05] text-slate-950 dark:text-white text-balance">
                Find local clients &amp; live hiring signals before competitors pitch.
              </h1>

              <p className="mt-5 text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                Search local businesses with Google Maps, Places &amp; Photos, scan verified freelance job postings, evaluate opportunities with Gemini, and organize every deal inside one pipeline.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'freelancer'))}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#080B14]"
                >
                  {isSignedIn ? 'Open Workspace' : 'Start Finding Clients'}
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  onClick={() => onNavigate('opportunities')}
                  className="inline-flex items-center gap-1.5 px-4 py-3 rounded-lg border border-slate-300/90 dark:border-white/[0.14] bg-white/80 dark:bg-white/[0.03] hover:bg-white dark:hover:bg-white/[0.07] text-slate-900 dark:text-slate-100 text-sm font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Explore Live Previews
                  <ArrowUpRight className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                </button>
              </div>

              <div className="mt-9 pt-6 border-t border-slate-200/80 dark:border-white/[0.08] flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                <span>Google Maps, Places &amp; Photos</span>
                <span aria-hidden="true">·</span>
                <span>Google &amp; LinkedIn Jobs Hub</span>
                <span aria-hidden="true">·</span>
                <span>Verified Student Scholarships</span>
              </div>
            </div>

            {/* Right Product-As-Hero Interactive Discovery Workbench */}
            <div className="lg:col-span-6 flex">
              <div className="w-full rounded-2xl border border-slate-200/90 dark:border-white/[0.1] bg-white dark:bg-[#0E1424] flex flex-col justify-between overflow-hidden">
                {/* Workbench Mode Tabs */}
                <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-white/[0.02]">
                  <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/60 dark:bg-white/[0.05]">
                    {[
                      { id: 'maps' as const, label: 'Maps & Photos' },
                      { id: 'hiring' as const, label: 'Hiring Radar' },
                      { id: 'pitch' as const, label: 'AI Pitch Draft' },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setHeroTab(tab.id)}
                        className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                          heroTab === tab.id
                            ? 'bg-white dark:bg-[#182138] text-slate-950 dark:text-white'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    Interactive Preview
                  </span>
                </div>

                {/* Workbench Content */}
                <div className="p-5 sm:p-6 flex-1 flex flex-col justify-between">
                  {heroTab === 'maps' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Jaipur Local Discovery · Sample Lead Feed
                        </p>
                        <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-white/[0.05]">
                          {(['All Jaipur', 'Malviya Nagar', 'C-Scheme'] as const).map((loc) => (
                            <button
                              key={loc}
                              type="button"
                              onClick={() => setHeroLocality(loc)}
                              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                heroLocality === loc
                                  ? 'bg-white dark:bg-[#182138] text-blue-600 dark:text-blue-400'
                                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {loc}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="divide-y divide-slate-200/80 dark:divide-white/[0.08]">
                        {sampleLeads.map((lead) => (
                          <div key={lead.id} className="py-3.5 first:pt-1 last:pb-1 flex items-start justify-between gap-4">
                            <div className="min-w-0">
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {lead.category} · {lead.location}
                              </p>
                              <p className="mt-0.5 text-sm font-semibold text-slate-950 dark:text-white truncate">
                                {lead.businessName}
                              </p>
                              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 line-clamp-1">
                                {lead.aiExplanation}
                              </p>
                            </div>
                            <div className="text-right shrink-0 font-mono tabular-nums">
                              <span className="block text-[11px] text-slate-400">Fit Score</span>
                              <span className="text-sm font-bold text-blue-600 dark:text-blue-400">
                                {lead.opportunityScore}/100
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between gap-4 text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          Includes Google Maps Photos galleries &amp; Places verification
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('businesses')}
                          className="font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Open Business Preview →
                        </button>
                      </div>
                    </div>
                  )}

                  {heroTab === 'hiring' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Gemini-Classified Explicit Hiring Posts
                        </p>
                        <span className="text-xs font-mono tabular-nums text-blue-600 dark:text-blue-400">
                          Verified Intent
                        </span>
                      </div>

                      <div className="divide-y divide-slate-200/80 dark:divide-white/[0.08]">
                        {sampleHiring.map((op) => (
                          <div key={op.id} className="py-3.5 first:pt-1 last:pb-1 flex items-start justify-between gap-4">
                            <div className="min-w-0">
                              <p className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                                {op.aiClassification} · {op.location || 'Remote / India'}
                              </p>
                              <p className="mt-0.5 text-sm font-semibold text-slate-950 dark:text-white truncate">
                                {op.title}
                              </p>
                              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 line-clamp-1">
                                {op.companyName || op.sourceName} {op.budget ? `· Budget: ${op.budget}` : ''}
                              </p>
                            </div>
                            <span className="font-mono tabular-nums text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                              {op.confidenceScore}%
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between gap-4 text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          Separates freelance briefs from full-time jobs
                        </span>
                        <button
                          type="button"
                          onClick={() => onNavigate('opportunities')}
                          className="font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          View Hiring Board →
                        </button>
                      </div>
                    </div>
                  )}

                  {heroTab === 'pitch' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Channel-Ready Draft · Manual Review Before Send
                        </p>
                        <div className="flex items-center gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-white/[0.05]">
                          {(['Email', 'Instagram DM', 'WhatsApp'] as const).map((ch) => (
                            <button
                              key={ch}
                              type="button"
                              onClick={() => setPitchChannel(ch)}
                              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                pitchChannel === ch
                                  ? 'bg-white dark:bg-[#182138] text-blue-600 dark:text-blue-400'
                                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {ch}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="py-3 border-y border-slate-200/80 dark:border-white/[0.08] space-y-2.5">
                        <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                          Subject: {pitchDraftByChannel[pitchChannel].subject}
                        </p>
                        <p className="text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
                          {pitchDraftByChannel[pitchChannel].body}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-4 text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          Grounded in verified rating &amp; web presence facts
                        </span>
                        <button
                          type="button"
                          onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'freelancer'))}
                          className="font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Generate Own Pitch →
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Full-Width Architectural Studio Showcase & KPI Row */}
          <div className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <div className="lg:col-span-7 relative rounded-2xl overflow-hidden border border-slate-200/90 dark:border-white/[0.08] bg-slate-900 min-h-[240px]">
              {!imgErrorHero ? (
                <img
                  src="/src/assets/images/hero_editorial_workspace_1796057885424.jpg"
                  alt="Contemporary sunlit Jaipur strategy desk displaying client discovery metrics"
                  referrerPolicy="no-referrer"
                  onError={() => setImgErrorHero(true)}
                  className="w-full h-full object-cover max-h-[300px]"
                />
              ) : (
                <div className="w-full h-full min-h-[240px] flex flex-col justify-between p-8 bg-gradient-to-br from-[#080B14] via-[#0F1A36] to-[#1E3A8A] text-white">
                  <span className="text-xs font-mono text-blue-300">ClientHunt AI</span>
                  <p className="font-display text-xl font-bold">Unified Lead &amp; Opportunity Desk</p>
                </div>
              )}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-6 text-white">
                <p className="text-xs font-medium text-blue-300">
                  Built for Independent Specialists, Agencies &amp; Scholars
                </p>
                <p className="mt-1 text-sm sm:text-base font-semibold">
                  Replace fragmented spreadsheets with verified discovery data, real place photos, and clear next actions.
                </p>
              </div>
            </div>

            <div className="lg:col-span-5 grid grid-cols-2 border border-slate-200/90 dark:border-white/[0.08] rounded-2xl bg-white dark:bg-[#0E1424] overflow-hidden divide-x divide-y divide-slate-200/80 dark:divide-white/[0.08]">
              {[
                { value: '6+', label: 'Live Search & Maps APIs', sub: 'Maps, Places, Photos, Jobs & OSM' },
                { value: '500', label: 'Max Leads Per Run', sub: 'Paginated multi-query retrieval' },
                { value: '9 Stages', label: 'CRM Deal Pipeline', sub: 'From discovery to won retainer' },
                { value: '3 Roles', label: 'Tailored Workspaces', sub: 'Freelancer, Student & Business' },
              ].map((stat) => (
                <div key={stat.label} className="p-5 sm:p-6 flex flex-col justify-between">
                  <span className="font-display font-mono tabular-nums text-2xl sm:text-3xl font-bold text-slate-950 dark:text-white">
                    {stat.value}
                  </span>
                  <div className="mt-4">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{stat.label}</p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{stat.sub}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Core Capabilities — Asymmetric Editorial Bento Grid */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-20 lg:py-24">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div className="max-w-2xl">
            <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Platform Architecture
            </p>
            <h2 className="mt-2 font-display text-2xl sm:text-4xl font-bold tracking-tight text-slate-950 dark:text-white text-balance">
              Every discovery workflow connected from search to proposal.
            </h2>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300 max-w-sm leading-relaxed">
            Built to keep verified provider evidence cleanly separated from Gemini advisory analysis—so every outreach message stays credible.
          </p>
        </div>

        <div className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Bento 01 (7 cols) — Local Maps + Photos Intelligence */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424] overflow-hidden flex flex-col justify-between">
            <div className="p-7 sm:p-8 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400">
                  01. Business Lead &amp; Photo Intelligence
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('businesses')}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                >
                  Explore Leads <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <h3 className="font-display text-2xl font-bold text-slate-950 dark:text-white text-balance">
                Discover local businesses with real Google Maps Photos &amp; verified contact facts.
              </h3>

              {/* Interactive Category Explorer inside Bento */}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {(['Hotels & Resorts', 'Cafes & Dining', 'Retail & Malls', 'Coaching & EdTech'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setBentoCategory(cat)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      bentoCategory === cat
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-white/[0.06] text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="pt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                <p>{categoryInsights[bentoCategory].scope}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">{categoryInsights[bentoCategory].signal}</p>
              </div>
            </div>

            <div className="relative h-60 sm:h-72 w-full bg-slate-100 dark:bg-slate-900 overflow-hidden border-t border-slate-200/80 dark:border-white/[0.08]">
              {!imgErrorHospitality ? (
                <img
                  src="/src/assets/images/showcase_local_hospitality_1796057885303.jpg"
                  alt="Boutique Rajasthan cafe and hospitality courtyard discovered via local maps"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => setImgErrorHospitality(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-500">
                  <Camera className="w-6 h-6" />
                  <span className="text-xs">Google Maps Places &amp; Photos Gallery</span>
                </div>
              )}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent px-6 py-4 text-white flex items-center justify-between gap-4 text-xs">
                <span>Supports Hotels, Restaurants, Cafes, Salons, Gyms, Clinics &amp; Malls</span>
                <span className="font-mono tabular-nums shrink-0">On-Demand Photo Pagination</span>
              </div>
            </div>
          </div>

          {/* Bento 02 & 03 Stacked (5 cols) */}
          <div className="lg:col-span-5 flex flex-col gap-6">
            <div className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-slate-950 dark:bg-[#11182C] text-white p-7 sm:p-8 flex-1 flex flex-col justify-between">
              <div>
                <p className="font-mono text-xs font-semibold text-blue-400">
                  02. Explicit Hiring Radar
                </p>
                <h3 className="mt-3 font-display text-xl sm:text-2xl font-bold text-balance">
                  Verified freelance intent across Google Jobs &amp; LinkedIn.
                </h3>
                <p className="mt-3 text-sm text-slate-300 leading-relaxed">
                  Scans multi-page search and job boards, filtering out noise and classifying each post into Freelance Project, Contract Work, Full-Time Job, or Internship with source URLs intact.
                </p>
              </div>
              <div className="mt-6 pt-5 border-t border-white/10 flex items-center justify-between text-xs">
                <span className="text-slate-400">Paginated token &amp; page fetching</span>
                <button
                  type="button"
                  onClick={() => onNavigate('opportunities')}
                  className="font-semibold text-blue-400 hover:text-blue-300 cursor-pointer"
                >
                  Open Hiring Radar →
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424] p-7 sm:p-8 flex-1 flex flex-col justify-between">
              <div>
                <p className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400">
                  03. Evidence-Backed Pitch Studio
                </p>
                <h3 className="mt-3 font-display text-xl sm:text-2xl font-bold text-slate-950 dark:text-white text-balance">
                  Personalized Email, Instagram &amp; WhatsApp drafts—zero auto-spam.
                </h3>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Gemini summarizes missing websites, public reviews, and category gaps into editable outreach messages and proposal cover letters ready for manual review.
                </p>
              </div>
              <div className="mt-6 pt-5 border-t border-slate-200/80 dark:border-white/[0.08] flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Editable multi-channel drafts</span>
                <button
                  type="button"
                  onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'freelancer'))}
                  className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Try Pitch Studio →
                </button>
              </div>
            </div>
          </div>

          {/* Bento 04 Full-Width Split (12 cols) — Marketplace & Student Scholarships */}
          <div className="lg:col-span-12 rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424] p-7 sm:p-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-3">
              <p className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400">
                04. Direct Marketplace &amp; Verified Scholarships
              </p>
              <h3 className="font-display text-2xl font-bold text-slate-950 dark:text-white text-balance">
                Two dedicated hubs for direct project hiring and student funding.
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                Businesses post real project briefs with transparent INR/USD budgets and shortlist proposals privately, while students verify government, university, and international scholarships against official portals.
              </p>
            </div>
            <div className="lg:col-span-5 flex flex-wrap lg:justify-end gap-3">
              <button
                type="button"
                onClick={() => onNavigate('projects')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-white/[0.14] text-sm font-semibold text-slate-900 dark:text-white hover:bg-slate-50 dark:hover:bg-white/[0.05] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Browse Projects <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('scholarships')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-950 dark:bg-white text-white dark:text-slate-950 text-sm font-semibold hover:bg-slate-800 dark:hover:bg-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Scholarship Hub <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Role Workspaces & Transparent Plans */}
      <section className="border-t border-slate-200/80 dark:border-white/[0.08] bg-slate-100/50 dark:bg-[#0B101D] py-20 lg:py-24">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
              Built for Three Distinct Workflows
            </p>
            <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white text-balance">
              Select your workspace track.
            </h2>
          </div>

          <div className="mt-10 grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Track 1: Freelancers */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424] p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-4">
                  <img
                    src="/src/assets/images/avatar_freelancer_pro_1795720231545.jpg"
                    alt="Freelance creative technologist"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 rounded-full object-cover border border-slate-200 dark:border-white/[0.12]"
                  />
                  <div>
                    <p className="text-xs font-medium text-blue-600 dark:text-blue-400">Freelancers &amp; Agencies</p>
                    <h3 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                      Turn Discovery Into Deals
                    </h3>
                  </div>
                </div>
                <ul className="mt-6 space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" /> Local Maps search + Places &amp; Photos galleries</li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" /> Unified Google Jobs &amp; LinkedIn Jobs hub</li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" /> 9-stage CRM pipeline &amp; tailored outreach drafts</li>
                </ul>
              </div>
              <button
                onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'freelancer'))}
                className="mt-7 w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                Join as Freelancer
              </button>
            </div>

            {/* Track 2: Students */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424] p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 rounded-full border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/50 flex items-center justify-center font-display font-bold text-sm text-emerald-700 dark:text-emerald-300 shrink-0">
                    SCH
                  </div>
                  <div>
                    <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">Students &amp; Scholars</p>
                    <h3 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                      Verified Grants &amp; Eligibility
                    </h3>
                  </div>
                </div>
                <ul className="mt-6 space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" /> Official government, private &amp; global grants</li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" /> Live source verification &amp; AI Eligibility Checker</li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" /> 10-stage Application Tracker &amp; Deadline Calendar</li>
                </ul>
              </div>
              <div className="mt-7 flex gap-2">
                <button
                  onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'student'))}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors cursor-pointer"
                >
                  Join as Student
                </button>
                <button
                  onClick={() => onNavigate('scholarships')}
                  className="py-2.5 px-3.5 rounded-lg border border-slate-200 dark:border-white/[0.12] text-xs font-semibold hover:bg-slate-50 dark:hover:bg-white/[0.05] cursor-pointer"
                >
                  Preview
                </button>
              </div>
            </div>

            {/* Track 3: Businesses */}
            <div className="rounded-2xl border border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424] p-7 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-4">
                  <img
                    src="/src/assets/images/avatar_business_founder_1795720232227.jpg"
                    alt="Business founder"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 rounded-full object-cover border border-slate-200 dark:border-white/[0.12]"
                  />
                  <div>
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Businesses &amp; Founders</p>
                    <h3 className="font-display text-lg font-bold text-slate-950 dark:text-white">
                      Hire Regional &amp; Remote Talent
                    </h3>
                  </div>
                </div>
                <ul className="mt-6 space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5" /> Publish structured project briefs (INR / USD)</li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5" /> Compare proposals, timelines &amp; portfolios</li>
                  <li className="flex items-start gap-2"><Check className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0 mt-0.5" /> Private participant-locked project messaging</li>
                </ul>
              </div>
              <button
                onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'business'))}
                className="mt-7 w-full py-2.5 px-4 rounded-lg bg-slate-950 dark:bg-white text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 text-sm font-semibold transition-colors cursor-pointer"
              >
                Post a Freelance Project
              </button>
            </div>
          </div>

          {/* Transparent Pricing Matrix */}
          <div id="pricing" className="mt-20 pt-16 border-t border-slate-200/80 dark:border-white/[0.08]">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-blue-600 dark:text-blue-400">Pricing &amp; Quotas</p>
              <h2 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white text-balance">
                Transparent Plans Built for Real API Budgets
              </h2>
              <p className="mt-3 text-sm sm:text-base text-slate-600 dark:text-slate-300">
                Built-in usage limits and response caching protect your team from runaway API credits.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
              {[
                {
                  name: 'Starter',
                  audience: 'For solo freelancers exploring local leads',
                  price: '₹0',
                  cadence: '/ month',
                  limits: [
                    'Demo Mode + OpenStreetMap discovery',
                    'Up to 25 saved CRM leads',
                    'Unlimited ClientHunt project applications',
                    'Standard AI pitch drafts',
                  ],
                  highlight: false,
                  cta: 'Start Free',
                },
                {
                  name: 'Pro Freelancer',
                  audience: 'For active independent specialists',
                  price: '₹799',
                  cadence: '/ month',
                  limits: [
                    'Live Maps, Places, Photos, Search & Jobs queries',
                    'Up to 250 Gemini business analyses / month',
                    'Unlimited CRM pipeline & activity history',
                    'Multi-channel pitch regeneration & saved drafts',
                  ],
                  highlight: true,
                  cta: 'Choose Pro Freelancer',
                },
                {
                  name: 'Business & Agency',
                  audience: 'For hiring companies and multi-seat studios',
                  price: '₹2,499',
                  cadence: '/ month',
                  limits: [
                    'Unlimited marketplace project listings',
                    'Applicant shortlisting & portfolio review',
                    'Optional Hunter.io & Foursquare enrichment',
                    'Dedicated quota controls & priority support',
                  ],
                  highlight: false,
                  cta: 'Register Business Account',
                },
              ].map((plan) => (
                <div
                  key={plan.name}
                  className={`rounded-2xl border p-7 flex flex-col justify-between ${
                    plan.highlight
                      ? 'border-blue-600 dark:border-blue-500 bg-white dark:bg-[#0E1424]'
                      : 'border-slate-200/90 dark:border-white/[0.08] bg-white dark:bg-[#0E1424]'
                  }`}
                >
                  <div>
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{plan.audience}</p>
                    <h3 className="mt-1 font-display text-xl font-bold text-slate-950 dark:text-white">{plan.name}</h3>
                    <div className="mt-4 flex items-baseline gap-1 font-mono tabular-nums">
                      <span className="text-3xl font-bold text-slate-950 dark:text-white">{plan.price}</span>
                      <span className="text-sm text-slate-500 dark:text-slate-400">{plan.cadence}</span>
                    </div>
                    <ul className="mt-6 space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                      {plan.limits.map((lim) => (
                        <li key={lim} className="flex items-start gap-2">
                          <Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                          <span>{lim}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register'))}
                    className={`mt-8 w-full py-2.5 px-4 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                      plan.highlight
                        ? 'bg-blue-600 hover:bg-blue-700 text-white'
                        : 'bg-slate-100 dark:bg-white/[0.06] hover:bg-slate-200 dark:hover:bg-white/[0.12] text-slate-900 dark:text-white'
                    }`}
                  >
                    {plan.cta}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200/80 dark:border-white/[0.08] bg-[#FAFAFC] dark:bg-[#080B14] py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
          <div>
            <p className="font-display text-base font-bold text-slate-950 dark:text-white">ClientHunt AI</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Built for Jaipur, Rajasthan, India &amp; Global Freelancers · support@clienthunt.ai
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs text-slate-600 dark:text-slate-400">
            <button onClick={() => onNavigate('opportunities')} className="hover:text-slate-950 dark:hover:text-white cursor-pointer">
              Jobs &amp; Hiring
            </button>
            <button onClick={() => onNavigate('businesses')} className="hover:text-slate-950 dark:hover:text-white cursor-pointer">
              Find Businesses
            </button>
            <button onClick={() => onNavigate('projects')} className="hover:text-slate-950 dark:hover:text-white cursor-pointer">
              Browse Projects
            </button>
            <button onClick={() => onNavigate('scholarships')} className="hover:text-slate-950 dark:hover:text-white cursor-pointer">
              Scholarships
            </button>
            <button onClick={() => onNavigate('terms')} className="hover:text-slate-950 dark:hover:text-white cursor-pointer">
              Terms
            </button>
            <button onClick={() => onNavigate('privacy')} className="hover:text-slate-950 dark:hover:text-white cursor-pointer">
              Privacy
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

function PublicOpportunitiesView({
  onOpenAuth,
  isSignedIn,
  onEnterDashboard,
}: {
  onOpenAuth: (mode: 'login' | 'register') => void;
  isSignedIn: boolean;
  onEnterDashboard: () => void;
}) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('All');
  const types = ['All', 'Freelance Project', 'Contract Work', 'Full-Time Job'];

  const filtered = DEMO_HIRING_OPPORTUNITIES.filter((op) => {
    const matchType = typeFilter === 'All' || op.aiClassification === typeFilter;
    const q = search.trim().toLowerCase();
    const matchSearch =
      !q ||
      op.title.toLowerCase().includes(q) ||
      (op.companyName || '').toLowerCase().includes(q) ||
      (op.requiredService || '').toLowerCase().includes(q) ||
      (op.location || '').toLowerCase().includes(q);
    return matchType && matchSearch;
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs font-medium text-violet-600 dark:text-violet-400">
            Sample Demo Preview · Sign in for Live Scrapingdog + Gemini Detection
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[#0B1221] dark:text-white">
            Explore Explicit Hiring Opportunities
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 max-w-2xl">
            Every opportunity shows its source text, AI classification, confidence score, and original source link. Budgets and locations are displayed only when explicitly stated.
          </p>
        </div>
        <button
          onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register'))}
          className="px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isSignedIn ? 'Run Live Search in Dashboard' : 'Sign In for Live Discovery'}
        </button>
      </div>

      <div className="mt-6 flex flex-col sm:flex-row gap-4 justify-between items-stretch sm:items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by service, title, or location..."
            className="w-full pl-10 pr-4 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg overflow-x-auto">
          {types.map((t) => (
            <button
              key={t}
              onClick={() => setTypeFilter(t)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                typeFilter === t
                  ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6">
        {filtered.map((op: HiringOpportunity) => (
          <article
            key={op.id}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-6 flex flex-col justify-between"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-violet-600 dark:text-violet-400">{op.aiClassification}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">AI Confidence {op.confidenceScore}%</span>
                <span aria-hidden="true">·</span>
                <span>Sample Demo Data</span>
              </div>
              <h2 className="mt-2 text-lg font-bold text-[#0B1221] dark:text-white leading-snug">
                {op.title}
              </h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                {op.companyName || 'Company not stated'} · {op.location || 'Location not specified'}
                {op.budget ? ` · Budget: ${op.budget}` : ''}
              </p>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {op.originalText}
              </p>
            </div>

            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4 text-xs">
              <span className="text-slate-500 dark:text-slate-400">
                Source: {op.sourceName} {op.publishedAt ? `· ${op.publishedAt}` : ''}
              </span>
              <button
                onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register'))}
                className="inline-flex items-center gap-1.5 font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                Generate Pitch <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function PublicBusinessesView({
  onOpenAuth,
  isSignedIn,
  onEnterDashboard,
}: {
  onOpenAuth: (mode: 'login' | 'register') => void;
  isSignedIn: boolean;
  onEnterDashboard: () => void;
}) {
  const [queryText, setQueryText] = useState('');
  const [category, setCategory] = useState('All');
  const [onlyWithWebsite, setOnlyWithWebsite] = useState(false);
  const [onlyWithContact, setOnlyWithContact] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');

  const categories = [
    'All',
    'Restaurants and cafes',
    'Coaching institutes',
    'Real estate agencies',
    'Clothing and fashion brands',
    'Gyms and fitness centres',
  ];

  const filtered = DEMO_BUSINESS_LEADS.filter((lead) => {
    const q = queryText.trim().toLowerCase();
    const matchText =
      !q ||
      lead.businessName.toLowerCase().includes(q) ||
      lead.location.toLowerCase().includes(q) ||
      lead.suggestedServices.some((s) => s.toLowerCase().includes(q));
    const matchCat = category === 'All' || lead.category === category;
    const matchWeb = !onlyWithWebsite || lead.hasWebsite;
    const matchContact = !onlyWithContact || Boolean(lead.publicPhone || lead.publicEmail);
    return matchText && matchCat && matchWeb && matchContact;
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
            Sample Demo Preview (Jaipur, Rajasthan) · Sign in for Live Scrapingdog & OpenStreetMap Search
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[#0B1221] dark:text-white">
            Find Businesses With Service Opportunities
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 max-w-2xl">
            Potential service recommendations are AI-suggested opportunities — never claims that a business is actively hiring.
          </p>
        </div>
        <button
          onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register'))}
          className="px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isSignedIn ? 'Open Lead Discovery Engine' : 'Start Live Business Search'}
        </button>
      </div>

      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
        <div className="lg:col-span-5 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Search business name, area, or service..."
            className="w-full pl-10 pr-4 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
        <div className="lg:col-span-3">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-sm text-slate-900 dark:text-white"
          >
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="lg:col-span-4 flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input type="checkbox" checked={onlyWithWebsite} onChange={(e) => setOnlyWithWebsite(e.target.checked)} className="rounded" />
            Has website
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input type="checkbox" checked={onlyWithContact} onChange={(e) => setOnlyWithContact(e.target.checked)} className="rounded" />
            Has contact
          </label>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              onClick={() => setViewMode('list')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                viewMode === 'list' ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white' : 'text-slate-500'
              }`}
            >
              <List className="w-3.5 h-3.5" /> List
            </button>
            <button
              onClick={() => setViewMode('map')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                viewMode === 'map' ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white' : 'text-slate-500'
              }`}
            >
              <MapIcon className="w-3.5 h-3.5" /> Map
            </button>
          </div>
        </div>
      </div>

      <div className="mt-8">
        {viewMode === 'map' ? (
          <LeafletMap leads={filtered} heightClass="h-[480px]" />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((lead: BusinessLead) => (
              <div
                key={lead.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-6 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>{lead.category} · Sample Demo</span>
                    <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                      Score {lead.opportunityScore}/100
                    </span>
                  </div>
                  <h3 className="mt-2 text-lg font-bold text-[#0B1221] dark:text-white">
                    {lead.businessName}
                  </h3>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 shrink-0" /> {lead.location}
                  </p>
                  <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {lead.aiExplanation}
                  </p>
                  <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                    AI-Suggested Fit: {lead.suggestedServices.join(' · ')}
                  </p>
                </div>

                <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-500 dark:text-slate-400">
                    {lead.publicPhone || lead.website || 'Public listing'}
                  </span>
                  <button
                    onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register'))}
                    className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    Analyze Lead
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PublicProjectsView({
  onOpenAuth,
  isSignedIn,
  onEnterDashboard,
}: {
  onOpenAuth: (mode: 'login' | 'register', role?: 'student' | 'freelancer' | 'business') => void;
  isSignedIn: boolean;
  onEnterDashboard: () => void;
}) {
  const [projects, setProjects] = useState<MarketplaceProject[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const snap = await getDocs(
          query(collection(db, 'projects'), where('status', '==', 'Published'), limit(24))
        );
        if (active) {
          setProjects(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        }
      } catch {
        if (active) setProjects([]);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const displayList = projects.length > 0 ? projects : DEMO_SAMPLE_PROJECTS;
  const showingSample = projects.length === 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
            ClientHunt AI Freelance Marketplace
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[#0B1221] dark:text-white">
            Browse Freelance Projects
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            {showingSample
              ? 'No live business projects published yet — showing a clearly labeled Sample Project preview. Businesses can publish live briefs from their dashboard.'
              : `Showing ${projects.length} live published projects from verified businesses.`}
          </p>
        </div>
        <button
          onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'business'))}
          className="px-4 py-2.5 rounded-lg bg-[#0B1221] dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isSignedIn ? 'Open Marketplace in Dashboard' : 'Post a Project'}
        </button>
      </div>

      {loading ? (
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6">
          {[1, 2].map((n) => (
            <div key={n} className="h-44 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/40 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6">
          {displayList.map((proj) => (
            <div
              key={proj.id}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-6 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>{proj.category} · {proj.workMode} · {proj.projectType}</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                    {proj.currency === 'INR' ? '₹' : '$'}
                    {proj.budgetMin.toLocaleString()} – {proj.budgetMax.toLocaleString()}
                  </span>
                </div>
                <h2 className="mt-2 text-lg font-bold text-[#0B1221] dark:text-white">{proj.title}</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {proj.companyName} {proj.location ? `· ${proj.location}` : ''}
                </p>
                <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {proj.description}
                </p>
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  Skills: {proj.requiredSkills.join(' · ')}
                </p>
              </div>
              <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                <span className="text-slate-500 dark:text-slate-400">
                  {proj.deadline ? `Deadline: ${proj.deadline}` : 'Flexible timeline'}
                </span>
                <button
                  onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'freelancer'))}
                  className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Submit Proposal
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PublicScholarshipsView({
  onOpenAuth,
  isSignedIn,
  onEnterDashboard,
}: {
  onOpenAuth: (mode: 'login' | 'register', role?: 'student' | 'freelancer' | 'business') => void;
  isSignedIn: boolean;
  onEnterDashboard: () => void;
}) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const categories = ['All', 'Government', 'Fellowship & Grant', 'International', 'Private'];

  const filtered = DEMO_SCHOLARSHIPS.filter((s: ScholarshipRecord) => {
    const matchCat = category === 'All' || s.category === category;
    const q = search.trim().toLowerCase();
    const matchQ =
      !q ||
      s.title.toLowerCase().includes(q) ||
      s.provider.toLowerCase().includes(q) ||
      s.country.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div>
          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
            Sample Demo Preview · Sign in as Student for Live Source Verification &amp; AI Eligibility Checker
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[#0B1221] dark:text-white">
            Scholarship Discovery Hub
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 max-w-2xl">
            Every scholarship shows its source type, verification status, official application URL, and explicit deadline or amount — never fabricated data.
          </p>
        </div>
        <button
          onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'student'))}
          className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isSignedIn ? 'Open Scholarship Hub' : 'Join as Student'}
        </button>
      </div>

      <div className="mt-6 flex flex-col sm:flex-row gap-4 justify-between items-stretch sm:items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by scholarship name, provider, or country..."
            className="w-full pl-10 pr-4 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] text-sm text-slate-900 dark:text-white"
          />
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg overflow-x-auto">
          {categories.map((c) => (
            <button
              key={c}
              onClick={() => setCategory(c)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                category === c
                  ? 'bg-white dark:bg-[#0B1221] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-8 grid grid-cols-1 md:grid-cols-2 gap-6">
        {filtered.map((s) => (
          <div
            key={s.id}
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111A2E] p-6 flex flex-col justify-between"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">{s.category}</span>
                <span aria-hidden="true">·</span>
                <span>{s.sourceType}</span>
                <span aria-hidden="true">·</span>
                <span>Sample Demo</span>
              </div>
              <h2 className="mt-2 text-lg font-bold text-[#0B1221] dark:text-white">{s.title}</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {s.provider} · {s.country} · Amount: {s.amount}
              </p>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {s.description}
              </p>
            </div>
            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Deadline: {s.deadline}
              </span>
              <button
                onClick={() => (isSignedIn ? onEnterDashboard() : onOpenAuth('register', 'student'))}
                className="font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
              >
                Check AI Eligibility
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function LegalPage({ type, onBack }: { type: 'terms' | 'privacy'; onBack: () => void }) {
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-14">
      <button onClick={onBack} className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
        ← Back to Home
      </button>
      <h1 className="mt-4 text-3xl font-bold text-[#0B1221] dark:text-white">
        {type === 'terms' ? 'Terms of Service' : 'Privacy & Responsible Discovery Policy'}
      </h1>
      <div className="mt-6 space-y-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        <p>
          ClientHunt AI aggregates publicly accessible business and hiring information exclusively through authorized APIs and permitted public sources. Automated bypassing of login walls, CAPTCHAs, or private profiles is strictly prohibited.
        </p>
        <p>
          AI-generated opportunity scores and service recommendations are advisory insights derived solely from available public metadata. Freelancers remain responsible for reviewing every outreach draft before sending it manually.
        </p>
        <p>
          Users may export or permanently delete their account and saved workspace records at any time from Dashboard Settings.
        </p>
      </div>
    </div>
  );
}
