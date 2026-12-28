import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Send } from 'lucide-react';
import { API_BASE_URL, apiFetch } from '@/lib/api/shared';
import { useToast } from '@/hooks/use-toast';

interface Citation { label?: string; detail?: string; [k: string]: any }
interface Message { id: string; role: string; content: string; citations?: Citation[] | null; toolName?: string | null; createdAt: string }
interface Conversation { id: string; title: string; updatedAt: string; _count?: { messages: number } }

const button = 'rounded-full border border-card-border px-3 py-1 text-xs disabled:opacity-50';

function CitationList({ citations }: { citations?: Citation[] | null }) {
  if (!citations?.length) return null;
  return (
    <div className="mt-2 space-y-1">
      {citations.map((c, i) => (
        <p key={i} className="rounded-lg border border-card-border px-2 py-1 text-xs text-muted-foreground">
          <b>{c.label ?? 'Source'}:</b> {c.detail ?? JSON.stringify(c).slice(0, 140)}
        </p>
      ))}
    </div>
  );
}

export function ClaimCopilotPanel({ claimId, open, onClose }: { claimId: string; open: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const [convos, setConvos] = useState<Conversation[]>([]);
  const [convo, setConvo] = useState<(Conversation & { messages?: Message[] }) | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadConvos = () => apiFetch(`${API_BASE_URL}/claims/${claimId}/copilot/conversations`).then((r) => (r.ok ? r.json() : [])).then(setConvos).catch(() => {});
  useEffect(() => { if (open) void loadConvos(); }, [open, claimId]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [convo?.messages?.length]);

  const openConvo = async (id: string) => {
    const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/copilot/conversations/${id}`);
    if (res.ok) setConvo(await res.json());
  };

  const newConvo = async () => {
    const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/copilot/conversations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'New chat' }),
    });
    if (res.ok) { const c = await res.json(); setConvo({ ...c, messages: [] }); void loadConvos(); }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || !convo) return;
    setBusy(true); setInput('');
    const optimistic: Message = { id: 'tmp', role: 'user', content: text, createdAt: new Date().toISOString() };
    setConvo({ ...convo, messages: [...(convo.messages ?? []), optimistic] });
    try {
      const res = await apiFetch(`${API_BASE_URL}/claims/${claimId}/copilot/conversations/${convo.id}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed');
      const data = await res.json();
      setConvo((c) => c && ({ ...c, messages: [...(c.messages ?? []).slice(0, -1), { ...optimistic, id: data.message.id ?? optimistic.id }, data.message] }));
    } catch (e) {
      toast({ variant: 'destructive', description: e instanceof Error ? e.message : 'Failed' });
      setInput(text);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  return (
    <aside className="flex h-full w-full flex-col border-l border-card-border bg-background lg:w-96">
      <div className="flex items-center justify-between border-b border-card-border px-3 py-2">
        <h3 className="text-sm font-semibold">Claim Copilot</h3>
        <button className="text-xs underline" onClick={onClose}>Close</button>
      </div>
      {!convo ? (
        <div className="flex-1 overflow-y-auto p-3">
          <button className={button} onClick={newConvo}>New conversation</button>
          <ul className="mt-3 space-y-1">
            {convos.map((c) => (
              <li key={c.id}>
                <button className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted" onClick={() => openConvo(c.id)}>
                  {c.title} <span className="text-xs text-muted-foreground">· {c._count?.messages ?? 0} msgs</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <div className="border-b border-card-border px-3 py-1.5">
            <button className="text-xs underline" onClick={() => setConvo(null)}>← conversations</button>
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto p-3">
            {(convo.messages ?? []).map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'text-right' : ''}>
                <div className={`inline-block max-w-[90%] rounded-xl px-3 py-2 text-sm ${m.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>
                  <p className="whitespace-pre-wrap">{m.content}</p>
                  {m.role === 'assistant' && <CitationList citations={m.citations} />}
                </div>
                {m.toolName && <p className="mt-0.5 text-[10px] text-muted-foreground">tools: {m.toolName}</p>}
              </div>
            ))}
            {busy && <p className="flex items-center gap-1 text-xs text-muted-foreground"><LoaderCircle className="h-3 w-3 animate-spin" /> thinking…</p>}
            <div ref={bottomRef} />
          </div>
          <div className="flex gap-2 border-t border-card-border p-2">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
              placeholder="Ask about this claim…"
              className="flex-1 rounded-xl border border-card-border bg-background px-3 py-2 text-sm"
            />
            <button className={button} disabled={busy || !input.trim()} onClick={send}><Send className="h-3.5 w-3.5" /></button>
          </div>
        </>
      )}
    </aside>
  );
}
