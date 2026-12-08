import { Suspense, useEffect } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import Box from '@cloudscape-design/components/box';
import Spinner from '@cloudscape-design/components/spinner';
import { Layout } from '../components/Layout';
import { ErrorAlert, RequireInstance } from '../components/common';
import { api } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { DEDICATED_NAV, DEDICATED_VIEWS } from '../services/registry';
import { GenericPage, isGenericPath, ServiceHome, ServiceNavigation, useServiceResources } from '../console/ServiceConsole';
import { recordServiceVisit } from '../console/recents';

const spinner = <Box padding="xxl" textAlign="center"><Spinner size="large" /></Box>;

export default function ServicePage() {
  const { service = '', '*': subpath = '' } = useParams();
  const location = useLocation();
  const model = useAsync(() => api.model(service), [service]);
  const resources = useServiceResources(model.data);
  const View = DEDICATED_VIEWS[service] as (typeof DEDICATED_VIEWS)[string] | undefined;
  const generic = !View || isGenericPath(subpath);
  useEffect(() => { if (model.data) recordServiceVisit(service); }, [model.data, service]);

  // Highlight the resource type for its list, detail, create and edit pages.
  const activeHref = (() => {
    const m = location.pathname.match(/^(\/services\/[^/]+\/resources\/[^/]+)/);
    if (m) return m[1];
    if (View && !generic) {
      const nav = DEDICATED_NAV[service] ?? [];
      const hit = [...nav].sort((a, b) => b.subpath.length - a.subpath.length).find((n) => n.subpath && subpath.startsWith(n.subpath));
      const fallback = nav.some((n) => !n.subpath) ? undefined : nav[0];
      const active = hit ?? fallback;
      return `/services/${service}${active ? `/${active.subpath}` : ''}`;
    }
    return location.pathname;
  })();

  // EventBridge Scheduler is managed from the EventBridge console, as in AWS.
  if (service === 'scheduler' && !subpath) return <Navigate to="/services/eventbridge/schedules" replace />;

  return (
    <Layout
      navigation={model.data && resources ? (
        <ServiceNavigation model={model.data} resources={resources} dedicated={Boolean(View)} dedicatedNav={DEDICATED_NAV[service]} activeHref={activeHref} />
      ) : undefined}
    >
      <RequireInstance>
        {(instance) => {
          if (model.error) return <ErrorAlert header="Unknown service" error={model.error} />;
          if (!model.data || !resources) return spinner;
          const key = `${instance.id}:${instance.epoch}`;
          if (generic) {
            return subpath
              ? <GenericPage key={key} instance={instance} model={model.data} resources={resources} subpath={subpath} />
              : <ServiceHome key={key} instance={instance} model={model.data} resources={resources} />;
          }
          return (
            <Suspense fallback={spinner}>
              <View key={key} instance={instance} model={model.data} subpath={subpath} />
            </Suspense>
          );
        }}
      </RequireInstance>
    </Layout>
  );
}
