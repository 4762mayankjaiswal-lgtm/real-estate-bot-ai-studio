import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PhoneCall,
  PhoneOff,
  Play,
  Sparkles,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Search,
  Send,
  Calendar,
  FileText,
  SlidersHorizontal,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  BuyerVerdict,
  ClientLead,
  HumanAgent,
  NegotiationPlaybookConfig,
  PropertyListing,
  VoiceCallRecord,
} from '../types/brokerage';
import { LlmProviderSettings } from './GuidedOnboardingModal';

interface TelephonyState {
  telnyxConnected: boolean;
  telnyxFromNumber: string;
  twilioConnected: boolean;
  twilioFromNumber: string;
  activeProvider: 'twilio' | 'telnyx' | 'browser_voice';
}

interface AiBuyerCallsViewProps {
  leads: ClientLead[];
  properties: PropertyListing[];
  humanAgents: HumanAgent[];
  llmSettings: LlmProviderSettings;
  initialLeadId?: string | null;
  onClearInitialLead?: () => void;
  onUpdateLeadFromCall: (
    leadId: string,
    updates: Partial<ClientLead>
  ) => void;
  onBookShowingForLead: (lead: ClientLead, property?: PropertyListing) => void;
  onLogActivity: (entry: {
    title: string;
    detail: string;
    category: 'VOICE_CALL' | 'AI_TASK' | 'SYSTEM';
    channelOrTool: string;
  }) => void;
}

function getTenantSessionHeaders(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? localStorage.getItem('atelier_license_token_v1') || ''
      : '';
  return token ? { 'X-Tenant-Session': token } : {};
}

function getAiHeaders(llmSettings: LlmProviderSettings): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...getTenantSessionHeaders(),
  };
  if (llmSettings.apiKey) {
    headers['x-llm-api-key'] = llmSettings.apiKey;
    headers['x-llm-provider'] = llmSettings.provider;
    headers['x-llm-model'] = llmSettings.model;
    if (llmSettings.baseUrl) headers['x-llm-base-url'] = llmSettings.baseUrl;
  }
  return headers;
}

function formatShortDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function verdictTone(verdict: BuyerVerdict): string {
  switch (verdict) {
    case 'Verified Real Buyer':
      return 'text-emerald-700';
    case 'Negotiating Offer':
      return 'text-blue-700';
    case 'Warm Nurture':
      return 'text-amber-700';
    case 'Window Shopper':
      return 'text-rose-700';
  }
}

