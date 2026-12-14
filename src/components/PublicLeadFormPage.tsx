import React, { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  MapPin,
  BedDouble,
  Bath,
  Send,
  AlertCircle,
  ArrowLeft,
  MessageSquare,
} from 'lucide-react';

interface PublicPropertyOption {
  id: string;
  title: string;
  neighborhood: string;
  priceFormatted: string;
  beds: number;
  baths: number;
}

interface MatchedProperty {
  id: string;
  title: string;
  neighborhood: string;
  priceFormatted: string;
  beds: number;
  baths: number;
  matchScore: number;
  reason: string;
}

interface SubmissionSuccess {
  agencyName: string;
  buyerName: string;
  matchedProperties: MatchedProperty[];
  summary: string;
  whatsappSent: boolean;
}

interface PublicLeadFormPageProps {
  token: string;
}

const TIMELINE_OPTIONS = [
  'Immediate',
  'Within 30 Days',
  '60–90 Days',
  'Just Browsing',
];

export const PublicLeadFormPage: React.FC<PublicLeadFormPageProps> = ({
  token,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [agencyName, setAgencyName] = useState('Atelier Estate');
  const [properties, setProperties] = useState<PublicPropertyOption[]>([]);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [budget, setBudget] = useState('');
  const [timeline, setTimeline] = useState('Within 30 Days');
  const [selectedProperty, setSelectedProperty] = useState('');
  const [customArea, setCustomArea] = useState('');
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [success, setSuccess] = useState<SubmissionSuccess | null>(null);

  useEffect(() => {
    let active = true;
    const loadForm = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/public/lead-form/${encodeURIComponent(token)}`
        );
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || 'This inquiry form link is not active.');
        }
        if (active) {
          setAgencyName(data.agencyName || 'Atelier Estate');
          setProperties(Array.isArray(data.properties) ? data.properties : []);
        }
      } catch (err: any) {
        if (active) {
          setLoadError(
            err?.message || 'Unable to load this property inquiry form.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadForm();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!name.trim()) {
      setSubmitError('Please enter your full name.');
      return;
    }
    if (!phone.trim() && !email.trim()) {
      setSubmitError('Please provide a phone/WhatsApp number or email address.');
      return;
    }

    const interestCombined = [selectedProperty, customArea]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' — ');

    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/public/lead-form/${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: name.trim(),
            phone: phone.trim(),
            email: email.trim(),
            budget: budget.trim(),
            timeline,
            propertyInterest: interestCombined,
            notes: notes.trim(),
            source: 'Website Lead Form',
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not submit your inquiry.');
      }

      setSuccess({
        agencyName,
        buyerName: name.trim(),
        matchedProperties: Array.isArray(data.qualification?.matchedProperties)
          ? data.qualification.matchedProperties
          : [],
        summary: data.qualification?.summary || '',
        whatsappSent: Boolean(data.whatsappAutoReply?.sent),
      });
    } catch (err: any) {
      setSubmitError(err?.message || 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setName('');
    setPhone('');
    setEmail('');
    setBudget('');
    setTimeline('Within 30 Days');
    setSelectedProperty('');
    setCustomArea('');
    setNotes('');
    setSubmitError(null);
    setSuccess(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <div className="w-10 h-10 rounded-xl bg-slate-100 mx-auto mb-4 animate-pulse" />
          <p className="text-sm font-medium text-slate-600">
            Loading property inquiry form...
          </p>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <div className="w-11 h-11 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4">
            <AlertCircle className="w-5 h-5" />
          </div>
          <h1 className="text-lg font-semibold text-slate-900 mb-2">
            Inquiry form unavailable
          </h1>
          <p className="text-sm text-slate-600">{loadError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 py-8 px-4 sm:px-6">
      <div className="max-w-2xl mx-auto">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              {agencyName}
            </h1>
            <p className="text-sm text-slate-500">
              Property Inquiry &amp; Instant Listing Match
            </p>
          </div>
        </div>

        {success ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-6">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Thank you, {success.buyerName}
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  Your inquiry has been received by {success.agencyName}. An
                  advisor will follow up shortly.
                </p>
                {success.whatsappSent && (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1">
                    <MessageSquare className="w-3.5 h-3.5" />
                    Matched listings were also sent to your WhatsApp.
                  </p>
                )}
              </div>
            </div>

            {success.matchedProperties.length > 0 && (
              <div className="border-t border-slate-200 pt-5">
                <h3 className="text-sm font-semibold text-slate-900 mb-3">
                  Recommended Properties Matching Your Criteria
                </h3>
                <div className="space-y-3">
                  {success.matchedProperties.map((prop) => (
                    <div
                      key={prop.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="text-sm font-semibold text-slate-900 truncate">
                            {prop.title}
                          </h4>
                          <span className="text-xs font-medium text-emerald-700 tabular-nums shrink-0">
                            {prop.matchScore}% match
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5" />
                            {prop.neighborhood}
                          </span>
                          {prop.beds > 0 && (
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <BedDouble className="w-3.5 h-3.5" />
                              {prop.beds} bd
                            </span>
                          )}
                          {prop.baths > 0 && (
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Bath className="w-3.5 h-3.5" />
                              {prop.baths} ba
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-1">
                          {prop.reason}
                        </p>
                      </div>
                      <div className="text-sm font-semibold text-slate-900 tabular-nums shrink-0">
                        {prop.priceFormatted}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-2">
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
              >
                <ArrowLeft className="w-4 h-4" />
                Submit another inquiry
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5"
          >
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Tell us what you are looking for
              </h2>
              <p className="text-sm text-slate-500 mt-0.5">
                Share your budget and preferred area to receive matching
                listings right away.
              </p>
            </div>

            {submitError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Jordan Ellis"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Phone / WhatsApp
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+1 310 555 0199"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Email Address
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="jordan@example.com"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Target Budget
                </label>
                <input
                  type="text"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  placeholder="e.g. $2.5M or ₹3 Cr"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Purchase Timeline
                </label>
                <select
                  value={timeline}
                  onChange={(e) => setTimeline(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                >
                  {TIMELINE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              {properties.length > 0 && (
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Specific Listing (optional)
                  </label>
                  <select
                    value={selectedProperty}
                    onChange={(e) => setSelectedProperty(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">Any matching property</option>
                    {properties.map((p) => (
                      <option
                        key={p.id}
                        value={`${p.title} (${p.neighborhood})`}
                      >
                        {p.title} — {p.neighborhood} ({p.priceFormatted})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Preferred Neighborhood or Property Type
                </label>
                <input
                  type="text"
                  value={customArea}
                  onChange={(e) => setCustomArea(e.target.value)}
                  placeholder="e.g. Beverly Hills, 4-bedroom villa, ocean view penthouse"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Additional Details
                </label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Must-have features, preferred viewing days, or financing notes..."
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none resize-none"
                />
              </div>
            </div>

            <div className="pt-1 flex items-center justify-between gap-4">
              <p className="text-xs text-slate-500">
                Direct private inquiry to {agencyName}.
              </p>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="w-4 h-4" />
                {submitting ? 'Matching Listings...' : 'Get Matching Properties'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
