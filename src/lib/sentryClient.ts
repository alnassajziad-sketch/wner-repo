import * as Sentry from '@sentry/react';
import { normalizeSentryDsn } from './sentryDsn.mjs';

export function initializeSentry(dsn: string) {
  const validDsn = normalizeSentryDsn(dsn);
  if (!validDsn) return;

  Sentry.init({
    dsn: validDsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeBreadcrumb(breadcrumb) {
      return breadcrumb.category === 'pallet.filter' ? breadcrumb : null;
    },
    beforeSend(event) {
      // Keep exception type and stack for diagnosis, but never forward dynamic error messages,
      // request details, user data, or arbitrary component context.
      event.message = undefined;
      event.user = undefined;
      event.request = undefined;
      event.extra = undefined;
      event.contexts = undefined;
      for (const exception of event.exception?.values || []) {
        exception.value = exception.type || 'Client error';
      }
      return event;
    },
  });
}

export function recordPalletFilterBreadcrumb(shippingFilter: 'all' | 'fast' | 'slow' | 'extended', selectedOnly: boolean) {
  Sentry.addBreadcrumb({
    category: 'pallet.filter',
    level: 'info',
    message: 'Pallet planner filter changed',
    data: { shippingFilter, selectedOnly },
  });
}
