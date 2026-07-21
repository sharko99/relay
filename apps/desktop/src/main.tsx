import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from '@/App';
import { useI18n } from '@/i18n';
import '@/styles/globals.css';

// Resolve the UI language before first paint so the app never flashes English.
void useI18n
  .getState()
  .init()
  .finally(() => {
    ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  });
