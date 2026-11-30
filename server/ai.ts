import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AiTelemetryEntry,
  BusinessLead,
  FreelancerProfile,
  HiringClassification,
  JobListing,
  JobMatchAnalysis,
  LeadAnalysis,
  PitchChannel,
  PitchGenerationResult,
  PitchLanguage,
  PitchTargetDetails,
  PitchTone,
  ScholarshipEligibilityResult,
  ScholarshipRecord,
  ScholarshipSourceType,
  StudentProfile,
} from '../src/types/domain.ts';
import { getProviderKey, isProviderEnabled, recordProviderUsage } from './providers/types.ts';

const aiTelemetryLog: AiTelemetryEntry[] = [];

function pushTelemetry(entry: AiTelemetryEntry): void {
  aiTelemetryLog.unshift(entry);
  if (aiTelemetryLog.length > 80) {
    aiTelemetryLog.length = 80;
  }
}

export function getAiTelemetry(): AiTelemetryEntry[] {
  return [...aiTelemetryLog];
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = (getProviderKey('gemini') || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseGeminiJson<T = Record<string, any>>(rawText: string | undefined, fallback: T): T {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) return fallback;
  const cleaned = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

async function generateWithTransientRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < maxAttempts; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.toLowerCase().includes('high demand') ||
        msg.toLowerCase().includes('temporarily');
      if (!isTransient || i === maxAttempts - 1) {
        throw err;
      }
      const delayMs = 900 * Math.pow(2, i) + Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

export async function classifyHiringPosts(
  items: Array<{ title: string; snippet: string; link: string; sourceName: string }>
): Promise<
  Array<{
    title: string;
    companyName: string | null;
    requiredService: string;
    skillsRequired: string[];
    budget: string | null;
    location: string | null;
    workMode: string | null;
    deadline: string | null;
    aiClassification: HiringClassification;
    confidenceScore: number;
  }>
> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();

  const prompt = `You are a strict hiring-intent classifier for a freelance platform.
Analyze each search result below and classify whether it represents genuine freelance/contract hiring or a permanent job/internship/irrelevant post.
CRITICAL RULES:
- NEVER invent a budget, deadline, location, or company name. Return null if not explicitly present in the text.
- Separate freelance projects and contract work from full-time jobs, part-time jobs, internships, agency requirements, and irrelevant content.
- Assign a calibrated confidenceScore between 0 and 100.

Items to classify:
${JSON.stringify(items.map((it, i) => ({ index: i, title: it.title, text: it.snippet, source: it.sourceName })))}
`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              companyName: { type: Type.STRING, nullable: true },
              requiredService: { type: Type.STRING },
              skillsRequired: { type: Type.ARRAY, items: { type: Type.STRING } },
              budget: { type: Type.STRING, nullable: true },
              location: { type: Type.STRING, nullable: true },
              workMode: { type: Type.STRING, nullable: true },
              deadline: { type: Type.STRING, nullable: true },
              aiClassification: {
                type: Type.STRING,
                enum: [
                  'Freelance Project',
                  'Contract Work',
                  'Full-Time Job',
                  'Part-Time Job',
                  'Internship',
                  'Agency Requirement',
                  'Irrelevant Content',
                ],
              },
              confidenceScore: { type: Type.NUMBER },
            },
          },
        },
      },
    });

    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'classifyHiringPosts' });
    const parsed = JSON.parse((response.text ?? '[]').trim());
    const avgConf =
      Array.isArray(parsed) && parsed.length > 0
        ? Math.round(parsed.reduce((acc: number, x: any) => acc + (Number(x.confidenceScore) || 70), 0) / parsed.length)
        : 75;
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'classify',
      target: `${items.length} hiring results`,
      confidenceScore: avgConf,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini classification failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'classifyHiringPosts' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'classify',
      target: `${items.length} hiring results`,
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}

