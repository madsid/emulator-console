# Emulator Console

**A local console and request tracer for [AWS Emulator](https://github.com/aws/aws-emulator).**
Manage your emulators' resources the way you would in the AWS Management Console: create, view, edit and delete buckets, tables, instances, keys, stacks and more. Emulator Console also shows every API call your code (or your coding agent) made, which calls failed, and which operations the emulator doesn't support yet.

Other emulator consoles show *what exists*. This one also shows *what happened, what broke, and why*.

> Emulator Console is an independent open-source project. It is not affiliated with or endorsed by Amazon Web Services.

## Features

| | |
|---|---|
| **Request log** | A recording proxy sits between your SDK/CLI and the emulator. Every call is logged with service, operation, status, error, timing, client and (redacted) bodies, live in the browser. 501 Not Implemented and other errors are highlighted. One click copies a bug report in the format the [aws-emulator issue tracker](https://github.com/aws/aws-emulator/issues) asks for. |
| **Multi-emulator supervision** | Emulators are discovered automatically from `~/.aws/emulator/<port>/`. Run one per agent, test suite or branch and watch them side by side: status, uptime, calls per minute, error rate, resources. Restarts and key rotation are detected; earlier calls are marked stale. Label calls per agent with `AWS_SDK_UA_APP_ID`. |
| **Readiness** | Joins the calls your code made with the emulator's published fidelity data: *"Your app calls 42 operations: 39 supported, 2 with known gaps, 1 not implemented."* Links each gap to the upstream issue. Copy it as a Markdown checklist for a PR. |
| **Usage & cost** | Counts calls and bytes per service and operation, and estimates what the same traffic would cost on AWS, per run, per month and per transaction. Unit prices are editable. |
| **Service consoles** | Purpose-built consoles, laid out like the AWS console, for S3, EC2 (instances, AMIs, volumes, security groups, VPCs, subnets, route tables, Elastic IPs, key pairs), Lambda, DynamoDB, RDS, ECS, ECR, IAM, KMS, CloudFormation, CloudWatch (metrics, alarms, dashboards), CloudWatch Logs, EventBridge and Scheduler, Step Functions, Kinesis, SQS, SNS, API Gateway, Cognito user pools, Route 53, Secrets Manager and Parameter Store. |
| **Every other service** | The other 430+ services get a console generated from their API model: resource types inferred from operations, list and detail pages, create and edit forms built from the input shapes, delete, tags, and per-resource actions. Nested resources (log streams, S3 objects) ask for their parent first. |
| **Console home and search** | Recently visited services, favorites, services grouped by category, and a search bar that jumps to any service. Built-in resources of a fresh emulator (default VPC, managed policies…) are excluded from counts. |
| **API explorer** | Call any of the 20,000+ operations with a generated form or JSON input, parameter docs, emulator-support info and the equivalent AWS CLI, boto3 and JavaScript SDK code. |
| **MCP server** | `emulator-console mcp` lets coding agents ask *"what exists in my emulator?"*, *"what failed in the last run?"*, *"does the emulator support X?"*. |
| **Safe by default** | Loopback only, DNS-rebinding and CSRF protection, other local users blocked from the console and proxies on Linux, read-only mode, secrets redacted in the log. |

## Quick start

Requires Node.js 22.13 or later and [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html).

```sh
# 1. Start an emulator (or several: aws-emulator -p 0)
aws-emulator

# 2. Install Emulator Console (not on npm yet) and start it; it opens http://127.0.0.1:4590
git clone https://github.com/madsid/emulator-console && cd emulator-console
npm install && npm run build && npm link   # npm link puts emulator-console on your PATH
emulator-console

# 3. In the shell that runs your code, route AWS traffic through the recording proxy
eval "$(emulator-console env)"
export AWS_SDK_UA_APP_ID=agent-a   # optional: label these calls
aws s3 mb s3://demo && aws dynamodb list-tables
```

`emulator-console env [port]` prints the variables for an emulator: `AWS_ENDPOINT_URL` points at the recording proxy the running console opened for it (usually `http://127.0.0.1:<emulator port + 10000>`; the console records the port it actually bound in `proxies.json` in its data dir), and the credentials and config files are the emulator's own, so they keep working after a restart. If no console is running it exits with an error instead of silently bypassing the proxy; use `--direct` to talk to the emulator without recording. Use `--shell fish` or `--shell powershell` for other shells.

## How it works

```
SDK / CLI / agents ──► Emulator Console proxy (127.0.0.1:19297) ──► AWS Emulator (127.0.0.1:9297)
                              │
                       request log (SQLite)
                              │
        console API ── model-driven AWS client ── service catalog
              │                                        │
          web console                             MCP server
```

- **The proxy forwards requests unchanged.** SigV4 signatures cover the Host header, which the proxy preserves, so your code keeps signing with the emulator's keys; the proxy never needs them. It identifies the service and operation from the signature scope, `X-Amz-Target`, query `Action`, or the REST route in the API model.
- **The console talks to the emulator with a built-in, model-driven AWS client** (awsJson, restJson, restXml, awsQuery, ec2Query and rpcv2Cbor) generated from the same Smithy models the emulator is built from. No AWS SDK is bundled.
- **The catalog** (`catalog/`) is generated from an aws-emulator checkout and its release fidelity report: 455 services, operations, input/output shapes, 501 stubs, per-operation fidelity results and known gaps. A `baseline.json` lists what a fresh emulator already contains.
- **Nothing leaves your machine.** No telemetry. Data lives in `~/.local/share/emulator-console` (Linux), `~/Library/Application Support/emulator-console` (macOS) or `%LOCALAPPDATA%\emulator-console` (Windows).

## Command line

```text
emulator-console [start]           Start the console (default command)
  -p, --ui-port <port>       Console port (default 4590, or EMULATOR_CONSOLE_PORT)
  --host <address>           127.0.0.1 (default, or EMULATOR_CONSOLE_HOST) or ::1. Other addresses are refused.
  --read-only                Block console actions that change emulator state
  --emulator-home <dir>      Where emulators write their files (default ~/.aws/emulator)
  --data-dir <dir>           Where Emulator Console keeps settings and the request log
  --no-open                  Don't open a browser
  --allow-browser-origins    Let web pages send requests through the proxy
  --allow-other-users        Accept console and proxy connections from other local OS users
  --verbose                  Log HTTP requests

emulator-console env [port]        Print shell exports for an emulator's recording proxy
  --shell <shell>            posix (default), fish or powershell
  --direct                   Point at the emulator itself instead of the proxy
  --emulator-home <dir>      Where emulators write their files (default ~/.aws/emulator)
  --data-dir <dir>           Data dir of the running console (to find its proxy endpoints)

emulator-console mcp               Run the MCP server on stdio
  --emulator-home <dir>      Where emulators write their files (default ~/.aws/emulator)
  --data-dir <dir>           Where the console keeps settings and the request log
  --allow-writes             Let agents call operations that change state
```

`EMULATOR_CONSOLE_DATA_DIR` and `EMULATOR_CONSOLE_EMULATOR_HOME` set the default data dir and emulator home for every command.

## Use with coding agents (MCP)

Add Emulator Console to your agent's MCP configuration:

```json
{
  "mcpServers": {
    "emulator-console": { "command": "emulator-console", "args": ["mcp"] }
  }
}
```

Tools: `list_instances`, `list_resources`, `recent_calls`, `get_call`, `readiness_report`, `describe_operation`, `search_operations`, `call_api` and `bug_report`. Without `--allow-writes`, `call_api` only runs operations the API model marks `@readonly` or whose names start with `Get`, `List`, `Describe`, `Head` or `BatchGet`, plus `Query`, `Scan` and `FilterLogEvents`. The MCP server discovers emulators itself and reads the request log written by a running console.

## Run with Docker (Linux)

Host networking keeps every port on `127.0.0.1`; run as your own user so the console accepts your browser's connections:

```sh
docker build -t emulator-console .
docker run --rm --network host --user "$(id -u):$(id -g)" \
  -v "$HOME/.aws/emulator:/data/emulator:ro" \
  -v "$HOME/.local/share/emulator-console:/data/emulator-console" \
  emulator-console
```

See [`examples/docker-compose.yml`](examples/docker-compose.yml). To reach the console from another machine, use an SSH tunnel (`ssh -L 4590:127.0.0.1:4590 <host>`) rather than publishing the port.

## Security

Emulator Console can call your emulators with their keys, so it is built to be reachable only by you:

- It listens on loopback only and refuses other bind addresses.
- Requests must be addressed to `localhost`/`127.0.0.1`/`[::1]` (blocks DNS rebinding). State-changing API calls and WebSockets must be same-origin and JSON (blocks cross-site requests).
- The recording proxy rejects browser-originated requests unless you pass `--allow-browser-origins`.
- On Linux, connections from other local OS users to the console and to the recording proxies are refused using the kernel's socket ownership (`/proc/net/tcp`), unless you pass `--allow-other-users`. On macOS and Windows this check isn't available.
- Request signatures (including presigned-URL query parameters), session tokens, SSE-C keys and members the API marks `@sensitive` (passwords, secret values…) are redacted before calls are stored. Compressed bodies are decoded first; a body that can't be parsed for redaction (for example one cut off at the size limit in a way that can't be read) is stored as a placeholder, not raw.
- The data dir is owner-only (`0700`), and the request log and settings files are `0600`.
- Emulator Console never reads your AWS profiles or `AWS_*` credentials from the environment. Discovered emulators are called with the keys the emulator wrote for itself; a manually added endpoint uses only the keys you paste for it (or none), and the console warns you when that endpoint is not on this machine.

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Development

```sh
npm install
npm run dev        # API on :4590 with reload, Vite on http://127.0.0.1:5173
npm run check      # typecheck + lint + tests
AWS_EMULATOR_BIN=$(command -v aws-emulator) npm test   # include integration tests
npm run build      # dist/web (Vite) + dist/server (tsc)
```

Refresh the catalog for a new emulator release:

```sh
git clone --depth 1 https://github.com/aws/aws-emulator ../aws-emulator
curl -fsSLO https://github.com/aws/aws-emulator/releases/latest/download/scores.json.gz
npm run catalog -- --emulator-src ../aws-emulator --scores scores.json.gz --emulator-version "$(aws-emulator -v | awk '/Version/{print $2}')"
npm run baseline -- --emulator "$(command -v aws-emulator)"
```

Built with [Cloudscape](https://cloudscape.design) (Apache-2.0), React, Vite, Fastify, the Smithy signature-v4 signer and Node's built-in SQLite.

## Roadmap

- Snapshot and replay: record mutating calls and replay them into a fresh emulator.
- Embedded-mode helper for emulators running inside Rust tests.
- Adapters for other local AWS emulators.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The catalog is derived from AWS Emulator data published under CC0-1.0.
