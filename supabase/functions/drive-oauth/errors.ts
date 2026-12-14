// Only these codes may cross the Edge boundary. Provider messages can contain private data.
const reviewCodes = new Set([
  'drive_reconnect_required', 'google_authorization_unavailable', 'root_not_verified',
  'source_unavailable', 'source_changed', 'source_ineligible',
  'folder_review_required', 'folder_not_verified', 'duplicate_review_required'
]);

export function reviewErrorCode(error: unknown): string {
  return error instanceof Error && reviewCodes.has(error.message) ? error.message : 'archive_review_required';
}

export async function rejectGoogleToken(response: Response, grantType: string): Promise<never> {
  if (grantType === 'refresh_token' && (response.status === 400 || response.status === 401)) {
    const payload = await response.json().catch(() => null);
    if (payload?.error === 'invalid_grant') throw Error('drive_reconnect_required');
  }
  throw Error('google_authorization_unavailable');
}
