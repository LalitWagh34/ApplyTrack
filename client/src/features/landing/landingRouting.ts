export interface LandingRouteState {
  pathname: string;
  search: string;
  hash: string;
  hasUser: boolean;
  hasSession: boolean;
  authExchanging: boolean;
  isSharing: boolean;
}

/** Marketing belongs at the signed-out home, never in a session or share flow. */
export function shouldShowLanding(state: LandingRouteState): boolean {
  const path = state.pathname.toLowerCase().replace(/\/+$/, '');
  if (path || state.hasUser || state.hasSession || state.authExchanging || state.isSharing) return false;
  const query = new URLSearchParams(state.search);
  const hash = new URLSearchParams(state.hash.replace(/^#/, ''));
  if (['auth_code', 'token', 'account_action'].some(key => query.has(key))) return false;
  return !['url', 'text', 'title'].some(key => Boolean(query.get(key) || hash.get(key)));
}