export async function analyzeBusinessWithGemini(
  lead: Partial<BusinessLead>,
  freelancerService: string
): Promise<LeadAnalysis> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();

  const factsPayload = {
    businessName: lead.businessName,
    category: lead.category,
    location: lead.location,
    address: lead.address || null,
    website: lead.website || null,
    publicPhone: lead.publicPhone || null,
    publicEmail: lead.publicEmail || null,
    instagramUrl: lead.instagramUrl || null,
    openingHours: lead.openingHours || null,
    rating: lead.rating ?? null,
    reviewCount: lead.reviewCount ?? null,
    source: lead.source,
    placesEnriched: Boolean(lead.placesEnriched),
    discoveredAt: lead.discoveredAt,
  };

  const prompt = `Analyze ONLY the publicly retrieved business facts provided below for a freelancer offering "${freelancerService || 'Digital & Creative Services'}".

STRICT TRUTHFULNESS RULES:
- Base observations strictly on the supplied JSON facts. Do NOT claim the business is actively hiring or fabricate missing details (website content, traffic, revenue, or unlisted contacts).
- Clearly label potential service requirements as AI-generated suggestions, NOT confirmed business requirements.
- Clearly separate verified facts from AI-suggested potential opportunities.
- Provide an explainable Opportunity Score (0-100) broken down into 4 factors totaling up to 100 points:
  1. Relevance to Freelancer Service (max 30)
  2. Public Evidence of Improvement Opportunity (max 25)
  3. Business Category Fit (max 20)
  4. Contact & Data Availability (max 25)
- Provide a separate AI Confidence Score (0-100) reflecting how complete the public data is.

Public business record:
${JSON.stringify(factsPayload)}
`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            onlinePresenceSummary: { type: Type.STRING },
            contentObservations: { type: Type.STRING },
            improvementAreas: { type: Type.ARRAY, items: { type: Type.STRING } },
            potentialOpportunities: { type: Type.ARRAY, items: { type: Type.STRING } },
            aiRecommendation: { type: Type.STRING },
            opportunityScore: { type: Type.NUMBER },
            confidenceScore: { type: Type.NUMBER },
            scoreBreakdown: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  factor: { type: Type.STRING },
                  points: { type: Type.NUMBER },
                  maxPoints: { type: Type.NUMBER },
                  evidence: { type: Type.STRING },
                },
              },
            },
            verifiedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
            evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
      },
    });

    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'analyzeBusinessWithGemini' });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    const result: LeadAnalysis = {
      leadId: lead.id || 'unknown',
      businessName: lead.businessName || 'Business',
      onlinePresenceSummary: parsed.onlinePresenceSummary || 'Public listing analyzed.',
      contentObservations: parsed.contentObservations || 'Limited public metadata available.',
      improvementAreas: Array.isArray(parsed.improvementAreas) ? parsed.improvementAreas : [],
      potentialOpportunities: Array.isArray(parsed.potentialOpportunities) ? parsed.potentialOpportunities : [],
      aiRecommendation: parsed.aiRecommendation || 'Offer an introductory consultation tailored to their category.',
      opportunityScore: Math.min(100, Math.max(0, Number(parsed.opportunityScore) || 60)),
      confidenceScore: Math.min(100, Math.max(0, Number(parsed.confidenceScore) || 65)),
      scoreBreakdown: Array.isArray(parsed.scoreBreakdown) ? parsed.scoreBreakdown : [],
      verifiedFacts: Array.isArray(parsed.verifiedFacts) ? parsed.verifiedFacts : [],
      evidence: Array.isArray(parsed.evidence) ? parsed.evidence : [],
    };

    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'analyze',
      target: lead.businessName || 'Business',
      confidenceScore: result.confidenceScore,
      success: true,
      timestamp: new Date().toISOString(),
    });

    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini business analysis failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'analyzeBusinessWithGemini' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'analyze',
      target: lead.businessName || 'Business',
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}

