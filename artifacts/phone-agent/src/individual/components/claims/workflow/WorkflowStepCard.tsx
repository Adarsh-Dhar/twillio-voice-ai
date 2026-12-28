export function WorkflowStepCard({ step }: { step: any }) {
  return (
    <div className="rounded-lg border border-card-border p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-medium">{step.name ?? step.stepCode}</span>
        <span className="text-[10px] uppercase text-muted-foreground">{step.status}</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {step.startedAt && `started ${new Date(step.startedAt).toLocaleString()}`}
        {step.completedAt && ` · completed ${new Date(step.completedAt).toLocaleString()}`}
      </p>
      {step.blockingReason && <p className="mt-1 text-xs text-red-600">Blocked: {step.blockingReason}</p>}
    </div>
  );
}
