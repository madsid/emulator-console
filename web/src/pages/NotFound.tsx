import Button from '@cloudscape-design/components/button';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import { useNavigate } from 'react-router-dom';
import { Layout } from '../components/Layout';
import { EmptyState } from '../components/common';

export default function NotFound() {
  const navigate = useNavigate();
  return (
    <Layout>
      <ContentLayout header={<Header variant="h1">Page not found</Header>}>
        <EmptyState title="There's nothing at this address" action={<Button onClick={() => navigate('/')}>Go to overview</Button>} />
      </ContentLayout>
    </Layout>
  );
}
