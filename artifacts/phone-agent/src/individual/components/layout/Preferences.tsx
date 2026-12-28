import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api/shared';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { useToast } from '@/hooks/use-toast';

export function Preferences({ onClose }: { onClose: () => void }) {
  const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [timezone, setTimezone] = useState<string>(browserTimezone);
  const [quietHoursStart, setQuietHoursStart] = useState<number | null>(null);
  const [quietHoursEnd, setQuietHoursEnd] = useState<number | null>(null);
  const push = usePushNotifications();
  const { toast } = useToast();

  const togglePush = async () => {
    if (push.subscribed) {
      await push.disable();
      toast({ description: 'Push notifications disabled' });
    } else {
      const ok = await push.enable();
      toast({
        variant: ok ? undefined : 'destructive',
        description: ok ? 'Push notifications enabled' : 'Could not enable push notifications',
      });
    }
  };

  // Load user's timezone and call preferences on mount
  useEffect(() => {
    apiFetch('/api/user/timezone')
      .then((res) => res.json())
      .then((data) => {
        if (data.timezone) {
          setTimezone(data.timezone);
        } else {
          // First login: auto-save browser timezone
          setTimezone(browserTimezone);
          apiFetch('/api/user/timezone', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ timezone: browserTimezone }),
          }).catch((err) => {
            console.error('Failed to auto-save timezone:', err);
          });
        }
      })
      .catch(() => {
        // Default to browser timezone
        setTimezone(browserTimezone);
      });

    apiFetch('/api/user/quiet-hours')
      .then((res) => res.json())
      .then((data) => {
        setQuietHoursStart(data.quietHoursStart);
        setQuietHoursEnd(data.quietHoursEnd);
      })
      .catch(() => {
        // Default to no quiet hours
      });
  }, []);

  // Get all available timezones, plus the current one if not in the list
  const allTimezones = Intl.supportedValuesOf('timeZone');
  const timezones = allTimezones.includes(timezone) ? allTimezones : [timezone, ...allTimezones];

  const handleSave = async () => {
    try {
      await apiFetch('/api/user/timezone', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezone }),
      });

      await apiFetch('/api/user/quiet-hours', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quietHoursStart, quietHoursEnd }),
      });
    } catch (err) {
      console.error('Failed to save preferences:', err);
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-[hsl(var(--card-border))] bg-[hsl(var(--card))] shadow-xl flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 flex items-center justify-between flex-shrink-0">
          <h2 className="text-lg font-bold">Settings</h2>
          <button
            type="button"
            data-testid="button-close-preferences"
            onClick={onClose}
            className="rounded-md p-1 text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))]"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable content area */}
        <div className="flex-1 overflow-y-auto px-6">
          <p className="mb-5 text-sm text-[hsl(var(--muted-foreground))]">
            ClaimMate calls your insurers on your behalf. Calls always ask for consent first and are transcribed for your records.
          </p>

          {/* Timezone selector */}
          <div className="mt-6 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-3">
            <Label htmlFor="timezone" className="text-sm font-medium leading-none">
              Timezone
            </Label>
            <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
              Used for call scheduling and date references
            </p>
            <select
              id="timezone"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="mt-2 w-full rounded-lg border border-[hsl(var(--border))] bg-background px-3 py-2 text-sm outline-none focus:border-[hsl(var(--primary))]"
            >
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>

          {/* Quiet hours selector */}
          <div className="mt-6 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-3">
            <Label className="text-sm font-medium leading-none">
              Quiet hours
            </Label>
            <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
              Don't send call reminders during these hours (0-23). Leave empty to disable.
            </p>
            <div className="mt-2 flex gap-2">
              <div className="flex-1">
                <Label htmlFor="quiet-start" className="text-xs">Start hour</Label>
                <input
                  id="quiet-start"
                  type="number"
                  min="0"
                  max="23"
                  value={quietHoursStart ?? ''}
                  onChange={(e) => setQuietHoursStart(e.target.value ? parseInt(e.target.value) : null)}
                  className="w-full rounded-lg border border-[hsl(var(--border))] bg-background px-3 py-2 text-sm outline-none focus:border-[hsl(var(--primary))]"
                  placeholder="e.g., 22"
                />
              </div>
              <div className="flex-1">
                <Label htmlFor="quiet-end" className="text-xs">End hour</Label>
                <input
                  id="quiet-end"
                  type="number"
                  min="0"
                  max="23"
                  value={quietHoursEnd ?? ''}
                  onChange={(e) => setQuietHoursEnd(e.target.value ? parseInt(e.target.value) : null)}
                  className="w-full rounded-lg border border-[hsl(var(--border))] bg-background px-3 py-2 text-sm outline-none focus:border-[hsl(var(--primary))]"
                  placeholder="e.g., 8"
                />
              </div>
            </div>
          </div>

          {/* Push notifications */}
          <div className="mt-6 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-3">
            <Label className="text-sm font-medium leading-none">
              Notifications
            </Label>
            <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
              {push.supported
                ? push.subscribed
                  ? 'Push notifications are on for this device.'
                  : 'Get claim reminders and updates even when this tab is closed.'
                : 'Push notifications are not supported in this browser.'}
            </p>
            {push.supported && (
              <button
                type="button"
                data-testid="button-toggle-push"
                disabled={push.busy}
                onClick={togglePush}
                className="mt-2 rounded-lg border border-[hsl(var(--border))] px-3 py-1.5 text-sm disabled:opacity-50"
              >
                {push.subscribed ? 'Disable push notifications' : 'Enable push notifications'}
              </button>
            )}
          </div>
        </div>

        {/* Fixed bottom section with Save button */}
        <div className="px-6 py-6 flex-shrink-0 border-t border-[hsl(var(--border))]">
          <button
            type="button"
            data-testid="button-save-preferences"
            onClick={handleSave}
            className="w-full rounded-xl bg-[#2854cc] py-3 text-sm font-bold text-white transition-all hover:-translate-y-0.5 hover:bg-[#2148b4] active:translate-y-0"
          >
            Save settings
          </button>
        </div>
      </div>
    </div>
  );
}
