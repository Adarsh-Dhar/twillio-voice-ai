import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle, Phone as PhoneIcon, RefreshCw } from 'lucide-react';
import { Link } from 'wouter';
import * as api from '@/lib/api';
import { AppLayout } from '@/individual/components/layout';
import { useSharedState } from '@/hooks/useSharedState';
import { CallRow } from '@/components/calls';

export function CallsPage() {
  const { prefsOpen, setPrefsOpen, currentDate } = useSharedState();
  const [calls, setCalls] = useState<api.Call[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedCallId, setExpandedCallId] = useState<string | null>(null);

  const loadCalls = useCallback(async () => {
    setLoading(true);
    try {
      setCalls(await api.fetchAllCalls());
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadCalls(); }, [loadCalls]);

  const handleExpandCall = (call: api.Call) => {
    setExpandedCallId(expandedCallId === call.id ? null : call.id);
  };

  return (
    <AppLayout title="Calls" onPrefsOpen={() => setPrefsOpen(true)} currentDate={currentDate} prefsOpen={prefsOpen} onPrefsClose={() => setPrefsOpen(false)}>
      <div className="mx-auto max-w-245 px-5 py-8 md:px-10 md:py-12">
        <Link href="/claims" className="mb-8 block text-xs font-bold text-[#3159c4] hover:underline">← Back to claims</Link>
        <div className="mb-8">
          <p className="font-mono text-[10px] uppercase tracking-[.2em] text-[#e26951]">Communication</p>
          <h1 className="mt-2 font-serif text-5xl tracking-[-.04em]">Calls</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Calls ClaimMate places to your insurers, with transcripts. Place a call from a claim's detail page.
          </p>
        </div>

        {/* Header row */}
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-[#edf1ec] px-3 py-1 text-[10px] font-bold uppercase tracking-[.07em] text-[#58645f]">
              {calls.length} call{calls.length === 1 ? '' : 's'}
            </span>
          </div>
          <button
            type="button"
            aria-label="Refresh calls"
            onClick={() => void loadCalls()}
            className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {loading && calls.length === 0 ? (
          <div className="flex items-center justify-center py-20">
            <LoaderCircle size={16} className="animate-spin text-muted-foreground" />
          </div>
        ) : calls.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <div className="grid h-14 w-14 place-items-center rounded-2xl bg-[#eef4f0] text-[#4a8978]">
              <PhoneIcon size={24} />
            </div>
            <p className="mt-4 font-bold text-[#203039]">No calls yet</p>
            <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">Calls to your insurers will appear here with their transcripts.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {calls.map((call) => (
              <CallRow
                key={call.id}
                call={call}
                expanded={expandedCallId === call.id}
                onToggle={() => handleExpandCall(call)}
              />
            ))}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
