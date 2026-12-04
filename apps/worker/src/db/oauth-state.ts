// Public token metadata only. Credentials remain in the TokenStore Durable Object.
export async function selectOAuthState(db: D1Database): Promise<{ expiresAt: Date } | null> {
  const row = await db
    .prepare("SELECT expires_at FROM oauth_state WHERE id = 1")
    .first<{ expires_at: string }>();
  return row ? { expiresAt: new Date(row.expires_at) } : null;
}
