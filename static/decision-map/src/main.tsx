import '@atlaskit/css-reset';
import './styles.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import { App } from './app';

// Light or dark, to match Confluence. The page still works without it.
await view.theme.enable().catch((error: unknown) => console.error('theme failed', error));

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
