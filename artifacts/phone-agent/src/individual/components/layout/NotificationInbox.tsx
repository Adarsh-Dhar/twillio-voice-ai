import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, CheckCheck, ExternalLink } from "lucide-react";
import { useLocation } from "wouter";
import { API_BASE_URL, apiFetch } from "@/lib/api/shared";

interface NotificationItem {
  id: string;
  kind: string;
  payload: unknown;
  status: string;
  claimId: string | null;
  actionId: string | null;
  readAt: string | null;
  createdAt: string;
  sentAt: string | null;
}

function getPayload(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function getInternalTarget(item: NotificationItem): string | null {
  const payload = getPayload(item.payload);
  const candidate =
    typeof payload.url === "string"
      ? payload.url
      : item.claimId
        ? `/claims/${item.claimId}`
        : null;

  if (!candidate || !candidate.startsWith("/") || candidate.startsWith("//")) {
    return null;
  }

  try {
    const url = new URL(candidate, window.location.origin);

    if (url.origin !== window.location.origin) {
      return null;
    }

    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

function formatDate(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function NotificationInbox() {
  const [, setLocation] = useLocation();

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiFetch(
        `${API_BASE_URL}/notifications`
      );

      if (!response.ok) {
        throw new Error("Could not load notifications");
      }

      const data = await response.json();

      if (!Array.isArray(data)) {
        throw new Error("Invalid notification response");
      }

      setItems(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load notifications"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Load persistent notifications when the application opens.
  useEffect(() => {
    void refresh();

    const handleNewNotification = () => {
      void refresh();
    };

    const handleFocus = () => {
      void refresh();
    };

    window.addEventListener(
      "claimmate:notification",
      handleNewNotification
    );

    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener(
        "claimmate:notification",
        handleNewNotification
      );

      window.removeEventListener("focus", handleFocus);
    };
  }, [refresh]);

  const unreadCount = useMemo(
    () => items.filter((item) => !item.readAt).length,
    [items]
  );

  const markRead = async (id: string) => {
    const response = await apiFetch(
      `${API_BASE_URL}/notifications/${encodeURIComponent(id)}/read`,
      { method: "POST" }
    );

    if (!response.ok) {
      throw new Error("Could not mark notification as read");
    }

    const readAt = new Date().toISOString();

    setItems((current) =>
      current.map((item) =>
        item.id === id ? { ...item, readAt } : item
      )
    );
  };

  const markAllRead = async () => {
    try {
      const response = await apiFetch(
        `${API_BASE_URL}/notifications/read-all`,
        { method: "POST" }
      );

      if (!response.ok) {
        throw new Error("Could not mark notifications as read");
      }

      const readAt = new Date().toISOString();

      setItems((current) =>
        current.map((item) => ({ ...item, readAt }))
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not mark notifications as read"
      );
    }
  };

  const openNotification = async (item: NotificationItem) => {
    try {
      if (!item.readAt) {
        await markRead(item.id);
      }

      setOpen(false);

      const target = getInternalTarget(item);

      if (target) {
        setLocation(target);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not open notification"
      );
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={`Notifications, ${unreadCount} unread`}
        aria-expanded={open}
        data-testid="notification-inbox-button"
        onClick={() => {
          setOpen((current) => !current);
          void refresh();
        }}
        className="relative grid h-9 w-9 place-items-center rounded-full text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
      >
        <Bell size={18} />

        {unreadCount > 0 && (
          <span
            className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white"
            data-testid="notification-unread-count"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notification inbox"
          className="absolute right-0 top-full z-50 mt-3 w-[min(360px,calc(100vw-24px))] overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-2xl"
        >
          <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-4 py-3">
            <div>
              <h3 className="text-sm font-bold">
                Notifications
              </h3>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                {unreadCount} unread
              </p>
            </div>

            <button
              type="button"
              disabled={unreadCount === 0}
              onClick={() => void markAllRead()}
              className="flex items-center gap-1 text-xs font-medium text-[hsl(var(--primary))] disabled:opacity-40"
            >
              <CheckCheck size={14} />
              Mark all read
            </button>
          </div>

          <div className="max-h-[420px] overflow-y-auto">
            {loading && items.length === 0 && (
              <p className="p-5 text-center text-sm text-muted-foreground">
                Loading notifications...
              </p>
            )}

            {error && (
              <div className="p-4 text-sm text-red-600">
                {error}
                <button
                  type="button"
                  onClick={() => void refresh()}
                  className="ml-2 underline"
                >
                  Retry
                </button>
              </div>
            )}

            {!loading && !error && items.length === 0 && (
              <div className="p-8 text-center">
                <Bell
                  size={25}
                  className="mx-auto mb-2 text-muted-foreground"
                />
                <p className="text-sm font-medium">
                  You're all caught up
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Claim updates and reminders will appear here.
                </p>
              </div>
            )}

            {items.map((item) => {
              const payload = getPayload(item.payload);

              const title =
                typeof payload.title === "string"
                  ? payload.title
                  : item.kind.replace(/_/g, " ");

              const body =
                typeof payload.body === "string"
                  ? payload.body
                  : typeof payload.dueAt === "string"
                    ? `Due: ${payload.dueAt}`
                    : "";

              const target = getInternalTarget(item);

              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`notification-${item.id}`}
                  onClick={() => void openNotification(item)}
                  className={`flex w-full items-start gap-3 border-b border-[hsl(var(--border))] px-4 py-3 text-left hover:bg-[hsl(var(--muted))] ${
                    item.readAt ? "" : "bg-[hsl(var(--primary))]/5"
                  }`}
                >
                  <span
                    className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                      item.readAt ? "bg-transparent" : "bg-blue-500"
                    }`}
                  />

                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">
                      {title}
                    </span>

                    {body && (
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {body}
                      </span>
                    )}

                    <span className="mt-2 block text-[11px] text-muted-foreground">
                      {formatDate(item.createdAt)}
                    </span>
                  </span>

                  {target && (
                    <ExternalLink
                      size={14}
                      className="mt-1 shrink-0 text-muted-foreground"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="border-t border-[hsl(var(--border))] px-4 py-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setLocation("/claims");
              }}
              className="text-xs text-[hsl(var(--primary))]"
            >
              View claims
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
