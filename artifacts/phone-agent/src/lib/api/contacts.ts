import { API_BASE_URL, apiFetch } from './shared';

export type Contact = {
  id: string;
  name: string;
  business: string | null;
  category: string | null;
  phone: string | null;
  initials: string | null;
  color: string | null;
  note: string | null;
  description: string | null;
  contactEmail?: string | null;
  createdAt: string;
  updatedAt: string;
  conversations?: Array<{
    id: string;
    title: string;
    updatedAt: string;
  }>;
};

/** Fields accepted when manually adding an insurer contact. */
export type CreateContactInput = {
  name: string;
  business?: string;
  category?: string;
  phone?: string;
  contactEmail?: string;
  note?: string;
  withConversation?: boolean;
};

// ── Contacts ──────────────────────────────────────────────────────────────

export const fetchContacts = async (): Promise<Contact[]> => {
  const response = await apiFetch(`${API_BASE_URL}/contacts`);
  if (!response.ok) throw new Error('Failed to fetch contacts');
  const result = await response.json();
  // Handle paginated response
  return Array.isArray(result) ? result : result.data || [];
};

export const createContact = async (data: CreateContactInput): Promise<Contact> => {
  const response = await apiFetch(`${API_BASE_URL}/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to create contact');
  }
  return response.json();
};

export const deleteContact = async (contactId: string): Promise<{ success: boolean }> => {
  const response = await apiFetch(`${API_BASE_URL}/contacts/${contactId}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw new Error('Failed to delete contact');
  return response.json();
};

export const updateContact = async (
  contactId: string,
  data: Partial<Pick<Contact, 'name' | 'business' | 'category' | 'phone' | 'note' | 'contactEmail'>>,
): Promise<Contact> => {
  const response = await apiFetch(`${API_BASE_URL}/contacts/${contactId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || err.detail || 'Failed to update contact');
  }
  return response.json();
};
