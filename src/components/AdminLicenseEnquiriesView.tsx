import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';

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
  status: 'NEW' | 'CALL_SCHEDULED' | 'PAYMENT_PENDING' | 'PAID_UNLOCKED';
  issuedLicenseKey?: string;
  createdAt: string;
}

interface AdminLicenseEnquiriesViewProps {
  onOpenLandingPreview: () => void;
  onLockSystemNow: () => void;
  initialSubTab?: 'licenses' | 'enquiries' | 'settings';
}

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
    brandName: 'Atelier Estate AI',
    tagline: 'Real Estate AI Workforce & CRM',
    whatsappNumber: '',
    calendlyUrl: '',
    notificationEmail: 'khushi4762@gmail.com',
    backendUrl: typeof window !== 'undefined' ? window.location.origin : '',
    requireLicenseLock: true,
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
  const [notes, setNotes] = useState('');
  const [linkedEnquiryId, setLinkedEnquiryId] = useState<string | undefined>(
    undefined
  );
  const [isCreatingLicense, setIsCreatingLicense] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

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
        setErrorMessage(data.error || 'Failed to load developer panel data.');
        return;
      }
      setMasterAdminKey(data.masterAdminKey || '');
      setSettings((prev) => ({
        ...prev,
        ...data.settings,
        backendUrl: data.settings?.backendUrl || window.location.origin,
      }));
      setLicenses(data.licenses || []);
      setEnquiries(data.enquiries || []);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to connect to the server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPortalData();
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
          notes,
          enquiryId: linkedEnquiryId,
          sendEmailToClient: false,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not generate license key.');
        return;
      }
      setLicenses(data.licenses || []);
      setEnquiries(data.enquiries || []);
      setBannerMessage(
        `Issued license key ${data.license.licenseKey} for ${data.license.agencyName}.`
      );
      setAgencyName('');
      setClientName('');
      setClientEmail('');
      setNotes('');
      setLinkedEnquiryId(undefined);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error creating license key.');
    } finally {
      setIsCreatingLicense(false);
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

  const handleConvertEnquiryToLicense = (enq: B2BEnquiryItem) => {
    setAgencyName(enq.agencyName);
    setClientName(enq.contactName);
    setClientEmail(enq.email);
    setNotes(`Converted from enquiry (${enq.teamSize}, ${enq.monthlyLeads}).`);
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
        body: JSON.stringify({ settings, masterAdminKey }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMessage(data.error || 'Could not save settings.');
        return;
      }
      setBannerMessage('Saved developer settings and Master Admin Key.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error saving settings.');
    } finally {
      setIsSavingSettings(false);
    }
  };

  const activeLicenseCount = licenses.filter(
    (l) => l.status === 'ACTIVE'
  ).length;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <h2 className="text-xl font-semibold text-slate-900 tracking-tight">
            Developer Panel
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Manage client license keys, incoming enquiries, and admin access.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenLandingPreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>Landing Page</span>
          </button>

          <button
            type="button"
            onClick={onLockSystemNow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 text-slate-700 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Lock Session</span>
          </button>
        </div>
      </div>

      {/* Compact Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-xl bg-white border border-slate-200">
          <div className="text-xs text-slate-500">Active Client Licenses</div>
          <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">
            {activeLicenseCount}
            <span className="text-xs font-normal text-slate-400 ml-1.5">
              / {licenses.length} total
            </span>
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white border border-slate-200">
          <div className="text-xs text-slate-500">Incoming Enquiries</div>
          <div className="text-2xl font-semibold text-slate-900 tabular-nums mt-1">
            {enquiries.length}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white border border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs text-slate-500">Master Admin Key</div>
            <div className="text-sm font-mono font-semibold text-slate-900 truncate mt-1">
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
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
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
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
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
            className="text-rose-700 hover:text-rose-950 font-medium cursor-pointer"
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
            className="text-emerald-700 hover:text-emerald-950 font-medium cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Segmented Navigation */}
      <div className="flex items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70">
          <button
            type="button"
            onClick={() => setActiveSubTab('licenses')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'licenses'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Client Licenses ({licenses.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('enquiries')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'enquiries'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Enquiries ({enquiries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('settings')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeSubTab === 'settings'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Access & Brand
          </button>
        </div>

        <button
          type="button"
          onClick={fetchPortalData}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* TAB 1: CLIENT LICENSES */}
      {activeSubTab === 'licenses' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Issue License Form */}
          <form
            onSubmit={handleGenerateLicense}
            className="lg:col-span-5 p-5 rounded-xl bg-white border border-slate-200 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Issue Client License Key
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Generate a unique access key for a brokerage workspace.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Brokerage / Agency Name
              </label>
              <input
                type="text"
                required
                value={agencyName}
                onChange={(e) => setAgencyName(e.target.value)}
                placeholder="Apex Estates"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Contact Name
                </label>
                <input
                  type="text"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="Karan Oberoi"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Login Email
                </label>
                <input
                  type="email"
                  required
                  value={clientEmail}
                  onChange={(e) => setClientEmail(e.target.value)}
                  placeholder="karan@apexestates.com"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Plan Tier
                </label>
                <select
                  value={planTier}
                  onChange={(e) => setPlanTier(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  <option value="Starter">Starter</option>
                  <option value="Growth">Growth</option>
                  <option value="Enterprise">Enterprise</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Billing Cycle
                </label>
                <select
                  value={billingCycle}
                  onChange={(e) => setBillingCycle(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  <option value="Monthly">Monthly</option>
                  <option value="Annual">Annual</option>
                  <option value="Lifetime">Lifetime</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Payment reference or onboarding note"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={isCreatingLicense}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {isCreatingLicense && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              <span>Generate License Key</span>
            </button>
          </form>

          {/* Issued Licenses List */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Issued Keys
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">
                {licenses.length} total
              </span>
            </div>

            {licenses.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-1.5">
                <KeyRound className="w-5 h-5 text-slate-400 mx-auto" />
                <div className="text-sm font-medium text-slate-900">
                  No client licenses yet
                </div>
                <p className="text-xs text-slate-500">
                  Use the form on the left to issue your first brokerage license
                  key.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {licenses.map((lic) => (
                  <div key={lic.id} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-900">
                          {lic.agencyName}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span>{lic.clientName || 'Client'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{lic.clientEmail}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {lic.planTier} ({lic.billingCycle})
                          </span>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-medium ${
                          lic.status === 'ACTIVE'
                            ? 'text-emerald-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {lic.status === 'ACTIVE' ? 'Active' : 'Suspended'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200">
                      <span className="font-mono text-xs font-semibold text-slate-900 tracking-wide">
                        {lic.licenseKey}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyCredentials(lic)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-950 cursor-pointer"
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
                      <p className="text-xs text-slate-500">{lic.notes}</p>
                    )}

                    <div className="flex items-center justify-between pt-1 text-xs">
                      <span className="text-slate-400 tabular-nums">
                        Issued {new Date(lic.createdAt).toLocaleDateString()}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleToggleLicense(lic.id, 'TOGGLE')}
                          className="text-xs font-medium text-slate-600 hover:text-slate-950 cursor-pointer"
                        >
                          {lic.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                        </button>
                        <span className="text-slate-300" aria-hidden="true">
                          |
                        </span>
                        <button
                          type="button"
                          onClick={() => handleToggleLicense(lic.id, 'DELETE')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:text-rose-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ENQUIRIES */}
      {activeSubTab === 'enquiries' && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Landing Page Enquiries
            </h3>
            <span className="text-xs text-slate-500 tabular-nums">
              {enquiries.length} total
            </span>
          </div>

          {enquiries.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-1.5">
              <div className="text-sm font-medium text-slate-900">
                No enquiries yet
              </div>
              <p className="text-xs text-slate-500">
                Submissions from the public landing page will appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {enquiries.map((enq) => (
                <div
                  key={enq.id}
                  className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="text-sm font-semibold text-slate-900">
                      {enq.agencyName}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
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
                    </div>
                    {enq.message && (
                      <p className="text-xs text-slate-600">{enq.message}</p>
                    )}
                    {enq.issuedLicenseKey && (
                      <div className="text-xs font-mono text-emerald-700">
                        Issued key: {enq.issuedLicenseKey}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      value={enq.status}
                      onChange={(e) =>
                        handleUpdateEnquiryStatus(
                          enq.id,
                          e.target.value as B2BEnquiryItem['status']
                        )
                      }
                      className="px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-700 focus:outline-none focus:border-slate-900"
                    >
                      <option value="NEW">New</option>
                      <option value="CALL_SCHEDULED">Call Scheduled</option>
                      <option value="PAYMENT_PENDING">Payment Pending</option>
                      <option value="PAID_UNLOCKED">Paid & Unlocked</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => handleConvertEnquiryToLicense(enq)}
                      className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                    >
                      Issue Key
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ACCESS & BRAND SETTINGS */}
      {activeSubTab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          className="max-w-2xl p-6 rounded-xl bg-white border border-slate-200 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Access & Brand Settings
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Update your workspace brand name, admin alert email, or Master
              Admin Key.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Workspace Brand Name
            </label>
            <input
              type="text"
              value={settings.brandName}
              onChange={(e) =>
                setSettings({ ...settings, brandName: e.target.value })
              }
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Admin Notification Email
            </label>
            <input
              type="email"
              value={settings.notificationEmail}
              onChange={(e) =>
                setSettings({ ...settings, notificationEmail: e.target.value })
              }
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Master Admin Key
              </label>
              <button
                type="button"
                onClick={() => setShowMasterKey((prev) => !prev)}
                className="text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                {showMasterKey ? 'Hide' : 'Reveal'}
              </button>
            </div>
            <input
              type={showMasterKey ? 'text' : 'password'}
              value={masterAdminKey}
              onChange={(e) => setMasterAdminKey(e.target.value)}
              autoComplete="off"
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 font-mono text-xs text-slate-900 focus:outline-none focus:border-slate-900"
            />
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={isSavingSettings}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {isSavingSettings && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              <span>Save Settings</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
