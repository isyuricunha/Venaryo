'use client';

import type { ComponentProps } from 'react';
import { Languages } from 'lucide-react';
import { useI18n } from 'fumadocs-ui/contexts/i18n';
import { buttonVariants } from 'fumadocs-ui/components/ui/button';
import { cn } from '@/lib/cn';

type LanguageButtonProps = ComponentProps<'button'> & {
  variant?: NonNullable<Parameters<typeof buttonVariants>[0]>['variant'];
};

/**
 * Fumadocs supplies the active locale and navigation callback. There are only
 * two languages: a single-step switch avoids a nested popover inside the
 * mobile navigation menu, which otherwise closes both menus on activation.
 */
export function LanguageSwitch({
  variant = 'ghost',
  className,
  onClick,
  ...props
}: LanguageButtonProps) {
  const { locale, onChange } = useI18n();
  const target = locale === 'pt-br' ? 'en' : 'pt-br';
  const label =
    target === 'en' ? 'Mudar para inglês' : 'Switch to Portuguese (Brazil)';
  return (
    <button
      {...props}
      type="button"
      className={cn(buttonVariants({ variant }), 'gap-1.5 p-1.5', className)}
      aria-label={label}
      title={label}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onChange?.(target);
      }}
    >
      <Languages aria-hidden="true" className="size-4.5 shrink-0" />
      <span>{target === 'en' ? 'EN' : 'PT-BR'}</span>
    </button>
  );
}

/** The root slot renders its own compact language label. */
export function LanguageSwitchText() {
  return null;
}

/** The HomeLayout mobile menu has its own focus lifecycle. Keep the shortcut
 * outside that collapsible menu, while retaining the normal slot on desktop. */
export function DesktopLanguageSwitch(props: LanguageButtonProps) {
  return (
    <LanguageSwitch
      {...props}
      className={cn('max-lg:hidden', props.className)}
    />
  );
}