export async function generatePitchWithGemini(params: {
  targetName: string;
  targetContext: string;
  targetDetails?: PitchTargetDetails;
  service: string;
  skills: string[];
  portfolioLink: string;
  freelancerName?: string;
  freelancerHeadline?: string;
  freelancerBio?: string;
  channel: PitchChannel;
  tone: PitchTone;
  language?: PitchLanguage;
}): Promise<PitchGenerationResult> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();
  const language: PitchLanguage = params.language || 'English';
  const details = params.targetDetails || {};

  const targetProfilePayload = {
    name: params.targetName,
    category: details.category || null,
    location: details.location || null,
    address: details.address || null,
    website: details.website || 'Not listed / missing',
    instagramUrl: details.instagramUrl || 'Not listed / missing',
    publicPhone: details.publicPhone || 'Not listed',
    publicEmail: details.publicEmail || 'Not listed',
    openingHours: details.openingHours || 'Not listed',
    rating: details.rating ?? null,
    reviewCount: details.reviewCount ?? null,
    photoCount: details.photoCount ?? null,
    source: details.source || null,
    classification: details.classification || null,
    budget: details.budget || null,
    workMode: details.workMode || null,
    skillsRequired: details.skillsRequired || [],
    suggestedServices: details.suggestedServices || [],
    priorImprovementAreas: details.improvementAreas || [],
    priorOpportunities: details.potentialOpportunities || [],
    notesAndContext: params.targetContext || '',
  };

  const freelancerPayload = {
    name: params.freelancerName || 'Freelancer / Digital Specialist',
    headline: params.freelancerHeadline || params.service,
    bio: params.freelancerBio || null,
    primaryService: params.service,
    skills: params.skills,
    portfolioLink: params.portfolioLink || 'Available on request',
  };

  const channelGuide: Record<PitchChannel, string> = {
    Email:
      'Write a crisp, high-converting cold email (130-210 words) with clear paragraphs, 2-3 short scannable bullet points on what we can deliver, and a low-friction CTA.',
    'Instagram DM':
      'Write a warm, human, mobile-first Instagram DM (70-120 words) in 3 short conversational paragraphs—no formal email subject/sign-off inside the body, friendly local hook, gap noticed, and easy question CTA.',
    LinkedIn:
      'Write a sharp professional LinkedIn message (90-150 words) connecting their business/location or hiring signal with concrete expertise and a light conversation starter.',
    WhatsApp:
      'Write a respectful, direct WhatsApp business message (80-140 words) with short scannable lines, clear local greeting, exact gaps noticed, what we can provide, and a quick reply prompt.',
  };

  const languageGuide =
    language === 'Hinglish'
      ? 'Write the pitch message body and subject in natural, polite Hinglish (clean mix of conversational Hindi + English business terms written in Latin script, e.g., "Namaste", "aapke", "website", "local reach"). Keep analysis bullet points clear in English/Hinglish.'
      : language === 'Hindi'
        ? 'Write the pitch message body and subject in polite, natural professional Hindi (Devanagari script with clear business terms where natural). Keep analysis concise and clear.'
        : 'Write the pitch in natural, crisp, fluent English.';

  const systemInstruction = `You are a senior B2B freelance strategist and outreach copywriter at ClientHunt AI.
Your job is to:
1. Analyze EVERY available fact about the target business/opportunity—especially their exact location/city/area, category, rating/reviews, website presence, Instagram/social presence, photos, contact availability, and context notes.
2. Identify real, evidence-backed gaps ("what is missing / can be improved") strictly from the provided data—NEVER fabricate stats, traffic numbers, or claim something is missing if the data shows it exists.
3. Map what the freelancer/agency can concretely provide using their stated service, skills, bio, and portfolio link to solve those exact gaps.
4. Draft a complete, natural, persuasive, ready-to-send outreach pitch in the requested channel, tone, and language. You MUST always populate every required JSON field including a thorough, non-empty "body".`;

  const prompt = `Analyze the target business/opportunity and craft a tailored outreach pitch.

TARGET DETAILS & LOCATION:
${JSON.stringify(targetProfilePayload, null, 2)}

OUR FREELANCER / AGENCY CAPABILITIES:
${JSON.stringify(freelancerPayload, null, 2)}

OUTREACH CONFIGURATION:
- Channel: ${params.channel} (${channelGuide[params.channel]})
- Tone: ${params.tone}
- Language: ${language} (${languageGuide})

INSTRUCTIONS:
1. In "businessSummary": Summarize the business, its location/area, category, and current digital footprint in 2 clear sentences.
2. In "gapsIdentified": List 3 to 5 specific gaps or missed growth opportunities grounded strictly in the target details above (e.g., if website is missing, explain the booking/discoverability impact in their city/area; if Instagram is missing, mention missed local social reach; if reviews/photos are low or website exists but needs conversion/SEO/content upgrades, state that honestly).
3. In "whatWeCanProvide": List 3 to 5 concrete deliverables/solutions we can offer based on our service (${params.service}) and skills (${params.skills.join(', ') || params.service}) that directly fix those gaps.
4. In "pitchAngle": State the sharp 1-sentence outreach hook connecting their location/gap to our deliverable.
5. In "subject": Write a specific, non-spammy subject line referencing their business name or location/idea.
6. In "body": Write the complete, polished, ready-to-send outreach message body tailored to ${params.channel} and ${params.tone} tone. Include:
   - A personalized greeting & location-aware observation referencing verified facts from their profile
   - Plain-spoken mention of 1-2 specific gaps/opportunities noticed
   - Concrete explanation of what we can build/provide for them (with specific deliverables, not vague fluff)
   - Portfolio mention if provided (${params.portfolioLink || 'none provided—offer to share relevant samples on reply'})
   - A respectful, low-friction call to action
   - Natural sign-off using ${params.freelancerName || '[Your Name]'}
   - Format "body" with real newline paragraph breaks (\\n\\n between sections and \\n- for bullet items) so it reads cleanly, never as one flat block of text.
   NEVER return an empty or one-line body.`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      businessSummary: {
        type: Type.STRING,
        description: '2-sentence summary of the target business, place/location, and current online presence.',
      },
      gapsIdentified: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '3 to 5 specific gaps or improvement areas found from the provided business details.',
      },
      whatWeCanProvide: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '3 to 5 concrete deliverables the freelancer can provide to solve the identified gaps.',
      },
      pitchAngle: {
        type: Type.STRING,
        description: 'Core 1-sentence strategic angle connecting the gap to the freelancer service.',
      },
      subject: {
        type: Type.STRING,
        description: 'Tailored outreach subject line.',
      },
      body: {
        type: Type.STRING,
        description: 'Full, ready-to-send outreach message body with proper \\n\\n paragraph breaks. Must NEVER be empty.',
      },
    },
    required: ['businessSummary', 'gapsIdentified', 'whatWeCanProvide', 'pitchAngle', 'subject', 'body'],
  };

  try {
    let parsed: Record<string, any> = {};
    let extractedBody = '';

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await generateWithTransientRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents:
            attempt === 0
              ? prompt
              : `${prompt}\n\nCRITICAL REMINDER: Previous response had an incomplete message body. You MUST write a complete, multi-paragraph, ready-to-send outreach message in the "body" field (minimum 60 words).`,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        })
      );

      parsed = parseGeminiJson<Record<string, any>>(response.text, {});
      extractedBody = String(
        parsed.body || parsed.messageBody || parsed.message || parsed.pitch || ''
      ).trim();

      if (extractedBody.length >= 25) {
        break;
      }
    }

    if (extractedBody.length < 25) {
      throw new Error('Gemini returned an empty pitch message body. Please try again.');
    }

    const gapsIdentified = Array.isArray(parsed.gapsIdentified)
      ? parsed.gapsIdentified.map((g: unknown) => String(g).trim()).filter(Boolean)
      : [];
    const whatWeCanProvide = Array.isArray(parsed.whatWeCanProvide)
      ? parsed.whatWeCanProvide.map((w: unknown) => String(w).trim()).filter(Boolean)
      : [];

    const result: PitchGenerationResult = {
      subject: String(parsed.subject || '').trim() || `Growth idea for ${params.targetName}`,
      body: extractedBody,
      businessSummary:
        String(parsed.businessSummary || '').trim() ||
        `${params.targetName}${details.location ? ` in ${details.location}` : ''} evaluated for ${params.service}.`,
      gapsIdentified,
      whatWeCanProvide,
      pitchAngle:
        String(parsed.pitchAngle || '').trim() ||
        `Bridging visible digital gaps with tailored ${params.service}.`,
    };

    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'generatePitchWithGemini' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'pitch',
      target: `${params.targetName} (${params.channel})`,
      confidenceScore: 92,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini pitch generation failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'generatePitchWithGemini' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'pitch',
      target: `${params.targetName} (${params.channel})`,
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}

