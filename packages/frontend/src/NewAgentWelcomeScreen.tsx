import { useAui, useAuiState } from '@assistant-ui/react';
import { useOptionalShellMode, type WelcomeScreenProps } from '@truefoundry/trueforge-ui';
import { KneelLogo } from './KneelLogo';

const starters = [
  ['Explore project', 'Explain the project structure and identify the main entry points.'],
  ['Review changes', 'Review my current changes for bugs and missing tests. Do not edit files.'],
  ['Plan a feature', 'Help me plan the implementation of '],
] as const;

export function NewAgentWelcomeScreen(props: WelcomeScreenProps) {
  const aui = useAui();
  const hasDraft = useAuiState(s => s.composer.text.length > 0);
  const shell = useOptionalShellMode();
  const isNewAgent =
    shell?.mode.status === 'active' &&
    shell.mode.isMutable &&
    shell.mode.isCreateAgent &&
    !(shell.mode.agentName != null && shell.mode.agentName.length > 0);

  return (
    <section
      className={['kneel-start', isNewAgent ? 'new-agent-welcome' : null, props.className].filter(Boolean).join(' ')}
      aria-labelledby="kneel-start-heading"
    >
      <KneelLogo className="kneel-start-mark" size={56} assemble decorative />
      <h1 id="kneel-start-heading" className="kneel-start-heading">
        {isNewAgent ? 'What should your agent do?' : (props.heading ?? 'What are we working on?')}
      </h1>
      {isNewAgent ? (
        <p>
          Describe the task, the tools your agent needs and when it should ask for approval. A chat reply or sub-agent
          does not save the agent. Use Save Agent after the draft looks right.
        </p>
      ) : (
        <div role="group" aria-label="Draft a prompt" className="kneel-starters">
          {starters.map(([label, prompt]) => (
            <button
              key={label}
              type="button"
              disabled={hasDraft}
              onClick={event => {
                const input = event.currentTarget
                  .closest('[data-slot="aui_thread-content"]')
                  ?.querySelector<HTMLTextAreaElement>('[data-slot="aui_composer-input"]');
                if (!input || input.disabled || aui.composer().getState().text) {
                  return;
                }
                aui.composer().setText(prompt);
                input.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
