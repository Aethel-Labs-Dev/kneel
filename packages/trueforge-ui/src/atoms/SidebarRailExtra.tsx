import type { ReactNode } from 'react';

/** Hosts can replace this rail block. The default shell leaves the space empty. */
export function SidebarRailExtra(): ReactNode {
  return null;
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    SidebarRailExtra: typeof SidebarRailExtra;
  }
}