// ============================================================================
// SCHOLARSHIP AI OPPORTUNITY ENGINE
// ============================================================================

export async function parseScholarshipNaturalLanguageQuery(
  naturalQuery: string,
  studentProfile?: Partial<StudentProfile> | null
): Promise<{
  country: string;
  state: string;
  educationLevel: string;
  course: string;
  subject: string;
  fundingType: string;
  category: string;
  targetedQuery: string;
  intentExplanation: string;
}> {
  if (!isProviderEnabled('gemini')) {
    return {
      country: studentProfile?.country || 'India',
      state: studentProfile?.state || 'All',
      educationLevel: studentProfile?.educationLevel || 'All',
      course: studentProfile?.course || '',
      subject: studentProfile?.specialization || '',
      fundingType: 'All',
      category: 'All',
      targetedQuery: naturalQuery,
      intentExplanation: 'Direct search query parsed without AI expansion.',
    };
  }
  const ai = getGeminiClient();

  const prompt = `Convert this natural-language scholarship search query into structured search parameters and a targeted Google Search query for official scholarship portals.
User Query: "${naturalQuery}"
Optional Student Profile Context: ${studentProfile ? JSON.stringify(studentProfile) : 'None provided'}
Rules:
- Never assume fields that aren't implied. Default country to "India" only if India/Indian/Rajasthan is mentioned or in studentProfile.
- Produce a clean targetedQuery suitable for Google Search (e.g. "MCA cybersecurity scholarships India official portal").`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            country: { type: Type.STRING },
            state: { type: Type.STRING },
            educationLevel: { type: Type.STRING },
            course: { type: Type.STRING },
            subject: { type: Type.STRING },
            fundingType: { type: Type.STRING },
            category: { type: Type.STRING },
            targetedQuery: { type: Type.STRING },
            intentExplanation: { type: Type.STRING },
          },
        },
      },
    });
    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'scholarship_nlq' });
    const p = JSON.parse((response.text ?? '{}').trim());
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'scholarship_nlq',
      target: naturalQuery.slice(0, 80),
      confidenceScore: 90,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return {
      country: p.country || studentProfile?.country || 'India',
      state: p.state || 'All',
      educationLevel: p.educationLevel || 'All',
      course: p.course || '',
      subject: p.subject || '',
      fundingType: p.fundingType || 'All',
      category: p.category || 'All',
      targetedQuery: p.targetedQuery || naturalQuery,
      intentExplanation: p.intentExplanation || 'Structured scholarship search parameters extracted from your query.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'NLQ parsing failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'scholarship_nlq' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'scholarship_nlq',
      target: naturalQuery.slice(0, 80),
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    return {
      country: studentProfile?.country || 'India',
      state: studentProfile?.state || 'All',
      educationLevel: studentProfile?.educationLevel || 'All',
      course: '',
      subject: '',
      fundingType: 'All',
      category: 'All',
      targetedQuery: naturalQuery,
      intentExplanation: 'Fallback direct query search.',
    };
  }
}

