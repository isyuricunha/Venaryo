'use client';

import * as React from 'react';
import type { IconType } from 'react-icons';
import {
  FaAndroid,
  FaApple,
  FaGlobe,
  FaLinux,
  FaWindows,
} from 'react-icons/fa';
import { LuTv, LuTvMinimalPlay } from 'react-icons/lu';
import type { Platform } from '@/lib/downloads';

export const PLATFORM_ICONS: Record<Platform, IconType> = {
  windows: FaWindows,
  mac: FaApple,
  linux: FaLinux,
  android: FaAndroid,
  'android-tv': LuTvMinimalPlay,
  lg: LuTv,
  samsung: LuTv,
  roku: LuTvMinimalPlay,
  browser: FaGlobe,
  apple: FaApple,
};

export interface Detected {
  platform: Platform;
  /** Index of a likely compatible file; null means the user must choose. */
  file: number | null;
}

interface HighEntropyNavigator extends Navigator {
  userAgentData?: {
    getHighEntropyValues(hints: string[]): Promise<{
      architecture?: string;
      bitness?: string;
    }>;
  };
}

async function architecture(): Promise<'arm64' | 'arm32' | 'x64' | undefined> {
  const data = (navigator as HighEntropyNavigator).userAgentData;
  if (!data) return;
  try {
    const bits = await data.getHighEntropyValues(['architecture', 'bitness']);
    if (bits.architecture === 'arm' && bits.bitness === '64') return 'arm64';
    if (bits.architecture === 'arm' && bits.bitness === '32') return 'arm32';
    if (bits.architecture === 'x86' && bits.bitness === '64') return 'x64';
  } catch {
    // Some browsers do not expose this information. Offer the platform list.
  }
}

async function detect(): Promise<Detected | null> {
  const ua = navigator.userAgent;
  // Vega OS uses a different native package format, not an Android APK.
  if (/Vega\s*OS/i.test(ua)) return null;
  if (/Web0S|webOS/i.test(ua)) return { platform: 'lg', file: 0 };
  if (/Tizen/i.test(ua)) return { platform: 'samsung', file: 0 };
  if (/Roku/i.test(ua)) return { platform: 'roku', file: 0 };
  if (
    /AFT[A-Z]|Android TV|GoogleTV|BRAVIA|SHIELD/i.test(ua) ||
    /Android/i.test(ua)
  ) {
    const platform = /AFT[A-Z]|Android TV|GoogleTV|BRAVIA|SHIELD/i.test(ua)
      ? 'android-tv'
      : 'android';
    const arch = await architecture();
    // The television CPU may be 64-bit while its installed OS is 32-bit.
    // Prefer a choice of APKs whenever the browser cannot report bitness.
    return {
      platform,
      file:
        arch === 'arm64'
          ? 0
          : arch === 'arm32'
            ? 1
            : arch === 'x64' && platform === 'android'
              ? 2
              : null,
    };
  }
  // iPadOS reports itself as a Mac.
  if (
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
  )
    return { platform: 'apple', file: null };
  if (/Windows/i.test(ua)) {
    const arch = await architecture();
    return {
      platform: 'windows',
      file: arch === 'arm64' ? 1 : arch === 'x64' ? 0 : null,
    };
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    const arch = await architecture();
    return {
      platform: 'mac',
      file: arch === 'arm64' ? 0 : arch === 'x64' ? 1 : null,
    };
  }
  if (/CrOS/i.test(ua)) return { platform: 'browser', file: null };
  if (/Linux|X11/i.test(ua)) {
    const arch = await architecture();
    return {
      platform: 'linux',
      file: arch === 'arm64' ? 1 : arch === 'x64' ? 0 : null,
    };
  }
  return null;
}

/** `ready` turns true even when the platform can't be told. */
export function usePlatform(): { detected: Detected | null; ready: boolean } {
  const [state, setState] = React.useState<{
    detected: Detected | null;
    ready: boolean;
  }>({ detected: null, ready: false });
  React.useEffect(() => {
    let live = true;
    void detect().then((detected) => {
      if (live) setState({ detected, ready: true });
    });
    return () => {
      live = false;
    };
  }, []);
  return state;
}
