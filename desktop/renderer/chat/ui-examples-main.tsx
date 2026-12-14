import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { UIExamplesPage } from './ui-examples-page';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <UIExamplesPage />
  </StrictMode>,
);