export async function extractScholarshipFromPageText(params: {
  url: string;
  pageTitle: string;
  pageText: string;
  sourceType: ScholarshipSourceType;
  countryHint?: string;
  stateHint?: string;
}): Promise<Partial<ScholarshipRecord>> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();

  const prompt = `Extract verified scholarship information ONLY from the fetched webpage text below.
CRITICAL TRUTHFULNESS RULES:
- NEVER invent scholarship amounts, currency, deadlines, eligibility rules, or application URLs.
- If a field is NOT explicitly stated on this page, set it to "Not specified" (or empty array [] for lists).
- List exact factual quotes or bullet points found on the page in verifiedFacts.
- Official URL: ${params.url}
- Page Title: ${params.pageTitle}
- Source Type: ${params.sourceType}

Page Text:
${params.pageText.slice(0, 7500)}
`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            provider: { type: Type.STRING },
            description: { type: Type.STRING },
            category: {
              type: Type.STRING,
              enum: [
                'Government',
                'Private',
                'University',
                'International',
                'Fellowship & Grant',
                'Research',
                'Merit-based',
                'Need-based',
                'Minority & Category',
              ],
            },
            country: { type: Type.STRING },
            state: { type: Type.STRING },
            eligibleLocations: { type: Type.ARRAY, items: { type: Type.STRING } },
            educationLevels: { type: Type.ARRAY, items: { type: Type.STRING } },
            degrees: { type: Type.ARRAY, items: { type: Type.STRING } },
            courses: { type: Type.ARRAY, items: { type: Type.STRING } },
            subjects: { type: Type.ARRAY, items: { type: Type.STRING } },
            academicRequirements: { type: Type.STRING },
            financialRequirements: { type: Type.STRING },
            otherEligibilityCriteria: { type: Type.STRING },
            amount: { type: Type.STRING },
            currency: { type: Type.STRING },
            fundingType: {
              type: Type.STRING,
              enum: ['Full Funding', 'Partial Funding', 'Tuition Waiver', 'Stipend / Grant', 'Not specified'],
            },
            benefits: { type: Type.ARRAY, items: { type: Type.STRING } },
            startDate: { type: Type.STRING },
            deadline: { type: Type.STRING },
            requiredDocuments: { type: Type.ARRAY, items: { type: Type.STRING } },
            applicationInstructions: { type: Type.STRING },
            status: { type: Type.STRING, enum: ['Open', 'Upcoming', 'Closed', 'Expired'] },
            verifiedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
      },
    });
    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'scholarship_extract' });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'scholarship_extract',
      target: parsed.title || params.pageTitle || params.url,
      confidenceScore: 85,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return parsed;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Scholarship extraction failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'scholarship_extract' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'scholarship_extract',
      target: params.url,
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}

