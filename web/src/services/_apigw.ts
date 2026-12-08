// API Gateway helpers shared by the REST (api-gateway) and HTTP/WebSocket (apigatewayv2) views.
import type { InstanceInfo } from '../../../src/shared/types';

export interface RestApi {
  id: string;
  name: string;
  description?: string;
  createdDate?: string;
  endpointConfiguration?: { types?: string[] };
  rootResourceId?: string;
  apiKeySource?: string;
  disableExecuteApiEndpoint?: boolean;
  version?: string;
}

export interface Integration {
  type?: string;
  httpMethod?: string;
  uri?: string;
  passthroughBehavior?: string;
  timeoutInMillis?: number;
  requestTemplates?: Record<string, string>;
  integrationResponses?: Record<string, { statusCode: string; responseTemplates?: Record<string, string> }>;
}

export interface Method {
  httpMethod: string;
  authorizationType?: string;
  apiKeyRequired?: boolean;
  operationName?: string;
  methodResponses?: Record<string, { statusCode: string }>;
  methodIntegration?: Integration;
}

export interface Resource { id: string; parentId?: string; pathPart?: string; path: string; resourceMethods?: Record<string, Method> }

export interface RestStage {
  stageName: string;
  deploymentId?: string;
  description?: string;
  createdDate?: string;
  lastUpdatedDate?: string;
  variables?: Record<string, string>;
  tracingEnabled?: boolean;
}

export interface TestInvokeResult { status?: number; body?: string; headers?: Record<string, string>; log?: string; latency?: number }

export interface V2Api {
  ApiId: string;
  Name: string;
  ProtocolType: 'HTTP' | 'WEBSOCKET';
  Description?: string;
  ApiEndpoint?: string;
  CreatedDate?: string;
  RouteSelectionExpression?: string;
  ApiKeySelectionExpression?: string;
  DisableExecuteApiEndpoint?: boolean;
}

export interface V2Route { RouteId: string; RouteKey: string; Target?: string; AuthorizationType?: string; ApiGatewayManaged?: boolean }
export interface V2Integration {
  IntegrationId: string;
  IntegrationType: string;
  IntegrationUri?: string;
  IntegrationMethod?: string;
  PayloadFormatVersion?: string;
  Description?: string;
  TimeoutInMillis?: number;
  ApiGatewayManaged?: boolean;
}
export interface V2Stage {
  StageName: string;
  AutoDeploy?: boolean;
  DeploymentId?: string;
  Description?: string;
  CreatedDate?: string;
  LastUpdatedDate?: string;
  LastDeploymentStatusMessage?: string;
  ApiGatewayManaged?: boolean;
}

export const HTTP_METHODS = ['ANY', 'DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'] as const;

export function lambdaIntegrationUri(region: string, functionArn: string): string {
  return `arn:aws:apigateway:${region}:lambda:path/2015-03-31/functions/${functionArn}/invocations`;
}

/** Pulls the function ARN out of a Lambda integration URI. */
export function functionFromUri(uri?: string): string | undefined {
  const m = uri?.match(/functions\/(arn:[^/]+)\/invocations/);
  return m?.[1] ?? (uri?.startsWith('arn:aws:lambda:') ? uri : undefined);
}

export function functionName(arn: string): string {
  return arn.split(':function:')[1]?.split(':')[0] ?? arn;
}

export function accountFromArn(arn: string): string {
  return arn.split(':')[4] || '000000000000';
}

/**
 * Invoke URL the emulator serves for a stage. The emulator routes
 * /_aws/execute-api/{apiId}/{stage}/... to the API, so this works from a
 * browser or curl without a custom Host header. The recording proxy is
 * preferred because it is plain HTTP.
 */
export function invokeUrl(instance: InstanceInfo, apiId: string, stage: string): string {
  const base = (instance.proxyEndpoint ?? instance.endpoint).replace(/\/$/, '');
  return `${base}/_aws/execute-api/${apiId}${stage === '$default' ? '' : `/${encodeURIComponent(stage)}`}`;
}

/** The URL the API would have in AWS. */
export function awsInvokeUrl(region: string, apiId: string, stage: string, websocket = false): string {
  return `${websocket ? 'wss' : 'https'}://${apiId}.execute-api.${region}.amazonaws.com${stage === '$default' ? '' : `/${stage}`}`;
}

/** "a: 1\nb: 2" -> {a: "1", b: "2"} */
export function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export function integrationLabel(type?: string): string {
  switch (type) {
    case 'AWS_PROXY': return 'Lambda proxy';
    case 'AWS': return 'AWS service';
    case 'HTTP_PROXY': return 'HTTP proxy';
    case 'HTTP': return 'HTTP';
    case 'MOCK': return 'Mock';
    default: return type ?? 'None';
  }
}

/** Ignores "already exists" errors so re-running a setup step is safe. */
export async function ignoreConflict<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    if (/Conflict|ResourceConflict|already exists/i.test((e as Error).message)) return undefined;
    throw e;
  }
}
