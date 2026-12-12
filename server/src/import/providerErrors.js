/**
 * Errors that mean "this provider is unhealthy right now", as opposed to
 * "this one track could not be matched". Only the former should trip the
 * circuit breaker and stop a preview run; the latter must stay a per-track
 * result so a single bad entry never discards a whole import.
 */

export const PROVIDER_WIDE_CODES = new Set([
  'provider_rate_limited',
  'provider_forbidden',
  'provider_unavailable',
  'provider_unreachable',
  'provider_invalid_response',
  'provider_timeout'
]);

export function isProviderWideError(error) {
  return Boolean(error && PROVIDER_WIDE_CODES.has(error.code));
}
