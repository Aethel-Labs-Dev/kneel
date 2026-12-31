import type { ReactNode } from 'react';

import { BrandLogo, useBrandName } from '../../theme/brand.js';

export type OnboardingFrameProps = {
  title: string;
  stepper: ReactNode;
  children: ReactNode;
};

/** Full-screen first-run page: heading, step indicator and a fluid graphite card with brand header. */
export function OnboardingFrame({ title, stepper, children }: OnboardingFrameProps) {
  const brandName = useBrandName();
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="bg-primary-bg fixed inset-0 z-[100] overflow-y-auto"
    >
      <div className="mx-auto flex min-h-full w-full max-w-[44rem] flex-col justify-center gap-5 px-4 py-8 sm:py-12">
        <div className="flex flex-col gap-1">
          <h1 className="text-text-primary text-2xl leading-[1.875rem] font-semibold tracking-tight">{title}</h1>
          <p className="text-text-secondary text-sm">
            Tools run visibly in the timeline, risky writes pause for approval, and interrupted turns recover cleanly.
          </p>
        </div>
        <div className="flex flex-col gap-4">
          {stepper}
          <div className="border-border bg-card-bg flex max-h-[calc(100dvh-10rem)] min-h-[24rem] flex-col overflow-hidden rounded-2xl border">
            <div
              aria-hidden
              className="border-border bg-secondary-bg/40 flex shrink-0 items-center justify-between border-b px-5 py-3.5 sm:px-7"
            >
              <span className="text-text-primary flex items-center gap-2.5 text-sm font-semibold">
                <BrandLogo linked={false} className="size-5" />
                {brandName}
              </span>
              <span className="text-text-secondary text-xs">Workspace setup</span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden pt-5 pb-4 pl-5 sm:pt-6 sm:pb-5 sm:pl-7">
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

declare module '../../theme/SlotsProvider.js' {
  interface AtomSlots {
    OnboardingFrame: typeof OnboardingFrame;
  }
}
