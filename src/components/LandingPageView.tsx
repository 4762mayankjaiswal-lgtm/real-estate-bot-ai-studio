import React, { useState } from 'react';
import {
  ShieldCheck,
  Sparkles,
  Lock,
  KeyRound,
  ArrowRight,
  CheckCircle2,
  MessageSquare,
  Calendar,
  Mail,
  Bot,
  PhoneCall,
  Globe,
  Users,
  Building2,
  AlertCircle,
  ExternalLink,
  Layers,
  Clock,
  Check,
  ChevronRight,
  Send,
  FileCheck2,
  X,
} from 'lucide-react';
import villaSolarisImg from '../assets/images/listing_villa_solaris_1794639287799.jpg';
import mercerPenthouseImg from '../assets/images/listing_mercer_penthouse_1794639289255.jpg';
import pacificBluffImg from '../assets/images/listing_pacific_bluff_1794639289498.jpg';
import beaconTownhouseImg from '../assets/images/listing_beacon_townhouse_1794639290786.jpg';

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

export const LandingPageView: React.FC<LandingPageViewProps> = ({
  onUnlockSuccess,
  portalSettings,
  onEnquirySubmitted,
}) => {
  const [activeShowcaseTab, setActiveShowcaseTab] = useState<
    'workforce' | 'agent_dispatch' | 'sentiment' | 'funnel'
  >('workforce');
  const [showLicenseModal, setShowLicenseModal] = useState(false);
  const [showKeyText, setShowKeyText] = useState(false);

  // Multi-Tenant Auth Modal State (Sign In | Activate Account | Quick License Key)
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'license'>(
    'license'
  );
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isVerifyingLicense, setIsVerifyingLicense] = useState(false);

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

  const brandName = portalSettings?.brandName || 'Atelier Estate AI';
  const whatsappNumber = portalSettings?.whatsappNumber || '';
  const calendlyUrl = portalSettings?.calendlyUrl || '';

  const handleVerifyLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setIsVerifyingLicense(true);

    const normalizedEmail = loginEmail.trim().toLowerCase();
    const normalizedSecret =
      authMode === 'license'
        ? licenseKeyInput.trim().toLowerCase()
        : loginPassword.trim().toLowerCase();
    const isTemporaryWord =
      (authMode === 'login' || authMode === 'license') &&
      normalizedEmail === 'temporary' &&
      normalizedSecret === 'temporary';

    const unlockStaticTemporaryWorkspace = () => {
      onUnlockSuccess({
        role: 'CLIENT',
        agencyName: `${brandName} Preview`,
        clientName: 'Temporary Access',
        clientEmail: 'temporary',
        licenseKey: 'temporary',
        planTier: 'Enterprise',
      });
    };

    try {
      const endpoint =
        authMode === 'login'
          ? '/api/auth/tenant-login'
          : authMode === 'register'
          ? '/api/auth/tenant-register'
          : '/api/auth/verify-license';

      const payload =
        authMode === 'login'
          ? { email: loginEmail.trim(), password: loginPassword }
          : authMode === 'register'
          ? {
              email: loginEmail.trim(),
              password: loginPassword,
              licenseKey: licenseKeyInput.trim(),
            }
          : {
              email: loginEmail.trim(),
              licenseKey: licenseKeyInput.trim(),
            };

      const resp = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        if (isTemporaryWord) {
          unlockStaticTemporaryWorkspace();
          return;
        }
        setLoginError(
          'This static deployment does not have a live auth server connected yet. Use "temporary" as both ID and password/key to open the workspace preview.'
        );
        return;
      }

      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        if (resp.status === 404 && isTemporaryWord) {
          unlockStaticTemporaryWorkspace();
          return;
        }
        setLoginError(
          data.error ||
            'Authentication failed. Verify your email, password, or active brokerage license key.'
        );
      } else {
        onUnlockSuccess({
          ...data.session,
          token: data.token,
        });
      }
    } catch (err: any) {
      if (isTemporaryWord) {
        unlockStaticTemporaryWorkspace();
        return;
      }
      setLoginError(err?.message || 'Unable to sign in to workspace.');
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
          message,
          source: 'Built-In Public Landing Page',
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

  return (
    <div className="min-h-screen bg-[#FAF9F7] text-zinc-900 antialiased selection:bg-zinc-900 selection:text-white">
      {/* Sticky Architectural Navigation Header — Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 bg-[#FAF9F7]/90 backdrop-blur-md border-b border-zinc-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
          <a href="#" className="flex items-center gap-2.5 shrink-0">
            <span className="w-8 h-8 rounded-lg bg-zinc-950 text-white flex items-center justify-center font-serif font-semibold text-sm tracking-tight">
              AE
            </span>
            <span className="font-serif text-xl font-semibold tracking-tight text-zinc-950 whitespace-nowrap">
              {brandName}
            </span>
          </a>

          <nav className="hidden lg:flex items-center gap-8 text-[13px] font-medium text-zinc-600">
            <a
              href="#platform-tour"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Platform
            </a>
            <a
              href="#owner-workflow"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Agent Dispatch
            </a>
            <a
              href="#portfolio-bento"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Portfolio &amp; CRM
            </a>
            <a
              href="#send-enquiry"
              className="hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
            >
              Schedule Call
            </a>
          </nav>

          <button
            onClick={() => {
              setLoginError(null);
              setShowLicenseModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-zinc-300" />
            <span>Client Sign In</span>
          </button>
        </div>
      </header>

      {/* Hero Section — 60/40 Asymmetric Editorial Split */}
      <section className="relative pt-14 pb-20 lg:pt-24 lg:pb-28 border-b border-zinc-200/80 overflow-hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-12 items-center">
            {/* Left Column (7 Cols) */}
            <div className="lg:col-span-7 space-y-8">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500">
                Brokerage AI Operating System · Zero Employee Logins
              </p>

              <h1 className="font-serif text-4xl sm:text-5xl lg:text-[62px] font-semibold tracking-tight text-zinc-950 leading-[1.04] text-balance">
                Convert Inbound Property Inquiries Into{' '}
                <span className="italic font-normal text-zinc-600">
                  Confirmed Showings
                </span>{' '}
                in 8 Seconds.
              </h1>

              <p className="text-base sm:text-[17px] text-zinc-600 leading-relaxed max-w-2xl">
                78% of luxury real estate commissions go to the first brokerage
                that responds. Deploy 6 specialized AI Employees that qualify
                buyers across Voice, WhatsApp, Instagram, and Web 24/7, guard
                your Master Schedule against conflicts, and email{' '}
                <strong className="text-zinc-900 font-semibold">
                  RFC 5545 Calendar Invites (.ics)
                </strong>{' '}
                directly to your field agents.
              </p>

              <div className="flex flex-wrap items-center gap-3.5 pt-1">
                <a
                  href="#send-enquiry"
                  className="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-white font-medium text-sm transition-colors whitespace-nowrap"
                >
                  <PhoneCall className="w-4 h-4 text-zinc-300" />
                  <span>Book Onboarding Call</span>
                  <ArrowRight className="w-4 h-4 text-zinc-400" />
                </a>

                <button
                  onClick={() => setShowLicenseModal(true)}
                  className="inline-flex items-center gap-2 px-5 py-3.5 rounded-xl border border-zinc-300 hover:border-zinc-900 bg-white text-zinc-900 font-medium text-sm transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Lock className="w-4 h-4 text-zinc-500" />
                  <span>Unlock with License Key</span>
                </button>
              </div>

              {/* Architectural Metric Hairline Grid */}
              <div className="grid grid-cols-3 gap-6 pt-8 border-t border-zinc-200/90 max-w-xl">
                <div>
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 font-mono tabular-nums">
                    6.8s
                  </div>
                  <div className="text-xs text-zinc-500 mt-1">
                    Avg. Omnichannel Reply
                  </div>
                </div>
                <div className="border-l border-zinc-200 pl-6">
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 font-mono tabular-nums">
                    3.4×
                  </div>
                  <div className="text-xs text-zinc-500 mt-1">
                    More Private Showings
                  </div>
                </div>
                <div className="border-l border-zinc-200 pl-6">
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-emerald-700 font-mono tabular-nums">
                    100%
                  </div>
                  <div className="text-xs text-zinc-500 mt-1">
                    Direct .ics Agent Dispatch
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
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/85 via-zinc-950/20 to-transparent" />
                  <div className="absolute bottom-4 left-5 right-5 text-white">
                    <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-[0.12em] text-zinc-300">
                      <span>Trousdale Estates · Beverly Hills</span>
                      <span className="text-emerald-300 tabular-nums">
                        Intent 96/100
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

                {/* Single-Elevation Hairline Execution Trace (No nested cards) */}
                <div className="px-5 py-4 bg-white">
                  <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-400 pb-3 border-b border-zinc-100">
                    <span>Autonomous Execution Trace</span>
                    <span className="text-emerald-700 font-mono tabular-nums">
                      Completed · 6.4s
                    </span>
                  </div>

                  <div className="divide-y divide-zinc-100">
                    <div className="py-3 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-900">
                          01 · Elena qualified buyer intent
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                          +1.9s
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        Jonathan Pierce confirmed $7M cash allocation and
                        requested a Thursday 2:00 PM private tour.
                      </p>
                    </div>

                    <div className="py-3 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-900">
                          02 · Julian verified agent calendar
                        </span>
                        <span className="font-mono text-[11px] text-emerald-700 tabular-nums">
                          0 conflicts
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        Master schedule cleared for Senior Partner Victoria
                        Sterling on Thursday at 2:00 PM.
                      </p>
                    </div>

                    <div className="pt-3 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-900">
                          03 · Direct .ics invite dispatched
                        </span>
                        <span className="font-mono text-[11px] text-zinc-500">
                          Resend / Brevo
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">
                        Sent calendar file &amp; buyer dossier to{' '}
                        <span className="font-mono text-[11px] text-zinc-900">
                          victoria@atelierestate.com
                        </span>{' '}
                        without requiring agent login.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive SaaS Platform & AI Bots Showcase */}
      <section
        id="platform-tour"
        className="py-20 lg:py-28 border-b border-zinc-200/80 bg-white"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between mb-12 gap-6">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
                Inside the Brokerage Command Center
              </p>
              <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
                Inspect the 4 Pillars of Your AI Workforce
              </h2>
              <p className="text-sm sm:text-base text-zinc-600 mt-2 max-w-2xl">
                Real interface views from the brokerage operating system,
                designed for agency owners to oversee leads, AI bots, and human
                agent showings from one unified workspace.
              </p>
            </div>

            {/* Clean Architectural Segmented Bar */}
            <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-zinc-100 border border-zinc-200/70">
              {[
                {
                  id: 'workforce',
                  label: '01 · 6 AI Employees',
                  icon: Bot,
                },
                {
                  id: 'agent_dispatch',
                  label: '02 · .ics Dispatch',
                  icon: Calendar,
                },
                {
                  id: 'sentiment',
                  label: '03 · Sentiment Brief',
                  icon: Sparkles,
                },
                {
                  id: 'funnel',
                  label: '04 · Deal Funnel',
                  icon: Layers,
                },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = activeShowcaseTab === tab.id;
                return (
                  <button
                    key={tab.id}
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
                workspace.atelierestate.ai / {activeShowcaseTab}
              </div>
              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                <span>Owner Command View · License Protected</span>
              </div>
            </div>

            {/* Tab 1: 6 Specialized AI Employees */}
            {activeShowcaseTab === 'workforce' && (
              <div className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                <div className="lg:col-span-7 space-y-5">
                  <div>
                    <span className="text-[11px] font-mono uppercase tracking-[0.15em] text-zinc-500">
                      Autonomous Multi-Agent Architecture
                    </span>
                    <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 mt-1 text-balance">
                      6 Specialized Real Estate AI Employees Working in Sync
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {[
                      {
                        name: 'Clara · AI Receptionist',
                        role: 'Voice & Web Concierge',
                        desc: 'Greets inbound website & phone visitors 24/7, captures contact info, and routes hot buyers.',
                      },
                      {
                        name: 'Elena · Lead Response Specialist',
                        role: 'WhatsApp & Instagram',
                        desc: 'Replies in under 8 seconds on WhatsApp & IG, qualifying budget, pre-approval, and move-in timeline.',
                      },
                      {
                        name: 'Marcus · CRM Data Analyst',
                        role: 'Lead Scoring & Comps',
                        desc: 'Scores buyer sentiment from 0–100 and matches inquiries against your active property portfolio.',
                      },
                      {
                        name: 'Julian · Calendar Specialist',
                        role: 'Conflict Guard & .ics Dispatch',
                        desc: 'Checks your Brokerage Master Schedule and emails RFC 5545 .ics calendar invites to field agents.',
                      },
                      {
                        name: 'Maya · Social Media Manager',
                        role: 'Instagram & Campaigns',
                        desc: 'Turns DM comments and story replies into structured CRM leads and sends property brochures.',
                      },
                      {
                        name: 'Aria · Follow-Up Coordinator',
                        role: 'Resend & Brevo Drip Engine',
                        desc: 'Executes multi-day email & WhatsApp follow-up sequences until the buyer books a viewing.',
                      },
                    ].map((bot) => (
                      <div
                        key={bot.name}
                        className="p-4 rounded-xl bg-white border border-zinc-200/80 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-zinc-950 text-sm">
                            {bot.name}
                          </span>
                          <span className="text-[11px] font-mono text-emerald-700 shrink-0">
                            Active
                          </span>
                        </div>
                        <div className="text-[11px] font-medium text-zinc-500">
                          {bot.role}
                        </div>
                        <p className="text-xs text-zinc-600 leading-relaxed">
                          {bot.desc}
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
                        Omnichannel AI Inbox · Live Qualification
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
                      SoHo is available. I have sent the floorplan brochure to
                      your email. Senior Partner Victoria Sterling has Friday at
                      11:00 AM or 3:00 PM open—would either work?&rdquo;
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
                        <strong>Julian (AI):</strong> Booked Friday 11:00 AM &amp;
                        emailed <code className="font-mono">.ics</code> invite
                        to Victoria Sterling.
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: Owner-Centric Human Agent Showing Dispatcher */}
            {activeShowcaseTab === 'agent_dispatch' && (
              <div className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <div className="lg:col-span-5 space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-[0.15em] text-emerald-700">
                    Zero Employee Logins Needed
                  </div>
                  <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 text-balance">
                    Built for the Brokerage Owner—Agents Never Need Dashboard
                    Logins
                  </h3>
                  <p className="text-sm text-zinc-600 leading-relaxed">
                    Never chase field agents to connect personal OAuth
                    accounts. Enter each agent&apos;s{' '}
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
                        Prevents two buyers from ever booking the same human
                        agent at the same hour.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>Direct RFC 5545 (.ics) Calendar Invites:</strong>{' '}
                        Emails standard calendar invites via Resend, Brevo, or
                        SMTP directly to agent and buyer.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <Check className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      <span>
                        <strong>1-Tap Mobile Calendar Accept:</strong> Agents
                        accept from Apple Calendar, Google Calendar, or Outlook
                        directly on their phone.
                      </span>
                    </li>
                  </ul>
                </div>

                <div className="lg:col-span-7 rounded-xl bg-white border border-zinc-200/90 p-6 space-y-5">
                  <div className="flex items-center justify-between border-b border-zinc-100 pb-4">
                    <div>
                      <div className="text-sm font-semibold text-zinc-950">
                        Human Agent Roster &amp; Direct Calendar Dispatch
                      </div>
                      <div className="text-xs text-zinc-500">
                        Managed centrally · Instant .ics email delivery
                      </div>
                    </div>
                    <span className="text-xs font-mono text-zinc-600 tabular-nums">
                      3 Field Agents Active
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
                        victoria@atelierestate.com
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
                        devon@atelierestate.com
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-zinc-200/60 text-[11px] text-zinc-600">
                        <span className="text-emerald-700 font-medium">
                          Direct .ics ready
                        </span>
                        <span className="tabular-nums">3 tours this week</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-zinc-100 text-xs text-zinc-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-zinc-950">
                        Automated Showing Dispatch Packet:
                      </span>{' '}
                      Includes <code className="font-mono">.ics</code>{' '}
                      attachment, buyer phone, and AI sentiment briefing.
                    </div>
                    <span className="text-[11px] font-mono text-emerald-700 shrink-0">
                      Zero Agent OAuth
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 3: AI Lead Sentiment Analyzer */}
            {activeShowcaseTab === 'sentiment' && (
              <div className="p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
                <div className="lg:col-span-5 space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-[0.15em] text-zinc-500">
                    1-Click Deal Intelligence
                  </div>
                  <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950 text-balance">
                    Instant AI Buyer Sentiment &amp; Executive Deal Briefing
                  </h3>
                  <p className="text-sm text-zinc-600 leading-relaxed">
                    Evaluate every WhatsApp reply, phone negotiation, budget
                    signal, and listing match to score intent 0–100 and surface
                    recommended next steps.
                  </p>
                </div>

                <div className="lg:col-span-7 rounded-xl bg-white border border-zinc-200/90 p-6 space-y-4">
                  <div className="flex items-center justify-between border-b border-zinc-100 pb-3.5">
                    <div>
                      <div className="text-sm font-semibold text-zinc-950">
                        Executive AI Briefing · Alexander Wright
                      </div>
                      <div className="text-xs text-zinc-500">
                        Pacific Bluff Glass Estate ($12,500,000)
                      </div>
                    </div>
                    <span className="text-xs font-mono font-semibold text-emerald-700 tabular-nums">
                      High Intent · 95/100
                    </span>
                  </div>
                  <p className="text-xs text-zinc-600 leading-relaxed">
                    &ldquo;Buyer has verified liquidity and requested coastal
                    bluff geotechnical disclosures plus private helipad clearance.
                    Strong urgency ahead of Q2 relocation.&rdquo;
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-100 text-xs">
                    <div className="space-y-1">
                      <div className="font-semibold text-zinc-950">
                        01 · Immediate Action
                      </div>
                      <p className="text-zinc-600">
                        Assign Senior Partner Victoria Sterling &amp; dispatch
                        Saturday 11:00 AM private viewing invite (.ics).
                      </p>
                    </div>
                    <div className="space-y-1">
                      <div className="font-semibold text-zinc-950">
                        02 · Follow-Up Packet
                      </div>
                      <p className="text-zinc-600">
                        Send Malibu coastal architectural comps packet via
                        connected Resend or Brevo email.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 4: 6-Stage Real Estate Conversion Funnel */}
            {activeShowcaseTab === 'funnel' && (
              <div className="p-6 sm:p-10 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="text-[11px] font-mono uppercase tracking-[0.15em] text-zinc-500">
                      Full Pipeline Transparency
                    </div>
                    <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-zinc-950">
                      6-Stage Real Estate Conversion Funnel
                    </h3>
                  </div>
                  <span className="text-xs font-mono font-semibold text-zinc-800 tabular-nums">
                    Active Pipeline Volume: $48.6M
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
                  {[
                    {
                      stage: '01 · Inbound',
                      count: '54 Leads',
                      sub: 'Web, WhatsApp, IG',
                      accent: 'border-zinc-200/80 bg-white',
                    },
                    {
                      stage: '02 · AI Qualified',
                      count: '41 Leads',
                      sub: '76% Qualification',
                      accent: 'border-zinc-200/80 bg-white',
                    },
                    {
                      stage: '03 · Follow-Up',
                      count: '35 Leads',
                      sub: 'Resend / Brevo / WA',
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
                      sub: 'Under Negotiation',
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

      {/* Architectural Portfolio & Omnichannel Grid */}
      <section
        id="portfolio-bento"
        className="py-20 lg:py-28 border-b border-zinc-200/80"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mb-12">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
              Curated for High-Performing Brokerages
            </p>
            <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
              Every Listing Synchronized With Your AI Workforce
            </h2>
            <p className="text-sm sm:text-base text-zinc-600 mt-2">
              Your AI employees know every bedroom count, architectural
              highlight, price floor, and assigned closing agent across your
              active inventory.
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
                stats: '14 buyers qualified by Elena',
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
                stats: '94/100 avg buyer intent',
              },
            ].map((prop) => (
              <div
                key={prop.title}
                className="group rounded-2xl bg-white border border-zinc-200/90 overflow-hidden transition-colors hover:border-zinc-300"
              >
                <div className="relative aspect-[16/10] overflow-hidden bg-zinc-100">
                  <img
                    src={prop.img}
                    alt={prop.title}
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
                  <div className="pt-3 border-t border-zinc-100 flex items-center justify-between text-xs text-zinc-500">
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

      {/* Owner-Driven Onboarding & License Key Delivery Flow */}
      <section
        id="owner-workflow"
        className="py-20 lg:py-24 border-b border-zinc-200/80 bg-white"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mb-12">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500 mb-2">
              White-Glove Deployment &amp; License Lock
            </p>
            <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
              How We Onboard Your Brokerage &amp; Issue Your License Key
            </h2>
            <p className="text-sm sm:text-base text-zinc-600 mt-2">
              To ensure verified email deliverability and custom WhatsApp/voice
              webhook mapping, each workspace is provisioned on a guided call
              and protected by a private License Key.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="p-6 rounded-2xl bg-[#FAF9F7] border border-zinc-200/80 space-y-3">
              <div className="font-mono text-xs font-semibold text-zinc-400">
                01
              </div>
              <h3 className="font-serif text-xl font-semibold text-zinc-950">
                Submit Enquiry &amp; 15-Min Call
              </h3>
              <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                Complete the enquiry form below. We connect via call or
                WhatsApp to review your lead sources, inventory, and human agent
                roster.
              </p>
            </div>

            <div className="p-6 rounded-2xl bg-[#FAF9F7] border border-zinc-200/80 space-y-3">
              <div className="font-mono text-xs font-semibold text-zinc-400">
                02
              </div>
              <h3 className="font-serif text-xl font-semibold text-zinc-950">
                Channel Setup &amp; Domain Verification
              </h3>
              <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                We configure your Resend/Brevo transactional domain, website
                lead webhook, outbound voice triggers, and Master Schedule
                dispatch rules.
              </p>
            </div>

            <div className="p-6 rounded-2xl bg-[#FAF9F7] border border-zinc-900/20 space-y-3">
              <div className="font-mono text-xs font-semibold text-emerald-700">
                03
              </div>
              <h3 className="font-serif text-xl font-semibold text-zinc-950">
                Instant Unlock via License Key
              </h3>
              <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">
                Receive your dedicated{' '}
                <code className="font-mono text-xs text-zinc-900">
                  ESTATE-PRO-XXXX
                </code>{' '}
                key and sign in at the top of this page to enter your live
                command center.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* B2B Send Enquiry & Strategy Call Section */}
      <section id="send-enquiry" className="py-24">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl bg-white border border-zinc-200/90 p-8 sm:p-12">
            <div className="max-w-2xl mb-8">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-700 mb-2">
                Deploy in Your Real Estate Agency
              </p>
              <h2 className="font-serif text-3xl sm:text-4xl font-semibold text-zinc-950 tracking-tight text-balance">
                Send Enquiry &amp; Schedule Your Onboarding Call
              </h2>
              <p className="text-sm text-zinc-600 mt-2">
                Submit your agency details below to schedule your guided
                onboarding call and workspace provisioning.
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
                      className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                      className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                      className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                      className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                      className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                      className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                    Which Channels &amp; Workflows Do You Want to Automate?
                  </label>
                  <textarea
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="e.g., AI outbound qualification calls, WhatsApp auto-qualification, Resend/Brevo email follow-ups, and direct .ics calendar invites for our field agents..."
                    className="w-full px-4 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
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
                      : 'Submit Enquiry & Book Strategy Call'}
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
                      Your details ({email} · {phone}) have been saved to our
                      Admin Enquiries Hub
                      {enquirySuccess.emailAlertStatus
                        ? ` (${enquirySuccess.emailAlertStatus})`
                        : ''}
                      . Pick your preferred Strategy Call Date & Time below so
                      we can walk you through the platform and issue your
                      License Key:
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
                      <span>Select Your Strategy Call Date & Time Slot</span>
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
                            : 'Confirm Strategy Call Slot'}
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <div className="p-4 rounded-xl bg-white border border-emerald-300 text-xs text-emerald-950 flex items-center gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      <strong>Strategy Call Confirmed:</strong>{' '}
                      {bookedCallConfirmed}. We will connect with you at{' '}
                      <strong>{phone}</strong> ({email}).
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {cleanWaDigits ? (
                    <a
                      href={`https://wa.me/${cleanWaDigits}?text=${encodeURIComponent(
                        `Hi! I just submitted an enquiry for ${agencyName || 'our brokerage'} (${contactName}, ${phone}) and would like to schedule our onboarding call & get our License Key.`
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-xs transition shadow-xs"
                    >
                      <MessageSquare className="w-4 h-4" />
                      <span>
                        Chat on WhatsApp Now (+{cleanWaDigits})
                      </span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : (
                    <a
                      href={`mailto:${
                        enquirySuccess.notificationEmail ||
                        'khushi4762@gmail.com'
                      }?subject=${encodeURIComponent(
                        `Onboarding Call & License Key Request — ${agencyName || contactName}`
                      )}&body=${encodeURIComponent(
                        `Hi,\n\nI just submitted an enquiry for ${agencyName} (${contactName}, Phone: ${phone}). Let's connect for our onboarding call.`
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
                      <span>Open External Calendar Link</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}

                  <button
                    onClick={() => setShowLicenseModal(true)}
                    className="inline-flex items-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-xs transition cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-slate-600" />
                    <span>Already Have a Key? Sign In</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="py-10 border-t border-zinc-200/80 bg-white text-xs text-zinc-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="w-7 h-7 rounded-lg bg-zinc-950 text-white flex items-center justify-center font-serif font-semibold text-xs">
              AE
            </span>
            <span className="font-medium text-zinc-700">
              © {new Date().getFullYear()} {brandName}. Built for Luxury Real
              Estate Brokerages.
            </span>
          </div>
          <button
            onClick={() => {
              setLoginError(null);
              setShowLicenseModal(true);
            }}
            className="text-zinc-900 font-medium hover:underline underline-offset-4 cursor-pointer inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5 text-zinc-500" />
            <span>Client Portal Sign In</span>
          </button>
        </div>
      </footer>

      {/* Secure License Sign-In Modal */}
      {showLicenseModal && (
        <div className="fixed inset-0 z-50 bg-zinc-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-zinc-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-5 border-b border-zinc-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-zinc-950 text-white flex items-center justify-center">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-zinc-950 leading-tight">
                    Brokerage Workspace Sign In
                  </h3>
                  <p className="text-[11px] text-zinc-500">
                    Encrypted License Key Authentication
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowLicenseModal(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleVerifyLicense} className="p-6 space-y-4">
              {/* Segmented Auth Mode Switcher */}
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-zinc-100 border border-zinc-200/70">
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('login');
                    setLoginError(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    authMode === 'login'
                      ? 'bg-white text-zinc-950 shadow-2xs'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  Email Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('register');
                    setLoginError(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    authMode === 'register'
                      ? 'bg-white text-zinc-950 shadow-2xs'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('license');
                    setLoginError(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    authMode === 'license'
                      ? 'bg-white text-zinc-950 shadow-2xs'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  License Key
                </button>
              </div>

              {loginError && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{loginError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                  Work Email or Sign-In ID
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="name@brokerage.com or temporary"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                />
              </div>

              {(authMode === 'login' || authMode === 'register') && (
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                    {authMode === 'register'
                      ? 'Create Password (min. 8 characters)'
                      : 'Password'}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={authMode === 'register' ? 8 : 1}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                  />
                </div>
              )}

              {(authMode === 'register' || authMode === 'license') && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-zinc-700">
                      Brokerage License Key
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowKeyText((prev) => !prev)}
                      className="text-[11px] font-medium text-zinc-500 hover:text-zinc-950 cursor-pointer"
                    >
                      {showKeyText ? 'Hide Key' : 'Show Key'}
                    </button>
                  </div>
                  <input
                    type={showKeyText ? 'text' : 'password'}
                    required
                    value={licenseKeyInput}
                    onChange={(e) => setLicenseKeyInput(e.target.value)}
                    placeholder="••••-••••-••••"
                    autoComplete="off"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-zinc-200 font-mono text-sm text-zinc-950 focus:border-zinc-900 focus:bg-white focus:outline-none transition-colors"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={isVerifyingLicense}
                className="w-full py-3 rounded-xl bg-zinc-950 hover:bg-zinc-800 disabled:opacity-50 text-white font-medium text-xs transition-colors cursor-pointer"
              >
                {isVerifyingLicense
                  ? 'Signing In...'
                  : authMode === 'login'
                  ? 'Sign In to Private Workspace'
                  : authMode === 'register'
                  ? 'Activate Private Account & Sign In'
                  : 'Verify License & Unlock Workspace'}
              </button>

              <p className="text-[11px] text-zinc-500 leading-relaxed">
                Each brokerage gets a cryptographically isolated AES-256-GCM
                vault and private workspace on this server.
              </p>

              <div className="pt-3 border-t border-zinc-100 text-[11px] text-zinc-500 leading-relaxed flex items-center justify-between">
                <span>Need a Brokerage License Key?</span>
                <a
                  href="#send-enquiry"
                  onClick={() => setShowLicenseModal(false)}
                  className="font-medium text-zinc-950 hover:underline underline-offset-4"
                >
                  Book Onboarding Call →
                </a>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
