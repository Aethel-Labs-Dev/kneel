import type { ReactNode } from 'react';

export function ModelAccountConnectionSlot(): ReactNode {
  return null;
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    ModelAccountConnectionSlot: typeof ModelAccountConnectionSlot;
  }
}
