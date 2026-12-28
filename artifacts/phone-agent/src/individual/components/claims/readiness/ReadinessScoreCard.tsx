export function ReadinessScoreCard({ assessment }: { assessment: any }) {
  if (!assessment) return null;
  const score = assessment.readinessScore ?? 0;
  const status = assessment.readinessStatus ?? 'needs_attention';
  const color = status === 'ready' ? 'text-green-600' : status === 'not_ready' ? 'text-red-600' : 'text-amber-600';
  return (
    <div className="rounded-xl border border-card-border p-4">
      <div className="flex items-baseline justify-between">
        <span className={`text-3xl font-bold ${color}`}>{score}</span>
        <span className={`text-xs font-semibold uppercase ${color}`}>{String(status).replace(/_/g, ' ')}</span>
      </div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className={`h-full ${status === 'ready' ? 'bg-green-500' : status === 'not_ready' ? 'bg-red-500' : 'bg-amber-500'}`} style={{ width: `${Math.min(100, score)}%` }} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        v{assessment.assessmentVersion} · {assessment.blockerCount ?? 0} blocker(s) · {assessment.warningCount ?? 0} warning(s)
        {assessment.createdAt && ` · ${new Date(assessment.createdAt).toLocaleString()}`}
      </p>
    </div>
  );
}
