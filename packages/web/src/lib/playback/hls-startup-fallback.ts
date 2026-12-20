/* eslint-disable lingui/no-unlocalized-strings -- hls.js ErrorDetails enum values */
import type { LoadPolicy } from 'hls.js';
const opaqueLoads = new Set([
  'manifestLoadError',
  'levelLoadError',
  'fragLoadError',
  'audioTrackLoadError',
]);

const rendererDifferences = new Set([
  'attachMediaError',
  'mediaSourceRequiresReset',
  'manifestParsingError',
  'manifestIncompatibleCodecsError',
  'levelParsingError',
  'fragParsingError',
  'bufferAddCodecError',
  'bufferIncompatibleCodecsError',
  'bufferAppendError',
  'bufferAppendingError',
  'bufferAppendNoProgress',
]);

function validStatus(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
  );
}

/** Inspect only numeric status. No response text or URL reaches diagnostics. */
export function hlsResponseStatus(
  reported: unknown,
  transport: unknown
): number | undefined {
  for (const value of [reported, transport])
    if (validStatus(value) && value >= 400) return value;
  if (validStatus(reported)) return reported;
  if (validStatus(transport)) return transport;
}

/** These replies are not solved by repeating the exact media request. */
export const isDefinitiveMediaStatus = (status?: number) =>
  status === 401 ||
  status === 403 ||
  status === 404 ||
  status === 410 ||
  status === 416;

/** Preserve the installed hls.js policy except an active automatic opening's definitive reply. */
export function automaticHlsFragmentPolicy(
  policy: LoadPolicy,
  opening: () => boolean
): LoadPolicy {
  const original = policy.default.errorRetry;
  if (!original) return policy;
  return {
    default: {
      ...policy.default,
      errorRetry: {
        ...original,
        shouldRetry(config, count, timedOut, response, recommended) {
          if (opening() && !timedOut && isDefinitiveMediaStatus(response?.code))
            return false;
          return (
            original.shouldRetry?.(
              config,
              count,
              timedOut,
              response,
              recommended
            ) ?? recommended
          );
        },
      },
    },
  };
}

/** Native may differ on parsing or opaque transport, not on known HTTP failures. */
export function mayFallbackToNativeHls(
  type: string,
  detail: string,
  status?: number
): boolean {
  if ((status !== undefined && status >= 400) || type === 'keySystemError')
    return false;
  if (type === 'networkError' && opaqueLoads.has(detail))
    return status === undefined;
  // No repeated timeout, failed key/decryption, missing segment, or unknown
  // programmer error is assumed to be a decoder compatibility problem.
  return rendererDifferences.has(detail);
}
