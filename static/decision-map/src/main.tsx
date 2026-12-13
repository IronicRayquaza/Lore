import '@atlaskit/css-reset';
import './styles.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import { App } from './app';
import { themeReady } from './theme-ready';

const root = document.getElementById('root')!;
// Hidden, not unmounted: the data loads while the colours do.
root.hidden = true;
createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Light or dark, to match Confluence. The page still works without it.
view.theme
  .enable()
  .then(() => themeReady())
  .catch((error: unknown) => console.error('theme failed', error))
  .finally(() => {
    root.hidden = false;
  });
