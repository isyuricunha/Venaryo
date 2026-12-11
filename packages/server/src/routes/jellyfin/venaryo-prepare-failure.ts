// First-party authenticated preparation diagnostics. Never include URLs,
// upstream messages, headers or credentials in this response contract.
export const PREPARE_FAILURE_HEADER = 'X-Venaryo-Prepare-Failure';
export const PREPARE_FAILURES = [
  'mediated-source-gone',
  'mediated-source-refused',
  'mediated-source-invalid',
  'mediated-probe-timeout',
  'mediated-prepare-busy',
  'mediated-no-plan',
  'mediated-prepare-transient',
] as const;
export type PrepareFailure = (typeof PREPARE_FAILURES)[number];

export function classifyPrepareFailure(input: {
  httpReason?: string;
  httpStatus?: number;
  policyDetail?: string;
  probeCode?: string;
  runtimeCode?: string;
}): PrepareFailure | undefined {
  const { httpReason, httpStatus, probeCode, runtimeCode } = input;
  // A failed DNS lookup is not the same as a forbidden private address.
  if (
    httpReason === 'not-authorized' &&
    input.policyDetail === 'dns-resolution-failed'
  )
    return 'mediated-prepare-transient';
  if (httpStatus === 410 || httpStatus === 404) return 'mediated-source-gone';
  if (
    httpReason === 'not-authorized' ||
    httpReason === 'access-denied' ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    httpReason?.startsWith('tls-')
  )
    return 'mediated-source-refused';
  if (
    (httpReason &&
      [
        'error-document',
        'unsupported-media',
        'invalid-range',
        'missing-validator',
        'range-ignored',
        'changed',
        'sequential-limit',
      ].includes(httpReason)) ||
    (probeCode &&
      [
        'unsupported-media',
        'invalid-source',
        'input-limit',
        'output-limit',
      ].includes(probeCode)) ||
    runtimeCode === 'source-size-limit'
  )
    return 'mediated-source-invalid';
  if (probeCode === 'timeout') return 'mediated-probe-timeout';
  if (probeCode === 'busy' || httpReason === 'busy' || httpStatus === 429)
    return 'mediated-prepare-busy';
  if (
    httpReason === 'timeout' ||
    httpReason === 'transport' ||
    httpStatus === 408 ||
    (httpStatus !== undefined && httpStatus >= 500)
  )
    return 'mediated-prepare-transient';
  return undefined;
}