export const AiBuyerCallsView: React.FC<AiBuyerCallsViewProps> = ({
  leads,
  properties,
  humanAgents,
  llmSettings,
  initialLeadId,
  onClearInitialLead,
  onUpdateLeadFromCall,
  onBookShowingForLead,
  onLogActivity,
}) => {
  const [subTab, setSubTab] = useState<
    'queue' | 'live_call' | 'dossiers' | 'guardrails'
  >('queue');

  const [loadingStatus, setLoadingStatus] = useState(true);
  const [calls, setCalls] = useState<VoiceCallRecord[]>([]);
  const [telephony, setTelephony] = useState<TelephonyState>({
    telnyxConnected: false,
    telnyxFromNumber: '',
    twilioConnected: false,
    twilioFromNumber: '',
    activeProvider: 'browser_voice',
  });
  const [webhookUrls, setWebhookUrls] = useState<{
    twilioVoiceWebhook: string;
    twilioStatusWebhook: string;
    telnyxVoiceWebhook: string;
    outboundTriggerWebhook: string;
  }>({
    twilioVoiceWebhook: '',
    twilioStatusWebhook: '',
    telnyxVoiceWebhook: '',
    outboundTriggerWebhook: '',
  });
  const [triggerSecret, setTriggerSecret] = useState('');
  const [rotatingSecret, setRotatingSecret] = useState(false);

  // Playbook State
  const [playbook, setPlaybook] = useState<NegotiationPlaybookConfig>({
    agentPersonaName: 'Marcus Vance',
    negotiationStyle: 'consultative',
    maxDiscountPct: 4,
    maxClosingCredit: 25000,
    commissionFloorPct: 2.5,
    requirePreApproval: true,
    customScriptInstructions: '',
    autoDialNewLeads: false,
    maxCallTurns: 8,
  });
  const [savingPlaybook, setSavingPlaybook] = useState(false);

  // Queue & Batch Auto-Pilot State
  const [queueFilter, setQueueFilter] = useState<
    'all' | 'uncalled' | 'real_buyers' | 'disqualified'
  >('all');
  const [queueSearch, setQueueSearch] = useState('');
  const [selectedQueueIds, setSelectedQueueIds] = useState<string[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);

  // Live Call Room State
  const [selectedLeadId, setSelectedLeadId] = useState<string>(
    leads[0]?.id || ''
  );
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(
    properties[0]?.id || ''
  );
  const [callDialMode, setCallDialMode] = useState<'browser' | 'pstn'>(
    'browser'
  );
  const [activeCall, setActiveCall] = useState<VoiceCallRecord | null>(null);
  const [startingCall, setStartingCall] = useState(false);
  const [sendingTurn, setSendingTurn] = useState(false);
  const [finalizingCall, setFinalizingCall] = useState(false);
  const [buyerInputText, setBuyerInputText] = useState('');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [isListeningMic, setIsListeningMic] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);

  // Dossiers expand state
  const [dossierFilter, setDossierFilter] = useState<'all' | BuyerVerdict>('all');
  const [expandedCallId, setExpandedCallId] = useState<string | null>(null);

  // Phone line connection form state
  const [phoneProviderTab, setPhoneProviderTab] = useState<'twilio' | 'telnyx'>(
    'twilio'
  );
  const [twilioSid, setTwilioSid] = useState('');
  const [twilioToken, setTwilioToken] = useState('');
  const [twilioFrom, setTwilioFrom] = useState('');
  const [telnyxKey, setTelnyxKey] = useState('');
  const [telnyxConnId, setTelnyxConnId] = useState('');
  const [telnyxFrom, setTelnyxFrom] = useState('');
  const [connectingPhone, setConnectingPhone] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<any>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const fetchStatus = useCallback(async (silent = false) => {
    if (!silent) setLoadingStatus(true);
    try {
      const res = await fetch('/api/voice-qualifier/status', {
        credentials: 'include',
        headers: getTenantSessionHeaders(),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (data.playbook) setPlaybook(data.playbook);
        if (data.telephony) setTelephony(data.telephony);
        if (Array.isArray(data.calls)) {
          setCalls(data.calls);
          setActiveCall((prev) => {
            if (!prev) return prev;
            const refreshed = data.calls.find((c: VoiceCallRecord) => c.id === prev.id);
            return refreshed || prev;
          });
        }
        if (data.webhookUrls) setWebhookUrls(data.webhookUrls);
        if (data.triggerSecret) setTriggerSecret(data.triggerSecret);
      }
    } catch {
      // keep existing state
    } finally {
      if (!silent) setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // Auto-poll live Twilio / Telnyx autonomous PSTN calls every 2.5s while ringing or conversing
  useEffect(() => {
    if (
      !activeCall ||
      (activeCall.callMode !== 'Twilio Phone' &&
        activeCall.callMode !== 'Telnyx Phone') ||
      (activeCall.status !== 'Dialing' && activeCall.status !== 'Active')
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void fetchStatus(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeCall, fetchStatus]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeCall?.transcript.length]);

  const stopAudioPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  };

  const speakNegotiatorReply = useCallback(
    async (text: string) => {
      if (!voiceEnabled || !text.trim()) return;
      stopAudioPlayback();
      setIsSpeaking(true);

      try {
        const res = await fetch('/api/voice-qualifier/tts', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...getTenantSessionHeaders(),
          },
          body: JSON.stringify({ text, voice: 'Kore' }),
        });
        const data = await res.json();
        if (res.ok && data.ok && data.audioBase64) {
          const audio = new Audio(
            `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`
          );
          audioRef.current = audio;
          audio.onended = () => setIsSpeaking(false);
          audio.onerror = () => setIsSpeaking(false);
          await audio.play();
          return;
        }
      } catch {
        // Fallback cleanly to browser speech synthesis below
      }

      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.02;
        utter.onend = () => setIsSpeaking(false);
        utter.onerror = () => setIsSpeaking(false);
        window.speechSynthesis.speak(utter);
      } else {
        setIsSpeaking(false);
      }
    },
    [voiceEnabled]
  );

  // Match latest call per leadId for fast CRM queue display
  const latestCallByLeadId = useMemo(() => {
    const map = new Map<string, VoiceCallRecord>();
    for (const c of calls) {
      if (!map.has(c.leadId)) {
        map.set(c.leadId, c);
      }
    }
    return map;
  }, [calls]);

  const stats = useMemo(() => {
    const completed = calls.length;
    const realBuyers = calls.filter(
      (c) => c.extraction?.verdict === 'Verified Real Buyer'
    ).length;
    const negotiating = calls.filter(
      (c) => c.extraction?.verdict === 'Negotiating Offer'
    ).length;
    const savedHours = ((completed * 18) / 60).toFixed(1);
    return { completed, realBuyers, negotiating, savedHours };
  }, [calls]);

  const handleStartCallForLead = useCallback(
    async (lead: ClientLead, modeOverride?: 'browser' | 'pstn') => {
      setNotice(null);
      setSelectedLeadId(lead.id);

      const matchedProp =
        properties.find(
          (p) =>
            p.id === selectedPropertyId ||
            lead.propertyInterest
              .toLowerCase()
              .includes(p.title.toLowerCase()) ||
            lead.propertyInterest
              .toLowerCase()
              .includes(p.neighborhood.toLowerCase())
        ) || properties[0];

      if (matchedProp) setSelectedPropertyId(matchedProp.id);
      setSubTab('live_call');
      setStartingCall(true);

      try {
        const res = await fetch('/api/voice-qualifier/start-call', {
          method: 'POST',
          credentials: 'include',
          headers: getAiHeaders(llmSettings),
          body: JSON.stringify({
            lead,
            property: matchedProp || {
              title: lead.propertyInterest,
              price: lead.budget,
            },
            mode: modeOverride || callDialMode,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.call) {
          throw new Error(data.error || 'Could not start AI call.');
        }

        setActiveCall(data.call);
        setCalls((prev) => [
          data.call,
          ...prev.filter((c) => c.id !== data.call.id),
        ]);

        const opening = data.call.transcript?.[0]?.text || '';
        if (opening && (modeOverride || callDialMode) === 'browser') {
          void speakNegotiatorReply(opening);
        }

        onLogActivity({
          title: `AI Qualification Call Started · ${lead.name}`,
          detail: `${data.call.callMode} for ${data.call.propertyTitle}`,
          category: 'VOICE_CALL',
          channelOrTool: data.call.callMode,
        });
      } catch (err: any) {
        setNotice({
          type: 'error',
          text: err?.message || 'Could not start AI call.',
        });
      } finally {
        setStartingCall(false);
      }
    },
    [
      callDialMode,
      llmSettings,
      onLogActivity,
      properties,
      selectedPropertyId,
      speakNegotiatorReply,
    ]
  );

  // Jump into Live Call automatically if triggered from CRM Leads table
  useEffect(() => {
    if (!initialLeadId) return;
    const targetLead = leads.find((l) => l.id === initialLeadId);
    if (targetLead) {
      void handleStartCallForLead(targetLead, 'browser');
    }
    onClearInitialLead?.();
  }, [initialLeadId, leads, handleStartCallForLead, onClearInitialLead]);

  const handleSendBuyerTurn = async (textOverride?: string) => {
    const utterance = (textOverride ?? buyerInputText).trim();
    if (!activeCall || !utterance || sendingTurn) return;

    const leadObj = leads.find((l) => l.id === activeCall.leadId) || {
      id: activeCall.leadId,
      name: activeCall.leadName,
      phone: activeCall.leadPhone,
    };
    const propObj =
      properties.find((p) => p.title === activeCall.propertyTitle) ||
      properties.find((p) => p.id === selectedPropertyId) ||
      properties[0];

    setSendingTurn(true);
    setNotice(null);
    if (!textOverride) setBuyerInputText('');

    try {
      const res = await fetch('/api/voice-qualifier/turn', {
        method: 'POST',
        credentials: 'include',
        headers: getAiHeaders(llmSettings),
        body: JSON.stringify({
          callId: activeCall.id,
          leadUtterance: utterance,
          lead: leadObj,
          property: propObj,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.call) {
        throw new Error(data.error || 'Could not process buyer response.');
      }

      setActiveCall(data.call);
      setCalls((prev) =>
        prev.map((c) => (c.id === data.call.id ? data.call : c))
      );

      const latestAiTurn =
        data.call.transcript?.[data.call.transcript.length - 1];
      if (latestAiTurn?.speaker === 'AI Negotiator') {
        void speakNegotiatorReply(latestAiTurn.text);
      }
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'AI negotiation turn failed.',
      });
    } finally {
      setSendingTurn(false);
    }
  };

  const handleFinalizeCallToCrm = async () => {
    if (!activeCall || finalizingCall) return;
    setFinalizingCall(true);
    stopAudioPlayback();
    setNotice(null);

    try {
      const res = await fetch('/api/voice-qualifier/finalize', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify({ callId: activeCall.id }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.call) {
        throw new Error(data.error || 'Could not finalize call.');
      }

      const finalized: VoiceCallRecord = data.call;
      setActiveCall(finalized);
      setCalls((prev) =>
        prev.map((c) => (c.id === finalized.id ? finalized : c))
      );

      const ex = finalized.extraction;
      const mappedStatus: ClientLead['status'] =
        ex.verdict === 'Verified Real Buyer'
          ? 'AI Qualified'
          : ex.verdict === 'Negotiating Offer'
          ? 'Offer Submitted'
          : ex.verdict === 'Window Shopper'
          ? 'Unqualified'
          : 'Follow-Up Sent';

      onUpdateLeadFromCall(finalized.leadId, {
        qualificationScore: ex.buyerIntentScore,
        budget:
          ex.verifiedBudget && ex.verifiedBudget !== 'Pending confirmation'
            ? ex.verifiedBudget
            : undefined,
        timeline: ex.timeline && ex.timeline !== 'Undecided' ? ex.timeline : undefined,
        status: mappedStatus,
        lastContacted: `AI Call Verdict: ${ex.verdict}`,
        notes: `[${ex.verdict} · ${ex.financingStatus} · Target Offer ${ex.targetOfferPrice}] ${ex.dealSummary}`,
      });

      onLogActivity({
        title: `Call Finalized · ${finalized.leadName} (${ex.verdict})`,
        detail: `Score ${ex.buyerIntentScore}/100 · Financing: ${ex.financingStatus} · Target Offer: ${ex.targetOfferPrice}`,
        category: 'VOICE_CALL',
        channelOrTool: finalized.callMode,
      });

      setNotice({
        type: 'success',
        text: `Saved verdict "${ex.verdict}" and synced ${finalized.leadName}'s CRM record.`,
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not save call verdict.',
      });
    } finally {
      setFinalizingCall(false);
    }
  };

  const handleToggleMic = () => {
    const SpeechRec =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setNotice({
        type: 'error',
        text: 'Browser microphone speech recognition is unavailable here. Type the buyer reply or click one of the scenario presets below.',
      });
      return;
    }

    if (isListeningMic && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListeningMic(false);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event: any) => {
      const spoken = event?.results?.[0]?.[0]?.transcript || '';
      if (spoken.trim()) {
        void handleSendBuyerTurn(spoken.trim());
      }
    };
    rec.onerror = () => setIsListeningMic(false);
    rec.onend = () => setIsListeningMic(false);
    recognitionRef.current = rec;
    setIsListeningMic(true);
    rec.start();
  };

  const handleRunAutoPilotBatch = async (targetLeads: ClientLead[]) => {
    if (targetLeads.length === 0 || batchRunning) return;
    setBatchRunning(true);
    setNotice(null);

    let realBuyersFound = 0;
    let processed = 0;

    try {
      for (const lead of targetLeads) {
        processed += 1;
        setBatchProgress(
          `Calling & negotiating ${processed} of ${targetLeads.length}: ${lead.name}...`
        );

        const matchedProp =
          properties.find(
            (p) =>
              lead.propertyInterest
                .toLowerCase()
                .includes(p.title.toLowerCase()) ||
              lead.propertyInterest
                .toLowerCase()
                .includes(p.neighborhood.toLowerCase())
          ) || properties[0];

        const res = await fetch('/api/voice-qualifier/autopilot-run', {
          method: 'POST',
          credentials: 'include',
          headers: getAiHeaders(llmSettings),
          body: JSON.stringify({
            lead,
            property: matchedProp || {
              title: lead.propertyInterest,
              price: lead.budget,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.call) {
          throw new Error(
            data.error || `Auto-Pilot failed on ${lead.name}.`
          );
        }

        const record: VoiceCallRecord = data.call;
        setCalls((prev) => [record, ...prev]);

        const ex = record.extraction;
        if (
          ex.verdict === 'Verified Real Buyer' ||
          ex.verdict === 'Negotiating Offer'
        ) {
          realBuyersFound += 1;
        }

        const mappedStatus: ClientLead['status'] =
          ex.verdict === 'Verified Real Buyer'
            ? 'AI Qualified'
            : ex.verdict === 'Negotiating Offer'
            ? 'Offer Submitted'
            : ex.verdict === 'Window Shopper'
            ? 'Unqualified'
            : 'Follow-Up Sent';

        onUpdateLeadFromCall(lead.id, {
          qualificationScore: ex.buyerIntentScore,
          status: mappedStatus,
          lastContacted: `Auto-Pilot Call: ${ex.verdict}`,
          notes: `[${ex.verdict} · ${ex.financingStatus} · Offer ${ex.targetOfferPrice}] ${ex.dealSummary}`,
        });

        onLogActivity({
          title: `Auto-Pilot Call: ${lead.name} → ${ex.verdict}`,
          detail: `Score ${ex.buyerIntentScore}/100 · Financing: ${ex.financingStatus} · ${ex.recommendedNextStep}`,
          category: 'VOICE_CALL',
          channelOrTool: 'Auto-Pilot Qualification',
        });
      }

      setSelectedQueueIds([]);
      setNotice({
        type: 'success',
        text: `Auto-Pilot completed ${processed} qualification & negotiation call(s): identified ${realBuyersFound} high-intent buyer/offer candidate(s).`,
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Auto-Pilot batch run interrupted.',
      });
    } finally {
      setBatchRunning(false);
      setBatchProgress(null);
    }
  };

  const handleSavePlaybook = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlaybook(true);
    setNotice(null);
    try {
      const res = await fetch('/api/voice-qualifier/config', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify(playbook),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save negotiation guardrails.');
      }
      setPlaybook(data.playbook);
      setNotice({
        type: 'success',
        text: 'Negotiation guardrails & buyer qualification rules saved.',
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not save guardrails.',
      });
    } finally {
      setSavingPlaybook(false);
    }
  };

  const handleRotateTriggerSecret = async () => {
    setRotatingSecret(true);
    setNotice(null);
    try {
      const res = await fetch('/api/voice-qualifier/trigger-token/rotate', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not rotate trigger secret.');
      }
      setTriggerSecret(data.triggerSecret);
      setNotice({
        type: 'success',
        text: 'Generated a new Outbound Webhook Trigger secret. Update external automations with the new token.',
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Could not rotate trigger secret.',
      });
    } finally {
      setRotatingSecret(false);
    }
  };

  const handleConnectPhoneLine = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnectingPhone(true);
    setNotice(null);
    try {
      const payload =
        phoneProviderTab === 'twilio'
          ? {
              provider: 'twilio',
              accountSid: twilioSid.trim(),
              authToken: twilioToken.trim(),
              fromNumber: twilioFrom.trim(),
            }
          : {
              provider: 'telnyx',
              apiKey: telnyxKey.trim(),
              connectionId: telnyxConnId.trim(),
              fromNumber: telnyxFrom.trim(),
            };

      const res = await fetch('/api/voice-qualifier/telephony/connect', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getTenantSessionHeaders(),
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not verify phone line.');
      }
      setTelephony(data.telephony);
      setTwilioToken('');
      setTelnyxKey('');
      setNotice({
        type: 'success',
        text: `Connected live ${phoneProviderTab === 'twilio' ? 'Twilio' : 'Telnyx'} voice line for real outbound buyer calls.`,
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.message || 'Phone connection failed.',
      });
    } finally {
      setConnectingPhone(false);
    }
  };

  const handleDisconnectPhoneLine = async (provider: 'twilio' | 'telnyx') => {
    const res = await fetch('/api/voice-qualifier/telephony/disconnect', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...getTenantSessionHeaders(),
      },
      body: JSON.stringify({ provider }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      setTelephony(data.telephony);
      setNotice({
        type: 'success',
        text: `${provider === 'twilio' ? 'Twilio' : 'Telnyx'} voice line disconnected.`,
      });
    }
  };

  const copyText = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore
    }
  };

  const filteredQueueLeads = useMemo(() => {
    const q = queueSearch.trim().toLowerCase();
    return leads.filter((lead) => {
      const latest = latestCallByLeadId.get(lead.id);
      if (queueFilter === 'uncalled' && latest) return false;
      if (
        queueFilter === 'real_buyers' &&
        latest?.extraction?.verdict !== 'Verified Real Buyer' &&
        latest?.extraction?.verdict !== 'Negotiating Offer'
      ) {
        return false;
      }
      if (
        queueFilter === 'disqualified' &&
        latest?.extraction?.verdict !== 'Window Shopper' &&
        lead.status !== 'Unqualified'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        lead.name.toLowerCase().includes(q) ||
        lead.propertyInterest.toLowerCase().includes(q) ||
        lead.budget.toLowerCase().includes(q) ||
        lead.phone.toLowerCase().includes(q)
      );
    });
  }, [leads, latestCallByLeadId, queueFilter, queueSearch]);

  const filteredDossiers = useMemo(() => {
    if (dossierFilter === 'all') return calls;
    return calls.filter((c) => c.extraction?.verdict === dossierFilter);
  }, [calls, dossierFilter]);

  const activePropertyForRoom = useMemo(() => {
    if (activeCall) {
      return (
        properties.find((p) => p.title === activeCall.propertyTitle) ||
        properties[0]
      );
    }
    return properties.find((p) => p.id === selectedPropertyId) || properties[0];
  }, [activeCall, properties, selectedPropertyId]);

  const roomFloorPrice = useMemo(() => {
    const price = activePropertyForRoom?.price || 0;
    if (!price) return 0;
    return Math.round(price * (1 - playbook.maxDiscountPct / 100));
  }, [activePropertyForRoom, playbook.maxDiscountPct]);

  return (
    <div className="flex-1 overflow-y-auto bg-[#FAF9F7]">
      <div className="max-w-7xl mx-auto px-5 sm:px-8 py-6 space-y-6">
        {/* Top Header & Editorial Sub-Navigation */}
        <div className="border-b border-zinc-200/80 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3">
            <div>
              <div className="text-[11px] uppercase tracking-[0.14em] text-zinc-400">
                Autonomous Voice Qualification
              </div>
              <h1 className="font-serif text-2xl sm:text-3xl font-medium tracking-tight text-zinc-950 mt-0.5">
                AI Buyer Calls &amp; Deal Negotiation
              </h1>
              <p className="text-sm text-zinc-500 mt-1 max-w-2xl">
                Automatically call leads, verify cash or pre-approval, negotiate within your price floor, and hand human agents only ready real buyers.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto -mb-px">
            <button
              type="button"
              onClick={() => setSubTab('queue')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'queue'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <PhoneCall className="w-3.5 h-3.5" />
              Lead Call Queue
              <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                ({leads.length})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('live_call')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'live_call'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Mic className="w-3.5 h-3.5" />
              Live Call Room
              {activeCall && activeCall.status !== 'Completed' && (
                <span className="text-[11px] font-medium text-emerald-700">
                  · Active
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('dossiers')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'dossiers'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Buyer Verdicts
              <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                ({calls.length})
              </span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('guardrails')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'guardrails'
                  ? 'border-zinc-950 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Floor Rules &amp; Phone Line
            </button>
          </div>
        </div>

        {/* KPI Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-zinc-200/80 rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-400">
              AI Calls Completed
            </div>
            <div className="text-2xl font-semibold text-zinc-950 mt-1.5 tabular-nums font-mono">
              {stats.completed}
            </div>
            <div className="text-xs text-zinc-500 mt-1">
              {loadingStatus
                ? 'Syncing...'
                : telephony.activeProvider === 'browser_voice'
                ? 'Browser Audio Active'
                : `${telephony.activeProvider === 'twilio' ? 'Twilio' : 'Telnyx'} Line Connected`}
            </div>
          </div>

          <div className="bg-white border border-zinc-200/80 rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-400">
              Verified Real Buyers
            </div>
            <div className="text-2xl font-semibold text-emerald-700 mt-1.5 tabular-nums font-mono">
              {stats.realBuyers}
            </div>
            <div className="text-xs text-zinc-500 mt-1">
              Financing &amp; timeline confirmed
            </div>
          </div>

          <div className="bg-white border border-zinc-200/80 rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-400">
              Active Offer Negotiations
            </div>
            <div className="text-2xl font-semibold text-zinc-950 mt-1.5 tabular-nums font-mono">
              {stats.negotiating}
            </div>
            <div className="text-xs text-zinc-500 mt-1 tabular-nums">
              Max discount floor: {playbook.maxDiscountPct}%
            </div>
          </div>

          <div className="bg-white border border-zinc-200/80 rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-400">
              Agent Calling Hours Saved
            </div>
            <div className="text-2xl font-semibold text-zinc-950 mt-1.5 tabular-nums font-mono">
              {stats.savedHours} hrs
            </div>
            <div className="text-xs text-zinc-500 mt-1">
              Est. 18 min saved per lead screened
            </div>
          </div>
        </div>

        {notice && (
          <div
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
              notice.type === 'success'
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                : 'border-rose-200 bg-rose-50/70 text-rose-900'
            }`}
          >
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-TAB 1: LEAD CALL QUEUE & AUTO-PILOT BATCH QUALIFIER           */}
        {/* ================================================================= */}
        {subTab === 'queue' && (
          <div className="bg-white border border-zinc-200/80 rounded-xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-zinc-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex rounded-lg bg-zinc-100 p-1">
                  {(
                    [
                      ['all', 'All Leads'],
                      ['uncalled', 'Uncalled'],
                      ['real_buyers', 'Real Buyers'],
                      ['disqualified', 'Window Shoppers'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setQueueFilter(key)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        queueFilter === key
                          ? 'bg-white text-zinc-950 border border-zinc-200/70'
                          : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={queueSearch}
                    onChange={(e) => setQueueSearch(e.target.value)}
                    placeholder="Filter leads, budget, property..."
                    className="pl-8 pr-3 py-1.5 rounded-lg border border-zinc-200 bg-[#FAF9F7] text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none w-56"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {batchProgress && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-zinc-600">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {batchProgress}
                  </span>
                )}
                <button
                  type="button"
                  disabled={batchRunning || filteredQueueLeads.length === 0}
                  onClick={() => {
                    const targets =
                      selectedQueueIds.length > 0
                        ? leads.filter((l) => selectedQueueIds.includes(l.id))
                        : filteredQueueLeads.slice(0, 3);
                    void handleRunAutoPilotBatch(targets);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                >
                  {batchRunning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                  )}
                  {selectedQueueIds.length > 0
                    ? `Auto-Qualify & Negotiate (${selectedQueueIds.length})`
                    : 'Auto-Qualify Next 3 Leads'}
                </button>
              </div>
            </div>

            {filteredQueueLeads.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-zinc-900">
                  No leads match this filter yet.
                </p>
                <p className="text-xs text-zinc-500">
                  Switch filter tabs or add leads in Leads &amp; Inbounds.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-zinc-200/80 bg-[#FAF9F7] text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                      <th className="py-3 px-4 w-10">
                        <input
                          type="checkbox"
                          checked={
                            filteredQueueLeads.length > 0 &&
                            filteredQueueLeads.every((l) =>
                              selectedQueueIds.includes(l.id)
                            )
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedQueueIds(
                                filteredQueueLeads.map((l) => l.id)
                              );
                            } else {
                              setSelectedQueueIds([]);
                            }
                          }}
                          className="h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                        />
                      </th>
                      <th className="py-3 px-4">Lead &amp; Phone</th>
                      <th className="py-3 px-4">Property Interest</th>
                      <th className="py-3 px-4">Stated Budget</th>
                      <th className="py-3 px-4">AI Call Verdict</th>
                      <th className="py-3 px-4 text-right">Readiness</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 text-xs">
                    {filteredQueueLeads.map((lead) => {
                      const latest = latestCallByLeadId.get(lead.id);
                      const checked = selectedQueueIds.includes(lead.id);
                      const score =
                        latest?.extraction?.buyerIntentScore ??
                        lead.qualificationScore;

                      return (
                        <tr key={lead.id} className="hover:bg-[#FAF9F7]/80 transition-colors">
                          <td className="py-3.5 px-4">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedQueueIds((prev) =>
                                  e.target.checked
                                    ? [...prev, lead.id]
                                    : prev.filter((id) => id !== lead.id)
                                );
                              }}
                              className="h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                            />
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="font-semibold text-zinc-950">
                              {lead.name}
                            </div>
                            <div className="text-[11px] text-zinc-500 font-mono mt-0.5 tabular-nums">
                              {lead.phone || lead.email || 'No phone listed'}
                            </div>
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="font-medium text-zinc-800">
                              {lead.propertyInterest}
                            </div>
                            <div className="text-[11px] text-zinc-500 mt-0.5">
                              {lead.source} · {lead.timeline}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono tabular-nums text-zinc-950 font-medium">
                            {latest?.extraction?.verifiedBudget || lead.budget}
                          </td>
                          <td className="py-3.5 px-4">
                            {latest ? (
                              <div>
                                <div
                                  className={`font-semibold ${verdictTone(
                                    latest.extraction.verdict
                                  )}`}
                                >
                                  {latest.extraction.verdict}
                                </div>
                                <div className="text-[11px] text-zinc-500 mt-0.5">
                                  {latest.extraction.financingStatus} · Offer{' '}
                                  <span className="font-mono tabular-nums">
                                    {latest.extraction.targetOfferPrice}
                                  </span>
                                </div>
                              </div>
                            ) : (
                              <span className="text-zinc-400">
                                Not called yet
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-zinc-950">
                            {score}/100
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleStartCallForLead(lead, 'browser')
                                }
                                className="inline-flex items-center gap-1 rounded-lg bg-zinc-950 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-zinc-800 whitespace-nowrap cursor-pointer transition-colors"
                              >
                                <PhoneCall className="w-3 h-3" />
                                Call &amp; Negotiate
                              </button>
                              {latest &&
                                (latest.extraction.verdict ===
                                  'Verified Real Buyer' ||
                                  latest.extraction.verdict ===
                                    'Negotiating Offer') && (
                                  <button
                                    type="button"
                                    onClick={() => onBookShowingForLead(lead)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap cursor-pointer transition-colors"
                                  >
                                    <Calendar className="w-3 h-3" />
                                    Book Tour
                                  </button>
                                )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-TAB 2: LIVE AI CALL & NEGOTIATION ROOM                        */}
        {/* ================================================================= */}
        {subTab === 'live_call' && (
          <div className="space-y-5">
            {/* Call Launch Strip */}
            <div className="bg-white border border-zinc-200/80 rounded-xl p-5 flex flex-col xl:flex-row xl:items-end gap-4">
              <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Select Lead to Call
                  </label>
                  <select
                    value={selectedLeadId}
                    onChange={(e) => setSelectedLeadId(e.target.value)}
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  >
                    {leads.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} ({l.budget})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Listing &amp; Price Floor
                  </label>
                  <select
                    value={selectedPropertyId}
                    onChange={(e) => setSelectedPropertyId(e.target.value)}
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  >
                    {properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title} ({p.priceFormatted})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Voice Channel
                  </label>
                  <select
                    value={callDialMode}
                    onChange={(e) =>
                      setCallDialMode(
                        e.target.value === 'pstn' ? 'pstn' : 'browser'
                      )
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  >
                    <option value="browser">
                      Browser Voice Call (Instant AI + Mic)
                    </option>
                    <option value="pstn">
                      Real Phone Dial (
                      {telephony.twilioConnected
                        ? 'Twilio Ready'
                        : telephony.telnyxConnected
                        ? 'Telnyx Ready'
                        : 'Configure Line First'}
                      )
                    </option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setVoiceEnabled((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap cursor-pointer transition-colors"
                  title={voiceEnabled ? 'Mute AI Voice' : 'Enable AI Voice'}
                >
                  {voiceEnabled ? (
                    <Volume2 className="w-3.5 h-3.5 text-zinc-700" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 text-zinc-400" />
                  )}
                  {isSpeaking ? 'Speaking...' : voiceEnabled ? 'Voice On' : 'Muted'}
                </button>

                <button
                  type="button"
                  disabled={startingCall || !selectedLeadId}
                  onClick={() => {
                    const target = leads.find((l) => l.id === selectedLeadId);
                    if (target) void handleStartCallForLead(target);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                >
                  {startingCall ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  Start AI Call
                </button>
              </div>
            </div>

            {!activeCall ? (
              <div className="bg-white border border-zinc-200/80 rounded-xl p-12 text-center space-y-3">
                <PhoneCall className="w-8 h-8 text-zinc-300 mx-auto" />
                <h2 className="font-serif text-xl font-medium text-zinc-950">
                  Ready to Screen &amp; Negotiate with Any Lead
                </h2>
                <p className="text-xs text-zinc-500 max-w-lg mx-auto leading-relaxed">
                  Click <strong>Start AI Call</strong> above to open a live qualification and price negotiation call. The AI verifies financing proof, counters below-floor offers, and classifies Real Buyers automatically.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left 7 Cols: Live Call Transcript & Buyer Speech */}
                <div className="lg:col-span-7 bg-white border border-zinc-200/80 rounded-xl overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-zinc-200/80 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-zinc-950 truncate">
                        {activeCall.leadName} · {activeCall.propertyTitle}
                      </div>
                      <div className="text-xs text-zinc-500 mt-0.5 tabular-nums">
                        {activeCall.callMode} · List Price{' '}
                        {activeCall.listPrice > 0
                          ? `$${activeCall.listPrice.toLocaleString()}`
                          : 'Market'}{' '}
                        {roomFloorPrice > 0
                          ? `· Protected Floor $${roomFloorPrice.toLocaleString()}`
                          : ''}
                      </div>
                    </div>
                    <span className="text-xs font-medium text-zinc-600 whitespace-nowrap">
                      {activeCall.status}
                      {(activeCall.callMode === 'Twilio Phone' ||
                        activeCall.callMode === 'Telnyx Phone') &&
                      (activeCall.status === 'Dialing' ||
                        activeCall.status === 'Active')
                        ? ' · Live Sync'
                        : ''}
                    </span>
                  </div>

                  {/* Conversation Transcript */}
                  <div className="p-5 space-y-3 max-h-[420px] overflow-y-auto bg-[#FAF9F7]">
                    {activeCall.transcript.map((turn) => (
                      <div
                        key={turn.id}
                        className={`flex flex-col ${
                          turn.speaker === 'AI Negotiator'
                            ? 'items-start'
                            : 'items-end'
                        }`}
                      >
                        <div className="text-[11px] text-zinc-500 mb-1 px-1">
                          {turn.speaker === 'AI Negotiator'
                            ? playbook.agentPersonaName
                            : activeCall.leadName}{' '}
                          · {formatShortDate(turn.timestamp)}
                        </div>
                        <div
                          className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed ${
                            turn.speaker === 'AI Negotiator'
                              ? 'bg-white border border-zinc-200/80 text-zinc-900'
                              : 'bg-zinc-950 text-white'
                          }`}
                        >
                          {turn.text}
                        </div>
                      </div>
                    ))}
                    <div ref={transcriptEndRef} />
                  </div>

                  {/* Quick Realistic Buyer Test Scenarios */}
                  <div className="px-5 py-3 border-t border-zinc-100 bg-[#FAF9F7]/70 space-y-2">
                    <div className="text-[11px] font-medium text-zinc-500">
                      Speak via mic, type buyer response, or test a real scenario:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        {
                          label: 'Pre-approved · Asks 3% off',
                          text: 'I am pre-approved with Chase and ready to move in 30 days, but I want 3% off the asking price.',
                        },
                        {
                          label: 'Lowball 12% discount',
                          text: 'I can pay cash, but only if the seller drops the price by 12% and pays all closing fees.',
                        },
                        {
                          label: 'Just window shopping',
                          text: 'Honestly I am just looking around for next year, haven’t spoken to a bank yet.',
                        },
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          disabled={sendingTurn}
                          onClick={() => void handleSendBuyerTurn(preset.text)}
                          className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 cursor-pointer transition-colors"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Buyer Turn Composer */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendBuyerTurn();
                    }}
                    className="p-4 border-t border-zinc-200/80 flex items-center gap-2 bg-white"
                  >
                    <button
                      type="button"
                      onClick={handleToggleMic}
                      className={`p-2.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                        isListeningMic
                          ? 'border-rose-300 bg-rose-50 text-rose-700'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                      }`}
                      title="Speak Buyer Response (Microphone)"
                    >
                      {isListeningMic ? (
                        <MicOff className="w-4 h-4" />
                      ) : (
                        <Mic className="w-4 h-4" />
                      )}
                    </button>

                    <input
                      type="text"
                      value={buyerInputText}
                      onChange={(e) => setBuyerInputText(e.target.value)}
                      placeholder="Enter what the buyer says (price offer, financing, timeline)..."
                      className="flex-1 rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2.5 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                    />

                    <button
                      type="submit"
                      disabled={sendingTurn || !buyerInputText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      {sendingTurn ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      Reply
                    </button>
                  </form>
                </div>

                {/* Right 5 Cols: Real-Time Buyer Verdict & Negotiation Scorecard */}
                <div className="lg:col-span-5 bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
                  <div className="flex items-start justify-between gap-3 border-b border-zinc-100 pb-4">
                    <div>
                      <div className="text-[11px] uppercase tracking-wider text-zinc-400">
                        Live Qualification Verdict
                      </div>
                      <div
                        className={`text-lg font-semibold mt-0.5 ${verdictTone(
                          activeCall.extraction.verdict
                        )}`}
                      >
                        {activeCall.extraction.verdict}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] uppercase tracking-wider text-zinc-400">
                        Readiness
                      </div>
                      <div className="text-lg font-semibold font-mono tabular-nums text-zinc-950 mt-0.5">
                        {activeCall.extraction.buyerIntentScore}/100
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4 text-xs">
                    <div>
                      <div className="text-zinc-500">Verified Budget</div>
                      <div className="font-semibold text-zinc-950 mt-0.5 font-mono tabular-nums">
                        {activeCall.extraction.verifiedBudget}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Financing Proof</div>
                      <div className="font-semibold text-zinc-950 mt-0.5">
                        {activeCall.extraction.financingStatus}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Buyer Target Offer</div>
                      <div className="font-semibold text-zinc-950 mt-0.5 font-mono tabular-nums">
                        {activeCall.extraction.targetOfferPrice}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Price Floor Check</div>
                      <div
                        className={`font-semibold mt-0.5 tabular-nums ${
                          activeCall.extraction.withinFloorGuardrail
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {activeCall.extraction.withinFloorGuardrail
                          ? `Within Floor (${activeCall.extraction.discountPctRequested}% off)`
                          : `Below Floor (${activeCall.extraction.discountPctRequested}% off)`}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Timeline</div>
                      <div className="font-semibold text-zinc-950 mt-0.5">
                        {activeCall.extraction.timeline}
                      </div>
                    </div>
                    <div>
                      <div className="text-zinc-500">Decision Maker</div>
                      <div className="font-semibold text-zinc-950 mt-0.5">
                        {activeCall.extraction.decisionMaker ? 'Yes' : 'Co-buyer needed'}
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-zinc-100 pt-4 space-y-2.5 text-xs">
                    <div>
                      <span className="font-medium text-zinc-700">
                        Concessions / Trade Terms:{' '}
                      </span>
                      <span className="text-zinc-600">
                        {activeCall.extraction.concessionsProposed}
                      </span>
                    </div>
                    {activeCall.extraction.objections.length > 0 && (
                      <div>
                        <span className="font-medium text-zinc-700">
                          Objections Detected:{' '}
                        </span>
                        <span className="text-zinc-600">
                          {activeCall.extraction.objections.join(' · ')}
                        </span>
                      </div>
                    )}
                    <div>
                      <span className="font-medium text-zinc-700">
                        Recommended Next Step:{' '}
                      </span>
                      <span className="text-zinc-950">
                        {activeCall.extraction.recommendedNextStep}
                      </span>
                    </div>
                  </div>

                  <div className="border-t border-zinc-100 pt-4 space-y-2">
                    <button
                      type="button"
                      disabled={finalizingCall}
                      onClick={handleFinalizeCallToCrm}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      {finalizingCall ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <PhoneOff className="w-3.5 h-3.5" />
                      )}
                      End Call &amp; Save Verdict to CRM
                    </button>

                    {(activeCall.extraction.verdict === 'Verified Real Buyer' ||
                      activeCall.extraction.verdict === 'Negotiating Offer') && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetLead = leads.find(
                            (l) => l.id === activeCall.leadId
                          ) || {
                            id: activeCall.leadId,
                            name: activeCall.leadName,
                            email: '',
                            phone: activeCall.leadPhone,
                            source: 'AI Voice Call',
                            budget: activeCall.extraction.verifiedBudget,
                            timeline: activeCall.extraction.timeline,
                            propertyInterest: activeCall.propertyTitle,
                            qualificationScore:
                              activeCall.extraction.buyerIntentScore,
                            status: 'AI Qualified' as const,
                            assignedEmployeeId: 'maya',
                            assignedHumanAgentId: humanAgents[0]?.id,
                            lastContacted: 'Just now',
                            notes: activeCall.extraction.dealSummary,
                          };
                          onBookShowingForLead(targetLead, activePropertyForRoom);
                        }}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 cursor-pointer transition-colors"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                        Book Showing with Human Closer
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-TAB 3: BUYER VERDICTS & NEGOTIATION DOSSIERS                  */}
        {/* ================================================================= */}
        {subTab === 'dossiers' && (
          <div className="bg-white border border-zinc-200/80 rounded-xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-zinc-200/80 flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex flex-wrap rounded-lg bg-zinc-100 p-1">
                {(
                  [
                    'all',
                    'Verified Real Buyer',
                    'Negotiating Offer',
                    'Warm Nurture',
                    'Window Shopper',
                  ] as const
                ).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setDossierFilter(v)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                      dossierFilter === v
                        ? 'bg-white text-zinc-950 border border-zinc-200/70'
                        : 'text-zinc-600 hover:text-zinc-950'
                    }`}
                  >
                    {v === 'all' ? 'All Verdicts' : v}
                  </button>
                ))}
              </div>

              <span className="text-xs text-zinc-500 tabular-nums font-mono">
                {filteredDossiers.length} dossier(s)
              </span>
            </div>

            {filteredDossiers.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-zinc-900">
                  No call dossiers in this category yet.
                </p>
                <p className="text-xs text-zinc-500">
                  Run a Live Call or Auto-Qualify Batch from the Lead Call Queue to generate buyer negotiation dossiers.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-zinc-200/80">
                {filteredDossiers.map((call) => {
                  const isOpen = expandedCallId === call.id;
                  const targetLead = leads.find((l) => l.id === call.leadId);
                  return (
                    <div key={call.id} className="p-5 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="font-semibold text-zinc-950">
                              {call.leadName}
                            </span>
                            <span className="text-zinc-300">·</span>
                            <span
                              className={`font-semibold text-xs ${verdictTone(
                                call.extraction.verdict
                              )}`}
                            >
                              {call.extraction.verdict}
                            </span>
                            <span className="text-zinc-300">·</span>
                            <span className="text-xs font-mono tabular-nums text-zinc-600">
                              {call.extraction.buyerIntentScore}/100
                            </span>
                          </div>
                          <div className="text-xs text-zinc-500">
                            {call.propertyTitle} · {call.extraction.financingStatus} · Target Offer{' '}
                            <span className="font-mono tabular-nums text-zinc-800">
                              {call.extraction.targetOfferPrice}
                            </span>{' '}
                            · {call.callMode} · {formatShortDate(call.createdAt)}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {targetLead && (
                            <button
                              type="button"
                              onClick={() => onBookShowingForLead(targetLead)}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap cursor-pointer transition-colors"
                            >
                              <Calendar className="w-3.5 h-3.5" />
                              Book Showing
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCallId(isOpen ? null : call.id)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 whitespace-nowrap cursor-pointer transition-colors"
                          >
                            {isOpen ? (
                              <>
                                Hide Transcript
                                <ChevronUp className="w-3.5 h-3.5" />
                              </>
                            ) : (
                              <>
                                View Transcript
                                <ChevronDown className="w-3.5 h-3.5" />
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-zinc-600">
                        {call.extraction.dealSummary}
                      </p>

                      {isOpen && (
                        <div className="border-t border-slate-100 pt-3 space-y-2">
                          {call.transcript.map((t) => (
                            <div key={t.id} className="text-xs leading-relaxed">
                              <span className="font-semibold text-slate-900">
                                {t.speaker === 'AI Negotiator'
                                  ? playbook.agentPersonaName
                                  : call.leadName}
                                :{' '}
                              </span>
                              <span className="text-slate-600">{t.text}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* SUB-TAB 4: NEGOTIATION GUARDRAILS & LIVE PHONE LINE SETUP         */}
        {/* ================================================================= */}
        {subTab === 'guardrails' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Negotiation Rules */}
            <form
              onSubmit={handleSavePlaybook}
              className="lg:col-span-6 bg-white border border-zinc-200/80 rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center gap-2 border-b border-zinc-100 pb-3">
                <ShieldCheck className="w-4 h-4 text-zinc-950" />
                <h2 className="text-sm font-semibold text-zinc-950">
                  Brokerage Price Floor &amp; Negotiation Rules
                </h2>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    AI Negotiator Name
                  </label>
                  <input
                    type="text"
                    value={playbook.agentPersonaName}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        agentPersonaName: e.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Negotiation Style
                  </label>
                  <select
                    value={playbook.negotiationStyle}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        negotiationStyle: e.target.value as any,
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  >
                    <option value="consultative">
                      Consultative Luxury Advisor
                    </option>
                    <option value="firm_anchor">
                      Firm Price Anchor
                    </option>
                    <option value="fast_close">
                      Urgent Closing Specialist
                    </option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Max Allowed Discount (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={25}
                    step={0.5}
                    value={playbook.maxDiscountPct}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        maxDiscountPct: Number(e.target.value) || 0,
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Max Seller Credit ($)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    value={playbook.maxClosingCredit}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        maxClosingCredit: Number(e.target.value) || 0,
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Commission Floor (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.25}
                    value={playbook.commissionFloorPct}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        commissionFloorPct: Number(e.target.value) || 0,
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  />
                </div>

                <label className="flex items-center gap-2.5 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={playbook.requirePreApproval}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        requirePreApproval: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                  />
                  <span className="text-xs text-zinc-700">
                    Require pre-approval or cash proof before concessions
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div>
                  <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                    Max AI Turns Per Call
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={20}
                    step={1}
                    value={playbook.maxCallTurns ?? 8}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        maxCallTurns: Math.max(
                          3,
                          Math.min(20, Number(e.target.value) || 8)
                        ),
                      }))
                    }
                    className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono tabular-nums text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                  />
                </div>

                <label className="flex items-center gap-2.5 pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(playbook.autoDialNewLeads)}
                    onChange={(e) =>
                      setPlaybook((p) => ({
                        ...p,
                        autoDialNewLeads: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-950"
                  />
                  <span className="text-xs text-zinc-700">
                    Auto-dial new inbound website &amp; CRM leads immediately
                  </span>
                </label>
              </div>

              <div>
                <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                  Custom Qualification &amp; Objection Instructions
                </label>
                <textarea
                  rows={3}
                  value={playbook.customScriptInstructions}
                  onChange={(e) =>
                    setPlaybook((p) => ({
                      ...p,
                      customScriptInstructions: e.target.value,
                    }))
                  }
                  className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3.5 py-2.5 text-xs text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none resize-none"
                />
              </div>

              <button
                type="submit"
                disabled={savingPlaybook}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
              >
                {savingPlaybook ? 'Saving Rules...' : 'Save Negotiation Guardrails'}
              </button>
            </form>

            {/* Real Phone Line (Twilio or Telnyx) */}
            <div className="lg:col-span-6 bg-white border border-zinc-200/80 rounded-xl p-6 space-y-5">
              <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-950">
                    Live Outbound Phone Line (Optional)
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Browser voice calls work immediately. Connect Twilio or Telnyx to dial real cell phones automatically.
                  </p>
                </div>
              </div>

              <div className="inline-flex rounded-lg bg-zinc-100 p-1">
                <button
                  type="button"
                  onClick={() => setPhoneProviderTab('twilio')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    phoneProviderTab === 'twilio'
                      ? 'bg-white text-zinc-950 border border-zinc-200/70'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  Twilio Voice
                  {telephony.twilioConnected ? ' · Live' : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setPhoneProviderTab('telnyx')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    phoneProviderTab === 'telnyx'
                      ? 'bg-white text-zinc-950 border border-zinc-200/70'
                      : 'text-zinc-600 hover:text-zinc-950'
                  }`}
                >
                  Telnyx Call Control
                  {telephony.telnyxConnected ? ' · Live' : ''}
                </button>
              </div>

              {phoneProviderTab === 'twilio' ? (
                telephony.twilioConnected ? (
                  <div className="space-y-3 text-xs">
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-emerald-900">
                      Twilio Voice connected on{' '}
                      <span className="font-mono font-semibold">
                        {telephony.twilioFromNumber}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDisconnectPhoneLine('twilio')}
                      className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer transition-colors"
                    >
                      Disconnect Twilio Line
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleConnectPhoneLine} className="space-y-3">
                    <div>
                      <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                        Twilio Account SID
                      </label>
                      <input
                        type="text"
                        required
                        value={twilioSid}
                        onChange={(e) => setTwilioSid(e.target.value)}
                        placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                        className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                        Twilio Auth Token
                      </label>
                      <input
                        type="password"
                        required
                        value={twilioToken}
                        onChange={(e) => setTwilioToken(e.target.value)}
                        placeholder="••••••••••••••••"
                        className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                        Twilio Caller Number (E.164)
                      </label>
                      <input
                        type="text"
                        required
                        value={twilioFrom}
                        onChange={(e) => setTwilioFrom(e.target.value)}
                        placeholder="+14155550100"
                        className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={connectingPhone}
                      className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      {connectingPhone ? 'Verifying...' : 'Verify & Connect Twilio'}
                    </button>
                  </form>
                )
              ) : telephony.telnyxConnected ? (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-emerald-900">
                    Telnyx Call Control connected on{' '}
                    <span className="font-mono font-semibold">
                      {telephony.telnyxFromNumber}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectPhoneLine('telnyx')}
                    className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer transition-colors"
                  >
                    Disconnect Telnyx Line
                  </button>
                </div>
              ) : (
                <form onSubmit={handleConnectPhoneLine} className="space-y-3">
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                      Telnyx V2 API Key
                    </label>
                    <input
                      type="password"
                      required
                      value={telnyxKey}
                      onChange={(e) => setTelnyxKey(e.target.value)}
                      placeholder="KEY..."
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                      Telnyx Call Control Connection ID
                    </label>
                    <input
                      type="text"
                      required
                      value={telnyxConnId}
                      onChange={(e) => setTelnyxConnId(e.target.value)}
                      placeholder="1234567890123456789"
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] uppercase tracking-wider text-zinc-500 mb-1">
                      Telnyx Caller Number (E.164)
                    </label>
                    <input
                      type="text"
                      required
                      value={telnyxFrom}
                      onChange={(e) => setTelnyxFrom(e.target.value)}
                      placeholder="+14155550100"
                      className="w-full rounded-lg border border-zinc-200 bg-[#FAF9F7] px-3 py-2 text-xs font-mono text-zinc-900 focus:border-zinc-400 focus:bg-white focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={connectingPhone}
                    className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    {connectingPhone ? 'Verifying...' : 'Verify & Connect Telnyx'}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
