import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { InstanceInfo, ServiceModel } from '../../../src/shared/types';

export interface ServiceViewProps {
  instance: InstanceInfo;
  model: ServiceModel;
  /** Sub-path after /services/:service/, e.g. "my-bucket" or "my-table/items". */
  subpath: string;
}

/** Services with a purpose-built view. Every other service uses the generic, model-driven view. */
export const DEDICATED_VIEWS: Record<string, LazyExoticComponent<ComponentType<ServiceViewProps>>> = {
  s3: lazy(() => import('./S3View')),
  dynamodb: lazy(() => import('./DynamoDBView')),
  sqs: lazy(() => import('./SQSView')),
  lambda: lazy(() => import('./LambdaView')),
  iam: lazy(() => import('./IAMView')),
  sns: lazy(() => import('./SNSView')),
  'secrets-manager': lazy(() => import('./SecretsManagerView')),
  ssm: lazy(() => import('./SSMView')),
  'cloudwatch-logs': lazy(() => import('./LogsView')),
  ec2: lazy(() => import('./EC2View')),
  kms: lazy(() => import('./KMSView')),
  cloudformation: lazy(() => import('./CloudFormationView')),
  cloudwatch: lazy(() => import('./CloudWatchView')),
  eventbridge: lazy(() => import('./EventBridgeView')),
  sfn: lazy(() => import('./StepFunctionsView')),
  kinesis: lazy(() => import('./KinesisView')),
  'api-gateway': lazy(() => import('./APIGatewayView')),
  'cognito-identity-provider': lazy(() => import('./CognitoView')),
  'route-53': lazy(() => import('./Route53View')),
  rds: lazy(() => import('./RDSView')),
  ecs: lazy(() => import('./ECSView')),
  ecr: lazy(() => import('./ECRView')),
};

/**
 * Side navigation for dedicated views: their own sections first. Every service also gets
 * "All resource types" (the generic, model-driven pages), Operations and Requests.
 */
export const DEDICATED_NAV: Record<string, Array<{ text: string; subpath: string }>> = {
  s3: [{ text: 'Buckets', subpath: '' }],
  dynamodb: [{ text: 'Tables', subpath: '' }],
  sqs: [{ text: 'Queues', subpath: '' }],
  lambda: [{ text: 'Functions', subpath: '' }],
  iam: [{ text: 'Users', subpath: 'users' }, { text: 'Roles', subpath: 'roles' }, { text: 'Policies', subpath: 'policies' }, { text: 'User groups', subpath: 'groups' }],
  sns: [{ text: 'Topics', subpath: '' }],
  'secrets-manager': [{ text: 'Secrets', subpath: '' }],
  ssm: [{ text: 'Parameter Store', subpath: '' }],
  'cloudwatch-logs': [{ text: 'Log groups', subpath: '' }],
  ec2: [{ text: 'EC2 Dashboard', subpath: '' }, { text: 'Instances', subpath: 'instances' }, { text: 'AMIs', subpath: 'amis' }, { text: 'Volumes', subpath: 'volumes' }, { text: 'Security groups', subpath: 'security-groups' }, { text: 'Elastic IPs', subpath: 'elastic-ips' }, { text: 'Key pairs', subpath: 'key-pairs' }, { text: 'VPCs', subpath: 'vpcs' }, { text: 'Subnets', subpath: 'subnets' }, { text: 'Route tables', subpath: 'route-tables' }, { text: 'Internet gateways', subpath: 'internet-gateways' }],
  kms: [{ text: 'Customer managed keys', subpath: 'customer-managed' }, { text: 'AWS managed keys', subpath: 'aws-managed' }],
  cloudformation: [{ text: 'Stacks', subpath: '' }],
  cloudwatch: [{ text: 'Metrics', subpath: 'metrics' }, { text: 'Alarms', subpath: 'alarms' }, { text: 'Dashboards', subpath: 'dashboards' }],
  eventbridge: [{ text: 'Event buses', subpath: 'buses' }, { text: 'Rules', subpath: 'rules' }, { text: 'Schedules', subpath: 'schedules' }, { text: 'Schedule groups', subpath: 'schedule-groups' }, { text: 'Archives', subpath: 'archives' }, { text: 'Replays', subpath: 'replays' }, { text: 'Send events', subpath: 'send' }],
  sfn: [{ text: 'State machines', subpath: '' }],
  kinesis: [{ text: 'Data streams', subpath: '' }],
  'api-gateway': [{ text: 'APIs', subpath: '' }],
  'cognito-identity-provider': [{ text: 'User pools', subpath: '' }],
  rds: [{ text: 'Databases', subpath: 'databases' }, { text: 'Snapshots', subpath: 'snapshots' }, { text: 'Parameter groups', subpath: 'parameter-groups' }, { text: 'Subnet groups', subpath: 'subnet-groups' }],
  ecs: [{ text: 'Clusters', subpath: 'clusters' }, { text: 'Task definitions', subpath: 'task-definitions' }],
  ecr: [{ text: 'Repositories', subpath: '' }],
  'route-53': [{ text: 'Hosted zones', subpath: '' }, { text: 'Health checks', subpath: 'health-checks' }],
};
