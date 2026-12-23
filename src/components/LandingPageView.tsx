import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  Sparkles,
  Lock,
  ArrowRight,
  CheckCircle2,
  MessageSquare,
  Calendar,
  Mail,
  Bot,
  PhoneCall,
  Layers,
  Check,
  ExternalLink,
  AlertCircle,
  X,
  Tag,
  ChevronDown,
  Calculator,
  SlidersHorizontal,
  Globe,
  Search,
  Users,
  Compass,
  Play,
  Megaphone,
  Share2,
} from 'lucide-react';
import villaSolarisImg from '../assets/images/listing_villa_solaris_1794639287799.jpg';
import mercerPenthouseImg from '../assets/images/listing_mercer_penthouse_1794639289255.jpg';
import pacificBluffImg from '../assets/images/listing_pacific_bluff_1794639289498.jpg';
import beaconTownhouseImg from '../assets/images/listing_beacon_townhouse_1794639290786.jpg';
import { supabase } from '../supabaseClient.js';
import { saveDiscoveryToSupabaseUser } from '../services/supabaseCrmService';
import { safeReadJsonResponse } from '../services/nangoClient';

export interface ClientPermissions {
  assistantAndCalls: boolean;
  channelsAndIntake: boolean;
  leadsCrm: boolean;
  properties: boolean;
  aiBuyerCalls: boolean;
  humanAgents: boolean;
  performance: boolean;
  canEditLeads: boolean;
  canEditProperties: boolean;
  canManageAiEmployees: boolean;
  canManageHumanAgents: boolean;
  canManageChannels: boolean;
  canConfigureAiKey: boolean;
  canExportData: boolean;
}

export interface ActiveLicenseSession {
  tenantId?: string;
  supabaseUserId?: string;
  role: 'ADMIN' | 'CLIENT';
  agencyName: string;
  clientName: string;
  clientEmail: string;
  licenseKey: string;
  planTier: string;
  token?: string;
  permissions?: ClientPermissions;
}

interface LandingPageViewProps {
  onUnlockSuccess: (session: ActiveLicenseSession) => void;
  portalSettings?: {
    brandName: string;
    tagline: string;
    whatsappNumber: string;
    calendlyUrl: string;
    notificationEmail: string;
    backendUrl: string;
  };
  onEnquirySubmitted?: (syncedLead?: any) => void;
}

type PlanTierOption = 'Starter' | 'Growth' | 'Enterprise';
type BillingCycleOption = 'Monthly' | 'Annual';

interface PricingPlanSpec {
  tier: PlanTierOption;
  audience: string;
  monthlyPrice: number;
  annualMonthlyPrice: number;
  agentLimit: string;
  channelsSummary: string;
  featured?: boolean;
  ctaLabel: string;
  highlights: string[];
}

const PRICING_PLANS: PricingPlanSpec[] = [
  {
    tier: 'Starter',
    audience: 'For solo top-producers & boutique teams',
    monthlyPrice: 299,
    annualMonthlyPrice: 249,
    agentLimit: 'Up to 5 field agents',
    channelsSummary: 'Website Form, WhatsApp QR & Email Sync',
    ctaLabel: 'Choose Starter',
    highlights: [
      'Shareable buyer intake form with instant matching',
      'WhatsApp QR pairing & Universal Email / Gmail sync',
      'AI lead scoring rules, custom tags & spam filtering',
      'Direct .ics tour dispatch to field agents (no agent logins)',
      'Dedicated private brokerage CRM & property catalog',
    ],
  },
  {
    tier: 'Growth',
    audience: 'For scaling multi-agent brokerages',
    monthlyPrice: 699,
    annualMonthlyPrice: 579,
    agentLimit: 'Up to 20 field agents',
    channelsSummary: 'Full 24/7 Omnichannel Autopilot + Voice AI',
    featured: true,
    ctaLabel: 'Deploy Growth',
    highlights: [
      'Everything in Starter, plus 24/7 background Autopilot',
      'Instagram DMs, Reel comments, Facebook Messenger & Lead Ads',
      'AI Buyer Voice Qualification & negotiation calls with floor guardrails',
      'Custom scoring rules, Hot/Warm thresholds & tag triggers',
      'Google Calendar conflict guard & executive sentiment briefings',
    ],
  },
  {
    tier: 'Enterprise',
    audience: 'For regional offices & luxury franchises',
    monthlyPrice: 1490,
    annualMonthlyPrice: 1240,
    agentLimit: 'Unlimited field agents & seats',
    channelsSummary: 'Custom Rights, Multi-Office Governance & SLA',
    ctaLabel: 'Request Enterprise',
    highlights: [
      'Everything in Growth with unlimited field agents',
      'Granular module & editing rights per brokerage workspace',
      'White-glove SMTP, Resend, Meta & telephony setup',
      'Custom AI model & prompt governance across teams',
      'Priority engineering onboarding & dedicated support line',
    ],
  },
];

interface SampleLeadScenario {
  id: string;
  label: string;
  channel: string;
  buyerName: string;
  budget: string;
  timeline: string;
  hasPhoneAndEmail: boolean;
  inquiryText: string;
}

const SAMPLE_SCENARIOS: SampleLeadScenario[] = [
  {
    id: 'cash_villa',
    label: 'Cash Villa Buyer',
    channel: 'Website Lead Form',
    buyerName: 'Jonathan Pierce',
    budget: '$4,200,000',
    timeline: 'Immediate',
    hasPhoneAndEmail: true,
    inquiryText:
      'Cash buyer pre-approved and relocating this month. Looking for a 4-bed Beverly Hills architectural villa for private tour this week.',
  },
  {
    id: 'ig_penthouse',
    label: 'Instagram Penthouse DM',
    channel: 'Instagram DM',
    buyerName: 'Camilla Laurent',
    budget: '$8,900,000',
    timeline: 'Within 30 Days',
    hasPhoneAndEmail: false,
    inquiryText:
      'Saw The Mercer Penthouse on Reels. Is it available for a private viewing Friday? Investment portfolio acquisition.',
  },
  {
    id: 'promo_email',
    label: 'Vendor / Newsletter',
    channel: 'Gmail Inbox',
    buyerName: 'Metro Ad Network',
    budget: 'N/A',
    timeline: 'N/A',
    hasPhoneAndEmail: false,
    inquiryText:
      '20% off weekly real estate SEO packages! Unsubscribe here to stop receiving promotional marketing offers.',
  },
];

const BROKER_FAQS = [
  {
    q: 'Do my field agents need to log into another CRM or learn new software?',
    a: 'No. Only the brokerage owner or ops manager signs into the command center. Whenever the AI books a tour, it checks the Master Schedule for conflicts and emails an RFC 5545 (.ics) calendar invite straight to the assigned agent’s phone.',
  },
  {
    q: 'Will the AI reply to personal emails, newsletters, or vendor spam?',
    a: 'No. Every incoming email, WhatsApp message, Instagram comment, and Facebook message first runs through the AI classifier to separate genuine buyer inquiries (LEAD) from daily conversations (NORMAL) and marketing blasts (PROMOTIONAL). Only real leads enter your pipeline.',
  },
  {
    q: 'How fast can we connect WhatsApp Business without waiting weeks for Meta verification?',
    a: 'You can link an existing WhatsApp Business number in under 30 seconds using a WhatsApp Web QR code or 8-digit phone pairing code, or connect the official WhatsApp Cloud API webhook when ready.',
  },
  {
    q: 'Is our brokerage database completely isolated from other real estate agencies?',
    a: 'Yes. Every approved client account runs inside an isolated tenant workspace, keeping listings, buyer leads, channel credentials, scoring rules, and call transcripts strictly separated.',
  },
  {
    q: 'Can we customize how AI qualifies and tags buyers for our specific market?',
    a: 'Yes. Inside Channels & Intake you can adjust the Base Score, Hot/Warm thresholds, custom AI qualification criteria, point-based scoring rules (budget floor, timeline, cash/pre-approval), and automatic buyer tags.',
  },
];

const DISCOVERY_SOURCE_OPTIONS: Array<{
  id: string;
  label: string;
  hint: string;
}> = [
  {
    id: 'AI / LLM (ChatGPT, Perplexity, Claude)',
    label: 'AI / LLM',
    hint: 'ChatGPT, Perplexity, Claude, Gemini',
  },
  {
    id: 'Instagram',
    label: 'Instagram',
    hint: 'Reels, profile or DM outreach',
  },
  {
    id: 'Paid Ad (Meta / Google)',
    label: 'Paid Ad',
    hint: 'Instagram, Facebook or Google Ads',
  },
  {
    id: 'Google Search',
    label: 'Google Search',
    hint: 'Organic search or article',
  },
  {
    id: 'YouTube',
    label: 'YouTube',
    hint: 'Video walkthrough or channel',
  },
  {
    id: 'LinkedIn',
    label: 'LinkedIn',
    hint: 'Feed post or connection',
  },
  {
    id: 'Friend / Referral',
    label: 'Referral',
    hint: 'Recommended by a broker or partner',
  },
  {
    id: 'Other',
    label: 'Other',
    hint: 'Podcast, event, newsletter, etc.',
  },
];

function parseBudgetQuick(raw: string): number {
  const s = raw.toLowerCase().trim();
  if (!s) return 0;
  const m = s.match(/([\d.,]+)\s*m\b/);
  if (m) return (parseFloat(m[1].replace(/,/g, '')) || 0) * 1_000_000;
  const k = s.match(/([\d.,]+)\s*k\b/);
  if (k) return (parseFloat(k[1].replace(/,/g, '')) || 0) * 1_000;
  return parseFloat(s.replace(/[^\d.]/g, '')) || 0;
}

