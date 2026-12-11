import { describe, expect, it } from 'vitest';
import { classifyPrepareFailure } from './venaryo-prepare-failure.js';
describe('named preparation classification', () => {
  it.each([
    [{ httpStatus: 410 }, 'mediated-source-gone'],
    [{ httpStatus: 403 }, 'mediated-source-refused'],
    [
      { httpReason: 'not-authorized', policyDetail: 'dns-nonpublic' },
      'mediated-source-refused',
    ],
    [
      { httpReason: 'not-authorized', policyDetail: 'dns-resolution-failed' },
      'mediated-prepare-transient',
    ],
    [{ httpReason: 'error-document' }, 'mediated-source-invalid'],
    [{ httpReason: 'changed' }, 'mediated-source-invalid'],
    [{ probeCode: 'timeout' }, 'mediated-probe-timeout'],
    [{ probeCode: 'busy' }, 'mediated-prepare-busy'],
    [{ httpStatus: 429 }, 'mediated-prepare-busy'],
    [{ httpStatus: 503 }, 'mediated-prepare-transient'],
    [{ httpReason: 'transport' }, 'mediated-prepare-transient'],
    [{ httpReason: 'cancelled' }, undefined],
    [{ httpReason: 'https://private.example' }, undefined],
  ] as const)('classifies %j without arbitrary evidence', (input, expected) => {
    expect(classifyPrepareFailure(input)).toBe(expected);
  });
});
