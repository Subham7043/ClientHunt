import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from './firebase';
import type { BusinessLead, JobListing, ScholarshipRecord } from '../types/domain';

const persistedLeadIds = new Set<string>();
const persistedJobIds = new Set<string>();
const persistedScholarshipIds = new Set<string>();

function sanitizeFirestoreId(raw: string, prefix: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 120);
  return clean || `${prefix}_${Date.now().toString(36)}`;
}

function cleanStr(val: unknown, maxLen: number): string | undefined {
  if (val == null) return undefined;
  const s = String(val).trim();
  if (!s) return undefined;
  return s.slice(0, maxLen);
}

function cleanStrList(arr: unknown, maxItems: number, maxItemLen = 180): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x) => String(x || '').trim().slice(0, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

export async function persistLeadsToFirestore(
  firebaseUser: User | null,
  leads: BusinessLead[]
): Promise<number> {
  if (!firebaseUser || !firebaseUser.emailVerified || leads.length === 0) return 0;
  let saved = 0;

  for (const lead of leads.slice(0, 120)) {
    if (lead.isDemo) continue;
    const docId = sanitizeFirestoreId(lead.id, 'lead');
    if (persistedLeadIds.has(docId)) continue;

    try {
      const ref = doc(db, 'leads', docId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        persistedLeadIds.add(docId);
        continue;
      }

      const payload: Record<string, any> = {
        ownerId: firebaseUser.uid,
        businessName: cleanStr(lead.businessName, 200) || 'Unnamed Business',
        category: cleanStr(lead.category, 100) || 'Business',
        location: cleanStr(lead.location, 200) || 'Not specified',
        source: cleanStr(lead.source, 80) || 'Google Maps Search',
        isDemo: false,
        status: lead.status === 'archived' || lead.status === 'flagged' ? lead.status : 'active',
        hasWebsite: Boolean(lead.hasWebsite),
        hasInstagram: Boolean(lead.hasInstagram),
        opportunityScore: Math.min(100, Math.max(0, Math.round(Number(lead.opportunityScore) || 50))),
        confidenceScore: Math.min(100, Math.max(0, Math.round(Number(lead.confidenceScore) || 70))),
        suggestedServices: cleanStrList(lead.suggestedServices, 12),
        aiExplanation: cleanStr(lead.aiExplanation, 1000) || '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const optionalFields: Array<[string, any]> = [
        ['address', cleanStr(lead.address, 400)],
        ['country', cleanStr(lead.country, 80)],
        ['state', cleanStr(lead.state, 80)],
        ['city', cleanStr(lead.city, 80)],
        ['locality', cleanStr(lead.locality, 100)],
        ['website', cleanStr(lead.website, 400)],
        ['publicPhone', cleanStr(lead.publicPhone, 60)],
        ['publicEmail', cleanStr(lead.publicEmail, 254)],
        ['instagramUrl', cleanStr(lead.instagramUrl, 400)],
        ['sourceUrl', cleanStr(lead.sourceUrl, 600)],
        ['providerId', cleanStr(lead.providerId, 140)],
      ];
      for (const [k, v] of optionalFields) {
        if (v !== undefined) payload[k] = v;
      }
      if (Array.isArray(lead.openingHours) && lead.openingHours.length > 0) {
        payload.openingHours = cleanStrList(lead.openingHours, 7);
      }
      if (typeof lead.placesEnriched === 'boolean') payload.placesEnriched = lead.placesEnriched;
      if (typeof lead.latitude === 'number' && Number.isFinite(lead.latitude)) payload.latitude = lead.latitude;
      if (typeof lead.longitude === 'number' && Number.isFinite(lead.longitude)) payload.longitude = lead.longitude;

      await setDoc(ref, payload);
      persistedLeadIds.add(docId);
      saved += 1;
    } catch {
      // Non-blocking background sync; server store retains all records
    }
  }
  return saved;
}

export async function persistJobsToFirestore(
  firebaseUser: User | null,
  jobs: JobListing[]
): Promise<number> {
  if (!firebaseUser || !firebaseUser.emailVerified || jobs.length === 0) return 0;
  let saved = 0;

  for (const job of jobs.slice(0, 120)) {
    if (job.isDemo) continue;
    const docId = sanitizeFirestoreId(job.id, 'job');
    if (persistedJobIds.has(docId)) continue;

    try {
      const ref = doc(db, 'jobs', docId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        persistedJobIds.add(docId);
        continue;
      }

      const payload: Record<string, any> = {
        ownerId: firebaseUser.uid,
        title: cleanStr(job.title, 240) || 'Job Opportunity',
        company: cleanStr(job.company, 160) || 'Company not specified',
        description: cleanStr(job.description, 4000) || '',
        requirements: cleanStrList(job.requirements, 15),
        skills: cleanStrList(job.skills, 20),
        location: cleanStr(job.location, 160) || 'Not specified',
        country: cleanStr(job.country, 80) || 'India',
        employmentType: ['Full-time', 'Part-time', 'Contract', 'Internship', 'Freelance', 'Not specified'].includes(
          job.employmentType
        )
          ? job.employmentType
          : 'Not specified',
        workMode: ['Remote', 'Hybrid', 'On-site', 'Not specified'].includes(job.workMode)
          ? job.workMode
          : 'Not specified',
        salary: cleanStr(job.salary, 120) || 'Not specified',
        postedDate: cleanStr(job.postedDate, 80) || 'Not specified',
        deadline: cleanStr(job.deadline, 80) || 'Not specified',
        sourceProvider: ['Google Jobs', 'LinkedIn Jobs', 'Other Existing Source'].includes(job.sourceProvider)
          ? job.sourceProvider
          : 'Other Existing Source',
        originalUrl: cleanStr(job.originalUrl, 600) || 'Not available',
        applicationUrl: cleanStr(job.applicationUrl || job.originalUrl, 600) || 'Not available',
        lastVerifiedAt: cleanStr(job.lastVerifiedAt, 80) || new Date().toISOString(),
        status: ['active', 'expired', 'removed', 'flagged'].includes(job.status) ? job.status : 'active',
        isDemo: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (job.externalJobId) payload.externalJobId = cleanStr(job.externalJobId, 120);
      if (job.category) payload.category = cleanStr(job.category, 100);

      await setDoc(ref, payload);
      persistedJobIds.add(docId);
      saved += 1;
    } catch {
      // Non-blocking background sync
    }
  }
  return saved;
}

export async function persistScholarshipsToFirestore(
  firebaseUser: User | null,
  scholarships: ScholarshipRecord[],
  isAdmin = false
): Promise<number> {
  if (!firebaseUser || !firebaseUser.emailVerified || scholarships.length === 0) return 0;
  let saved = 0;

  for (const sch of scholarships.slice(0, 120)) {
    if (sch.isDemo) continue;
    const docId = sanitizeFirestoreId(sch.id, 'sch');
    if (persistedScholarshipIds.has(docId)) continue;

    try {
      const ref = doc(db, 'scholarships', docId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        persistedScholarshipIds.add(docId);
        continue;
      }

      const safeSourceType = [
        'Official Government Portal',
        'Official Scholarship Provider',
        'Official University Source',
        'Secondary Source',
        'Unverified Source',
      ].includes(sch.sourceType)
        ? sch.sourceType
        : 'Secondary Source';

      const safeVerifStatus = isAdmin
        ? sch.sourceVerificationStatus
        : sch.sourceVerificationStatus === 'Unverified'
          ? 'Unverified'
          : 'Pending Review';

      const payload: Record<string, any> = {
        ownerId: firebaseUser.uid,
        title: cleanStr(sch.title, 240) || 'Scholarship Opportunity',
        provider: cleanStr(sch.provider, 180) || 'Official Provider',
        description: cleanStr(sch.description, 4000) || '',
        category: cleanStr(sch.category, 80) || 'Government',
        country: cleanStr(sch.country, 80) || 'India',
        state: cleanStr(sch.state, 80) || 'Not specified',
        eligibleLocations: cleanStrList(sch.eligibleLocations, 15),
        educationLevels: cleanStrList(sch.educationLevels, 10),
        degrees: cleanStrList(sch.degrees, 15),
        courses: cleanStrList(sch.courses, 15),
        subjects: cleanStrList(sch.subjects, 15),
        academicRequirements: cleanStr(sch.academicRequirements, 1000) || 'Not specified',
        financialRequirements: cleanStr(sch.financialRequirements, 1000) || 'Not specified',
        otherEligibilityCriteria: cleanStr(sch.otherEligibilityCriteria, 1500) || 'Verify on official page.',
        amount: cleanStr(sch.amount, 120) || 'Not specified',
        currency: cleanStr(sch.currency, 20) || 'Not specified',
        fundingType: ['Full Funding', 'Partial Funding', 'Tuition Waiver', 'Stipend / Grant', 'Not specified'].includes(
          sch.fundingType
        )
          ? sch.fundingType
          : 'Not specified',
        benefits: cleanStrList(sch.benefits, 12),
        startDate: cleanStr(sch.startDate, 80) || 'Not specified',
        deadline: cleanStr(sch.deadline, 80) || 'Not specified',
        requiredDocuments: cleanStrList(sch.requiredDocuments, 15),
        applicationInstructions: cleanStr(sch.applicationInstructions, 2000) || '',
        officialApplicationUrl: cleanStr(sch.officialApplicationUrl, 600) || 'Not specified',
        sourceUrl: cleanStr(sch.sourceUrl, 600) || 'https://scholarships.gov.in',
        sourceType: safeSourceType,
        sourceVerificationStatus: safeVerifStatus,
        publicationDate: cleanStr(sch.publicationDate, 80) || 'Not specified',
        lastVerifiedAt: cleanStr(sch.lastVerifiedAt, 80) || new Date().toISOString(),
        status: ['Open', 'Upcoming', 'Closed', 'Expired'].includes(sch.status) ? sch.status : 'Open',
        verifiedFacts: cleanStrList(sch.verifiedFacts, 15),
        isDemo: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (sch.city) payload.city = cleanStr(sch.city, 80);
      if (sch.academicYear) payload.academicYear = cleanStr(sch.academicYear, 40);

      await setDoc(ref, payload);
      persistedScholarshipIds.add(docId);
      saved += 1;
    } catch {
      // Non-blocking background sync
    }
  }
  return saved;
}
