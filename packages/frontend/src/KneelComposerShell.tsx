import { useAui, useAuiState } from '@assistant-ui/react';
import { ComposerShell, type ComposerShellProps } from '@truefoundry/trueforge-ui';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { KneelRuntimePicker } from './KneelRuntimePicker';

const COMPOSER_IDEAS = [
  'Explore the repository architecture and trace the main entry points...',
  'Review my uncommitted changes for bugs, edge cases, and missing tests...',
  'Plan a new feature step by step with API design and verification checks...',
  'Debug the failing test suite and apply the smallest verified fix...',
] as const;

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readReducedMotion);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => {
      setReduced(mq.matches);
    };
    mq.addEventListener('change', onChange);
    return () => {
      mq.removeEventListener('change', onChange);
    };
  }, []);
  return reduced;
}

/**
 * Kneel's Obsidian & Forged Zinc prompt composer shell with pointer sheen,
 * rotating workflow prompt ticker, runtime selector, and keyboard hint.
 */
export function KneelComposerShell(props: ComposerShellProps) {
  const aui = useAui();
  const promptText = useAuiState(s => s.composer.text);
  const stackRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [ideaIndex, setIdeaIndex] = useState(0);
  const [typedIdea, setTypedIdea] = useState<string>(COMPOSER_IDEAS[0]);
  const showTicker = !props.disabled && promptText.length === 0;

  useEffect(() => {
    if (!showTicker || reducedMotion) {
      return;
    }
    let idx = 0;
    let charPos = 0;
    let deleting = false;
    let timer = 0;

    const tick = () => {
      const full = COMPOSER_IDEAS[idx % COMPOSER_IDEAS.length];
      if (!full) {
        return;
      }
      if (!deleting) {
        charPos += 1;
        setIdeaIndex(idx % COMPOSER_IDEAS.length);
        setTypedIdea(full.slice(0, charPos));
        if (charPos >= full.length) {
          deleting = true;
          timer = window.setTimeout(tick, 2200);
          return;
        }
        timer = window.setTimeout(tick, 24);
      } else {
        charPos = Math.max(0, charPos - 3);
        setTypedIdea(full.slice(0, charPos));
        if (charPos === 0) {
          deleting = false;
          idx += 1;
          timer = window.setTimeout(tick, 320);
          return;
        }
        timer = window.setTimeout(tick, 14);
      }
    };

    timer = window.setTimeout(tick, 500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [reducedMotion, showTicker]);

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const el = stackRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const mx = Math.round(((event.clientX - rect.left) / rect.width) * 100);
    const my = Math.round(((event.clientY - rect.top) / rect.height) * 100);
    el.style.setProperty('--mx', `${String(mx)}%`);
    el.style.setProperty('--my', `${String(my)}%`);
  };

  const applyActiveIdea = () => {
    const activeIndex = reducedMotion ? 0 : ideaIndex % COMPOSER_IDEAS.length;
    const full = COMPOSER_IDEAS[activeIndex];
    if (!full || props.disabled) {
      return;
    }
    aui.composer().setText(full.replace(/\.\.\.$/, ''));
    const input = stackRef.current?.querySelector<HTMLTextAreaElement>('[data-slot="aui_composer-input"]');
    input?.focus();
  };

  const displayIdea = reducedMotion ? COMPOSER_IDEAS[0] : typedIdea;

  return (
    <div ref={stackRef} className="kneel-composer-stack" onPointerMove={handlePointerMove}>
      {showTicker ? (
        <button
          type="button"
          className="kneel-prompt-ticker"
          onClick={applyActiveIdea}
          title="Click to insert this workflow prompt"
        >
          <span className="kneel-prompt-ticker-badge">Try</span>
          <span className="kneel-prompt-ticker-text">
            {displayIdea}
            {!reducedMotion ? <i className="kneel-prompt-caret" aria-hidden="true" /> : null}
          </span>
        </button>
      ) : null}
      <div className="kneel-composer-glass" data-ready={props.canSubmit && !props.isRunning ? 'true' : 'false'}>
        <ComposerShell {...props} />
      </div>
      <div className="kneel-composer-footer">
        <KneelRuntimePicker />
        <p className="kneel-composer-hint" aria-hidden="true">
          <kbd>Enter</kbd> send <span className="kneel-composer-hint-sep">/</span> <kbd>Shift</kbd>+<kbd>Enter</kbd>{' '}
          newline <span className="kneel-composer-hint-sep">·</span> <kbd>⌘K</kbd> quick jump
        </p>
      </div>
    </div>
  );
}
