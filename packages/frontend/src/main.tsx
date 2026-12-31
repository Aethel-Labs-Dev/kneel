import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, appTheme } from './App';
import './index.css';
import './kneel.css';
import './workspace.css';

import { OpenRouterReturn, readOpenRouterReturn } from './OpenRouterConnection';
import { installMonacoWorkerPublicPath } from './publicPath';

installMonacoWorkerPublicPath();

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root not found');
}

const providerReturn = readOpenRouterReturn();
createRoot(root).render(
  <StrictMode>{providerReturn ? <OpenRouterReturn callback={providerReturn} theme={appTheme} /> : <App />}</StrictMode>,
);
