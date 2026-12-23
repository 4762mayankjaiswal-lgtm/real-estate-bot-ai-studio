import React, { useEffect, useMemo, useState } from 'react';
import {
  KeyRound,
  Copy,
  Check,
  RefreshCw,
  Trash2,
  Globe,
  Lock,
  Eye,
  EyeOff,
  Loader2,
  Link2,
  Mail,
  Edit3,
  Search,
  Send,
  ShieldCheck,
  X,
  SlidersHorizontal,
} from 'lucide-react';
import {
  fetchNangoConfig,
  launchNangoConnectFlow,
  NangoConfigInfo,
} from '../services/nangoClient';
import {
  getStoredWorkspaceAuth,
  sendGmailMessage,
} from '../services/googleWorkspace';
import { ClientPermissions } from './LandingPageView';

export const DEFAULT_FULL_PERMISSIONS: ClientPermissions = {
  assistantAndCalls: true,
  channelsAndIntake: true,
  leadsCrm: true,
  properties: true,
  aiBuyerCalls: true,
  humanAgents: true,
  performance: true,
  canEditLeads: true,
  canEditProperties: true,
  canManageAiEmployees: true,
  canManageHumanAgents: true,
  canManageChannels: true,
  canConfigureAiKey: true,
  canExportData: true,
};

export const SALES_CRM_PRESET_PERMISSIONS: ClientPermissions = {
  assistantAndCalls: true,
  channelsAndIntake: true,
  leadsCrm: true,
  properties: true,
  aiBuyerCalls: true,
  humanAgents: true,
  performance: true,
  canEditLeads: true,
  canEditProperties: true,
  canManageAiEmployees: false,
  canManageHumanAgents: true,
  canManageChannels: true,
  canConfigureAiKey: false,
  canExportData: true,
};

export const VIEW_ONLY_PRESET_PERMISSIONS: ClientPermissions = {
  assistantAndCalls: true,
  channelsAndIntake: false,
  leadsCrm: true,
  properties: true,
  aiBuyerCalls: false,
  humanAgents: true,
  performance: true,
  canEditLeads: false,
  canEditProperties: false,
  canManageAiEmployees: false,
  canManageHumanAgents: false,
  canManageChannels: false,
  canConfigureAiKey: false,
  canExportData: true,
};

const MODULE_PERMISSION_OPTIONS: Array<{
  key: keyof ClientPermissions;
  label: string;
  hint: string;
}> = [
  {
    key: 'assistantAndCalls',
    label: 'Assistant & Calls',
    hint: 'AI Employee chat and live voice receptionist',
  },
  {
    key: 'channelsAndIntake',
    label: 'Channels & Intake',
    hint: 'WhatsApp, Gmail, Meta, Instagram, and lead form',
  },
  {
    key: 'leadsCrm',
    label: 'Leads CRM',
    hint: 'Pipeline funnel, buyer directory, and reminders',
  },
  {
    key: 'properties',
    label: 'Properties Portfolio',
    hint: 'Real estate listings catalog and pricing',
  },
  {
    key: 'aiBuyerCalls',
    label: 'AI Buyer Calls',
    hint: 'Outbound qualification and negotiation calls',
  },
  {
    key: 'humanAgents',
    label: 'Human Agents',
    hint: 'Field agent roster and calendar assignments',
  },
  {
    key: 'performance',
    label: 'Performance',
    hint: 'Revenue, conversion, and activity analytics',
  },
];

const ACTION_PERMISSION_OPTIONS: Array<{
  key: keyof ClientPermissions;
  label: string;
  hint: string;
}> = [
  {
    key: 'canEditLeads',
    label: 'Edit & Delete Leads',
    hint: 'Add, modify, advance status, or remove leads',
  },
  {
    key: 'canEditProperties',
    label: 'Edit Properties',
    hint: 'Create, update, or delete property listings',
  },
  {
    key: 'canManageAiEmployees',
    label: 'Manage AI Employees',
    hint: 'Create, edit prompts, or remove AI assistants',
  },
  {
    key: 'canManageHumanAgents',
    label: 'Manage Human Agents',
    hint: 'Add, edit, or delete human brokerage agents',
  },
  {
    key: 'canManageChannels',
    label: 'Manage Channels',
    hint: 'Connect or modify email, WhatsApp, and social apps',
  },
  {
    key: 'canConfigureAiKey',
    label: 'Configure AI Model & Key',
    hint: 'Allow client to enter their own LLM API key',
  },
  {
    key: 'canExportData',
    label: 'Export CSV & Reports',
    hint: 'Download CRM lead lists and reports',
  },
];

function countEnabledPermissions(perms?: ClientPermissions): number {
  const merged = { ...DEFAULT_FULL_PERMISSIONS, ...(perms || {}) };
  return Object.values(merged).filter(Boolean).length;
}

