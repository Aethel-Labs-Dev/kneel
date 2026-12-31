// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { OnboardingContainer } from '@/containers/Onboarding/OnboardingContainer.js';
import { ServerProvider } from '@/server/ServerContext.js';
import type { CreateModelProviderRequest, ModelProviderBase, ModelProviderCatalogEntry } from '@/server/types.js';
import { ThemeProvider } from '@/theme/ThemeProvider.js';
import { createMockAgentUIServer, createMockCatalog } from '../../server/mockServer.js';

const catalogEntries: ModelProviderCatalogEntry[] = [
  { type: 'openai', name: 'openai', models: [{ id: 'gpt-4.1', name: 'gpt-4-1' }] },
];

describe('OnboardingContainer', () => {
  it('renders the Kneel-aligned onboarding frame without stock banner imagery and advances to step 2', async () => {
    const createModelProvider = vi.fn(async (request: CreateModelProviderRequest): Promise<ModelProviderBase> => ({
      id: 'p1',
      ...request,
    }));
    const onComplete = vi.fn();
    const server = createMockAgentUIServer({
      catalog: createMockCatalog({
        modelCatalog: {
          getModelProviderCatalog: async () => catalogEntries,
          listModelProviders: async () => [],
          createModelProvider,
          updateModelProvider: vi.fn(),
        },
      }),
    });

    const { container } = render(
      <ThemeProvider theme={{ preset: 'trueforge', brand: { mode: 'icon-title', name: 'Kneel' } }}>
        <ServerProvider server={server}>
          <OnboardingContainer onComplete={onComplete} />
        </ServerProvider>
      </ThemeProvider>,
    );

    expect(screen.getByRole('dialog', { name: 'Get started with Kneel' })).toBeInTheDocument();
    expect(screen.getByText(/risky writes pause for approval/i)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();

    await screen.findByRole('option', { name: 'OpenAI' });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-test' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Give your agents tools' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onComplete).toHaveBeenCalledOnce();
  });
});
