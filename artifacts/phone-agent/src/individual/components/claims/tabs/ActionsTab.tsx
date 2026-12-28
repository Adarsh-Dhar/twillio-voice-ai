import { ActionCard, ActionForm, type ClaimAction } from '../actions/ActionCard';

export function ActionsTab({ claim, reload }: { claim: any; reload: () => void }) {
  const actions: ClaimAction[] = claim.actions ?? [];
  const groups = [
    { label: 'Needs approval', items: actions.filter((a) => a.status === 'proposed') },
    { label: 'Active', items: actions.filter((a) => a.status === 'active' || a.status === 'blocked') },
    { label: 'Completed', items: actions.filter((a) => a.status === 'completed') },
    { label: 'Cancelled', items: actions.filter((a) => a.status === 'cancelled') },
  ];
  return (
    <div>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Claim actions</h3>
        <ActionForm claimId={claim.id} parties={claim.parties ?? []} onCreated={reload} />
      </div>
      {actions.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No actions yet. Analyze documents or add one manually.</p>}
      {groups.map((g) => g.items.length > 0 && (
        <div key={g.label} className="mt-4">
          <h4 className="text-xs font-semibold uppercase text-muted-foreground">{g.label}</h4>
          <div className="mt-1 space-y-2">
            {g.items.map((a) => <ActionCard key={a.id} action={a} claimId={claim.id} onChanged={reload} />)}
          </div>
        </div>
      ))}
    </div>
  );
}