function formatDateInputValue(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export interface B2BClientLicenseItem {
  id: string;
  agencyName: string;
  clientName: string;
  clientEmail: string;
  licenseKey: string;
  planTier: 'Starter' | 'Growth' | 'Enterprise';
  billingCycle: 'Monthly' | 'Annual' | 'Lifetime';
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
  expiresAt: string;
  lastLoginAt?: string;
  notes?: string;
  permissions?: ClientPermissions;
}

export interface B2BEnquiryItem {
  id: string;
  agencyName: string;
  contactName: string;
  email: string;
  phone: string;
  teamSize: string;
  monthlyLeads: string;
  message: string;
  source: string;
  selectedPlan?: 'Starter' | 'Growth' | 'Enterprise';
  billingCycle?: 'Monthly' | 'Annual';
  status: 'NEW' | 'CALL_SCHEDULED' | 'PAYMENT_PENDING' | 'PAID_UNLOCKED';
  issuedLicenseKey?: string;
  emailAlertStatus?: string;
  createdAt: string;
}

interface MailTransportStatus {
  configured: boolean;
  provider: string;
  label: string;
}

interface AdminLicenseEnquiriesViewProps {
  onOpenLandingPreview: () => void;
  onLockSystemNow: () => void;
  initialSubTab?: 'licenses' | 'enquiries' | 'settings';
}

interface PermissionsConfiguratorProps {
  value: ClientPermissions;
  onChange: (next: ClientPermissions) => void;
  compact?: boolean;
}

const PermissionsConfigurator: React.FC<PermissionsConfiguratorProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const toggleFlag = (key: keyof ClientPermissions) => {
    onChange({
      ...value,
      [key]: !value[key],
    });
  };

  const enabledCount = countEnabledPermissions(value);

  return (
    <div className="space-y-3 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
          <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500" />
          <span>Client Rights &amp; Module Access</span>
          <span className="font-mono text-[11px] font-normal text-zinc-500 tabular-nums">
            ({enabledCount}/14)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_FULL_PERMISSIONS })}
            className="px-2 py-1 rounded-md border border-zinc-200 bg-[#FAF9F7] hover:bg-zinc-100 text-[11px] font-medium text-zinc-700 cursor-pointer whitespace-nowrap"
          >
            Full Access
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...SALES_CRM_PRESET_PERMISSIONS })}
            className="px-2 py-1 rounded-md border border-zinc-200 bg-[#FAF9F7] hover:bg-zinc-100 text-[11px] font-medium text-zinc-700 cursor-pointer whitespace-nowrap"
          >
            Sales &amp; CRM
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...VIEW_ONLY_PRESET_PERMISSIONS })}
            className="px-2 py-1 rounded-md border border-zinc-200 bg-[#FAF9F7] hover:bg-zinc-100 text-[11px] font-medium text-zinc-700 cursor-pointer whitespace-nowrap"
          >
            View Only
          </button>
        </div>
      </div>

      <div className="space-y-3 border-t border-zinc-200/80 pt-3">
        <div>
          <div className="text-[11px] font-medium text-zinc-500 mb-2">
            Visible Workspace Tabs
          </div>
          <div
            className={`grid grid-cols-1 ${
              compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2'
            } gap-2`}
          >
            {MODULE_PERMISSION_OPTIONS.map((opt) => (
              <label
                key={opt.key}
                className="flex items-start gap-2 p-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] hover:border-zinc-300 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={Boolean(value[opt.key])}
                  onChange={() => toggleFlag(opt.key)}
                  className="mt-0.5 w-3.5 h-3.5 rounded border-zinc-300 accent-zinc-950 cursor-pointer shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-900 leading-tight">
                    {opt.label}
                  </div>
                  {!compact && (
                    <div className="text-[11px] text-zinc-500 leading-snug mt-0.5">
                      {opt.hint}
                    </div>
                  )}
                </div>
              </label>
            ))}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-zinc-500 mb-2">
            Editing &amp; Configuration Rights
          </div>
          <div
            className={`grid grid-cols-1 ${
              compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2'
            } gap-2`}
          >
            {ACTION_PERMISSION_OPTIONS.map((opt) => (
              <label
                key={opt.key}
                className="flex items-start gap-2 p-2 rounded-lg border border-zinc-200/80 bg-[#FAF9F7] hover:border-zinc-300 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={Boolean(value[opt.key])}
                  onChange={() => toggleFlag(opt.key)}
                  className="mt-0.5 w-3.5 h-3.5 rounded border-zinc-300 accent-zinc-950 cursor-pointer shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-900 leading-tight">
                    {opt.label}
                  </div>
                  {!compact && (
                    <div className="text-[11px] text-zinc-500 leading-snug mt-0.5">
                      {opt.hint}
                    </div>
                  )}
                </div>
              </label>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export const AdminLicenseEnquiriesView: React.FC<
  AdminLicenseEnquiriesViewProps
> = ({ onOpenLandingPreview, onLockSystemNow, initialSubTab }) => {
  const [activeSubTab, setActiveSubTab] = useState<
    'licenses' | 'enquiries' | 'settings'
  >(initialSubTab || 'licenses');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const [masterAdminKey, setMasterAdminKey] = useState('');
  const [showMasterKey, setShowMasterKey] = useState(false);
  const [copiedMaster, setCopiedMaster] = useState(false);
  const [settings, setSettings] = useState({
    brandName: 'Estate Flow Ai',
    tagline: 'Real Estate AI Workforce & CRM',
    whatsappNumber: '',
    calendlyUrl: '',
    notificationEmail: 'khushi4762@gmail.com',
    backendUrl: typeof window !== 'undefined' ? window.location.origin : '',
    requireLicenseLock: true,
    autoEmailWebLeads: true,
  });
  const [mailTransport, setMailTransport] = useState<MailTransportStatus>({
    configured: false,
    provider: 'none',
    label: 'Checking mail server...',
  });

  const [licenses, setLicenses] = useState<B2BClientLicenseItem[]>([]);
  const [enquiries, setEnquiries] = useState<B2BEnquiryItem[]>([]);

  // License generator form state
  const [agencyName, setAgencyName] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [planTier, setPlanTier] = useState<'Starter' | 'Growth' | 'Enterprise'>(
    'Growth'
  );
  const [billingCycle, setBillingCycle] = useState<
    'Monthly' | 'Annual' | 'Lifetime'
  >('Monthly');
  const [customExpiresAt, setCustomExpiresAt] = useState('');
  const [notes, setNotes] = useState('');
  const [createPermissions, setCreatePermissions] = useState<ClientPermissions>(
    { ...DEFAULT_FULL_PERMISSIONS }
  );
  const [sendEmailToClient, setSendEmailToClient] = useState(true);
  const [linkedEnquiryId, setLinkedEnquiryId] = useState<string | undefined>(
    undefined
  );
  const [isCreatingLicense, setIsCreatingLicense] = useState(false);

  // License search/filter + Edit Modal state
  const [licenseSearch, setLicenseSearch] = useState('');
  const [licenseStatusFilter, setLicenseStatusFilter] = useState<
    'ALL' | 'ACTIVE' | 'SUSPENDED'
  >('ALL');
  const [editingLicense, setEditingLicense] =
    useState<B2BClientLicenseItem | null>(null);
  const [editLicenseForm, setEditLicenseForm] = useState<{
    agencyName: string;
    clientName: string;
    clientEmail: string;
    planTier: 'Starter' | 'Growth' | 'Enterprise';
    billingCycle: 'Monthly' | 'Annual' | 'Lifetime';
    status: 'ACTIVE' | 'SUSPENDED';
    expiresAt: string;
    notes: string;
    regenerateKey: boolean;
    permissions: ClientPermissions;
  } | null>(null);
  const [isSavingLicenseEdit, setIsSavingLicenseEdit] = useState(false);
  const [confirmDeleteLicenseId, setConfirmDeleteLicenseId] = useState<
    string | null
  >(null);

  // Enquiry search/filter + Edit Modal + Forward Email state
  const [enquirySearch, setEnquirySearch] = useState('');
  const [enquiryStatusFilter, setEnquiryStatusFilter] = useState<
    'ALL' | B2BEnquiryItem['status']
  >('ALL');
  const [editingEnquiry, setEditingEnquiry] = useState<B2BEnquiryItem | null>(
    null
  );
  const [editEnquiryForm, setEditEnquiryForm] = useState<{
    agencyName: string;
    contactName: string;
    email: string;
    phone: string;
    teamSize: string;
    monthlyLeads: string;
    message: string;
    status: B2BEnquiryItem['status'];
  } | null>(null);
  const [isSavingEnquiryEdit, setIsSavingEnquiryEdit] = useState(false);
  const [resendingEnquiryId, setResendingEnquiryId] = useState<string | null>(
    null
  );
  const [confirmDeleteEnquiryId, setConfirmDeleteEnquiryId] = useState<
    string | null
  >(null);

  // Settings & SMTP state
  const [adminSmtpEmail, setAdminSmtpEmail] = useState('');
  const [adminSmtpPassword, setAdminSmtpPassword] = useState('');
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isSendingTestEmail, setIsSendingTestEmail] = useState(false);
  const [isConnectingAdminGmail, setIsConnectingAdminGmail] = useState(false);

  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Nango OAuth & Connect Admin Config State
  const [nangoInfo, setNangoInfo] = useState<NangoConfigInfo | null>(null);
  const [nangoSecretInput, setNangoSecretInput] = useState('');
  const [nangoHostInput, setNangoHostInput] = useState('https://api.nango.dev');
  const [nangoAuthKeyInput, setNangoAuthKeyInput] = useState('');
  const [savingNangoConfig, setSavingNangoConfig] = useState(false);

  const getAdminHeaders = (): Record<string, string> => {
    const token =
      typeof window !== 'undefined'
        ? localStorage.getItem('atelier_license_token_v1') || ''
        : '';
    return token ? { 'X-Tenant-Session': token } : {};
  };

  const fetchPortalData = async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/portal-data', {
        credentials: 'include',
        headers: getAdminHeaders(),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Failed to load admin panel data.');
        return;
      }
      setMasterAdminKey(data.masterAdminKey || '');
      setSettings((prev) => ({
        ...prev,
        ...data.settings,
        autoEmailWebLeads: data.settings?.autoEmailWebLeads ?? true,
        backendUrl: data.settings?.backendUrl || window.location.origin,
      }));
      setLicenses(
        (data.licenses || []).map((lic: B2BClientLicenseItem) => ({
          ...lic,
          permissions: {
            ...DEFAULT_FULL_PERMISSIONS,
            ...(lic.permissions || {}),
          },
        }))
      );
      setEnquiries(data.enquiries || []);
      if (data.mailTransport) {
        setMailTransport(data.mailTransport);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to connect to the server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPortalData();
    fetchNangoConfig()
      .then((cfg) => {
        setNangoInfo(cfg);
        if (cfg.host) setNangoHostInput(cfg.host);
        if (cfg.authIntegrationKey) {
          setNangoAuthKeyInput(cfg.authIntegrationKey);
        }
      })
      .catch(() => {});
  }, []);

  const handleGenerateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreatingLicense(true);
    setBannerMessage(null);
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/licenses/create', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({
          agencyName,
          clientName,
          clientEmail,
          planTier,
          billingCycle,
          expiresAt: customExpiresAt || undefined,
          notes,
          enquiryId: linkedEnquiryId,
          sendEmailToClient,
          permissions: createPermissions,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not generate license key.');
        return;
      }
      setLicenses(data.licenses || []);
      setEnquiries(data.enquiries || []);
      const emailNote = data.emailDeliveryNote
        ? ` (${data.emailDeliveryNote})`
        : '';
      setBannerMessage(
        `Issued license key ${data.license.licenseKey} for ${data.license.agencyName}${emailNote}.`
      );
      setAgencyName('');
      setClientName('');
      setClientEmail('');
      setCustomExpiresAt('');
      setNotes('');
      setLinkedEnquiryId(undefined);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error creating license key.');
    } finally {
      setIsCreatingLicense(false);
    }
  };

  const openEditLicenseModal = (lic: B2BClientLicenseItem) => {
    setEditingLicense(lic);
    setEditLicenseForm({
      agencyName: lic.agencyName,
      clientName: lic.clientName || '',
      clientEmail: lic.clientEmail,
      planTier: lic.planTier,
      billingCycle: lic.billingCycle,
      status: lic.status,
      expiresAt: formatDateInputValue(lic.expiresAt),
      notes: lic.notes || '',
      regenerateKey: false,
      permissions: {
        ...DEFAULT_FULL_PERMISSIONS,
        ...(lic.permissions || {}),
      },
    });
  };

  const handleSaveLicenseEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLicense || !editLicenseForm) return;
    setIsSavingLicenseEdit(true);
    setErrorMessage(null);
    setBannerMessage(null);
    try {
      const resp = await fetch('/api/admin/licenses/update', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({
          licenseId: editingLicense.id,
          ...editLicenseForm,
          expiresAt: editLicenseForm.expiresAt || undefined,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not update license key.');
        return;
      }
      setLicenses(data.licenses || []);
      setBannerMessage(
        `Updated license and permissions for ${data.license.agencyName}.`
      );
      setEditingLicense(null);
      setEditLicenseForm(null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error updating license.');
    } finally {
      setIsSavingLicenseEdit(false);
    }
  };

  const handleToggleLicense = async (
    licenseId: string,
    action: 'TOGGLE' | 'DELETE'
  ) => {
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/licenses/toggle', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({ licenseId, action }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not update license status.');
        return;
      }
      setLicenses(data.licenses || []);
      setConfirmDeleteLicenseId(null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error updating license.');
    }
  };

  const handleUpdateEnquiryStatus = async (
    enquiryId: string,
    status: B2BEnquiryItem['status']
  ) => {
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/enquiries/status', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({ enquiryId, status }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not update enquiry status.');
        return;
      }
      setEnquiries(data.enquiries || []);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error updating enquiry status.');
    }
  };

  const openEditEnquiryModal = (enq: B2BEnquiryItem) => {
    setEditingEnquiry(enq);
    setEditEnquiryForm({
      agencyName: enq.agencyName,
      contactName: enq.contactName,
      email: enq.email,
      phone: enq.phone,
      teamSize: enq.teamSize,
      monthlyLeads: enq.monthlyLeads,
      message: enq.message,
      status: enq.status,
    });
  };

  const handleSaveEnquiryEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEnquiry || !editEnquiryForm) return;
    setIsSavingEnquiryEdit(true);
    setErrorMessage(null);
    setBannerMessage(null);
    try {
      const resp = await fetch('/api/admin/enquiries/update', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({
          enquiryId: editingEnquiry.id,
          ...editEnquiryForm,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not update enquiry.');
        return;
      }
      setEnquiries(data.enquiries || []);
      setBannerMessage(`Updated enquiry for ${editEnquiryForm.agencyName}.`);
      setEditingEnquiry(null);
      setEditEnquiryForm(null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error updating enquiry.');
    } finally {
      setIsSavingEnquiryEdit(false);
    }
  };

  const handleDeleteEnquiry = async (enquiryId: string) => {
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/enquiries/delete', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({ enquiryId }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not delete enquiry.');
        return;
      }
      setEnquiries(data.enquiries || []);
      setConfirmDeleteEnquiryId(null);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error deleting enquiry.');
    }
  };

  const handleResendEnquiryEmail = async (enquiryId: string) => {
    setResendingEnquiryId(enquiryId);
    setErrorMessage(null);
    setBannerMessage(null);
    try {
      const resp = await fetch('/api/admin/enquiries/resend-email', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({ enquiryId }),
      });
      const data = await resp.json();
      if (Array.isArray(data.enquiries)) {
        setEnquiries(data.enquiries);
      }
      if (!resp.ok || !data.ok) {
        setErrorMessage(
          data.detail ||
            data.error ||
            'Could not dispatch email. Check your mail sender settings in the Admin Settings tab.'
        );
        return;
      }
      setBannerMessage(data.detail || 'Enquiry emailed directly to your mailbox.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to email enquiry.');
    } finally {
      setResendingEnquiryId(null);
    }
  };

  const handleConvertEnquiryToLicense = (enq: B2BEnquiryItem) => {
    setAgencyName(enq.agencyName);
    setClientName(enq.contactName);
    setClientEmail(enq.email);
    if (enq.selectedPlan) {
      setPlanTier(enq.selectedPlan);
      if (enq.selectedPlan === 'Starter') {
        setCreatePermissions({ ...SALES_CRM_PRESET_PERMISSIONS });
      } else {
        setCreatePermissions({ ...DEFAULT_FULL_PERMISSIONS });
      }
    }
    if (enq.billingCycle) {
      setBillingCycle(enq.billingCycle);
    }
    setNotes(
      `Converted from enquiry${enq.selectedPlan ? ` [${enq.selectedPlan}]` : ''} (${enq.teamSize}, ${enq.monthlyLeads}).`
    );
    setLinkedEnquiryId(enq.id);
    setActiveSubTab('licenses');
  };

  const handleCopyCredentials = (lic: B2BClientLicenseItem) => {
    const portalUrl = settings.backendUrl || window.location.origin;
    const text = `Portal URL: ${portalUrl}\nEmail: ${lic.clientEmail}\nLicense Key: ${lic.licenseKey}`;
    navigator.clipboard.writeText(text);
    setCopiedId(lic.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleCopyMasterKey = () => {
    if (!masterAdminKey) return;
    navigator.clipboard.writeText(masterAdminKey);
    setCopiedMaster(true);
    setTimeout(() => setCopiedMaster(false), 2000);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSettings(true);
    setBannerMessage(null);
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/settings', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({
          settings,
          masterAdminKey,
          adminSmtpEmail: adminSmtpEmail.trim() || undefined,
          adminSmtpPassword: adminSmtpPassword.trim() || undefined,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not save settings.');
        return;
      }
      if (data.settings) {
        setSettings((prev) => ({ ...prev, ...data.settings }));
      }
      if (data.mailTransport) {
        setMailTransport(data.mailTransport);
      }
      setAdminSmtpPassword('');
      setBannerMessage('Saved Admin settings, brand details, and mail forwarding configuration.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error saving settings.');
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleConnectAdminGmail = async () => {
    setIsConnectingAdminGmail(true);
    setBannerMessage(null);
    setErrorMessage(null);
    try {
      await launchNangoConnectFlow({
        purpose: 'channel',
        providerConfigKey: 'google-mail',
      });
      await fetchPortalData();
      setBannerMessage(
        'Gmail sender connected to your Admin Control Center. Website enquiries and license emails will send automatically.'
      );
    } catch (err: any) {
      setErrorMessage(
        err?.message || 'Could not connect Gmail right now. Please try again.'
      );
    } finally {
      setIsConnectingAdminGmail(false);
    }
  };

  const handleSendTestEnquiryEmail = async () => {
    setIsSendingTestEmail(true);
    setBannerMessage(null);
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/email/test-enquiry', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({
          toEmail: settings.notificationEmail,
        }),
      });
      const data = await resp.json();
      if (data.mailTransport) {
        setMailTransport(data.mailTransport);
      }
      if (!resp.ok || !data.ok) {
        const wsAuth = getStoredWorkspaceAuth();
        if (wsAuth?.accessToken && settings.notificationEmail?.includes('@')) {
          try {
            await sendGmailMessage({
              accessToken: wsAuth.accessToken,
              to: settings.notificationEmail.trim(),
              subject: `[Test Website Enquiry] ${settings.brandName || 'Estate Flow Ai'}`,
              body: `This is a test website enquiry delivery check to ${settings.notificationEmail.trim()}.\n\nTip: Connect 1-Click Gmail or SMTP in Admin Settings for 24/7 unattended backend delivery.`,
            });
            setBannerMessage(
              `Test enquiry sent to ${settings.notificationEmail} via your connected browser Gmail (${wsAuth.userEmail}). Connect 1-Click Gmail or SMTP in Admin Settings for 24/7 unattended delivery.`
            );
            return;
          } catch {
            // fall through to backend error message
          }
        }
        setErrorMessage(
          data.detail ||
            data.error ||
            'No email sender connected yet — connect 1-Click Gmail or set SMTP in Admin Settings.'
        );
        return;
      }
      setBannerMessage(
        `Test website enquiry sent to ${data.to} (${data.detail}).`
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to send test enquiry email.');
    } finally {
      setIsSendingTestEmail(false);
    }
  };

  const handleSaveNangoConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNangoConfig(true);
    setBannerMessage(null);
    setErrorMessage(null);
    try {
      const resp = await fetch('/api/admin/nango/config', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAdminHeaders(),
        },
        body: JSON.stringify({
          nangoSecretKey: nangoSecretInput.trim() || undefined,
          nangoHost: nangoHostInput.trim() || 'https://api.nango.dev',
          authIntegrationKey: nangoAuthKeyInput.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Could not save Nango configuration.');
      }
      setNangoSecretInput('');
      setBannerMessage('Saved encrypted Nango OAuth configuration.');
      const refreshed = await fetchNangoConfig();
      setNangoInfo(refreshed);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error saving Nango configuration.');
    } finally {
      setSavingNangoConfig(false);
    }
  };

  const filteredLicenses = useMemo(() => {
    const q = licenseSearch.trim().toLowerCase();
    return licenses.filter((lic) => {
      if (licenseStatusFilter !== 'ALL' && lic.status !== licenseStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        lic.agencyName.toLowerCase().includes(q) ||
        (lic.clientName || '').toLowerCase().includes(q) ||
        lic.clientEmail.toLowerCase().includes(q) ||
        lic.licenseKey.toLowerCase().includes(q)
      );
    });
  }, [licenses, licenseSearch, licenseStatusFilter]);

  const filteredEnquiries = useMemo(() => {
    const q = enquirySearch.trim().toLowerCase();
    return enquiries.filter((enq) => {
      if (enquiryStatusFilter !== 'ALL' && enq.status !== enquiryStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        enq.agencyName.toLowerCase().includes(q) ||
        enq.contactName.toLowerCase().includes(q) ||
        enq.email.toLowerCase().includes(q) ||
        (enq.phone || '').toLowerCase().includes(q) ||
        (enq.message || '').toLowerCase().includes(q)
      );
    });
  }, [enquiries, enquirySearch, enquiryStatusFilter]);

  const activeLicenseCount = licenses.filter((l) => l.status === 'ACTIVE').length;
  const newEnquiryCount = enquiries.filter((e) => e.status === 'NEW').length;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-zinc-200/80">
        <div>
          <h2 className="font-serif text-3xl font-medium text-zinc-950 tracking-tight">
            Admin Control Center
          </h2>
          <p className="text-xs text-zinc-500 mt-1">
            Issue and modify client license keys, configure per-client rights, edit website enquiries, and manage direct mailbox forwarding.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={fetchPortalData}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={onOpenLandingPreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-zinc-700 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Landing Page</span>
          </button>

          <button
            type="button"
            onClick={onLockSystemNow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 text-zinc-700 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Lock Session</span>
          </button>
        </div>
      </div>

      {/* 4-Column Executive KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white border border-zinc-200/80">
          <div className="text-xs text-zinc-500">Active Client Licenses</div>
          <div className="text-2xl font-semibold text-zinc-950 tabular-nums mt-1">
            {activeLicenseCount}
            <span className="text-xs font-normal text-zinc-400 ml-1.5">
              / {licenses.length} total
            </span>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-white border border-zinc-200/80">
          <div className="text-xs text-zinc-500">Website Enquiries</div>
          <div className="text-2xl font-semibold text-zinc-950 tabular-nums mt-1">
            {enquiries.length}
            <span className="text-xs font-normal text-zinc-400 ml-1.5">
              · {newEnquiryCount} new
            </span>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-white border border-zinc-200/80 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-zinc-500">Enquiry Mailbox</span>
            <button
              type="button"
              onClick={handleSendTestEnquiryEmail}
              disabled={isSendingTestEmail}
              className="text-[11px] font-medium text-zinc-700 hover:text-zinc-950 underline underline-offset-2 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isSendingTestEmail ? 'Sending...' : 'Test Email'}
            </button>
          </div>
          <div className="text-xs font-semibold text-zinc-950 truncate mt-1.5">
            {settings.notificationEmail || 'khushi4762@gmail.com'}
          </div>
          <div
            className={`text-[11px] mt-1 truncate ${
              mailTransport.configured ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {settings.autoEmailWebLeads ? (
              mailTransport.configured ? (
                mailTransport.label || `Ready (${mailTransport.provider})`
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveSubTab('settings')}
                  className="underline underline-offset-2 hover:text-amber-900 cursor-pointer text-left truncate"
                >
                  Sender needed — Configure in Admin Settings
                </button>
              )
            ) : (
              'Auto-forwarding paused'
            )}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-white border border-zinc-200/80 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs text-zinc-500">Master Admin Key</div>
            <div className="text-sm font-mono font-semibold text-zinc-950 truncate mt-1">
              {showMasterKey
                ? masterAdminKey || 'Not set'
                : masterAdminKey
                ? '••••••••••••••••'
                : 'Not set'}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setShowMasterKey((prev) => !prev)}
              className="p-2 rounded-lg text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 transition-colors cursor-pointer"
              title={showMasterKey ? 'Hide key' : 'Show key'}
            >
              {showMasterKey ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={handleCopyMasterKey}
              className="p-2 rounded-lg text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 transition-colors cursor-pointer"
              title="Copy master key"
            >
              {copiedMaster ? (
                <Check className="w-4 h-4 text-emerald-600" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      {errorMessage && (
        <div className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-4">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-rose-700 hover:text-rose-950 font-medium cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {bannerMessage && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between gap-4">
          <span>{bannerMessage}</span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-emerald-700 hover:text-emerald-950 font-medium cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Segmented Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-zinc-200/70">
          <button
            type="button"
            onClick={() => setActiveSubTab('licenses')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
              activeSubTab === 'licenses'
                ? 'bg-white text-zinc-950 shadow-2xs'
                : 'text-zinc-600 hover:text-zinc-950'
            }`}
          >
            Client Licenses &amp; Rights ({licenses.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('enquiries')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
              activeSubTab === 'enquiries'
                ? 'bg-white text-zinc-950 shadow-2xs'
                : 'text-zinc-600 hover:text-zinc-950'
            }`}
          >
            Website Enquiries ({enquiries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('settings')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeSubTab === 'settings'
                ? 'bg-white text-zinc-950 shadow-2xs'
                : 'text-zinc-600 hover:text-zinc-950'
            }`}
          >
            Admin Settings &amp; Email Delivery
          </button>
        </div>
      </div>

      {/* TAB 1: CLIENT LICENSES & ACCESS RIGHTS */}
      {activeSubTab === 'licenses' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Issue License Form */}
          <form
            onSubmit={handleGenerateLicense}
            className="lg:col-span-5 p-5 rounded-xl bg-white border border-zinc-200/80 space-y-4"
          >
            <div>
              <h3 className="font-serif text-xl font-medium text-zinc-950">
                Issue Client License Key
              </h3>
              <p className="text-xs text-zinc-500 mt-0.5">
                Create a client key and choose which modules and editing rights they receive.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Brokerage / Agency Name
              </label>
              <input
                type="text"
                required
                value={agencyName}
                onChange={(e) => setAgencyName(e.target.value)}
                placeholder="Apex Estates"
                className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Contact Name
                </label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="Karan Oberoi"
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Client Login Email
                </label>
                <input
                  type="email"
                  required
                  value={clientEmail}
                  onChange={(e) => setClientEmail(e.target.value)}
                  placeholder="karan@apexestates.com"
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Plan Tier
                </label>
                <select
                  value={planTier}
                  onChange={(e) => setPlanTier(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                >
                  <option value="Starter">Starter</option>
                  <option value="Growth">Growth</option>
                  <option value="Enterprise">Enterprise</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Billing Cycle
                </label>
                <select
                  value={billingCycle}
                  onChange={(e) => setBillingCycle(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                >
                  <option value="Monthly">Monthly</option>
                  <option value="Annual">Annual</option>
                  <option value="Lifetime">Lifetime</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Custom Expiry
                </label>
                <input
                  type="date"
                  value={customExpiresAt}
                  onChange={(e) => setCustomExpiresAt(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Admin Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Payment reference or onboarding note"
                className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
              />
            </div>

            {/* Granular Rights Configurator */}
            <PermissionsConfigurator
              value={createPermissions}
              onChange={setCreatePermissions}
              compact
            />

            <label className="flex items-center gap-2 pt-1 text-xs text-zinc-700 cursor-pointer">
              <input
                type="checkbox"
                checked={sendEmailToClient}
                onChange={(e) => setSendEmailToClient(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-zinc-300 accent-zinc-950 cursor-pointer"
              />
              <span>Auto-email license key &amp; portal login link to client</span>
            </label>

            <button
              type="submit"
              disabled={isCreatingLicense}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {isCreatingLicense && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              <span>Generate License Key</span>
            </button>
          </form>

          {/* Issued Licenses List */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-zinc-200/80 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-200/80 bg-[#FAF9F7] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-950">
                  Issued Client Keys ({filteredLicenses.length})
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={licenseSearch}
                    onChange={(e) => setLicenseSearch(e.target.value)}
                    placeholder="Search agency, email, key..."
                    className="pl-8 pr-3 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-950 w-48"
                  />
                </div>
                <select
                  aria-label="Filter licenses by status"
                  value={licenseStatusFilter}
                  onChange={(e) =>
                    setLicenseStatusFilter(e.target.value as any)
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-700 focus:outline-none focus:border-zinc-950"
                >
                  <option value="ALL">All Status</option>
                  <option value="ACTIVE">Active</option>
                  <option value="SUSPENDED">Suspended</option>
                </select>
              </div>
            </div>

            {filteredLicenses.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-1.5">
                <KeyRound className="w-5 h-5 text-zinc-400 mx-auto" />
                <div className="text-sm font-medium text-zinc-900">
                  {licenses.length === 0
                    ? 'No client licenses yet'
                    : 'No licenses match your search'}
                </div>
                <p className="text-xs text-zinc-500">
                  {licenses.length === 0
                    ? 'Use the form on the left to issue your first brokerage license key.'
                    : 'Adjust your search query or status filter.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-zinc-200/80">
                {filteredLicenses.map((lic) => {
                  const enabledCount = countEnabledPermissions(lic.permissions);
                  const isDeletingThis = confirmDeleteLicenseId === lic.id;
                  return (
                    <div key={lic.id} className="p-5 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-zinc-950">
                            {lic.agencyName}
                          </div>
                          <div className="text-xs text-zinc-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span>{lic.clientName || 'Client'}</span>
                            <span aria-hidden="true">·</span>
                            <span>{lic.clientEmail}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {lic.planTier} ({lic.billingCycle})
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {enabledCount}/14 rights
                            </span>
                          </div>
                        </div>
                        <span
                          className={`text-xs font-medium whitespace-nowrap ${
                            lic.status === 'ACTIVE'
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {lic.status === 'ACTIVE' ? 'Active' : 'Suspended'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-200/80">
                        <span className="font-mono text-xs font-semibold text-zinc-950 tracking-wide">
                          {lic.licenseKey}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyCredentials(lic)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-zinc-700 hover:text-zinc-950 cursor-pointer whitespace-nowrap"
                        >
                          {copiedId === lic.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              <span className="text-emerald-700">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy Login</span>
                            </>
                          )}
                        </button>
                      </div>

                      {lic.notes && (
                        <p className="text-xs text-zinc-500">{lic.notes}</p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
                        <span className="text-zinc-400 tabular-nums">
                          Issued {new Date(lic.createdAt).toLocaleDateString()} · Expires{' '}
                          {new Date(lic.expiresAt).toLocaleDateString()}
                        </span>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openEditLicenseModal(lic)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-800 cursor-pointer whitespace-nowrap"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Edit Key &amp; Rights</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleToggleLicense(lic.id, 'TOGGLE')}
                            className="px-2.5 py-1 rounded-md border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700 hover:text-zinc-950 cursor-pointer whitespace-nowrap"
                          >
                            {lic.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                          </button>

                          {!isDeletingThis ? (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteLicenseId(lic.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-rose-600 hover:bg-rose-50 cursor-pointer whitespace-nowrap"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleToggleLicense(lic.id, 'DELETE')
                                }
                                className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                              >
                                Confirm Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteLicenseId(null)}
                                className="px-2 py-1 rounded-md border border-zinc-200 text-xs text-zinc-600 hover:bg-zinc-50 cursor-pointer whitespace-nowrap"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: WEBSITE ENQUIRIES */}
      {activeSubTab === 'enquiries' && (
        <div className="bg-white rounded-xl border border-zinc-200/80 overflow-hidden">
          <div className="px-5 py-4 border-b border-zinc-200/80 bg-[#FAF9F7] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-950">
                Website &amp; Strategy Call Enquiries ({filteredEnquiries.length})
              </h3>
              <p className="text-xs text-zinc-500 mt-0.5">
                Every website submission auto-forwards to{' '}
                <span className="font-medium text-zinc-800">
                  {settings.notificationEmail || 'khushi4762@gmail.com'}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={enquirySearch}
                  onChange={(e) => setEnquirySearch(e.target.value)}
                  placeholder="Search agency, contact, email..."
                  className="pl-8 pr-3 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-950 w-52"
                />
              </div>
              <select
                aria-label="Filter enquiries by status"
                value={enquiryStatusFilter}
                onChange={(e) =>
                  setEnquiryStatusFilter(e.target.value as any)
                }
                className="px-2.5 py-1.5 rounded-lg border border-zinc-200 bg-white text-xs text-zinc-700 focus:outline-none focus:border-zinc-950"
              >
                <option value="ALL">All Statuses</option>
                <option value="NEW">New</option>
                <option value="CALL_SCHEDULED">Call Scheduled</option>
                <option value="PAYMENT_PENDING">Payment Pending</option>
                <option value="PAID_UNLOCKED">Paid &amp; Unlocked</option>
              </select>
            </div>
          </div>

          {filteredEnquiries.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-1.5">
              <Mail className="w-5 h-5 text-zinc-400 mx-auto" />
              <div className="text-sm font-medium text-zinc-900">
                {enquiries.length === 0
                  ? 'No website enquiries yet'
                  : 'No enquiries match your filter'}
              </div>
              <p className="text-xs text-zinc-500">
                {enquiries.length === 0
                  ? 'Submissions from your public landing page and website lead forms will appear here and route directly to your email.'
                  : 'Adjust your search query or status filter.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-200/80">
              {filteredEnquiries.map((enq) => {
                const isDeletingThis = confirmDeleteEnquiryId === enq.id;
                const isResending = resendingEnquiryId === enq.id;
                return (
                  <div
                    key={enq.id}
                    className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-zinc-950">
                          {enq.agencyName}
                        </span>
                        <span className="text-xs text-zinc-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs text-zinc-500">
                          {enq.source}
                        </span>
                        <span className="text-xs text-zinc-400" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs text-zinc-400 tabular-nums">
                          {new Date(enq.createdAt).toLocaleString()}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600">
                        <span>{enq.contactName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{enq.email}</span>
                        {enq.phone && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{enq.phone}</span>
                          </>
                        )}
                        {enq.teamSize && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{enq.teamSize}</span>
                          </>
                        )}
                        {enq.monthlyLeads && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{enq.monthlyLeads}</span>
                          </>
                        )}
                        {enq.selectedPlan && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-emerald-700">
                              Plan: {enq.selectedPlan}
                              {enq.billingCycle ? ` (${enq.billingCycle})` : ''}
                            </span>
                          </>
                        )}
                      </div>

                      {enq.message && (
                        <p className="text-xs text-zinc-700 leading-relaxed">
                          {enq.message}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-3 text-[11px]">
                        {enq.emailAlertStatus && (
                          <span className="text-zinc-500">
                            Mail alert: {enq.emailAlertStatus}
                          </span>
                        )}
                        {enq.issuedLicenseKey && (
                          <span className="font-mono text-emerald-700 font-medium">
                            Issued key: {enq.issuedLicenseKey}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        aria-label={`Status for ${enq.agencyName}`}
                        value={enq.status}
                        onChange={(e) =>
                          handleUpdateEnquiryStatus(
                            enq.id,
                            e.target.value as B2BEnquiryItem['status']
                          )
                        }
                        className="px-2.5 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-800 focus:bg-white focus:outline-none focus:border-zinc-950"
                      >
                        <option value="NEW">New</option>
                        <option value="CALL_SCHEDULED">Call Scheduled</option>
                        <option value="PAYMENT_PENDING">Payment Pending</option>
                        <option value="PAID_UNLOCKED">Paid &amp; Unlocked</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => openEditEnquiryModal(enq)}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-xs font-medium text-zinc-700 cursor-pointer whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>

                      <button
                        type="button"
                        disabled={isResending}
                        onClick={() => handleResendEnquiryEmail(enq.id)}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 disabled:opacity-50 text-xs font-medium text-zinc-700 cursor-pointer whitespace-nowrap"
                        title={`Email this enquiry directly to ${settings.notificationEmail}`}
                      >
                        {isResending ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>Email Me</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleConvertEnquiryToLicense(enq)}
                        className="px-3.5 py-2 rounded-lg bg-[#111315] hover:bg-zinc-800 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Issue Key
                      </button>

                      {!isDeletingThis ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteEnquiryId(enq.id)}
                          className="p-2 rounded-lg text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          title="Delete enquiry"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteEnquiry(enq.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteEnquiryId(null)}
                            className="px-2 py-1.5 rounded-lg border border-zinc-200 text-xs text-zinc-600 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ADMIN SETTINGS, BRAND & DIRECT EMAIL DELIVERY */}
      {activeSubTab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* Card 1: Brand, Portal & Master Admin Access */}
          <form
            onSubmit={handleSaveSettings}
            className="p-6 rounded-xl bg-white border border-zinc-200/80 space-y-4"
          >
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-zinc-900" />
                <h3 className="font-serif text-xl font-medium text-zinc-950">
                  Brand &amp; Admin Access
                </h3>
              </div>
              <p className="text-xs text-zinc-500 mt-0.5">
                Customize your public portal identity, booking links, and Master Admin Key.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Workspace Brand Name
                </label>
                <input
                  type="text"
                  value={settings.brandName}
                  onChange={(e) =>
                    setSettings({ ...settings, brandName: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Portal Tagline
                </label>
                <input
                  type="text"
                  value={settings.tagline}
                  onChange={(e) =>
                    setSettings({ ...settings, tagline: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  WhatsApp Sales Number
                </label>
                <input
                  type="text"
                  value={settings.whatsappNumber}
                  onChange={(e) =>
                    setSettings({ ...settings, whatsappNumber: e.target.value })
                  }
                  placeholder="+13105550199"
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Booking / Calendly URL
                </label>
                <input
                  type="url"
                  value={settings.calendlyUrl}
                  onChange={(e) =>
                    setSettings({ ...settings, calendlyUrl: e.target.value })
                  }
                  placeholder="https://calendly.com/..."
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Public Portal / Backend URL
              </label>
              <input
                type="url"
                value={settings.backendUrl}
                onChange={(e) =>
                  setSettings({ ...settings, backendUrl: e.target.value })
                }
                className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 font-mono text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-zinc-700">
                  Master Admin Key
                </label>
                <button
                  type="button"
                  onClick={() => setShowMasterKey((prev) => !prev)}
                  className="text-xs font-medium text-zinc-500 hover:text-zinc-950 cursor-pointer"
                >
                  {showMasterKey ? 'Hide' : 'Reveal'}
                </button>
              </div>
              <input
                type={showMasterKey ? 'text' : 'password'}
                value={masterAdminKey}
                onChange={(e) => setMasterAdminKey(e.target.value)}
                autoComplete="off"
                className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 font-mono text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.requireLicenseLock}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    requireLicenseLock: e.target.checked,
                  })
                }
                className="w-3.5 h-3.5 rounded border-zinc-300 accent-zinc-950 cursor-pointer"
              />
              <span>Require active license or admin sign-in to enter workspace</span>
            </label>

            <div className="pt-2">
              <button
                type="submit"
                disabled={isSavingSettings}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                {isSavingSettings && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>Save Brand &amp; Access Settings</span>
              </button>
            </div>
          </form>

          {/* Right Column: Direct Email Forwarding + Nango */}
          <div className="space-y-6">
            <form
              onSubmit={handleSaveSettings}
              className="p-6 rounded-xl bg-white border border-zinc-200/80 space-y-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-zinc-900" />
                    <h3 className="font-serif text-xl font-medium text-zinc-950">
                      Direct Website Enquiry Email Forwarding
                    </h3>
                  </div>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Route every website enquiry, strategy call, and hosted lead form directly into your inbox.
                  </p>
                </div>
                <span
                  className={`text-xs font-medium whitespace-nowrap ${
                    mailTransport.configured
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  {mailTransport.configured ? 'Mail Ready' : 'Sender Needed'}
                </span>
              </div>

              <div className="px-3 py-2.5 rounded-lg bg-[#FAF9F7] border border-zinc-200/80 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-700">
                <div>
                  Active Delivery Channel:{' '}
                  <span className="font-semibold text-zinc-950">
                    {mailTransport.label ||
                      (mailTransport.configured
                        ? mailTransport.provider
                        : 'No sender configured')}
                  </span>
                </div>
                {nangoInfo?.configured && (
                  <button
                    type="button"
                    disabled={isConnectingAdminGmail}
                    onClick={handleConnectAdminGmail}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {isConnectingAdminGmail ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Mail className="w-3 h-3" />
                    )}
                    <span>
                      {mailTransport.configured
                        ? 'Switch / Connect Gmail (1-Click)'
                        : 'Connect Gmail (1-Click)'}
                    </span>
                  </button>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Your Receiving Mailbox Email
                </label>
                <input
                  type="email"
                  required
                  value={settings.notificationEmail}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      notificationEmail: e.target.value,
                    })
                  }
                  placeholder="khushi4762@gmail.com"
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.autoEmailWebLeads}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      autoEmailWebLeads: e.target.checked,
                    })
                  }
                  className="w-3.5 h-3.5 rounded border-zinc-300 accent-zinc-950 cursor-pointer"
                />
                <span>
                  Auto-email me every website enquiry, strategy call, and lead form submission
                </span>
              </label>

              <div className="pt-2 border-t border-zinc-200/80 space-y-3">
                <div>
                  <div className="text-xs font-semibold text-zinc-900">
                    Optional Direct Gmail SMTP Sender (Encrypted in Admin Vault)
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-0.5">
                    Prefer SMTP instead of 1-Click Gmail? Enter a Gmail address and 16-character App Password below to guarantee instant inbox delivery.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      Gmail Sender Address
                    </label>
                    <input
                      type="email"
                      value={adminSmtpEmail}
                      onChange={(e) => setAdminSmtpEmail(e.target.value)}
                      placeholder="sender@gmail.com"
                      className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-700 mb-1">
                      Gmail App Password
                    </label>
                    <input
                      type="password"
                      value={adminSmtpPassword}
                      onChange={(e) => setAdminSmtpPassword(e.target.value)}
                      placeholder="xxxx xxxx xxxx xxxx"
                      autoComplete="off"
                      className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 font-mono text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <button
                  type="submit"
                  disabled={isSavingSettings}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isSavingSettings && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>Save Email Forwarding</span>
                </button>

                <button
                  type="button"
                  disabled={isSendingTestEmail}
                  onClick={handleSendTestEnquiryEmail}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-zinc-300 bg-white hover:bg-zinc-50 disabled:opacity-50 text-zinc-900 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isSendingTestEmail ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>Send Test Enquiry to My Mailbox</span>
                </button>
              </div>
            </form>

            {/* Nango 3rd-Party App Connect Settings */}
            <form
              onSubmit={handleSaveNangoConfig}
              className="p-6 rounded-xl bg-white border border-zinc-200/80 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Link2 className="w-4 h-4 text-zinc-900" />
                    <h3 className="font-serif text-xl font-medium text-zinc-950">
                      Nango App Connect Vault
                    </h3>
                  </div>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Configure Nango credentials for brokerage app integrations.
                  </p>
                </div>
                <span
                  className={`text-xs font-medium whitespace-nowrap ${
                    nangoInfo?.configured ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {nangoInfo?.configured ? 'Configured' : 'Needs Key'}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Nango Secret Key (Encrypted in Admin Vault)
                </label>
                <input
                  type="password"
                  value={nangoSecretInput}
                  onChange={(e) => setNangoSecretInput(e.target.value)}
                  placeholder={
                    nangoInfo?.configured
                      ? '•••••••••••••••• (already configured — enter new key to rotate)'
                      : 'Paste Nango Secret Key from app.nango.dev'
                  }
                  autoComplete="off"
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 font-mono text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">
                    Nango API Host
                  </label>
                  <input
                    type="url"
                    value={nangoHostInput}
                    onChange={(e) => setNangoHostInput(e.target.value)}
                    placeholder="https://api.nango.dev"
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 font-mono text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">
                    Default Integration Key (Optional)
                  </label>
                  <input
                    type="text"
                    value={nangoAuthKeyInput}
                    onChange={(e) => setNangoAuthKeyInput(e.target.value)}
                    placeholder="Optional integration key"
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-xs text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
              </div>

              {nangoInfo?.callbackUrl && (
                <div className="rounded-lg bg-[#FAF9F7] border border-zinc-200/80 px-3 py-2 text-[11px] space-y-1">
                  <div className="font-medium text-zinc-600">
                    Callback &amp; Webhook URLs for Nango Dashboard:
                  </div>
                  <div className="font-mono text-zinc-800 break-all">
                    {nangoInfo.callbackUrl}
                  </div>
                  <div className="font-mono text-zinc-600 break-all">
                    {nangoInfo.webhookUrl}
                  </div>
                </div>
              )}

              <div className="pt-1">
                <button
                  type="submit"
                  disabled={savingNangoConfig}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  {savingNangoConfig && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>Save Nango Config</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDIT CLIENT LICENSE KEY & GRANULAR RIGHTS */}
      {editingLicense && editLicenseForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4"
          onClick={() => {
            setEditingLicense(null);
            setEditLicenseForm(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-zinc-200/80 shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 bg-[#111315] text-white flex items-center justify-between gap-4 shrink-0">
              <div>
                <h3 className="font-serif text-xl font-medium">
                  Edit Client Key &amp; Access Rights
                </h3>
                <p className="text-xs text-zinc-400 font-mono mt-0.5">
                  {editingLicense.licenseKey}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingLicense(null);
                  setEditLicenseForm(null);
                }}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveLicenseEdit}
              className="flex-1 overflow-y-auto p-6 space-y-4 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Agency / Brokerage Name
                  </label>
                  <input
                    type="text"
                    required
                    value={editLicenseForm.agencyName}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        agencyName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Contact Name
                  </label>
                  <input
                    type="text"
                    value={editLicenseForm.clientName}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        clientName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Client Login Email
                  </label>
                  <input
                    type="email"
                    required
                    value={editLicenseForm.clientEmail}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        clientEmail: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    License Status
                  </label>
                  <select
                    value={editLicenseForm.status}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        status: e.target.value as 'ACTIVE' | 'SUSPENDED',
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  >
                    <option value="ACTIVE">Active</option>
                    <option value="SUSPENDED">Suspended</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Plan Tier
                  </label>
                  <select
                    value={editLicenseForm.planTier}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        planTier: e.target.value as any,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  >
                    <option value="Starter">Starter</option>
                    <option value="Growth">Growth</option>
                    <option value="Enterprise">Enterprise</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Billing Cycle
                  </label>
                  <select
                    value={editLicenseForm.billingCycle}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        billingCycle: e.target.value as any,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  >
                    <option value="Monthly">Monthly</option>
                    <option value="Annual">Annual</option>
                    <option value="Lifetime">Lifetime</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Expiry Date
                  </label>
                  <input
                    type="date"
                    value={editLicenseForm.expiresAt}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        expiresAt: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-zinc-700 mb-1">
                  Admin Notes
                </label>
                <input
                  type="text"
                  value={editLicenseForm.notes}
                  onChange={(e) =>
                    setEditLicenseForm({
                      ...editLicenseForm,
                      notes: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              {editingLicense.id !== 'lic_temporary' && (
                <label className="flex items-center gap-2 text-zinc-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editLicenseForm.regenerateKey}
                    onChange={(e) =>
                      setEditLicenseForm({
                        ...editLicenseForm,
                        regenerateKey: e.target.checked,
                      })
                    }
                    className="w-3.5 h-3.5 rounded border-zinc-300 accent-zinc-950 cursor-pointer"
                  />
                  <span>Rotate &amp; generate a brand new license key on save</span>
                </label>
              )}

              <PermissionsConfigurator
                value={editLicenseForm.permissions}
                onChange={(nextPerms) =>
                  setEditLicenseForm({
                    ...editLicenseForm,
                    permissions: nextPerms,
                  })
                }
              />

              <div className="pt-3 border-t border-zinc-200/80 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingLicense(null);
                    setEditLicenseForm(null);
                  }}
                  className="px-4 py-2 rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingLicenseEdit}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {isSavingLicenseEdit && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>Save Changes &amp; Rights</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDIT WEBSITE ENQUIRY */}
      {editingEnquiry && editEnquiryForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4"
          onClick={() => {
            setEditingEnquiry(null);
            setEditEnquiryForm(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-zinc-200/80 shadow-2xl w-full max-w-lg overflow-hidden"
          >
            <div className="px-6 py-4 bg-[#111315] text-white flex items-center justify-between gap-4">
              <div>
                <h3 className="font-serif text-xl font-medium">
                  Edit Website Enquiry
                </h3>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {editingEnquiry.source}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingEnquiry(null);
                  setEditEnquiryForm(null);
                }}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveEnquiryEdit}
              className="p-6 space-y-3.5 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Agency Name
                  </label>
                  <input
                    type="text"
                    required
                    value={editEnquiryForm.agencyName}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        agencyName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Contact Name
                  </label>
                  <input
                    type="text"
                    required
                    value={editEnquiryForm.contactName}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        contactName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={editEnquiryForm.email}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        email: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Phone / WhatsApp
                  </label>
                  <input
                    type="text"
                    value={editEnquiryForm.phone}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        phone: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Team Size
                  </label>
                  <input
                    type="text"
                    value={editEnquiryForm.teamSize}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        teamSize: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Monthly Leads
                  </label>
                  <input
                    type="text"
                    value={editEnquiryForm.monthlyLeads}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        monthlyLeads: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">
                    Status
                  </label>
                  <select
                    value={editEnquiryForm.status}
                    onChange={(e) =>
                      setEditEnquiryForm({
                        ...editEnquiryForm,
                        status: e.target.value as B2BEnquiryItem['status'],
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                  >
                    <option value="NEW">New</option>
                    <option value="CALL_SCHEDULED">Call Scheduled</option>
                    <option value="PAYMENT_PENDING">Payment Pending</option>
                    <option value="PAID_UNLOCKED">Paid &amp; Unlocked</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-medium text-zinc-700 mb-1">
                  Enquiry Notes / Message
                </label>
                <textarea
                  rows={3}
                  value={editEnquiryForm.message}
                  onChange={(e) =>
                    setEditEnquiryForm({
                      ...editEnquiryForm,
                      message: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#FAF9F7] border border-zinc-300 text-zinc-950 focus:bg-white focus:outline-none focus:border-zinc-950"
                />
              </div>

              <div className="pt-2 border-t border-zinc-200/80 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingEnquiry(null);
                    setEditEnquiryForm(null);
                  }}
                  className="px-4 py-2 rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-50 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingEnquiryEdit}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111315] hover:bg-zinc-800 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {isSavingEnquiryEdit && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>Save Enquiry</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
