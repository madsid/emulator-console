import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import BreadcrumbGroup from '@cloudscape-design/components/breadcrumb-group';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import type { ServiceModel } from '../../../src/shared/types';
import { useFavorites } from '../console/recents';

/** Breadcrumbs + h1 used by every service view. `trail` adds levels below the service. */
export function ServiceHeader({ model, trail = [], title, description, actions, counter, crumbsOnly, hideServiceButtons }: {
  model: ServiceModel;
  trail?: Array<{ text: string; href: string }>;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  counter?: string;
  /** Render only the breadcrumbs (pages whose table header is the h1). */
  crumbsOnly?: boolean;
  /** Hide "View requests" and "API explorer" (resource pages keep the header focused on the resource). */
  hideServiceButtons?: boolean;
}) {
  const navigate = useNavigate();
  const [favorites, toggleFavorite] = useFavorites();
  const items = [{ text: 'Services', href: '/services' }, { text: model.title, href: `/services/${model.id}` }, ...trail];
  const crumbs = <BreadcrumbGroup items={items} ariaLabel="Breadcrumbs" onFollow={(e) => { e.preventDefault(); if (e.detail.href !== '#') navigate(e.detail.href); }} />;
  if (crumbsOnly) return crumbs;
  const fav = favorites.includes(model.id);
  const atServiceRoot = trail.length === 0;
  return (
    <SpaceBetween size="s">
      {crumbs}
      <Header
        variant="h1"
        counter={counter}
        description={description}
        actions={
          <SpaceBetween direction="horizontal" size="xs">
            {!hideServiceButtons && (
              <>
                <Button href={`/calls?service=${encodeURIComponent(model.id)}`} onFollow={(e) => { e.preventDefault(); navigate(`/calls?service=${encodeURIComponent(model.id)}`); }}>View requests</Button>
                <Button iconName="search" onClick={() => navigate(`/explorer?service=${model.id}`)}>API explorer</Button>
              </>
            )}
            {actions}
          </SpaceBetween>
        }
      >
        <SpaceBetween direction="horizontal" size="xs" alignItems="center">
          <span>{title ?? model.title}</span>
          {atServiceRoot && (
            <Button variant="icon" iconName={fav ? 'star-filled' : 'star'} ariaLabel={fav ? `Remove ${model.title} from favorites` : `Add ${model.title} to favorites`} onClick={() => toggleFavorite(model.id)} />
          )}
        </SpaceBetween>
      </Header>
    </SpaceBetween>
  );
}
