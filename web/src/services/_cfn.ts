// CloudFormation helpers: types, status mapping, resource deep links and sample templates.
import type { StatusIndicatorProps } from '@cloudscape-design/components/status-indicator';

export interface StackSummary {
  StackId: string;
  StackName: string;
  TemplateDescription?: string;
  CreationTime?: string;
  LastUpdatedTime?: string;
  DeletionTime?: string;
  StackStatus: string;
  StackStatusReason?: string;
  ParentId?: string;
  RootId?: string;
}

export interface Parameter { ParameterKey: string; ParameterValue?: string; ResolvedValue?: string; UsePreviousValue?: boolean }
export interface Output { OutputKey: string; OutputValue?: string; Description?: string; ExportName?: string }
export interface Tag { Key: string; Value: string }

export interface Stack extends StackSummary {
  Description?: string;
  Parameters?: Parameter[];
  Outputs?: Output[];
  Tags?: Tag[];
  Capabilities?: string[];
  RoleARN?: string;
  DisableRollback?: boolean;
  EnableTerminationProtection?: boolean;
  TimeoutInMinutes?: number;
  NotificationARNs?: string[];
  DriftInformation?: { StackDriftStatus?: string; LastCheckTimestamp?: string };
}

export interface StackEvent {
  EventId: string;
  StackName?: string;
  LogicalResourceId?: string;
  PhysicalResourceId?: string;
  ResourceType?: string;
  Timestamp: string;
  ResourceStatus?: string;
  ResourceStatusReason?: string;
}

export interface StackResource {
  LogicalResourceId: string;
  PhysicalResourceId?: string;
  ResourceType: string;
  LastUpdatedTimestamp?: string;
  ResourceStatus?: string;
  ResourceStatusReason?: string;
  DriftInformation?: { StackResourceDriftStatus?: string };
}

export interface ParameterDeclaration {
  ParameterKey: string;
  DefaultValue?: string;
  ParameterType?: string;
  NoEcho?: boolean;
  Description?: string;
  ParameterConstraints?: { AllowedValues?: string[] };
}

export interface TemplateSummary {
  Parameters?: ParameterDeclaration[];
  Description?: string;
  Capabilities?: string[];
  CapabilitiesReason?: string;
  ResourceTypes?: string[];
  Version?: string;
  DeclaredTransforms?: string[];
}

export const isInProgress = (s?: string) => Boolean(s?.endsWith('_IN_PROGRESS'));

export function stackStatusType(s?: string): StatusIndicatorProps.Type {
  if (!s) return 'info';
  if (s.endsWith('_IN_PROGRESS')) return 'loading';
  if (s.endsWith('_FAILED')) return 'error';
  if (s === 'DELETE_COMPLETE' || s === 'DELETE_SKIPPED') return 'stopped';
  if (s.includes('ROLLBACK_COMPLETE')) return 'warning';
  if (s.endsWith('_COMPLETE')) return 'success';
  return 'info';
}

/** Stack statuses that ListStacks returns for the "Active" filter (everything except deleted). */
export const ACTIVE_STATUSES = [
  'CREATE_IN_PROGRESS', 'CREATE_FAILED', 'CREATE_COMPLETE', 'ROLLBACK_IN_PROGRESS', 'ROLLBACK_FAILED', 'ROLLBACK_COMPLETE',
  'DELETE_IN_PROGRESS', 'DELETE_FAILED', 'UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 'UPDATE_COMPLETE',
  'UPDATE_FAILED', 'UPDATE_ROLLBACK_IN_PROGRESS', 'UPDATE_ROLLBACK_FAILED', 'UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS',
  'UPDATE_ROLLBACK_COMPLETE', 'REVIEW_IN_PROGRESS', 'IMPORT_IN_PROGRESS', 'IMPORT_COMPLETE', 'IMPORT_ROLLBACK_IN_PROGRESS',
  'IMPORT_ROLLBACK_FAILED', 'IMPORT_ROLLBACK_COMPLETE',
];

const last = (s: string) => s.split(/[:/]/).pop() ?? s;
const enc = encodeURIComponent;

/**
 * Maps a stack resource to the console view that shows it, when one exists.
 * Returns [service id, path below /services/].
 */
