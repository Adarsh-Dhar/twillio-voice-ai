import { useState } from 'react';
import { Building2, Loader2, X, AlertCircle } from 'lucide-react';
import { createContact } from '@/lib/api/contacts';
import type { Contact } from '@/lib/api/contacts';

interface Props {
  onClose: () => void;
  onAdded: (contact: Contact) => void;
}

const inputCls =
  'w-full rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-[#a7d0c1]';

/**
 * Add an insurance company manually. Insurers are plain contact records —
 * they never need a ClaimMate account.
 */
export function AddContactModal({ onClose, onAdded }: Props) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [department, setDepartment] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Insurance company name is required');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const contact = await createContact({
        name: name.trim(),
        business: name.trim(),
        category: department.trim() || 'Insurance',
        phone: phone.trim() || undefined,
        contactEmail: email.trim() || undefined,
        note: notes.trim() || undefined,
        withConversation: false,
      });
      onAdded(contact);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add insurance company');
      setSubmitting(false);
    }
  };

  const handleBackdrop = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[10vh] backdrop-blur-sm"
      onClick={handleBackdrop}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-[22px] border border-card-border bg-card shadow-2xl">
        <form onSubmit={handleSubmit}>
          {/* Header */}
          <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">
            <Building2 size={16} className="shrink-0 text-muted-foreground" />
            <h2 className="flex-1 text-sm font-semibold">Add insurance company</h2>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              aria-label="Close"
            >
              <X size={15} />
            </button>
          </div>

          <div className="space-y-4 px-5 py-5">
            <div>
              <label htmlFor="insurer-name" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                Insurance company name *
              </label>
              <input
                id="insurer-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Star Health Insurance"
                className={inputCls}
                autoFocus
                autoComplete="off"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="insurer-phone" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  Support phone
                </label>
                <input
                  id="insurer-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className={inputCls}
                  autoComplete="off"
                />
              </div>
              <div>
                <label htmlFor="insurer-dept" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                  Claims department
                </label>
                <input
                  id="insurer-dept"
                  type="text"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  placeholder="e.g. Claims, Customer care"
                  className={inputCls}
                  autoComplete="off"
                />
              </div>
            </div>

            <div>
              <label htmlFor="insurer-email" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                Email
              </label>
              <input
                id="insurer-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="claims@insurer.com"
                className={inputCls}
                autoComplete="off"
              />
            </div>

            <div>
              <label htmlFor="insurer-notes" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                Notes <span className="text-muted-foreground/60">(optional)</span>
              </label>
              <textarea
                id="insurer-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Policy number, toll-free line, best time to call…"
                rows={3}
                className={`${inputCls} resize-none`}
              />
            </div>

            {error && (
              <div className="flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <AlertCircle size={12} className="shrink-0" />
                {error}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-border px-5 py-3">
            <p className="text-[10px] text-muted-foreground">
              The insurer doesn't need an account — just their contact details.
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-1.5 rounded-xl bg-foreground px-4 py-2 text-xs font-bold text-background transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {submitting && <Loader2 size={12} className="animate-spin" />}
              Add insurer
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
