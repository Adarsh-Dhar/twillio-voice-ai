export function ExtractedFactCard({ fact }: { fact: any }) {
  return (
    <div className="rounded-lg border border-card-border px-3 py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{fact.factKey.replace(/_/g, ' ')}</p>
        <span className={`text-xs ${fact.verificationStatus === 'verified' ? 'text-green-600' : 'text-amber-600'}`}>
          {fact.verificationStatus === 'verified' ? 'verified' : 'unverified'}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {String(fact.value ?? '').slice(0, 200)}
        {fact.sourcePage != null && ` · page ${fact.sourcePage}`}
      </p>
      {fact.sourceQuote && (
        <p className="mt-1 border-l-2 border-card-border pl-2 text-xs text-muted-foreground">“{String(fact.sourceQuote).slice(0, 200)}”</p>
      )}
    </div>
  );
}