export function resourceLink(r: Pick<StackResource, 'ResourceType' | 'PhysicalResourceId'>): [string, string] | undefined {
  const id = r.PhysicalResourceId;
  if (!id) return undefined;
  switch (r.ResourceType) {
    case 'AWS::S3::Bucket': return ['s3', `s3/${enc(id)}`];
    case 'AWS::DynamoDB::Table': return ['dynamodb', `dynamodb/${enc(id)}`];
    case 'AWS::SQS::Queue': return ['sqs', `sqs/${enc(last(id))}`];
    case 'AWS::SNS::Topic': return ['sns', `sns/${enc(last(id))}`];
    case 'AWS::Lambda::Function': return ['lambda', `lambda/${enc(last(id))}`];
    case 'AWS::IAM::Role': return ['iam', `iam/roles/${enc(id)}`];
    case 'AWS::IAM::User': return ['iam', `iam/users/${enc(id)}`];
    case 'AWS::IAM::ManagedPolicy': return id.startsWith('arn:') ? ['iam', `iam/policies/${enc(id)}`] : undefined;
    case 'AWS::SecretsManager::Secret': return ['secrets-manager', `secrets-manager/${enc(id)}`];
    case 'AWS::SSM::Parameter': return ['ssm', `ssm/parameter?name=${enc(id)}`];
    case 'AWS::Logs::LogGroup': return ['cloudwatch-logs', `cloudwatch-logs/group?name=${enc(id)}`];
    case 'AWS::KMS::Key': return ['kms', `kms/keys/${enc(id)}`];
    case 'AWS::CloudWatch::Alarm': return ['cloudwatch', `cloudwatch/alarms/${enc(id)}`];
    case 'AWS::CloudWatch::Dashboard': return ['cloudwatch', `cloudwatch/dashboards/${enc(id)}`];
    case 'AWS::CloudFormation::Stack': return ['cloudformation', `cloudformation/stacks/${enc(id.split('/')[1] ?? id)}`];
    default: return undefined;
  }
}

/** Ace with JSON and YAML modes; shared with the JSON editor so there's one Ace instance. */
export { loadAce as loadTemplateAce } from '../components/JsonEditor';

export const looksLikeJson = (t: string) => t.trimStart().startsWith('{');

export const SAMPLE_TEMPLATES: Array<{ id: string; label: string; description: string; body: string }> = [
  {
    id: 's3-dynamodb',
    label: 'S3 bucket and DynamoDB table',
    description: 'Parameters, a bucket, an on-demand table and outputs.',
    body: `AWSTemplateFormatVersion: '2010-09-09'
Description: Sample stack with an S3 bucket and a DynamoDB table
Parameters:
  Environment:
    Type: String
    Default: dev
    AllowedValues: [dev, test, prod]
    Description: Environment name used in resource names
Resources:
  DataBucket:
    Type: AWS::S3::Bucket
    Properties:
      BucketName: !Sub 'sample-data-\${Environment}-\${AWS::AccountId}'
  OrdersTable:
    Type: AWS::DynamoDB::Table
    Properties:
      TableName: !Sub 'orders-\${Environment}'
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - AttributeName: pk
          AttributeType: S
      KeySchema:
        - AttributeName: pk
          KeyType: HASH
Outputs:
  BucketName:
    Value: !Ref DataBucket
    Description: Name of the data bucket
  TableArn:
    Value: !GetAtt OrdersTable.Arn
    Description: ARN of the orders table
`,
  },
  {
    id: 'queue-topic',
    label: 'SNS topic with SQS subscription',
    description: 'A topic that fans out to a queue.',
    body: `AWSTemplateFormatVersion: '2010-09-09'
Description: Sample stack with an SNS topic delivering to an SQS queue
Resources:
  Queue:
    Type: AWS::SQS::Queue
  Topic:
    Type: AWS::SNS::Topic
    Properties:
      Subscription:
        - Protocol: sqs
          Endpoint: !GetAtt Queue.Arn
Outputs:
  QueueUrl:
    Value: !Ref Queue
  TopicArn:
    Value: !Ref Topic
`,
  },
];