export const LandingPageView: React.FC<LandingPageViewProps> = ({
  onUnlockSuccess,
  portalSettings,
  onEnquirySubmitted,
}) => {
  const [activeShowcaseTab, setActiveShowcaseTab] = useState<
    'workforce' | 'live_scorer' | 'agent_dispatch' | 'funnel'
  >('workforce');
  const [showLicenseModal, setShowLicenseModal] = useState<boolean>(
    () =>
      typeof window !== 'undefined' &&
      (window.location.pathname === '/login' ||
        window.location.pathname === '/signup')
  );

  // Auth Modal State: Sign In -> Discovery Survey -> Dashboard (or Book Free Demo if Locked);
  // Sign Up -> Immediately Locked & Book a Free Demo Call (Calendly)
  const [authMode, setAuthMode] = useState<
    'signin' | 'signup' | 'discovery_survey' | 'book_demo'
  >(() =>
    typeof window !== 'undefined' && window.location.pathname === '/signup'
      ? 'signup'
      : 'signin'
  );
  const [pendingAuthPayload, setPendingAuthPayload] = useState<{
    userId: string;
    email: string;
    agencyName?: string;
    clientName?: string;
    accessToken: string;
    unlockedSession: ActiveLicenseSession | null;
    locked: boolean;
  } | null>(null);
  const [authNameInput, setAuthNameInput] = useState('');
  const [authAgencyInput, setAuthAgencyInput] = useState('');
  const [authEmailInput, setAuthEmailInput] = useState('');
  const [authPasswordInput, setAuthPasswordInput] = useState('');
  const [selectedDiscoverySource, setSelectedDiscoverySource] = useState('');
  const [discoveryDetailInput, setDiscoveryDetailInput] = useState('');
  const [isSavingDiscovery, setIsSavingDiscovery] = useState(false);
  const [authInfoMessage, setAuthInfoMessage] = useState<string | null>(null);
  const [pendingConfirmationEmail, setPendingConfirmationEmail] = useState<
    string | null
  >(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isVerifyingLicense, setIsVerifyingLicense] = useState(false);

  // Sync /login and /signup routes (including redirects from protected private pages)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncAuthRoute = () => {
      const path = window.location.pathname.toLowerCase();
      if (path === '/login') {
        setAuthMode('signin');
        setShowLicenseModal(true);
      } else if (path === '/signup') {
        setAuthMode('signup');
        setShowLicenseModal(true);
      }
    };
    syncAuthRoute();
    window.addEventListener('popstate', syncAuthRoute);
    return () => window.removeEventListener('popstate', syncAuthRoute);
  }, []);

  // Thank You Page & Redirect State after Meeting Scheduled
  const [showThankYouPage, setShowThankYouPage] = useState<boolean>(
    () =>
      typeof window !== 'undefined' &&
      window.location.pathname === '/thank-you'
  );
  const [thankYouDetails, setThankYouDetails] = useState<{
    email?: string;
    slotLabel?: string;
    source?: 'calendly' | 'strategy_call';
  } | null>(null);
  const [redirectCountdown, setRedirectCountdown] = useState<number>(5);

  const returnToWebsite = () => {
    setShowThankYouPage(false);
    setShowLicenseModal(false);
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== '/') {
        window.history.pushState({}, '', '/');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const triggerThankYouPage = (details?: {
    email?: string;
    slotLabel?: string;
    source?: 'calendly' | 'strategy_call';
  }) => {
    setThankYouDetails(details || null);
    setShowLicenseModal(false);
    setRedirectCountdown(5);
    setShowThankYouPage(true);
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== '/thank-you') {
        window.history.pushState({}, '', '/thank-you');
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  // Detect return from Supabase email verification link (?code=... or #access_token=...&type=signup)
  // and keep unapproved users locked on the demo/survey flow instead of auto-entering the dashboard.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rawParams = `${window.location.search}${window.location.hash}`;
    const isVerificationCallback =
      /type=(signup|email|magiclink)/i.test(rawParams) ||
      /[?&]code=/.test(window.location.search);
    if (!isVerificationCallback) return;

    let cancelled = false;
    const inspectVerifiedSession = async (accessToken: string, userId: string, userEmail: string) => {
      if (cancelled) return;
      try {
        const checkResp = await fetch('/api/auth/check-email-activation', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({}),
        });
        const checkData = await safeReadJsonResponse<any>(
          checkResp,
          'Unable to verify account status.'
        );
        if (cancelled) return;

        window.history.replaceState({}, '', '/');
        setPendingConfirmationEmail(null);

        if (
          checkResp.ok &&
          checkData.ok &&
          (checkData.isAdmin || checkData.session?.role === 'ADMIN') &&
          checkData.activated &&
          checkData.session
        ) {
          onUnlockSuccess({
            ...checkData.session,
            supabaseUserId: userId,
            token: checkData.token,
          });
          return;
        }

        const unlockedSession: ActiveLicenseSession | null =
          checkResp.ok && checkData.ok && checkData.activated && checkData.session
            ? {
                ...checkData.session,
                supabaseUserId: userId,
                token: checkData.token,
              }
            : null;

        setPendingAuthPayload({
          userId,
          email: userEmail,
          agencyName: checkData?.agencyName || checkData?.session?.agencyName || '',
          clientName: checkData?.clientName || checkData?.session?.clientName || '',
          accessToken,
          unlockedSession,
          locked: !unlockedSession,
        });
        setShowLicenseModal(true);

        if (!checkData?.discoverySource) {
          setSelectedDiscoverySource('');
          setDiscoveryDetailInput('');
          setAuthMode('discovery_survey');
          setAuthInfoMessage(
            'Email confirmed! Please answer one quick question before continuing.'
          );
          return;
        }

        if (unlockedSession) {
          onUnlockSuccess(unlockedSession);
          return;
        }

        setAuthMode('book_demo');
        setAuthInfoMessage(
          'Email confirmed! Your dashboard stays locked until you book a free demo call and our team unlocks your workspace.'
        );
      } catch {
        window.history.replaceState({}, '', '/');
      }
    };

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.access_token && session.user) {
        void inspectVerifiedSession(
          session.access_token,
          session.user.id,
          session.user.email || ''
        );
      }
    });

    supabase.auth.getSession().then(({ data }) => {
      if (data?.session?.access_token && data.session.user) {
        void inspectVerifiedSession(
          data.session.access_token,
          data.session.user.id,
          data.session.user.email || ''
        );
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  // Interactive Live AI Lead Scorer Demo State
  const [demoScenarioId, setDemoScenarioId] = useState<string>('cash_villa');
  const [demoBudget, setDemoBudget] = useState('$4,200,000');
  const [demoTimeline, setDemoTimeline] = useState('Immediate');
  const [demoHasContact, setDemoHasContact] = useState(true);
  const [demoText, setDemoText] = useState(SAMPLE_SCENARIOS[0].inquiryText);

  // Commission Recovery ROI Calculator State
  const [roiMonthlyLeads, setRoiMonthlyLeads] = useState<number>(180);
  const [roiAvgCommission, setRoiAvgCommission] = useState<number>(18500);
  const [roiDelayTier, setRoiDelayTier] = useState<
    '15_60m' | '1_4h' | 'next_day'
  >('1_4h');

  // Licensing Plan & Billing Selection State
  const [billingCycle, setBillingCycle] =
    useState<BillingCycleOption>('Annual');
  const [selectedPlan, setSelectedPlan] = useState<PlanTierOption>('Growth');

  // FAQ Accordion State
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  // B2B Enquiry Form State
  const [agencyName, setAgencyName] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [teamSize, setTeamSize] = useState('6-15 Agents');
  const [monthlyLeads, setMonthlyLeads] = useState('100-500 Leads/mo');
  const [message, setMessage] = useState('');
  const [isSubmittingEnquiry, setIsSubmittingEnquiry] = useState(false);
  const [enquirySuccess, setEnquirySuccess] = useState<{
    enquiryId?: string;
    whatsappNumber: string;
    calendlyUrl: string;
    notificationEmail?: string;
    emailAlertStatus?: string;
  } | null>(null);
  const [enquiryError, setEnquiryError] = useState<string | null>(null);

  // Built-in Strategy Call Slot Booking State (Real Backend Booking)
  const tomorrowIsoDate = new Date(Date.now() + 86400000)
    .toISOString()
    .slice(0, 10);
  const [callDateStr, setCallDateStr] = useState(tomorrowIsoDate);
  const [callTimeSlot, setCallTimeSlot] = useState('11:00 AM');
  const [isBookingCall, setIsBookingCall] = useState(false);
  const [bookedCallConfirmed, setBookedCallConfirmed] = useState<string | null>(
    null
  );

  // Listen for Calendly inline embed 'calendly.event_scheduled' events
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleCalendlyMessage = (event: MessageEvent) => {
      if (!event.origin) return;
      try {
        const originUrl = new URL(event.origin);
        const isCalendlyOrigin =
          originUrl.protocol === 'https:' &&
          (originUrl.hostname === 'calendly.com' ||
            originUrl.hostname.endsWith('.calendly.com'));
        if (!isCalendlyOrigin) return;
      } catch {
        return;
      }

      if (event.data && event.data.event === 'calendly.event_scheduled') {
        triggerThankYouPage({
          email:
            pendingAuthPayload?.email ||
            authEmailInput.trim() ||
            email.trim() ||
            undefined,
          source: 'calendly',
        });
      }
    };

    window.addEventListener('message', handleCalendlyMessage);
    return () => window.removeEventListener('message', handleCalendlyMessage);
  }, [pendingAuthPayload?.email, authEmailInput, email]);

  // Countdown & auto-redirect from Thank You page back to website ("/")
  useEffect(() => {
    if (!showThankYouPage) return;
    if (redirectCountdown <= 0) {
      returnToWebsite();
      return;
    }
    const timer = window.setTimeout(() => {
      setRedirectCountdown((prev) => prev - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [showThankYouPage, redirectCountdown]);

  const brandName = portalSettings?.brandName || 'Estate Flow Ai';
  const whatsappNumber = portalSettings?.whatsappNumber || '';
  const calendlyUrl =
    portalSettings?.calendlyUrl ||
    'https://calendly.com/4762mayankjaiswal/30min';

  // Live Scorer Evaluation (mirrors /server/leadQualificationRules.ts defaults)
  const liveScoreOutput = useMemo(() => {
    const lower = `${demoBudget} ${demoTimeline} ${demoText}`.toLowerCase();
    const isPromo =
      lower.includes('unsubscribe') ||
      lower.includes('seo package') ||
      lower.includes('20% off') ||
      lower.includes('promotional') ||
      lower.includes('marketing offer');

    if (isPromo) {
      return {
        classification: 'PROMOTIONAL' as const,
        score: 0,
        tier: 'Filtered Out' as const,
        reasons: [
          'Detected promotional/newsletter keywords — skipped CRM & auto-reply',
        ],
        tags: [] as string[],
        draftReply:
          'No reply sent. Message archived out of the buyer pipeline automatically.',
      };
    }

    let score = 45;
    const reasons: string[] = [];
    const tags: string[] = [];
    const amount = parseBudgetQuick(demoBudget);
    if (amount >= 500_000) {
      score += 20;
      reasons.push('Target Budget ($500k+) (+20)');
      tags.push('VIP Budget');
    }
    if (
      /immediate|now|asap|15|30|this month|urgent|this week|friday/.test(
        `${demoTimeline} ${demoText}`.toLowerCase()
      )
    ) {
      score += 15;
      reasons.push('Immediate / 30-Day Timeline (+15)');
      tags.push('Urgent');
    }
    if (demoHasContact) {
      score += 12;
      reasons.push('Verified Phone & Email (+12)');
      tags.push('Verified Contact');
    }
    if (/cash|all-cash|pre-approved|preapproved/.test(lower)) {
      score += 14;
      reasons.push('Cash or Pre-Approved Buyer (+14)');
      tags.push('Cash / Pre-Approved');
    }
    if (/investor|investment|portfolio|roi/.test(lower)) {
      tags.push('Investor');
    }
    if (/browsing|just looking|next year|curious/.test(lower)) {
      score -= 15;
      reasons.push('Just Browsing / Long-Term (-15)');
      tags.push('Nurture');
    }

    const clamped = Math.min(99, Math.max(15, score));
    const tier = clamped >= 80 ? 'Hot' : clamped >= 60 ? 'Warm' : 'Cold';
    return {
      classification: 'LEAD' as const,
      score: clamped,
      tier,
      reasons,
      tags,
      draftReply:
        tier === 'Hot'
          ? `Hi there — thanks for reaching out regarding your ${demoBudget || 'property'} search. Our senior partner has private tour slots open tomorrow at 11:00 AM and 3:00 PM. Which works best to send your calendar invite?`
          : `Thanks for getting in touch! Based on your ${demoTimeline.toLowerCase()} timeline, I have shortlisted matching listings for you—would you like the floorplans sent over on WhatsApp or email?`,
    };
  }, [demoBudget, demoTimeline, demoHasContact, demoText]);

  // ROI Calculator Estimates
  const roiMetrics = useMemo(() => {
    const recoveryRate =
      roiDelayTier === '15_60m'
        ? 0.14
        : roiDelayTier === '1_4h'
        ? 0.24
        : 0.34;
    const rescuedLeadsPerMonth = Math.max(
      2,
      Math.round(roiMonthlyLeads * recoveryRate)
    );
    const extraShowingsPerMonth = Math.max(
      1,
      Math.round(rescuedLeadsPerMonth * 0.28)
    );
    const extraClosingsPerYear = Math.max(
      2,
      Math.round(extraShowingsPerMonth * 12 * 0.14)
    );
    const annualCommissionUplift = extraClosingsPerYear * roiAvgCommission;
    return {
      rescuedLeadsPerMonth,
      extraShowingsPerMonth,
      extraClosingsPerYear,
      annualCommissionUplift,
    };
  }, [roiMonthlyLeads, roiAvgCommission, roiDelayTier]);

  const handleSelectScenario = (scenario: SampleLeadScenario) => {
    setDemoScenarioId(scenario.id);
    setDemoBudget(scenario.budget);
    setDemoTimeline(scenario.timeline);
    setDemoHasContact(scenario.hasPhoneAndEmail);
    setDemoText(scenario.inquiryText);
  };

  const handleChoosePlan = (tier: PlanTierOption) => {
    setSelectedPlan(tier);
    if (tier === 'Starter') {
      setTeamSize('1-5 Agents');
    } else if (tier === 'Growth') {
      setTeamSize('6-15 Agents');
    } else {
      setTeamSize('50+ Enterprise');
    }
    setMessage((prev) =>
      prev.trim()
        ? prev
        : `Interested in deploying the ${tier} (${billingCycle}) plan for our brokerage — WhatsApp + inbox autopilot, custom lead scoring rules, and .ics agent tour dispatch.`
    );
    const el = document.getElementById('send-enquiry');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleDiscoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDiscoverySource) {
      setLoginError('Please select how you heard about us.');
      return;
    }
    setLoginError(null);
    setIsSavingDiscovery(true);

    const payload = pendingAuthPayload;
    try {
      if (payload?.accessToken) {
        const saveResp = await fetch('/api/auth/save-discovery', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${payload.accessToken}`,
          },
          body: JSON.stringify({
            discoverySource: selectedDiscoverySource,
            discoveryDetail: discoveryDetailInput.trim(),
          }),
        });
        const saveData = await safeReadJsonResponse<any>(
          saveResp,
          'Unable to save response.'
        );
        if (!saveResp.ok || !saveData.ok) {
          throw new Error(saveData.error || 'Unable to save response.');
        }

        try {
          await saveDiscoveryToSupabaseUser({
            discoverySource: selectedDiscoverySource,
            discoveryDetail: discoveryDetailInput.trim(),
          });
        } catch {
          // Best-effort Supabase metadata sync (no-op for fallback sessions)
        }
      }

      if (payload?.unlockedSession) {
        onUnlockSuccess(payload.unlockedSession);
        return;
      }

      setAuthMode('book_demo');
      setAuthInfoMessage(
        'Thanks for sharing! Your dashboard is currently locked — book your free demo call on Calendly below and our team will unlock your workspace.'
      );
    } catch (err: any) {
      setLoginError(err?.message || 'Unable to save response.');
    } finally {
      setIsSavingDiscovery(false);
    }
  };

  const handleRefreshAccessStatus = async () => {
    if (!pendingAuthPayload?.accessToken) return;
    setIsVerifyingLicense(true);
    setLoginError(null);
    try {
      const checkResp = await fetch('/api/auth/check-email-activation', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${pendingAuthPayload.accessToken}`,
        },
        body: JSON.stringify({}),
      });
      const checkData = await safeReadJsonResponse<any>(
        checkResp,
        'Unable to verify account status.'
      );
      if (checkData.ok && checkData.activated && checkData.session) {
        onUnlockSuccess({
          ...checkData.session,
          supabaseUserId: pendingAuthPayload.userId,
          token: checkData.token,
        });
        return;
      }
      setAuthInfoMessage(
        'Still awaiting dashboard unlock from Admin. Once your demo call is complete, your account will be unlocked.'
      );
    } catch (err: any) {
      setLoginError(err?.message || 'Unable to check account access.');
    } finally {
      setIsVerifyingLicense(false);
    }
  };

  const handleSupabaseEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setAuthInfoMessage(null);
    setPendingConfirmationEmail(null);

    const cleanEmail = authEmailInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setLoginError('Please enter a valid email address.');
      return;
    }
    if (authPasswordInput.length < 6) {
      setLoginError('Password must be at least 6 characters.');
      return;
    }

    setIsVerifyingLicense(true);

    try {
      if (authMode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password: authPasswordInput,
        });

        if (error) {
          setLoginError(error.message);
          return;
        }

        const derivedAgency =
          authAgencyInput.trim() ||
          cleanEmail.split('@')[1]?.split('.')[0] ||
          'New Brokerage';
        const derivedName =
          authNameInput.trim() || cleanEmail.split('@')[0] || 'Client';

        let fallbackToken = '';
        try {
          const regResp = await fetch('/api/auth/register-signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: cleanEmail,
              password: authPasswordInput,
              agencyName: derivedAgency,
              clientName: derivedName,
            }),
          });
          const regData = await safeReadJsonResponse<any>(
            regResp,
            'Unable to register account.'
          );
          if (!regResp.ok || !regData.ok) {
            setLoginError(regData.error || 'Unable to register account.');
            return;
          }
          fallbackToken = regData.fallbackToken || '';
        } catch {
          // Non-blocking sync
        }

        // Always keep new signups locked — never auto-sign into the dashboard on signup
        if (data.session) {
          await supabase.auth.signOut().catch(() => {});
        }
        try {
          localStorage.removeItem('atelier_license_session_v1');
          localStorage.removeItem('atelier_license_token_v1');
        } catch {
          // ignore
        }

        if (cleanEmail) {
          setEmail((prev) => prev || cleanEmail);
        }
        if (derivedAgency) {
          setAgencyName((prev) => prev || derivedAgency);
        }
        if (derivedName) {
          setContactName((prev) => prev || derivedName);
        }

        // If data.session is null, don't redirect to the dashboard — show email confirmation notice
        if (!data.session) {
          setAuthPasswordInput('');
          setAuthInfoMessage(
            'Check your email and confirm your account before logging in.'
          );
          return;
        }

        // Even if Supabase auto-created a session on signup, keep new clients locked until demo & Admin unlock
        await supabase.auth.signOut().catch(() => {});

        setPendingAuthPayload({
          userId: data.user?.id || '',
          email: data.user?.email || cleanEmail,
          agencyName: derivedAgency,
          clientName: derivedName,
          accessToken: fallbackToken,
          unlockedSession: null,
          locked: true,
        });
        setPendingConfirmationEmail(cleanEmail);
        setAuthMode('book_demo');
        setAuthInfoMessage(
          'Check your email and confirm your account before logging in.'
        );
        return;
      }

      // Sign In mode: authenticate with Supabase Auth
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password: authPasswordInput,
      });

      if (error) {
        setLoginError(error.message);
        return;
      }

      // Only proceed / redirect when a real session exists after login
      if (!data.session || !data.user || !data.session.access_token) {
        setAuthInfoMessage(
          'Check your email and confirm your account before logging in.'
        );
        return;
      }

      const checkResp = await fetch('/api/auth/check-email-activation', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${data.session.access_token}`,
        },
        body: JSON.stringify({}),
      });
      const checkData = await safeReadJsonResponse<any>(
        checkResp,
        'Unable to verify account status.'
      );
      if (!checkResp.ok || !checkData.ok) {
        setLoginError(checkData.error || 'Unable to verify your account status.');
        return;
      }

      // Admin goes straight into Control Center
      if (
        (checkData.isAdmin || checkData.session?.role === 'ADMIN') &&
        checkData.activated &&
        checkData.session
      ) {
        onUnlockSuccess({
          ...checkData.session,
          supabaseUserId: data.user.id,
          token: checkData.token,
        });
        if (typeof window !== 'undefined' && window.location.pathname !== '/') {
          window.history.pushState({}, '', '/');
        }
        return;
      }

      const unlockedSession: ActiveLicenseSession | null =
        checkData.ok && checkData.activated && checkData.session
          ? {
              ...checkData.session,
              supabaseUserId: data.user.id,
              token: checkData.token,
            }
          : null;

      if (!unlockedSession) {
        try {
          localStorage.removeItem('atelier_license_session_v1');
          localStorage.removeItem('atelier_license_token_v1');
        } catch {
          // ignore
        }
      }

      if (cleanEmail) {
        setEmail((prev) => prev || cleanEmail);
      }

      setPendingAuthPayload({
        userId: data.user.id,
        email: data.user.email || cleanEmail,
        agencyName: checkData.agencyName || checkData.session?.agencyName || '',
        clientName: checkData.clientName || checkData.session?.clientName || '',
        accessToken: data.session.access_token,
        unlockedSession,
        locked: !unlockedSession,
      });

      // Ask "How did you find us?" if the client has not answered yet
      if (!checkData.discoverySource) {
        setSelectedDiscoverySource('');
        setDiscoveryDetailInput('');
        setAuthMode('discovery_survey');
        return;
      }

      // Only unlocked clients can enter the dashboard ("/")
      if (unlockedSession) {
        onUnlockSuccess(unlockedSession);
        if (typeof window !== 'undefined' && window.location.pathname !== '/') {
          window.history.pushState({}, '', '/');
        }
        return;
      }

      // Email is confirmed, but dashboard is still locked pending demo & Admin unlock
      setAuthMode('book_demo');
      setAuthInfoMessage(
        checkData.error ||
          'Your email is confirmed, and your dashboard is currently locked. Book your free demo call on Calendly below and our team will unlock your workspace.'
      );
    } catch (err: any) {
      setLoginError(err?.message || 'Unable to authenticate with Supabase.');
    } finally {
      setIsVerifyingLicense(false);
    }
  };

  const handleSubmitEnquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnquiryError(null);
    setIsSubmittingEnquiry(true);
    try {
      const resp = await fetch('/api/public/b2b-enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agencyName,
          contactName,
          email,
          phone,
          teamSize,
          monthlyLeads,
          selectedPlan,
          billingCycle,
          message,
          source: `Public Landing Page — ${selectedPlan} (${billingCycle})`,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setEnquiryError(data.error || 'Could not submit enquiry.');
      } else {
        setEnquirySuccess({
          enquiryId: data.enquiry?.id,
          whatsappNumber: data.whatsappNumber || whatsappNumber || '',
          calendlyUrl: data.calendlyUrl || calendlyUrl || '',
          notificationEmail: data.notificationEmail || 'khushi4762@gmail.com',
          emailAlertStatus: data.emailAlertStatus,
        });
        if (onEnquirySubmitted) onEnquirySubmitted(data.lead);
      }
    } catch (err: any) {
      setEnquiryError(err?.message || 'Network error submitting enquiry.');
    } finally {
      setIsSubmittingEnquiry(false);
    }
  };

  const handleBookStrategyCallSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!callDateStr || !callTimeSlot) return;
    setIsBookingCall(true);
    try {
      const resp = await fetch('/api/public/book-strategy-call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enquiryId: enquirySuccess?.enquiryId,
          agencyName,
          contactName,
          email,
          phone,
          dateStr: callDateStr,
          timeSlot: callTimeSlot,
        }),
      });
      const data = await resp.json();
      if (resp.ok && data.ok) {
        setBookedCallConfirmed(data.slotLabel);
        triggerThankYouPage({
          email: email.trim() || undefined,
          slotLabel: data.slotLabel,
          source: 'strategy_call',
        });
      }
    } finally {
      setIsBookingCall(false);
    }
  };

  const cleanWaDigits = (
    enquirySuccess?.whatsappNumber || whatsappNumber || ''
  ).replace(/[^0-9]/g, '');
  const hasRealCalendlyUrl =
    Boolean(enquirySuccess?.calendlyUrl || calendlyUrl) &&
    (enquirySuccess?.calendlyUrl || calendlyUrl) !== 'https://calendly.com';

  if (showThankYouPage) {
    return (
      <div className="min-h-screen bg-[#FAF9F7] text-zinc-900 antialiased flex flex-col">
        <header className="border-b border-zinc-200/80 bg-[#FAF9F7]/90 backdrop-blur-md">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <button
              type="button"
              onClick={returnToWebsite}
              className="flex items-center gap-2.5 cursor-pointer"
            >
              <span className="w-8 h-8 rounded-lg bg-zinc-950 text-white flex items-center justify-center font-serif font-semibold text-sm">
                EF
              </span>
              <span className="font-serif text-xl font-semibold tracking-tight text-zinc-950">
                {brandName}
              </span>
            </button>
            <button
              type="button"
              onClick={returnToWebsite}
              className="text-xs font-medium text-zinc-700 hover:text-zinc-950 cursor-pointer"
            >
              Back to Website →
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-lg w-full rounded-2xl bg-white border border-zinc-200 shadow-xl p-8 text-center space-y-6">
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-7 h-7" />
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-700">
                Meeting Confirmed
              </div>
              <h1 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 tracking-tight">
                Thank You for Scheduling Your Demo!
              </h1>
              <p className="text-sm text-zinc-600 leading-relaxed">
                {thankYouDetails?.slotLabel
                  ? `Your onboarding call is booked for ${thankYouDetails.slotLabel}. `
                  : 'Your meeting is confirmed on our calendar. '}
                {thankYouDetails?.email
                  ? `We sent the calendar invitation to ${thankYouDetails.email}. `
                  : 'A calendar invitation has been sent to your email. '}
                Once our walkthrough wraps up, our team will unlock your brokerage dashboard.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-xs text-zinc-600">
              Redirecting you back to the website in{' '}
              <span className="font-semibold text-zinc-950">
                {redirectCountdown}s
              </span>
              ...
            </div>

            <button
              type="button"
              onClick={returnToWebsite}
              className="w-full py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-white font-medium text-xs transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
            >
              <span>Return to Website Now</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF9F7] text-zinc-900 antialiased selection:bg-zinc-900 selection:text-white">
      {/* Sticky Architectural Navigation Header — Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 bg-[#FAF9F7]/90 backdrop-blur-md border-b border-zinc-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a href="#" className="flex items-center gap-2.5 shrink-0">
            <span className="w-8 h-8 rounded-lg bg-zinc-950 text-white flex items-center justify-center font-serif font-semibold text-sm tracking-tight">
              EF
            </span>
            <span className="font-serif text-xl font-semibold tracking-tight text-zinc-950 whitespace-nowrap">
              {brandName}
            </span>
          </a>

          <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-7 text-[13px] font-medium text-zinc-600">
            <a
              href="#platform-tour"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Automation
            </a>
            <a
              href="#platform-tour"
              onClick={() => setActiveShowcaseTab('live_scorer')}
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Live Scorer
            </a>
            <a
              href="#roi-pricing"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              ROI &amp; Plans
            </a>
            <a
              href="#faq"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              FAQ
            </a>
            <a
              href="#send-enquiry"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Book Demo
            </a>
          </nav>

          <button
            onClick={() => {
              setLoginError(null);
              setAuthInfoMessage(null);
              setAuthMode('signin');
              setShowLicenseModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5 text-zinc-300" />
            <span>Sign In</span>
          </button>
        </div>
      </header>

      <main>
      {/* Hero Section — 60/40 Asymmetric Editorial Split */}
      <section className="relative pt-14 pb-20 lg:pt-20 lg:pb-24 border-b border-zinc-200/80 overflow-hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            {/* Left Column (7 Cols) */}
            <div className="lg:col-span-7 space-y-7">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500">
                Real Estate Brokerage Automation · WhatsApp · Inbox · Voice ·
                Calendar
              </p>

              <h1 className="font-serif text-4xl sm:text-5xl lg:text-[58px] font-semibold tracking-tight text-zinc-950 leading-[1.04] text-balance">
                Turn Every Buyer Message Into a{' '}
                <span className="italic font-normal text-zinc-600">
                  Qualified Showing
                </span>{' '}
                Before Competitors Reply.
              </h1>

              <p className="text-base sm:text-[17px] text-zinc-600 leading-relaxed max-w-2xl">
                Stop losing commissions to slow manual follow-ups and inbox
                clutter. Deploy 24/7 AI across{' '}
                <strong className="text-zinc-900 font-semibold">
                  WhatsApp, Gmail/SMTP, Instagram, Facebook &amp; Voice Calls
                </strong>{' '}
                that filters out spam, scores buyers with your custom rules and
                tags, checks calendar availability, and emails{' '}
                <strong className="text-zinc-900 font-semibold">
                  .ics calendar invites
                </strong>{' '}
                straight to your agents.
              </p>

              <div className="flex flex-wrap items-center gap-3.5 pt-1">
                <a
                  href="#send-enquiry"
                  className="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-white font-medium text-sm transition-colors whitespace-nowrap"
                >
                  <PhoneCall className="w-4 h-4 text-zinc-300" />
                  <span>Book 15-Min Brokerage Demo</span>
                  <ArrowRight className="w-4 h-4 text-zinc-400" />
                </a>

                <a
                  href="#roi-pricing"
                  className="inline-flex items-center gap-2 px-5 py-3.5 rounded-xl border border-zinc-300 hover:border-zinc-900 bg-white text-zinc-900 font-medium text-sm transition-colors whitespace-nowrap"
                >
                  <span>View Licensing Plans</span>
                </a>
              </div>

              {/* Architectural Metric Hairline Grid */}
              <div className="grid grid-cols-3 gap-6 pt-8 border-t border-zinc-200/90 max-w-xl">
                <div>
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 font-mono tabular-nums">
                    6.8s
                  </div>
                  <div className="text-xs text-zinc-500 mt-1">
                    Avg. First Buyer Reply
                  </div>
                </div>
                <div className="border-l border-zinc-200 pl-6">
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 font-mono tabular-nums">
                    3.4×
                  </div>
                  <div className="text-xs text-zinc-500 mt-1">
                    More Booked Showings
                  </div>
                </div>
                <div className="border-l border-zinc-200 pl-6">
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-emerald-700 font-mono tabular-nums">
                    0
                  </div>
                  <div className="text-xs text-zinc-500 mt-1">
                    Agent Logins Required
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column (5 Cols): Architectural Property Showcase + Clean Hairline Execution Trace */}
            <div className="lg:col-span-5">
              <div className="rounded-2xl bg-white border border-zinc-200/90 overflow-hidden">
                <div className="relative aspect-[16/10] overflow-hidden bg-zinc-100">
                  <img
                    src={villaSolarisImg}
                    alt="Villa Solaris — Beverly Hills Architectural Listing"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/85 via-zinc-950/20 to-transparent" />
                  <div className="absolute bottom-4 left-5 right-5 text-white">
                    <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-[0.12em] text-zinc-300">
                      <span>Trousdale Estates · Beverly Hills</span>
                      <span className="text-emerald-300 tabular-nums">
                        Score 96/100 · Hot
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between mt-1 gap-3">
                      <h3 className="font-serif text-xl font-semibold tracking-tight">
                        Villa Solaris Pavilion
                      </h3>
                      <span className="font-mono text-sm font-medium text-white tabular-nums shrink-0">
                        $6,850,000
                      </span>
                    </div>
                  </div>
                </div>

                {/* Single-Elevation Hairline Execution Trace */}
                <div className="px-5 py-4 bg-white">
                  <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-400 pb-3 border-b border-zinc-100">
                    <span>Live Pipeline Execution</span>
                    <span className="text-emerald-700 font-mono tabular-nums">
                      Completed · 6.4s
                    </span>
                  </div>

                  <div className="divide-y divide-zinc-100">
                    <div className="py-3 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-900">
                          01 · Classified &amp; Tagged Buyer
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                          +1.4s
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        Separated real lead from inbox spam. Applied tags:{' '}
                        <span className="font-medium text-zinc-900">
                          VIP Budget · Cash / Pre-Approved · Urgent
                        </span>
                        .
                      </p>
                    </div>

                    <div className="py-3 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-900">
                          02 · Matched Inventory &amp; Checked Calendar
                        </span>
                        <span className="font-mono text-[11px] text-emerald-700 tabular-nums">
                          0 conflicts
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        Shortlisted Villa Solaris and cleared Senior Partner
                        Victoria Sterling for Thursday at 2:00 PM.
                      </p>
                    </div>

                    <div className="pt-3 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-900">
                          03 · Dispatched Direct .ics Invite
                        </span>
                        <span className="font-mono text-[11px] text-zinc-500">
                          WhatsApp + Email
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        Sent tour confirmation to the buyer and emailed the
                        calendar invite &amp; deal brief to the agent.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive SaaS Platform & Live AI Scorer Showcase */}
      <section
        id="platform-tour"
        className="py-20 lg:py-24 border-b border-zinc-200/80 bg-white"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between mb-10 gap-6">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
                Inside Your Brokerage Command Center
              </p>
              <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
                Inspect Every Automation Before You Buy
              </h2>
              <p className="text-sm sm:text-base text-zinc-600 mt-2 max-w-2xl">
                Switch tabs below to inspect the omnichannel inbox, test our
                live buyer scoring &amp; tagging engine, review zero-login agent
                dispatch, and track the 6-stage closing funnel.
              </p>
            </div>

            {/* Clean Architectural Segmented Bar */}
            <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-zinc-100 border border-zinc-200/70">
              {[
                {
                  id: 'workforce',
                  label: '01 · 24/7 Channels',
                  icon: Bot,
                },
                {
                  id: 'live_scorer',
                  label: '02 · Live AI Scorer',
                  icon: SlidersHorizontal,
                },
                {
                  id: 'agent_dispatch',
                  label: '03 · .ics Dispatch',
                  icon: Calendar,
                },
                {
                  id: 'funnel',
                  label: '04 · Voice & Funnel',
                  icon: Layers,
                },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeShowcaseTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveShowcaseTab(tab.id as any)}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white text-zinc-950 shadow-2xs'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Crisp Light-Mode SaaS Application Frame */}
          <div className="rounded-2xl bg-[#FAF9F7] border border-zinc-200/90 overflow-hidden">
            {/* Architectural Frame Header */}
            <div className="px-6 py-3.5 bg-white border-b border-zinc-200/80 flex items-center justify-between gap-4">
              <div className="text-[11px] font-mono text-zinc-500">
                brokerage-command-center / {activeShowcaseTab}
              </div>
              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>Isolated Tenant Workspace · License Protected</span>
              </div>
            </div>

            {/* Tab 1: Omnichannel Autopilot & 6 AI Roles */}
            {activeShowcaseTab === 'workforce' && (
              <div className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                <div className="lg:col-span-7 space-y-5">
                  <div>
                    <span className="text-[11px] font-mono uppercase tracking-[0.15em] text-zinc-500">
                      Every Buyer Channel Connected in One Place
                    </span>
                    <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 mt-1 text-balance">
                      Omnichannel Capture Without Inbox Chaos
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {[
                      {
                        name: 'WhatsApp QR & Cloud API',
                        role: 'Instant Phone Pairing',
                        desc: 'Link your brokerage WhatsApp in 30 seconds by QR or pairing code. Auto-qualify inbound buyer chats and send matched listings.',
                      },
                      {
                        name: 'Gmail & Universal IMAP/SMTP',
                        role: 'Lead Classifier Built-In',
                        desc: 'Separates real buyer inquiries from daily personal emails and promotional spam before saving leads or drafting replies.',
                      },
                      {
                        name: 'Instagram DMs & Reel Comments',
                        role: 'Social Buyer Capture',
                        desc: 'Turns "Price?" comments and story DMs into scored CRM leads with instant property links and tour options.',
                      },
                      {
                        name: 'Facebook Messenger & Lead Ads',
                        role: 'Zero-Leak Ad Sync',
                        desc: 'Captures Messenger threads, post comments, and Facebook Lead Ads forms directly into your brokerage pipeline.',
                      },
                      {
                        name: 'Shareable Buyer Intake Form',
                        role: 'Custom Agency Link',
                        desc: 'Embed or share your agency buyer form. Every submission scores readiness, matches up to 3 active properties, and alerts your desk.',
                      },
                      {
                        name: 'AI Voice Qualification Calls',
                        role: 'Negotiation Guardrails',
                        desc: 'Calls leads to verify financing and budget against your price floor, logging full transcripts and buyer verdicts.',
                      },
                    ].map((cap) => (
                      <div
                        key={cap.name}
                        className="p-4 rounded-xl bg-white border border-zinc-200/80 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-zinc-950 text-sm">
                            {cap.name}
                          </span>
                          <span className="text-[11px] font-mono text-emerald-700 shrink-0">
                            Included
                          </span>
                        </div>
                        <div className="text-[11px] font-medium text-zinc-500">
                          {cap.role}
                        </div>
                        <p className="text-xs text-zinc-600 leading-relaxed">
                          {cap.desc}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Right Side: Live Omnichannel Conversation & Handoff Preview */}
                <div className="lg:col-span-5 rounded-xl bg-white border border-zinc-200/90 overflow-hidden">
                  <div className="px-5 py-3.5 bg-zinc-950 text-white flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold">
                        24/7 Autopilot Conversation
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        WhatsApp Business · Camilla Laurent
                      </div>
                    </div>
                    <span className="text-[11px] font-mono text-emerald-400">
                      Auto-Pilot On
                    </span>
                  </div>

                  <div className="p-5 space-y-3.5 text-xs bg-[#FAF9F7]">
                    <div className="p-3.5 rounded-xl bg-white border border-zinc-200/80 text-zinc-700">
                      <div className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider mb-1">
                        Camilla Laurent · 10:14 AM
                      </div>
                      &ldquo;Hi, I saw The Mercer Penthouse ($8.9M) on
                      Instagram. Is it still available? We are cash buyers in
                      NYC this week and would love a private tour.&rdquo;
                    </div>

                    <div className="p-3.5 rounded-xl bg-zinc-950 text-white">
                      <div className="flex items-center justify-between text-[10px] text-zinc-400 font-mono uppercase mb-1">
                        <span>Elena · AI Specialist</span>
                        <span>Replied in 5.2s</span>
                      </div>
                      &ldquo;Good morning Camilla! Yes, The Mercer Penthouse in
                      SoHo is available. Senior Partner Victoria Sterling has
                      Friday at 11:00 AM or 3:00 PM open—would either work for a
                      private viewing?&rdquo;
                    </div>

                    <div className="p-3.5 rounded-xl bg-white border border-zinc-200/80 text-zinc-700">
                      <div className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider mb-1">
                        Camilla Laurent · 10:15 AM
                      </div>
                      &ldquo;Friday at 11:00 AM is perfect. My email is
                      camilla@laurentcapital.com.&rdquo;
                    </div>

                    <div className="pt-2 border-t border-zinc-200/70 text-emerald-800 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>
                        <strong>Julian (AI):</strong> Booked Friday 11:00 AM
                        &amp; emailed <code className="font-mono">.ics</code>{' '}
                        invite to Victoria Sterling.
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: Interactive Live AI Lead Scorer & Rules Simulator */}
            {activeShowcaseTab === 'live_scorer' && (
              <div
                id="live-scorer"
                className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start"
              >
                <div className="lg:col-span-6 space-y-4">
                  <div>
                    <span className="text-[11px] font-mono uppercase tracking-[0.15em] text-zinc-500">
                      Interactive Scoring &amp; Tagging Simulator
                    </span>
                    <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 mt-1 text-balance">
                      Test How Your Rules Score &amp; Tag Buyers Live
                    </h3>
                    <p className="text-xs sm:text-sm text-zinc-600 mt-1">
                      Pick a sample message or edit the fields below to watch
                      the classifier filter spam, compute rule points, and apply
                      tags instantly.
                    </p>
                  </div>

                  {/* Sample Scenario Presets */}
                  <div className="flex flex-wrap gap-2">
                    {SAMPLE_SCENARIOS.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => handleSelectScenario(s)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                          demoScenarioId === s.id
                            ? 'bg-zinc-950 text-white border-zinc-950'
                            : 'bg-white text-zinc-700 border-zinc-200 hover:border-zinc-400'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>

                  <div className="rounded-xl bg-white border border-zinc-200/80 p-5 space-y-3.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                          Stated Budget
                        </label>
                        <input
                          type="text"
                          value={demoBudget}
                          onChange={(e) => setDemoBudget(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-950 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                          Timeline
                        </label>
                        <select
                          value={demoTimeline}
                          onChange={(e) => setDemoTimeline(e.target.value)}
                          className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-950 focus:bg-white focus:border-zinc-900 focus:outline-none"
                        >
                          <option value="Immediate">Immediate</option>
                          <option value="Within 30 Days">Within 30 Days</option>
                          <option value="60–90 Days">60–90 Days</option>
                          <option value="Just Browsing">Just Browsing</option>
                          <option value="N/A">N/A</option>
                        </select>
                      </div>
                    </div>

                    <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={demoHasContact}
                        onChange={(e) => setDemoHasContact(e.target.checked)}
                        className="h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                      />
                      <span>Verified phone number &amp; email provided</span>
                    </label>

                    <div>
                      <label className="block text-[11px] font-medium text-zinc-700 mb-1">
                        Incoming Message / Inquiry
                      </label>
                      <textarea
                        rows={3}
                        value={demoText}
                        onChange={(e) => setDemoText(e.target.value)}
                        className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-950 focus:bg-white focus:border-zinc-900 focus:outline-none leading-relaxed"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Output Panel */}
                <div className="lg:col-span-6 rounded-xl bg-white border border-zinc-200/90 p-6 space-y-5">
                  <div className="flex items-start justify-between gap-4 border-b border-zinc-100 pb-4">
                    <div>
                      <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                        AI Qualification Result
                      </div>
                      <div className="flex items-center gap-2.5 mt-1">
                        <span className="text-base font-semibold text-zinc-950">
                          Classification: {liveScoreOutput.classification}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            liveScoreOutput.tier === 'Hot'
                              ? 'text-emerald-700'
                              : liveScoreOutput.tier === 'Warm'
                              ? 'text-amber-700'
                              : 'text-zinc-500'
                          }`}
                        >
                          {liveScoreOutput.tier}
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-3xl font-semibold font-mono tabular-nums text-zinc-950">
                        {liveScoreOutput.score}
                        <span className="text-xs font-normal text-zinc-400">
                          /100
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        Rule + AI Score
                      </div>
                    </div>
                  </div>

                  {liveScoreOutput.tags.length > 0 && (
                    <div>
                      <div className="text-[11px] font-medium text-zinc-500 mb-2">
                        Auto-Applied CRM Tags
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {liveScoreOutput.tags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-[#FAF9F7] px-2 py-0.5 text-[11px] font-medium text-zinc-800 whitespace-nowrap"
                          >
                            <Tag className="w-3 h-3 text-emerald-700" />
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="text-[11px] font-medium text-zinc-500 mb-1.5">
                      Rules Triggered
                    </div>
                    <ul className="space-y-1 text-xs text-zinc-700">
                      {liveScoreOutput.reasons.length === 0 ? (
                        <li className="text-zinc-500">
                          Base score only (45/100) — add budget, timeline, or
                          contact details above to test bonus points.
                        </li>
                      ) : (
                        liveScoreOutput.reasons.map((r) => (
                          <li key={r} className="flex items-center gap-2">
                            <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            <span>{r}</span>
                          </li>
                        ))
                      )}
                    </ul>
                  </div>

                  <div className="pt-3 border-t border-zinc-100">
                    <div className="text-[11px] font-medium text-zinc-500 mb-1.5">
                      Instant Suggested Reply
                    </div>
                    <p className="text-xs text-zinc-700 bg-[#FAF9F7] border border-zinc-200/80 rounded-lg p-3 leading-relaxed">
                      {liveScoreOutput.draftReply}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 3: Owner-Centric Human Agent Showing Dispatcher */}
            {activeShowcaseTab === 'agent_dispatch' && (
              <div className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <div className="lg:col-span-5 space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-[0.15em] text-emerald-700">
                    Zero Employee Logins Needed
                  </div>
                  <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 text-balance">
                    Built for the Brokerage Owner—Agents Never Need Logins
                  </h3>
                  <p className="text-sm text-zinc-600 leading-relaxed">
                    Never chase field agents to adopt new software. Enter each
                    agent&apos;s{' '}
                    <strong className="text-zinc-900">
                      Name, Email, and Phone
                    </strong>{' '}
                    once in your Human Agents roster:
                  </p>
                  <ul className="space-y-2.5 text-xs text-zinc-700">
                    <li className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Master Schedule Conflict Guard:</strong>{' '}
                        Checks Google Calendar &amp; existing tours so two
                        buyers never double-book an agent.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Direct RFC 5545 (.ics) Invites:</strong> Emails
                        standard calendar invites with buyer brief directly to
                        agent and buyer.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>1-Tap Mobile Calendar Accept:</strong> Works
                        natively in Apple Calendar, Google Calendar, and Outlook.
                      </span>
                    </li>
                  </ul>
                </div>

                <div className="lg:col-span-7 rounded-xl bg-white border border-zinc-200/90 p-6 space-y-5">
                  <div className="flex items-center justify-between border-b border-zinc-100 pb-4">
                    <div>
                      <div className="text-sm font-semibold text-zinc-950">
                        Human Agent Roster &amp; Calendar Dispatch
                      </div>
                      <div className="text-xs text-zinc-500">
                        Managed centrally · Instant .ics email delivery
                      </div>
                    </div>
                    <span className="text-xs font-mono text-zinc-600 tabular-nums">
                      Field Agents Active
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 rounded-xl bg-[#FAF9F7] border border-zinc-200/80 space-y-2">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-semibold text-zinc-950 text-sm">
                            Victoria Sterling
                          </div>
                          <div className="text-xs text-zinc-500">
                            Senior Luxury Partner · Penthouses
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-emerald-700">
                          Available
                        </span>
                      </div>
                      <div className="text-xs font-mono text-zinc-600">
                        victoria@estateflow.ai
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-zinc-200/60 text-[11px] text-zinc-600">
                        <span className="text-emerald-700 font-medium">
                          Direct .ics ready
                        </span>
                        <span className="tabular-nums">4 tours this week</span>
                      </div>
                    </div>

                    <div className="p-4 rounded-xl bg-[#FAF9F7] border border-zinc-200/80 space-y-2">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-semibold text-zinc-950 text-sm">
                            Devon Brooks
                          </div>
                          <div className="text-xs text-zinc-500">
                            Architectural Estates Specialist
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-emerald-700">
                          Available
                        </span>
                      </div>
                      <div className="text-xs font-mono text-zinc-600">
                        devon@estateflow.ai
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-zinc-200/60 text-[11px] text-zinc-600">
                        <span className="text-emerald-700 font-medium">
                          Direct .ics ready
                        </span>
                        <span className="tabular-nums">3 tours this week</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 4: AI Voice Negotiation & 6-Stage Conversion Funnel */}
            {activeShowcaseTab === 'funnel' && (
              <div className="p-6 sm:p-10 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="text-[11px] font-mono uppercase tracking-[0.15em] text-zinc-500">
                      Voice Qualification + 6-Stage Pipeline
                    </div>
                    <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950">
                      From First Inquiry to Closed Commission
                    </h3>
                  </div>
                  <span className="text-xs font-mono font-semibold text-zinc-800 tabular-nums">
                    Active Pipeline Sample: $48.6M
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
                  {[
                    {
                      stage: '01 · Inbound',
                      count: '54 Leads',
                      sub: 'WA, IG, FB, Email, Form',
                      accent: 'border-zinc-200/80 bg-white',
                    },
                    {
                      stage: '02 · AI Qualified',
                      count: '41 Leads',
                      sub: 'Custom Rules + Tags',
                      accent: 'border-zinc-200/80 bg-white',
                    },
                    {
                      stage: '03 · Follow-Up',
                      count: '35 Leads',
                      sub: 'Voice Call & Drip',
                      accent: 'border-zinc-200/80 bg-white',
                    },
                    {
                      stage: '04 · Tour Booked',
                      count: '22 Showings',
                      sub: '.ics Sent to Agent',
                      accent: 'border-zinc-300 bg-white',
                    },
                    {
                      stage: '05 · Offer In',
                      count: '9 Offers',
                      sub: 'Floor Guardrail Verified',
                      accent: 'border-zinc-300 bg-white',
                    },
                    {
                      stage: '06 · Closed Deal',
                      count: '6 Properties',
                      sub: '$21.4M Closed',
                      accent: 'border-emerald-300 bg-emerald-50/40',
                    },
                  ].map((item) => (
                    <div
                      key={item.stage}
                      className={`p-4 rounded-xl border ${item.accent}`}
                    >
                      <div className="text-[11px] font-mono uppercase text-zinc-500">
                        {item.stage}
                      </div>
                      <div className="text-xl font-semibold text-zinc-950 mt-2 tabular-nums">
                        {item.count}
                      </div>
                      <div className="text-xs text-zinc-500 mt-1">
                        {item.sub}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ROI Calculator + Brokerage Licensing Plans */}
      <section
        id="roi-pricing"
        className="py-20 lg:py-24 border-b border-zinc-200/80"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-20">
          {/* Interactive Commission Recovery ROI Calculator */}
          <div className="rounded-2xl bg-white border border-zinc-200/90 p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-1.5 flex items-center gap-1.5">
                  <Calculator className="w-3.5 h-3.5 text-zinc-600" />
                  <span>Speed-to-Lead Commission Calculator</span>
                </p>
                <h2 className="font-serif text-3xl font-semibold text-zinc-950 tracking-tight text-balance">
                  See What Delayed Replies Cost Your Brokerage
                </h2>
                <p className="text-xs sm:text-sm text-zinc-600 mt-1.5">
                  Adjust your monthly lead flow and average commission per
                  transaction to estimate recovered deal volume.
                </p>
              </div>

              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between text-xs font-medium text-zinc-700 mb-1.5">
                    <span>Monthly Inbound Buyer Leads</span>
                    <span className="font-mono font-semibold text-zinc-950 tabular-nums">
                      {roiMonthlyLeads} leads / mo
                    </span>
                  </div>
                  <input
                    type="range"
                    min={25}
                    max={1000}
                    step={25}
                    value={roiMonthlyLeads}
                    onChange={(e) => setRoiMonthlyLeads(Number(e.target.value))}
                    className="w-full accent-zinc-950 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs font-medium text-zinc-700 mb-1.5">
                    <span>Average Commission per Closing</span>
                    <span className="font-mono font-semibold text-zinc-950 tabular-nums">
                      ${roiAvgCommission.toLocaleString()}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5000}
                    max={75000}
                    step={1500}
                    value={roiAvgCommission}
                    onChange={(e) =>
                      setRoiAvgCommission(Number(e.target.value))
                    }
                    className="w-full accent-zinc-950 cursor-pointer"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                    Current Average Lead Response Time
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: '15_60m', label: '15–60 min' },
                      { id: '1_4h', label: '1–4 hours' },
                      { id: 'next_day', label: '4+ hrs / Next day' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRoiDelayTier(opt.id as any)}
                        className={`py-2 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                          roiDelayTier === opt.id
                            ? 'bg-zinc-950 text-white border-zinc-950'
                            : 'bg-[#FAF9F7] text-zinc-700 border-zinc-200 hover:border-zinc-400'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 rounded-xl bg-[#FAF9F7] border border-zinc-200/80 p-6 space-y-5">
              <div className="border-b border-zinc-200/80 pb-4">
                <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                  Projected Annual Commission Recovered
                </div>
                <div className="font-serif text-4xl sm:text-5xl font-semibold text-emerald-700 font-mono tabular-nums mt-1">
                  +${roiMetrics.annualCommissionUplift.toLocaleString()}
                </div>
                <div className="text-xs text-zinc-500 mt-1">
                  Based on immediate sub-10s response across WhatsApp, Inbox,
                  and Social channels.
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <div className="text-xl font-semibold font-mono tabular-nums text-zinc-950">
                    +{roiMetrics.rescuedLeadsPerMonth}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">
                    Rescued Buyers / mo
                  </div>
                </div>
                <div className="border-l border-zinc-200 pl-4">
                  <div className="text-xl font-semibold font-mono tabular-nums text-zinc-950">
                    +{roiMetrics.extraShowingsPerMonth}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">
                    Extra Tours / mo
                  </div>
                </div>
                <div className="border-l border-zinc-200 pl-4">
                  <div className="text-xl font-semibold font-mono tabular-nums text-zinc-950">
                    +{roiMetrics.extraClosingsPerYear}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-0.5">
                    Extra Closings / yr
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleChoosePlan('Growth')}
                className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <span>Deploy Growth Automation for Your Brokerage</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Brokerage Licensing Plans */}
          <div className="space-y-10">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
                  Brokerage Plans
                </p>
                <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
                  Dedicated Workspaces Tailored to Your Team Size
                </h2>
                <p className="text-sm text-zinc-600 mt-2 max-w-2xl">
                  One workspace per brokerage—no per-agent login fees. Every plan
                  includes isolated data storage and guided onboarding.
                </p>
              </div>

              {/* Billing Cycle Segmented Control */}
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-200/70 border border-zinc-200 self-start md:self-auto">
                <button
                  type="button"
                  onClick={() => setBillingCycle('Monthly')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    billingCycle === 'Monthly'
                      ? 'bg-white text-zinc-950 shadow-2xs'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('Annual')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    billingCycle === 'Annual'
                      ? 'bg-white text-zinc-950 shadow-2xs'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  Annual (Save 17%)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
              {PRICING_PLANS.map((plan) => {
                const price =
                  billingCycle === 'Annual'
                    ? plan.annualMonthlyPrice
                    : plan.monthlyPrice;
                const isSelected = selectedPlan === plan.tier;
                return (
                  <div
                    key={plan.tier}
                    className={`rounded-2xl bg-white p-7 flex flex-col justify-between gap-6 border ${
                      plan.featured
                        ? 'border-zinc-950'
                        : 'border-zinc-200/90'
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="font-serif text-2xl font-semibold text-zinc-950">
                          {plan.tier}
                        </h3>
                        {plan.featured && (
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                            Most Popular
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-zinc-500">{plan.audience}</p>

                      <div className="pt-2 border-t border-zinc-100">
                        <div className="flex items-baseline gap-1.5">
                          <span className="font-serif text-4xl font-semibold text-zinc-950 font-mono tabular-nums">
                            ${price.toLocaleString()}
                          </span>
                          <span className="text-xs text-zinc-500">
                            / month {billingCycle === 'Annual' ? 'billed annually' : ''}
                          </span>
                        </div>
                        <div className="text-xs font-medium text-zinc-700 mt-2">
                          {plan.agentLimit} · {plan.channelsSummary}
                        </div>
                      </div>

                      <ul className="space-y-2.5 pt-2 text-xs text-zinc-700">
                        {plan.highlights.map((item) => (
                          <li key={item} className="flex items-start gap-2">
                            <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleChoosePlan(plan.tier)}
                      className={`w-full py-3 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        plan.featured || isSelected
                          ? 'bg-zinc-950 hover:bg-zinc-800 text-white'
                          : 'border border-zinc-300 hover:border-zinc-950 bg-white text-zinc-950'
                      }`}
                    >
                      {plan.ctaLabel}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Architectural Portfolio Sync Preview */}
      <section className="py-20 lg:py-24 border-b border-zinc-200/80 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mb-12">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
              Inventory-Aware Matching
            </p>
            <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
              Every Active Listing Ready to Pitch in Seconds
            </h2>
            <p className="text-sm sm:text-base text-zinc-600 mt-2">
              Your AI workforce references your real inventory—neighborhoods,
              pricing, bedrooms, and assigned listing partners—when replying to
              buyers.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                img: mercerPenthouseImg,
                title: 'The Mercer Cast-Iron Penthouse',
                loc: 'SoHo · New York',
                price: '$8,900,000',
                agent: 'Victoria Sterling',
                stats: '14 buyers qualified by AI',
              },
              {
                img: pacificBluffImg,
                title: 'Pacific Bluff Glass Pavilion',
                loc: 'Malibu · California',
                price: '$12,500,000',
                agent: 'Devon Brooks',
                stats: '9 viewings dispatched via .ics',
              },
              {
                img: beaconTownhouseImg,
                title: 'Beacon Hill Historic Townhouse',
                loc: 'Boston · Massachusetts',
                price: '$5,450,000',
                agent: 'Marcus Vance',
                stats: '94/100 avg buyer score',
              },
            ].map((prop) => (
              <div
                key={prop.title}
                className="group rounded-2xl bg-[#FAF9F7] border border-zinc-200/90 overflow-hidden transition-colors hover:border-zinc-300"
              >
                <div className="relative aspect-[16/10] overflow-hidden bg-zinc-100">
                  <img
                    src={prop.img}
                    alt={prop.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-103 transition duration-500"
                  />
                </div>
                <div className="p-5 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                    <span>{prop.loc}</span>
                    <span className="font-semibold text-zinc-950 tabular-nums">
                      {prop.price}
                    </span>
                  </div>
                  <h3 className="font-serif text-xl font-semibold text-zinc-950">
                    {prop.title}
                  </h3>
                  <div className="pt-3 border-t border-zinc-200/70 flex items-center justify-between text-xs text-zinc-500">
                    <span>{prop.agent}</span>
                    <span className="text-emerald-700 font-medium">
                      {prop.stats}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* White-Glove Onboarding + Real Estate Broker FAQ */}
      <section
        id="faq"
        className="py-20 lg:py-24 border-b border-zinc-200/80"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="p-6 rounded-2xl bg-white border border-zinc-200/80 space-y-3">
              <div className="font-mono text-xs font-semibold text-zinc-400">
                01 · Walkthrough
              </div>
              <h3 className="font-serif text-xl font-semibold text-zinc-950">
                15-Min Brokerage Audit
              </h3>
              <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                Pick a plan and book a call below. We review your current lead
                channels, listings, and agent calendar dispatch preferences.
              </p>
            </div>

            <div className="p-6 rounded-2xl bg-white border border-zinc-200/80 space-y-3">
              <div className="font-mono text-xs font-semibold text-zinc-400">
                02 · Integration
              </div>
              <h3 className="font-serif text-xl font-semibold text-zinc-950">
                Channels &amp; Scoring Rules Setup
              </h3>
              <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                We connect your WhatsApp, email sender, social channels,
                scoring thresholds, and buyer tags inside your isolated
                workspace.
              </p>
            </div>

            <div className="p-6 rounded-2xl bg-white border border-zinc-900/20 space-y-3">
              <div className="font-mono text-xs font-semibold text-emerald-700">
                03 · Go Live
              </div>
              <h3 className="font-serif text-xl font-semibold text-zinc-950">
                Instant Dashboard Unlock
              </h3>
              <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                Right after your free demo call, we unlock your brokerage account
                so you can sign in with email &amp; password and launch 24/7.
              </p>
            </div>
          </div>

          <div className="max-w-4xl mx-auto">
            <div className="mb-8">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
                Common Broker Questions
              </p>
              <h2 className="font-serif text-3xl font-semibold text-zinc-950 tracking-tight">
                Frequently Asked Questions
              </h2>
            </div>

            <div className="divide-y divide-zinc-200 border border-zinc-200/90 rounded-2xl bg-white overflow-hidden">
              {BROKER_FAQS.map((item, idx) => {
                const isOpen = openFaqIndex === idx;
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                      className="w-full px-6 py-4 text-left flex items-center justify-between gap-4 hover:bg-[#FAF9F7] transition-colors cursor-pointer"
                    >
                      <span className="text-sm font-semibold text-zinc-950">
                        {item.q}
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-zinc-500 shrink-0 transition-transform ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div className="px-6 pb-5 text-xs sm:text-sm text-zinc-600 leading-relaxed">
                        {item.a}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* B2B Send Enquiry & Strategy Call Section */}
      <section id="send-enquiry" className="py-24 bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl bg-[#FAF9F7] border border-zinc-200/90 p-8 sm:p-12">
            <div className="max-w-2xl mb-8">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-700 mb-2">
                Book Your Free Live Demo
              </p>
              <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
                Request Deployment &amp; Schedule Onboarding
              </h2>
              <p className="text-sm text-zinc-600 mt-2">
                Submit your agency details to schedule your free demo call and
                unlock your brokerage workspace.
              </p>
            </div>

            {enquiryError && (
              <div className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{enquiryError}</span>
              </div>
            )}

            {!enquirySuccess ? (
              <form onSubmit={handleSubmitEnquiry} className="space-y-5">
                {/* Selected Plan Bar */}
                <div className="rounded-xl bg-white border border-zinc-200/90 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-medium text-zinc-500">
                      Selected Licensing Package
                    </div>
                    <div className="text-sm font-semibold text-zinc-950">
                      {selectedPlan} Plan · {billingCycle} Billing
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedPlan}
                      onChange={(e) =>
                        setSelectedPlan(e.target.value as PlanTierOption)
                      }
                      aria-label="Selected licensing plan"
                      className="rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-1.5 text-xs font-medium text-zinc-900 focus:outline-none"
                    >
                      <option value="Starter">Starter ($249–$299/mo)</option>
                      <option value="Growth">Growth ($579–$699/mo)</option>
                      <option value="Enterprise">
                        Enterprise ($1,240–$1,490/mo)
                      </option>
                    </select>
                    <select
                      value={billingCycle}
                      onChange={(e) =>
                        setBillingCycle(e.target.value as BillingCycleOption)
                      }
                      aria-label="Billing cycle"
                      className="rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-1.5 text-xs font-medium text-zinc-900 focus:outline-none"
                    >
                      <option value="Annual">Annual</option>
                      <option value="Monthly">Monthly</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Real Estate Brokerage Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={agencyName}
                      onChange={(e) => setAgencyName(e.target.value)}
                      placeholder="e.g., Prestige Luxury Realty"
                      className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Your Full Name (Owner / Partner) *
                    </label>
                    <input
                      type="text"
                      required
                      value={contactName}
                      onChange={(e) => setContactName(e.target.value)}
                      placeholder="e.g., Vikram Singhania"
                      className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Work Email Address *
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="owner@yourbrokerage.com"
                      className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Phone / WhatsApp Number *
                    </label>
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+1 555 019 2834"
                      className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Number of Field Agents
                    </label>
                    <select
                      value={teamSize}
                      onChange={(e) => setTeamSize(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                    >
                      <option value="1-5 Agents">1 – 5 Field Agents</option>
                      <option value="6-15 Agents">6 – 15 Field Agents</option>
                      <option value="16-50 Agents">16 – 50 Field Agents</option>
                      <option value="50+ Enterprise">
                        50+ Agents (Enterprise Brokerage)
                      </option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Monthly Inbound Buyer Leads
                    </label>
                    <select
                      value={monthlyLeads}
                      onChange={(e) => setMonthlyLeads(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                    >
                      <option value="Under 100 Leads/mo">
                        Under 100 Leads / month
                      </option>
                      <option value="100-500 Leads/mo">
                        100 – 500 Leads / month
                      </option>
                      <option value="500-2,000 Leads/mo">
                        500 – 2,000 Leads / month
                      </option>
                      <option value="2,000+ Leads/mo">
                        2,000+ Leads / month
                      </option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                    Which Channels &amp; Workflows Do You Want Live First?
                  </label>
                  <textarea
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="e.g., WhatsApp Business QR auto-qualification, Gmail/SMTP inbox lead sorting, custom scoring rules, and direct .ics calendar invites for our agents..."
                    className="w-full px-4 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:outline-none transition-colors"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSubmittingEnquiry}
                  className="w-full py-3.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 disabled:opacity-50 text-white font-medium text-sm tracking-wide transition-colors cursor-pointer flex items-center justify-center gap-2"
                >
                  <span>
                    {isSubmittingEnquiry
                      ? 'Submitting Your Brokerage Enquiry...'
                      : `Request ${selectedPlan} Plan & Book Free Demo`}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            ) : (
              <div className="p-6 sm:p-8 rounded-2xl bg-emerald-50/90 border border-emerald-200 space-y-5">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">
                      Enquiry Logged for {agencyName || contactName}!
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-700 mt-1 leading-relaxed">
                      Your {selectedPlan} ({billingCycle}) request for ({email}{' '}
                      · {phone}) has been sent
                      {enquirySuccess.emailAlertStatus
                        ? ` (${enquirySuccess.emailAlertStatus})`
                        : ''}
                      . Pick your preferred Free Demo Call Date &amp; Time below
                      so our team can unlock your dashboard:
                    </p>
                  </div>
                </div>

                {/* Built-In Strategy Call Date & Time Slot Scheduler */}
                {!bookedCallConfirmed ? (
                  <form
                    onSubmit={handleBookStrategyCallSlot}
                    className="p-4 rounded-xl bg-white border border-emerald-200 space-y-3"
                  >
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Select Your Onboarding Call Date &amp; Time</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Preferred Date
                        </label>
                        <input
                          type="date"
                          required
                          min={new Date().toISOString().slice(0, 10)}
                          value={callDateStr}
                          onChange={(e) => setCallDateStr(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Preferred Time Slot
                        </label>
                        <select
                          value={callTimeSlot}
                          onChange={(e) => setCallTimeSlot(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white"
                        >
                          <option value="10:00 AM">10:00 AM</option>
                          <option value="11:00 AM">11:00 AM</option>
                          <option value="12:30 PM">12:30 PM</option>
                          <option value="02:00 PM">02:00 PM</option>
                          <option value="04:00 PM">04:00 PM</option>
                          <option value="06:00 PM">06:00 PM</option>
                        </select>
                      </div>
                      <div className="flex items-end">
                        <button
                          type="submit"
                          disabled={isBookingCall}
                          className="w-full py-2.5 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs transition cursor-pointer"
                        >
                          {isBookingCall
                            ? 'Booking Call...'
                            : 'Confirm Onboarding Slot'}
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <div className="p-4 rounded-xl bg-white border border-emerald-300 text-xs text-emerald-950 flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      <strong>Onboarding Call Confirmed:</strong>{' '}
                      {bookedCallConfirmed}. We will connect with you at{' '}
                      <strong>{phone}</strong> ({email}).
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {cleanWaDigits ? (
                    <a
                      href={`https://wa.me/${cleanWaDigits}?text=${encodeURIComponent(
                        `Hi! I just submitted an enquiry for ${agencyName || 'our brokerage'} (${selectedPlan} ${billingCycle}, ${contactName}, ${phone}) and would like to book our free demo call.`
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-xs transition shadow-xs"
                    >
                      <MessageSquare className="w-4 h-4" />
                      <span>Chat on WhatsApp Now (+{cleanWaDigits})</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <a
                      href={`mailto:${
                        enquirySuccess.notificationEmail ||
                        'khushi4762@gmail.com'
                      }?subject=${encodeURIComponent(
                        `${selectedPlan} Demo & Onboarding Request — ${agencyName || contactName}`
                      )}&body=${encodeURIComponent(
                        `Hi,\n\nI just submitted an enquiry for ${agencyName} (${selectedPlan} ${billingCycle}, ${contactName}, Phone: ${phone}). Let's connect for our free demo call.`
                      )}`}
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-xs transition shadow-xs"
                    >
                      <Mail className="w-4 h-4" />
                      <span>
                        Email Onboarding Desk (
                        {enquirySuccess.notificationEmail ||
                          'khushi4762@gmail.com'}
                        )
                      </span>
                    </a>
                  )}

                  {hasRealCalendlyUrl && (
                    <a
                      href={enquirySuccess.calendlyUrl || calendlyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs transition shadow-xs"
                    >
                      <Calendar className="w-4 h-4" />
                      <span>Book on Calendly</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}

                  <button
                    onClick={() => {
                      setLoginError(null);
                      setAuthInfoMessage(null);
                      setAuthMode('signup');
                      setShowLicenseModal(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs transition cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5 text-slate-600" />
                    <span>Create Account &amp; Book Demo</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
      </main>

      {/* Quiet Footer */}
      <footer className="py-10 border-t border-zinc-200/80 bg-[#FAF9F7] text-xs text-zinc-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="w-7 h-7 rounded-lg bg-zinc-950 text-white flex items-center justify-center font-serif font-semibold text-xs">
              EF
            </span>
            <span className="font-medium text-zinc-700">
              © {new Date().getFullYear()} {brandName}. Built for Real Estate
              Brokerages.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a
              href="/home"
              className="hover:text-zinc-900 transition-colors"
            >
              Overview
            </a>
            <a
              href="/privacy"
              className="hover:text-zinc-900 transition-colors"
            >
              Privacy
            </a>
            <a
              href="/terms"
              className="hover:text-zinc-900 transition-colors"
            >
              Terms
            </a>
            <button
              onClick={() => {
                setLoginError(null);
                setAuthInfoMessage(null);
                setAuthMode('signin');
                setShowLicenseModal(true);
              }}
              className="text-zinc-900 font-medium hover:underline underline-offset-4 cursor-pointer inline-flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5 text-zinc-500" />
              <span>Workspace Sign In</span>
            </button>
          </div>
        </div>
      </footer>

      {/* Auth Modal: Sign In, Post-Signin Discovery Survey, Sign Up & Book Free Demo (Calendly) */}
      {showLicenseModal && (() => {
        const rawCal = (calendlyUrl || '').trim();
        let calendlyEmbedUrl = '';
        if (rawCal && rawCal !== 'https://calendly.com') {
          try {
            const parsed = new URL(
              rawCal.startsWith('http') ? rawCal : `https://${rawCal}`
            );
            parsed.searchParams.set('hide_gdpr_banner', '1');
            parsed.searchParams.set('embed_type', 'Inline');
            if (typeof window !== 'undefined' && window.location.hostname) {
              parsed.searchParams.set('embed_domain', window.location.hostname);
            }
            if (pendingAuthPayload?.email || authEmailInput) {
              parsed.searchParams.set(
                'email',
                (pendingAuthPayload?.email || authEmailInput).trim()
              );
            }
            if (pendingAuthPayload?.clientName || authNameInput) {
              parsed.searchParams.set(
                'name',
                (pendingAuthPayload?.clientName || authNameInput).trim()
              );
            }
            calendlyEmbedUrl = parsed.toString();
          } catch {
            calendlyEmbedUrl = '';
          }
        }

        const isWideModal =
          authMode === 'book_demo' || authMode === 'discovery_survey';

        return (
          <div className="fixed inset-0 z-50 bg-zinc-950/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
            <div
              className={`w-full ${
                isWideModal ? 'max-w-2xl' : 'max-w-md'
              } rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden my-auto`}
            >
              <div className="px-6 py-5 border-b border-zinc-100 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-zinc-950 text-white flex items-center justify-center shrink-0">
                    {authMode === 'book_demo' ? (
                      <Calendar className="w-4 h-4" />
                    ) : authMode === 'discovery_survey' ? (
                      <Compass className="w-4 h-4" />
                    ) : (
                      <Lock className="w-4 h-4" />
                    )}
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-zinc-950 leading-tight">
                      {authMode === 'book_demo'
                        ? 'Book Your Free Live Demo Call'
                        : authMode === 'discovery_survey'
                        ? 'Quick Question Before You Enter'
                        : authMode === 'signup'
                        ? 'Create Brokerage Account'
                        : 'Sign In to Workspace'}
                    </h3>
                    <p className="text-[11px] text-zinc-500">
                      {authMode === 'book_demo'
                        ? 'Schedule on Calendly — your dashboard unlocks right after our walkthrough'
                        : authMode === 'discovery_survey'
                        ? 'How did you hear about us?'
                        : authMode === 'signup'
                        ? 'Create your brokerage account'
                        : 'Sign in with your email and password'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowLicenseModal(false);
                    if (
                      typeof window !== 'undefined' &&
                      (window.location.pathname === '/login' ||
                        window.location.pathname === '/signup')
                    ) {
                      window.history.pushState({}, '', '/');
                    }
                  }}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {(authMode === 'signin' || authMode === 'signup') && (
                <div className="px-6 pt-4 flex gap-2 border-b border-zinc-100 bg-[#FAF9F7]">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signin');
                      setLoginError(null);
                      setAuthInfoMessage(null);
                    }}
                    className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                      authMode === 'signin'
                        ? 'border-zinc-950 text-zinc-950'
                        : 'border-transparent text-zinc-500 hover:text-zinc-900'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('signup');
                      setLoginError(null);
                      setAuthInfoMessage(null);
                    }}
                    className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                      authMode === 'signup'
                        ? 'border-zinc-950 text-zinc-950'
                        : 'border-transparent text-zinc-500 hover:text-zinc-900'
                    }`}
                  >
                    Sign Up
                  </button>
                </div>
              )}

              {authMode === 'discovery_survey' ? (
                <form onSubmit={handleDiscoverySubmit} className="p-6 space-y-5">
                  {loginError && (
                    <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{loginError}</span>
                    </div>
                  )}

                  <div>
                    <div className="text-sm font-semibold text-zinc-950">
                      How did you find {brandName}?
                    </div>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Pick one option below so we can tailor your brokerage onboarding experience.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {DISCOVERY_SOURCE_OPTIONS.map((opt) => {
                      const active = selectedDiscoverySource === opt.id;
                      const IconComponent = opt.id.includes('LLM')
                        ? Sparkles
                        : opt.id === 'Instagram'
                        ? Share2
                        : opt.id.includes('Ad')
                        ? Megaphone
                        : opt.id.includes('Google')
                        ? Search
                        : opt.id === 'YouTube'
                        ? Play
                        : opt.id === 'LinkedIn'
                        ? Globe
                        : opt.id.includes('Referral')
                        ? Users
                        : Compass;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setSelectedDiscoverySource(opt.id);
                            setLoginError(null);
                          }}
                          className={`text-left p-3 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                            active
                              ? 'border-zinc-950 bg-zinc-950 text-white shadow-sm'
                              : 'border-zinc-200 bg-[#FAF9F7] hover:border-zinc-400 text-zinc-900'
                          }`}
                        >
                          <div
                            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                              active
                                ? 'bg-white/15 text-white'
                                : 'bg-white border border-zinc-200 text-zinc-700'
                            }`}
                          >
                            <IconComponent className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold leading-tight">
                              {opt.label}
                            </div>
                            <div
                              className={`text-[11px] mt-0.5 leading-snug ${
                                active ? 'text-zinc-300' : 'text-zinc-500'
                              }`}
                            >
                              {opt.hint}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Anything else you want to share? (Optional)
                    </label>
                    <input
                      type="text"
                      value={discoveryDetailInput}
                      onChange={(e) => setDiscoveryDetailInput(e.target.value)}
                      placeholder="e.g., Found via ChatGPT, Instagram Reel, friend..."
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-xs text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSavingDiscovery || !selectedDiscoverySource}
                    className="w-full py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 disabled:opacity-50 text-white font-medium text-xs transition-colors cursor-pointer flex items-center justify-center gap-2"
                  >
                    <span>
                      {isSavingDiscovery
                        ? 'Saving...'
                        : pendingAuthPayload?.unlockedSession
                        ? 'Continue to Dashboard'
                        : 'Continue'}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </form>
              ) : authMode === 'book_demo' ? (
                <div className="p-6 space-y-4">
                  {loginError && (
                    <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{loginError}</span>
                    </div>
                  )}

                  {pendingConfirmationEmail && (
                    <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5">
                      <Mail className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-emerald-950">
                          Check your inbox for email confirmation
                        </div>
                        <p className="text-[11px] text-emerald-900 leading-relaxed">
                          We sent a confirmation link to{' '}
                          <span className="font-semibold">
                            {pendingConfirmationEmail}
                          </span>
                          . Please click the link in your email to verify your address before signing in.
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="p-4 rounded-xl bg-amber-50/90 border border-amber-200 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-amber-950">
                          Dashboard Locked — Book Your Free Live Demo
                        </div>
                        <p className="text-[11px] text-amber-900 leading-relaxed">
                          {authInfoMessage ||
                            `Your account${
                              pendingAuthPayload?.email
                                ? ` (${pendingAuthPayload.email})`
                                : ''
                            } stays locked until you book a free demo call. Right after our call, our team unlocks your dashboard in 1 click.`}
                        </p>
                      </div>
                    </div>
                  </div>

                  {calendlyEmbedUrl ? (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-zinc-200 overflow-hidden bg-[#FAF9F7]">
                        <iframe
                          src={calendlyEmbedUrl}
                          title="Book a Free Demo Call on Calendly"
                          className="w-full h-[460px] border-0 bg-white"
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <a
                          href={calendlyEmbedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-700 hover:text-zinc-950 underline underline-offset-4"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Open Calendly in New Tab</span>
                        </a>
                        {pendingAuthPayload?.accessToken && (
                          <button
                            type="button"
                            onClick={handleRefreshAccessStatus}
                            disabled={isVerifyingLicense}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>
                              {isVerifyingLicense
                                ? 'Checking...'
                                : 'Already Unlocked? Check Access'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="p-5 rounded-xl bg-[#FAF9F7] border border-zinc-200 space-y-4">
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-zinc-950">
                          Schedule Your Free Brokerage Demo Call
                        </div>
                        <p className="text-xs text-zinc-600 leading-relaxed">
                          Pick a convenient onboarding call slot on our booking
                          calendar or message us directly so we can walk you through
                          the platform and unlock your dashboard.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setShowLicenseModal(false);
                            const el = document.getElementById('send-enquiry');
                            if (el) {
                              el.scrollIntoView({
                                behavior: 'smooth',
                                block: 'start',
                              });
                            }
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer"
                        >
                          <Calendar className="w-3.5 h-3.5" />
                          <span>Pick Date &amp; Time for Free Demo</span>
                        </button>

                        {cleanWaDigits && (
                          <a
                            href={`https://wa.me/${cleanWaDigits}?text=${encodeURIComponent(
                              `Hi, I just signed up with ${
                                pendingAuthPayload?.email || authEmailInput
                              } and would like to book my free demo call.`
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium transition-colors"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>WhatsApp</span>
                          </a>
                        )}

                        {pendingAuthPayload?.accessToken && (
                          <button
                            type="button"
                            onClick={handleRefreshAccessStatus}
                            disabled={isVerifyingLicense}
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-900 text-xs font-medium transition-colors cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                            <span>
                              {isVerifyingLicense ? 'Checking...' : 'Check Access'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t border-zinc-100 text-[11px] text-zinc-500 flex items-center justify-between">
                    <span>Already unlocked or different email?</span>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingAuthPayload(null);
                        setLoginError(null);
                        setAuthInfoMessage(null);
                        setAuthMode('signin');
                      }}
                      className="font-medium text-zinc-950 hover:underline underline-offset-4 cursor-pointer"
                    >
                      Back to Sign In →
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSupabaseEmailAuth} className="p-6 space-y-4">
                  {authInfoMessage && (
                    <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>{authInfoMessage}</span>
                    </div>
                  )}

                  {authMode === 'signup' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                          Your Name
                        </label>
                        <input
                          type="text"
                          value={authNameInput}
                          onChange={(e) => setAuthNameInput(e.target.value)}
                          placeholder="Alex Rivera"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                          Brokerage Name
                        </label>
                        <input
                          type="text"
                          value={authAgencyInput}
                          onChange={(e) => setAuthAgencyInput(e.target.value)}
                          placeholder="Apex Realty"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Email Address
                    </label>
                    <input
                      type="email"
                      required
                      autoFocus
                      value={authEmailInput}
                      onChange={(e) => setAuthEmailInput(e.target.value)}
                      placeholder="you@brokerage.com"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                      Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={authPasswordInput}
                      onChange={(e) => setAuthPasswordInput(e.target.value)}
                      placeholder="Minimum 6 characters"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isVerifyingLicense}
                    className="w-full py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 disabled:opacity-50 text-white font-medium text-xs transition-colors cursor-pointer"
                  >
                    {isVerifyingLicense
                      ? 'Please wait...'
                      : authMode === 'signup'
                      ? 'Create Account'
                      : 'Sign In'}
                  </button>

                  {loginError && (
                    <p className="text-xs text-rose-600 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{loginError}</span>
                    </p>
                  )}

                  <div className="pt-3 border-t border-zinc-100 text-[11px] text-zinc-500 flex items-center justify-between">
                    <span>
                      {authMode === 'signup'
                        ? 'Already have an account?'
                        : 'New to Estate Flow Ai?'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAuthMode(authMode === 'signup' ? 'signin' : 'signup');
                        setLoginError(null);
                        setAuthInfoMessage(null);
                      }}
                      className="font-medium text-zinc-950 hover:underline underline-offset-4 cursor-pointer"
                    >
                      {authMode === 'signup' ? 'Sign In →' : 'Sign Up →'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