export async function evaluateScholarshipEligibility(
  studentProfile: Partial<StudentProfile>,
  scholarship: Partial<ScholarshipRecord>
): Promise<ScholarshipEligibilityResult> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();

  const prompt = `Evaluate a student's eligibility against a scholarship strictly using the provided profile and scholarship facts.

STRICT RULES:
1. Verdict MUST be one of: "Eligible", "Potentially Eligible", "Not Eligible", "Insufficient Information".
2. If critical scholarship criteria or student facts (such as income range or academic percentage when required) are missing or "Not specified", return "Potentially Eligible" or "Insufficient Information" — NEVER infer sensitive conditions without evidence.
3. NEVER guarantee selection.
4. Explain scoreBreakdown honestly across 4 factors totaling up to 100 points:
   - Education Level & Degree Fit (max 30)
   - Course & Subject Fit (max 25)
   - Location & Domicile Fit (max 25)
   - Academic & Financial Criteria Fit (max 20)

Student Profile:
${JSON.stringify(studentProfile)}

Scholarship Record:
${JSON.stringify({
  id: scholarship.id,
  title: scholarship.title,
  provider: scholarship.provider,
  country: scholarship.country,
  state: scholarship.state,
  eligibleLocations: scholarship.eligibleLocations,
  educationLevels: scholarship.educationLevels,
  degrees: scholarship.degrees,
  courses: scholarship.courses,
  subjects: scholarship.subjects,
  academicRequirements: scholarship.academicRequirements,
  financialRequirements: scholarship.financialRequirements,
  otherEligibilityCriteria: scholarship.otherEligibilityCriteria,
  requiredDocuments: scholarship.requiredDocuments,
  officialApplicationUrl: scholarship.officialApplicationUrl,
  sourceUrl: scholarship.sourceUrl,
})}
`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            verdict: {
              type: Type.STRING,
              enum: ['Eligible', 'Potentially Eligible', 'Not Eligible', 'Insufficient Information'],
            },
            matchScore: { type: Type.NUMBER },
            scoreBreakdown: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  factor: { type: Type.STRING },
                  points: { type: Type.NUMBER },
                  maxPoints: { type: Type.NUMBER },
                  evidence: { type: Type.STRING },
                },
              },
            },
            matchingCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
            unmatchedCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
            missingInformation: { type: Type.ARRAY, items: { type: Type.STRING } },
            importantConditions: { type: Type.ARRAY, items: { type: Type.STRING } },
            requiredDocuments: { type: Type.ARRAY, items: { type: Type.STRING } },
            reason: { type: Type.STRING },
          },
        },
      },
    });

    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'scholarship_eligibility' });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    const result: ScholarshipEligibilityResult = {
      scholarshipId: scholarship.id || 'unknown',
      scholarshipTitle: scholarship.title || 'Scholarship',
      verdict: parsed.verdict || 'Insufficient Information',
      matchScore: Math.min(100, Math.max(0, Number(parsed.matchScore) || 50)),
      scoreBreakdown: Array.isArray(parsed.scoreBreakdown) ? parsed.scoreBreakdown : [],
      matchingCriteria: Array.isArray(parsed.matchingCriteria) ? parsed.matchingCriteria : [],
      unmatchedCriteria: Array.isArray(parsed.unmatchedCriteria) ? parsed.unmatchedCriteria : [],
      missingInformation: Array.isArray(parsed.missingInformation) ? parsed.missingInformation : [],
      importantConditions: Array.isArray(parsed.importantConditions) ? parsed.importantConditions : [],
      requiredDocuments:
        Array.isArray(parsed.requiredDocuments) && parsed.requiredDocuments.length > 0
          ? parsed.requiredDocuments
          : scholarship.requiredDocuments || [],
      reason: parsed.reason || 'Eligibility assessed based on available profile and scholarship criteria.',
      officialSourceReference: scholarship.officialApplicationUrl || scholarship.sourceUrl || 'Not specified',
      disclaimer:
        'AI-assisted assessment only — not an official eligibility decision or guarantee of scholarship selection. Confirm final rules on the official provider portal.',
    };

    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'scholarship_eligibility',
      target: result.scholarshipTitle,
      confidenceScore: result.matchScore,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Scholarship eligibility check failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'scholarship_eligibility' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'scholarship_eligibility',
      target: scholarship.title || 'Scholarship',
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}

