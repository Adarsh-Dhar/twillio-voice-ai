import { API_BASE_URL, apiFetch } from './shared';

/** Answer a live question the voice agent escalated mid-call. */
export const answerQuestion = async (id: string, answer: string): Promise<void> => {
  const response = await apiFetch(`${API_BASE_URL}/questions/${id}/answer`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answer }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Failed to answer question');
  }
};
