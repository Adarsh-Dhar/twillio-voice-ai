import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import * as api from '@/lib/api';
import type { Contact } from '@/lib/api';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';
import { Avatar } from '@/components/shared';
import { ContactFilesCard } from '@/individual/components/contact/ContactFilesCard';

export function ContactDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const [contact, setContact] = useState<Contact | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    setLoading(true);
    setNotFound(false);
    api.fetchContacts()
      .then((all) => {
        const match = all.find((c) => c.id === id);
        if (match) {
          setContact(match);
        } else {
          setNotFound(true);
        }
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [id]);

  return (
    <AppLayout title="Insurer" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      <div className="mx-auto max-w-3xl px-5 py-8 md:px-10 md:py-12">
        <Link href="/contacts" className="mb-8 block text-xs font-bold text-[#3159c4] hover:underline">← Back to insurers</Link>

        {loading ? (
          <div className="flex items-center justify-center py-20">Loading insurer…</div>
        ) : notFound || !contact ? (
          <div className="rounded-2xl border border-border bg-card p-8 text-center">
            <p className="text-sm text-muted-foreground">This insurer doesn't exist.</p>
          </div>
        ) : (
          <div className="rounded-3xl border border-card-border bg-card p-7 md:p-9">
            <div className="flex items-center gap-4">
              <Avatar contact={contact} size="lg" />
              <div className="min-w-0 flex-1">
                <h1 className="font-serif text-3xl tracking-tight">{contact.name}</h1>
                {contact.business && contact.business !== contact.name && (
                  <p className="mt-1 text-sm text-muted-foreground">{contact.business}</p>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-2">
              {contact.category && (
                <span className="rounded-full bg-[#edf1ec] px-3 py-1 text-[10px] font-bold uppercase tracking-[.07em] text-[#58645f]">
                  {contact.category}
                </span>
              )}
            </div>

            <div className="mt-7 space-y-5">
              {contact.phone && (
                <div>
                  <p className="font-mono text-[9px] uppercase tracking-[.18em] text-muted-foreground">Support phone</p>
                  <p className="mt-1 text-sm">{contact.phone}</p>
                </div>
              )}
              {contact.contactEmail && (
                <div>
                  <p className="font-mono text-[9px] uppercase tracking-[.18em] text-muted-foreground">Email</p>
                  <p className="mt-1 text-sm">{contact.contactEmail}</p>
                </div>
              )}
              <div>
                <p className="font-mono text-[9px] uppercase tracking-[.18em] text-muted-foreground">Notes</p>
                <p className="mt-1 text-sm leading-6 text-[#34443f]">{contact.note || 'No notes yet.'}</p>
              </div>
            </div>
          </div>
        )}

        {!loading && contact && <ContactFilesCard contactId={id} />}
        {!loading && contact && <Link href="/claims" className="mt-5 block text-sm underline">Manage claims with this insurer</Link>}
      </div>
    </AppLayout>
  );
}
