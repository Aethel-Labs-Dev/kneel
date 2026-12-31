import { ComposerShell, type ComposerShellProps } from '@truefoundry/trueforge-ui';
import { KneelRuntimePicker } from './KneelRuntimePicker';

export function KneelComposerShell(props: ComposerShellProps) {
  return (
    <div className="kneel-composer-stack">
      <ComposerShell {...props} />
      <KneelRuntimePicker />
    </div>
  );
}
