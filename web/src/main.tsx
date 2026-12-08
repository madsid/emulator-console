import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import Spinner from '@cloudscape-design/components/spinner';
import Box from '@cloudscape-design/components/box';
import '@cloudscape-design/global-styles/index.css';
import './styles.css';
import { AppProvider } from './lib/app-context';
import { Overview } from './pages/Overview';

const Calls = lazy(() => import('./pages/Calls'));
const Readiness = lazy(() => import('./pages/Readiness'));
const Usage = lazy(() => import('./pages/Usage'));
const Services = lazy(() => import('./pages/Services'));
const ServicePage = lazy(() => import('./pages/ServicePage'));
const Explorer = lazy(() => import('./pages/Explorer'));
const Instances = lazy(() => import('./pages/Instances'));
const Settings = lazy(() => import('./pages/Settings'));
const Learn = lazy(() => import('./pages/Learn'));
const NotFound = lazy(() => import('./pages/NotFound'));

function Loading() {
  return <Box padding="xxl" textAlign="center"><Spinner size="large" /></Box>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Overview />} />
            <Route path="/calls" element={<Calls />} />
            <Route path="/readiness" element={<Readiness />} />
            <Route path="/usage" element={<Usage />} />
            <Route path="/services" element={<Services />} />
            <Route path="/services/:service/*" element={<ServicePage />} />
            <Route path="/explorer" element={<Explorer />} />
            <Route path="/instances" element={<Instances />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/learn" element={<Learn />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