// ============================================================================
// JOB MATCHING & APPLICATION DRAFTING ENGINE
// ============================================================================

export async function matchJobToFreelancer(
  profile: Partial<FreelancerProfile>,
  job: Partial<JobListing>
): Promise<JobMatchAnalysis> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();

  const prompt = `Compare this freelancer/candidate profile against the real job listing below.
STRICT RULES:
- Base skill match, experience match, location compatibility, and employment type compatibility strictly on the supplied JSON.
- Do NOT fabricate skills the candidate does not list.

Candidate Profile:
${JSON.stringify({
  headline: profile.headline,
  skills: profile.skills,
  services: profile.services,
  experienceLevel: profile.experienceLevel,
  country: profile.country,
  city: profile.city,
  workPreference: profile.workPreference,
})}

Job Listing:
${JSON.stringify({
  title: job.title,
  company: job.company,
  description: (job.description || '').slice(0, 2200),
  requirements: job.requirements,
  skills: job.skills,
  location: job.location,
  employmentType: job.employmentType,
  workMode: job.workMode,
  experienceLevel: job.experienceLevel,
})}
`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            overallScore: { type: Type.NUMBER },
            skillMatchScore: { type: Type.NUMBER },
            experienceMatchScore: { type: Type.NUMBER },
            locationCompatibility: { type: Type.STRING },
            employmentTypeCompatibility: { type: Type.STRING },
            matchingSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
            missingSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
            reasonsForRecommendation: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
        },
      },
    });
    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'job_match' });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    const result: JobMatchAnalysis = {
      jobId: job.id || 'unknown',
      overallScore: Math.min(100, Math.max(0, Number(parsed.overallScore) || 60)),
      skillMatchScore: Math.min(100, Math.max(0, Number(parsed.skillMatchScore) || 60)),
      experienceMatchScore: Math.min(100, Math.max(0, Number(parsed.experienceMatchScore) || 65)),
      locationCompatibility: parsed.locationCompatibility || 'Check job location vs preference',
      employmentTypeCompatibility: parsed.employmentTypeCompatibility || 'Check schedule type',
      matchingSkills: Array.isArray(parsed.matchingSkills) ? parsed.matchingSkills : [],
      missingSkills: Array.isArray(parsed.missingSkills) ? parsed.missingSkills : [],
      reasonsForRecommendation: Array.isArray(parsed.reasonsForRecommendation) ? parsed.reasonsForRecommendation : [],
      disclaimer: 'AI match insight based on listed profile skills and job description.',
    };
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'job_match',
      target: job.title || 'Job Listing',
      confidenceScore: result.overallScore,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Job matching failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'job_match' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'job_match',
      target: job.title || 'Job Listing',
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}

