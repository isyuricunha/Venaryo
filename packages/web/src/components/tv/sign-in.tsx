import React from 'react';
import { Trans } from '@lingui/react/macro';
import { LuKeyboard, LuSmartphone } from 'react-icons/lu';

/** On a TV, the first selection should not summon a keyboard or leave the app. */
export function TvSignInMethods({
  lastMethod,
  manualLabel,
  onCode,
  onManual,
}: {
  lastMethod: 'code' | 'manual';
  manualLabel: string;
  onCode(): void;
  onManual(): void;
}) {
  const code = React.useRef<HTMLButtonElement>(null);
  const manual = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    (lastMethod === 'manual' ? manual : code).current?.focus({
      preventScroll: true,
    });
  }, [lastMethod]);
  return (
    <section data-ui="tv-signin-methods" aria-labelledby="tv-signin-title">
      <h1 id="tv-signin-title">
        <Trans>Sign in</Trans>
      </h1>
      <div className="tv-signin-actions">
        <button type="button" ref={code} onClick={onCode}>
          <LuSmartphone aria-hidden />
          <span>
            <Trans>Quick Connect</Trans>
          </span>
        </button>
        <button type="button" ref={manual} onClick={onManual}>
          <LuKeyboard aria-hidden />
          <span>{manualLabel}</span>
        </button>
      </div>
    </section>
  );
}
