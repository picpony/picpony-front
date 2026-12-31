/** The Next instrumentation entry runs before hydration. Keep it free of UI and motion imports. */
let routeStarted: ((href: string) => void) | undefined;

export function onRouterTransitionStart(href: string) {
  routeStarted?.(href);
}

/** Compare against the rendered route. On Back the address bar already names the destination. */
export function observePageNavigation(pathname: string, search: string, pending: (value: boolean) => void) {
  routeStarted = (href) => {
    const next = new URL(href, window.location.href);
    pending(
      next.origin === window.location.origin && (next.pathname !== pathname || next.searchParams.toString() !== search),
    );
  };
  return () => {
    routeStarted = undefined;
  };
}
