/** Event-driven only: no timer or polling while a tab stays open or is closed. */
export function subscribeToActivitySync(
  sync: () => void,
  page: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document,
  browser: Pick<Window, 'addEventListener' | 'removeEventListener'> = window,
  connection: Pick<Navigator, 'onLine'> = navigator
): () => void {
  const run = () => {
    if (page.visibilityState === 'visible' && connection.onLine !== false) sync();
  };
  page.addEventListener('visibilitychange', run);
  browser.addEventListener('focus', run);
  browser.addEventListener('online', run);
  run();
  return () => {
    page.removeEventListener('visibilitychange', run);
    browser.removeEventListener('focus', run);
    browser.removeEventListener('online', run);
  };
}