export async function generateJobApplicationDraft(
  profile: Partial<FreelancerProfile>,
  job: Partial<JobListing>,
  format: 'Cover Letter' | 'Freelance Proposal' | 'Recruiter Message'
): Promise<{ subject: string; body: string }> {
  if (!isProviderEnabled('gemini')) {
    throw new Error('Gemini AI provider is disabled by admin.');
  }
  const ai = getGeminiClient();

  const prompt = `Draft a tailored ${format} for the job listing below using ONLY the candidate's real profile details.
CRITICAL TRUTHFULNESS RULES:
- NEVER fabricate prior companies, fake metrics, years of experience, or nonexistent portfolio projects.
- Reference only skills, services, and portfolio links explicitly listed in the candidate profile below.

Candidate Profile:
${JSON.stringify({
  fullName: profile.fullName,
  headline: profile.headline,
  description: profile.description,
  skills: profile.skills,
  services: profile.services,
  experienceLevel: profile.experienceLevel,
  portfolioLinks: profile.portfolioLinks,
})}

Job Listing:
${JSON.stringify({
  title: job.title,
  company: job.company,
  description: (job.description || '').slice(0, 2200),
  employmentType: job.employmentType,
  workMode: job.workMode,
})}
`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subject: { type: Type.STRING },
            body: { type: Type.STRING },
          },
        },
      },
    });
    recordProviderUsage('gemini', true, 1, undefined, { endpoint: 'job_draft' });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'job_draft',
      target: `${job.title || 'Job'} (${format})`,
      confidenceScore: 88,
      success: true,
      timestamp: new Date().toISOString(),
    });
    return {
      subject: parsed.subject || `Application: ${job.title || 'Role'}`,
      body: parsed.body || '',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Job draft generation failed';
    recordProviderUsage('gemini', false, 0, msg, { endpoint: 'job_draft' });
    pushTelemetry({
      id: `ai_${Date.now()}`,
      task: 'job_draft',
      target: job.title || 'Job',
      success: false,
      error: msg,
      timestamp: new Date().toISOString(),
    });
    throw err;
  }
}
