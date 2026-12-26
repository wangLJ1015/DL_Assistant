import '../../lib/zod-setup';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RateProvider } from '../../components/Money';
import { App } from './App';
import './style.css';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <RateProvider>
        <App />
      </RateProvider>
    </StrictMode>,
  );
}
