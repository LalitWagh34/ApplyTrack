const locks = new Set<symbol>();
let restoreDocument: (() => void) | null = null;

function rememberStyles(style: CSSStyleDeclaration, properties: string[]): () => void {
  const previous = properties.map(property => ({ property, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) }));
  return () => { for (const { property, value, priority } of previous) { if (value) style.setProperty(property, value, priority); else style.removeProperty(property); } };
}

/** Freeze the document, including mobile Safari, until the last modal closes. */
export function lockDocumentScroll(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) return () => {};
  if (locks.size === 0) {
    const body = document.body; const root = document.documentElement;
    const x = window.scrollX; const y = window.scrollY;
    const restoreBody = rememberStyles(body.style, ['position', 'top', 'left', 'width', 'overflow', 'padding-right']);
    const restoreRoot = rememberStyles(root.style, ['overflow', 'overscroll-behavior']);
    const restoreScrollBehavior = rememberStyles(root.style, ['scroll-behavior']);
    const scrollbar = Math.max(0, window.innerWidth - root.clientWidth);
    const padding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
    body.style.setProperty('position', 'fixed', 'important');
    body.style.setProperty('top', `${-y}px`, 'important'); body.style.setProperty('left', `${-x}px`, 'important');
    body.style.setProperty('width', '100%', 'important'); body.style.setProperty('overflow', 'hidden', 'important');
    if (scrollbar) body.style.setProperty('padding-right', `${padding + scrollbar}px`, 'important');
    root.style.setProperty('overflow', 'hidden', 'important'); root.style.setProperty('overscroll-behavior', 'none', 'important');
    root.style.setProperty('scroll-behavior', 'auto', 'important');
    restoreDocument = () => { restoreBody(); restoreRoot(); window.scrollTo(x, y); restoreScrollBehavior(); };
  }
  const id = Symbol('modal-scroll-lock'); locks.add(id);
  return () => {
    if (!locks.delete(id) || locks.size > 0) return;
    const restore = restoreDocument; restoreDocument = null; restore?.();
  };
}
