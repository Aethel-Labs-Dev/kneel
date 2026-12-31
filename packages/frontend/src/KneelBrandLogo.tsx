import { KneelLogo } from './KneelLogo';

export function KneelBrandLogo({
  className,
  linked = true,
}: {
  className?: string;
  variant?: 'icon' | 'logo';
  linked?: boolean;
}) {
  const nested = !linked;
  if (className == null) {
    return <KneelLogo decorative nested={nested} />;
  }
  return <KneelLogo className={className} decorative nested={nested} />;
}
