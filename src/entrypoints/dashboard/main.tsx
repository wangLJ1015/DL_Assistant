import '../../lib/zod-setup';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RateProvider } from '../../components/Money';
import { ThemeProvider } from '../../components/Theme';
import { App } from './App';
import './style.css';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ThemeProvider>
        <RateProvider>
          <App />
        </RateProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}
