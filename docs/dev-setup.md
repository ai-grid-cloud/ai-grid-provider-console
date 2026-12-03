# Development setup

Three processes: the backend ([ai-grid-provider-backend](https://github.com/ai-grid-cloud/ai-grid-provider-backend),
Connect and gRPC, talks to the hub, Keycloak and Git), the BFF (relays the browser's calls to the
backend, `docs/bff.md`) and the Vite dev server. In standalone mode Vite serves the console and
proxies `/api`, `/ai_grid.v1.*` and `/perses/api` to the BFF. When `OIDC_ISSUER_URL` and
`OIDC_CLIENT_ID` are set, Vite serves the OSAC plugin's federated assets instead. The BFF and the
frontend run from this repository; the backend runs where it lives: deployed on the hub, from its
own repository in a second terminal, or, without a cluster, fetched at `.backend-api-version` and
run on its own fakes. In standalone mode the console runs as the user who ran `oc login`: the dev
proxy sends your name and token the way kube-auth-proxy would, and the BFF forwards them to the
backend.

## Which command

| You want | Run |
|---|---|
| Fake data, the full console, no cluster | `make dev-fake` |
| The hub's deployed backend | `oc login`, then `make dev-cluster` |
| Your own backend on the hub | `oc login`; the backend repository's `make run-hub`, on any branch you have checked out; then `make dev` here |

With `make run-hub`, Organizations need `make run-hub KEYCLOAK=hub`. The last two act on a real
hub: adding or removing clusters, and organization changes, are real changes to it.

## Prerequisites

- Go 1.26 or newer, `golangci-lint`
- Node 22 and pnpm 11 (`npm install -g pnpm@11.22.0`)
- `oc`, `kustomize`, `jq`
- For the chart and the image: `helm` and `yq` (mikefarah v4) for `make chart-check`; docker or
  podman for `make image`; docker, `kind`, `kubectl` and `openssl` for `make chart-test`
- To run against a real hub or deploy (not for `make dev-fake`): `oc login` to an ACM hub. The
  BFF asks that hub whether you may `post` to `/ai-grid/provider-console` (`isProviderAdmin`),
  using your token; `oc auth can-i post /ai-grid/provider-console` answers the same. A
  cluster-admin may; anyone else needs ClusterRole `ai-grid-provider-admin`
  (`oc adm policy add-cluster-role-to-user ai-grid-provider-admin <you>`; the chart's README,
  "Provider admins").

## Run against a real hub

```sh
oc login https://api.<hub>:6443 ...
make install       # once: frontend dependencies
make dev-cluster   # the hub's backend (forwarded to :9090), its Perses (:9445), BFF on :8080, frontend on :9000
```

Open http://127.0.0.1:9000. `make dev-cluster` needs the console deployed on the hub (`make deploy`, or
[ai-grid-env-setup](https://github.com/ai-grid-cloud/ai-grid-env-setup)): it forwards the backend
container of the console's Deployment with `oc port-forward`. It finds that Deployment in any
namespace by the label the chart and `manifests/base` give it,
`app.kubernetes.io/name=ai-grid-provider-console` (`ai-grid` on a hub set up by
ai-grid-env-setup, elsewhere on others); when there is none, or more than one, it stops and lists
what it found; set `NAMESPACE` (and `DEPLOYMENT`) to choose it yourself. You see what the
deployed console shows, from the same backend build, ServiceAccount, RBAC and Keycloak. Writes are real and go through the deployed backend's ServiceAccount, so they work
exactly where the deployed console's do. On a hub set up by ai-grid-env-setup, which deploys the
chart with `backend.clusterWrites: true` (`patch` on ManagedClusters for that ServiceAccount),
Add to AI grid, Edit and Remove change the hub's clusters. With `make deploy` alone, the chart
grants only `get`, `list` and `watch` (unless `HELM_ARGS="--set backend.clusterWrites=true"`), so
they are refused (403). Organization create, update and delete go to the backend's Tenants RPCs
over Connect and change the hub's Keycloak.
Before it starts
anything, `make dev-cluster` checks your login, `pods/portforward` in the namespace, an available pod
and a free local port. The forward listens on one loopback address only, reconnects when a rollout
replaces the pod, and creates nothing on the cluster. Pages whose RPCs the backend doesn't serve
yet say "not available on this AI grid backend".

For the Monitoring page, set `PERSES_PROJECT` to the Perses project whose `dashboard-*-admin` objects are
the tabs (the relay reads only that project; without it Monitoring stays off). `make dev-cluster` then
also forwards the hub's Perses
(`openshift-cluster-observability-operator/perses`, `PERSES_NAMESPACE`, `PERSES_SERVICE`) to
`127.0.0.1:9445` (`PERSES_ADDRESS`, `hack/forward-perses.sh`) and points the BFF at it, verifying
its certificate with the hub's service CA (`hack/service-ca.sh`). That forward grants nothing:
Perses checks the token the BFF forwards, yours. When the Service is missing, your login may not
port-forward there or the CA can't be read, `make dev-cluster` says why and runs with Monitoring off
(`PERSES_CA_FILE` you set yourself is used instead of the cluster's). A `PERSES_URL` you set
yourself wins, and no forward starts.

Treat `pods/portforward` in the console's namespace as provider-admin access. Until the backend
authorizes the caller, anyone who can port-forward there reaches the backend directly, here or with
a plain `oc port-forward`, and acts with its ServiceAccount's rights: those the chart grants
(`templates/rbac.yaml`), which include `patch` on ManagedClusters when the chart value
`backend.clusterWrites` is on, as ai-grid-env-setup deploys it. The local BFF's `isProviderAdmin`
check is a convenience, not a boundary: whoever runs the forward can call the backend without it.

To run your own backend instead, on any branch you have checked out, start it with `make run-hub`
in the backend repository, then run `make dev` here:

```sh
# in ai-grid-provider-backend, after oc login
make run-hub                # gRPC on 127.0.0.1:9090, REST on 127.0.0.1:9092
make run-hub KEYCLOAK=hub   # the same, with the deployed console's Keycloak, for Organizations
# in this repository, in a second terminal
make dev
```

`make run-hub` uses your kubeconfig's current context and acts with your `oc login`'s rights, not
the deployed ServiceAccount's: adding or removing clusters, and with `KEYCLOAK=hub` organization
changes, are real. It port-forwards ACM Search for cluster GPUs and copies the deployed console's
Git and namespace settings, but not its Git token: Models and Subscriptions show the hub's
catalog, and creating or changing one fails. Without `KEYCLOAK=hub`, Organizations fail. Its
README ("Run the API locally") has the details. `BACKEND_ADDRESS` moves the address the BFF dials
in both targets (`LISTEN_ADDRESS` moves the backend's).

How the pieces connect:

1. The backend, deployed or local, listens on `127.0.0.1:9090` (`BACKEND_ADDRESS`).
2. The BFF listens on `127.0.0.1:8080`, dials `BACKEND_ADDRESS` (plaintext) and forwards the
   caller's token as `authorization` metadata (`bff/internal/backend`). For `/api/v1/user` it posts
   a `SelfSubjectAccessReview` to `HUB_API_URL` with the caller's token (`bff/internal/hub`);
   `make dev-cluster` and `make dev` set it from `oc whoami --show-server`, and `HUB_CA_FILE` from the kubeconfig's
   cluster CA (`hack/hub-ca.sh`). A login made with `--insecure-skip-tls-verify` stores no CA, so
   then the CA comes from the cluster's `kube-root-ca.crt` ConfigMap. Plaintext `http://` is
   accepted for loopback only.
3. The Vite dev server proxies `/api` to the BFF and sets `x-forwarded-access-token` and
   `x-forwarded-user` from `oc whoami` (`frontend/vite.config.ts`). After a 401 they are
   re-read, so a new `oc login` is picked up without restarting. `AUTH_GROUPS` adds a
   groups header, which the BFF only forwards to the backend.

Without the frontend, run two of the pieces (below, "Run the pieces separately"):

```sh
make dev-forward-backend   # or your own backend on :9090
make dev-bff
hack/api.sh /api/v1/user
hack/api.sh -X POST -H 'Connect-Protocol-Version: 1' -d '{}' /ai_grid.v1.Tenants/List
curl -s http://127.0.0.1:8080/readyz
```

`hack/smoke.sh` builds the BFF, starts it on a spare port against the backend on :9090 and
checks the read-only endpoints and lists clusters and organizations through the relay.

## Run without a cluster

```sh
make install     # once: frontend dependencies
make dev-fake    # the backend at .backend-api-version on its fake hub and Keycloak, BFF :8080
```

No `oc login` is needed. Without OIDC settings, open http://127.0.0.1:9000. You're signed in as
`dev-user`, a provider admin; set `AUTH_TOKEN=viewer-token AUTH_USER=viewer` to see the console as
a user who isn't one, and `AUTH_TOKEN=expired-token` for a token the hub rejects.

With `OIDC_ISSUER_URL` and `OIDC_CLIENT_ID` set, `make dev-fake` starts the plugin Vite config on
`FRONTEND_PORT` (default `9000`) instead of the standalone console. Use the local
OSAC UI plugin configuration in `frontend/plugins.ai-grid.dev.yaml` to load those assets; the
plugin URL must match `FRONTEND_PORT` and its BFF URL must match `BFF_PORT`. The browser should be on
the OSAC UI, which forwards authenticated plugin API requests to the local BFF.

This runs the real `ai-grid-provider-backend`, at the commit in `.backend-api-version`, on the
fake hub and Keycloak of its own repository (its `make dev-fake`: gRPC, Connect and gRPC-Web on
:9090, the fake hub on :9091, REST on :9092, Keycloak on :9093, its draft fake on :9094), the BFF
against it with `FAKE_BACKEND=true` (the console shows a fake-backend banner, and since no login
proxy runs, an ended session stays on the page instead of going to sign in), and the frontend as
`dev-user` with `dev-token`. The backend's fixtures (its `fixtures/default`) seed the clusters and
organizations; Models and Subscriptions are commits to a local Git catalog
(`bin/dev-catalog.git` in the backend's checkout), empty until you deploy a model. To enable
Monitoring in either mode, set `PERSES_URL` and `PERSES_PROJECT` to point to a Perses instance
or a local fixture. A real Perses instance must accept the access token forwarded by the BFF. The browser tests run the same
backend on its PoC fixtures, on ports of their own (`frontend/playwright.config.ts` starts it
through `hack/backend-fakes.sh`).
In standalone mode, Vite forwards `/ai_grid.v1.*` to the BFF as it does `/api`. In plugin mode,
the OSAC UI BFF forwards the authenticated plugin API requests to the local BFF.

The backend is fetched once into `.cache/backend/<sha>` (gitignored; `hack/backend-checkout.sh`),
the commit only, and built there with Go. To run your own checkout instead, set `BACKEND_DIR`
(`make dev-fake BACKEND_DIR=../ai-grid-provider-backend`); a checkout at another commit is
run with a warning, as the frontend's generated types are those of the pinned one.

## Run the AI Grid plugin in OSAC locally

Run the OSAC UI host, the AI Grid plugin and its BFF on your laptop. The quick
start uses a shared OSAC development environment for sign-in and Fulfillment,
and runs the pinned AI Grid provider backend against its local fake
infrastructure. Sample data lives in a local Git catalog.

| Component | Where it runs | What it does |
|---|---|---|
| OSAC UI and Go proxy | `http://localhost:5173/`, proxy on port `8080` | Hosts the plugin and forwards API calls with the OSAC user's session |
| AI Grid plugin and BFF | Vite on port `9000`, BFF on loopback port `8082` | Serves the federated UI and relays calls to the AI Grid provider backend |
| AI Grid provider backend | Loopback port `9090` | Serves clusters, models, subscriptions, and their organization lookups |
| OSAC Keycloak and Fulfillment | Shared OSAC development environment | Supplies browser sign-in and the OSAC host API |

### Prerequisites

- Git, Make, Go 1.26.3 or newer, Node.js 22 or newer, pnpm, `curl` 7.76 or newer,
  and `jq`. Install `oc` if you use credential discovery or either real-hub workflow.
  The pinned OSAC host declares pnpm 10.34.5 in its package manifest. Use that
  version for the host and pnpm 11.22.0 for the AI Grid console.
- The AI Grid console checkout containing this guide and an OSAC host checkout
  at the plugin-capable commit below. Only the real-backend source workflow
  requires a separate AI Grid provider backend checkout.
- Access to a shared OSAC dev environment. Ask its owner for the externally
  reachable Keycloak issuer URL (including `/realms/<realm>`), the **internal**
  Fulfillment API route reachable from your laptop, and the OSAC UI namespace
  (usually `osac`). Your browser must reach Keycloak, and the local proxy must
  reach both URLs. Use your team's VPN or DNS setup if those names only resolve
  on the development network.
- A browser test account with the `cloud-provider-admin` realm role and a
  tenant-only account. The Keycloak `osac-ui` client must allow the
  `http://localhost:5173/callback` redirect and `http://localhost:5173` web
  origin. A tenant-only account should have neither the `admins` group nor the
  `cloud-provider-admin` role.
- The OSAC proxy uses a service account for authenticated gRPC reflection.
  Sign in with `oc` to the shared OSAC environment and make sure you can read
  ConfigMap `osac-ui` and Secret `osac-ui-backend-credentials` in the OSAC UI
  namespace. If your environment owner supplies the service credentials
  separately, load `OIDC_SERVICE_CLIENT_ID` and `OIDC_SERVICE_CLIENT_SECRET`
  into the OSAC host terminal's environment. With those two variables and
  `OIDC_ISSUER_URL` set, the proxy skips the `oc` lookup.

### Start the host and plugin

Put the checkouts next to each other and install their frontend dependencies.

```sh
# From the directory containing ai-grid-provider-console/
git clone --branch plugins https://github.com/rawagner/osac.git osac
git -C osac checkout --detach 24b3e5bdb2c49418de44d71a0396d160220801e9
(cd ai-grid-provider-console && make install)
(cd osac/osac-ui && pnpm install)
```

In both terminals, export `OIDC_ISSUER_URL` with the same browser-reachable issuer.
In the OSAC host terminal, also export `FULFILLMENT_API_URL` and
`OSAC_UI_NAMESPACE`. For a private CA, set `OIDC_CA_FILE` in the AI Grid
terminal, and `OIDC_TLS_CA_FILE` and `FULFILLMENT_TLS_CA_FILE` in the OSAC
host terminal as applicable. The OSAC host's
[quick start](https://github.com/rawagner/osac/blob/24b3e5bdb2c49418de44d71a0396d160220801e9/osac-ui/README.md#quick-start)
documents those environment variables and credential lookup.

```sh
# Terminal 1, from ai-grid-provider-console/
# Use the fixture checkout and its local catalog.
unset BACKEND_DIR AI_GRID_GIT_URL AI_GRID_GIT_BRANCH AI_GRID_GIT_TOKEN_FILE DEV_CATALOG DEV_FIXTURES
OIDC_CLIENT_ID=osac-ui BFF_PORT=8082 make dev-fake

# Terminal 2, from osac/osac-ui/
PLUGINS_CONFIG=../../ai-grid-provider-console/frontend/plugins.ai-grid.dev.yaml \
PLUGINS_INSECURE=1 \
  pnpm dev
```

`PLUGINS_INSECURE=1` allows the OSAC proxy to load the two loopback HTTP plugin
URLs in the development manifest. If you move ports `9000` or `8082`, update
`frontend/plugins.ai-grid.dev.yaml` to match. A private CA bundle keeps TLS
verification enabled for the shared endpoints.

`make dev-fake` fetches the AI Grid backend at `.backend-api-version` into
`.cache/backend/<sha>` on first use. It runs the actual provider API against
local fake ACM and Keycloak admin APIs. OSAC browser sign-in continues to use
the shared Keycloak issuer.

### Seed and smoke-test the local catalog

Once the first terminal has started the backend, run this from the AI Grid
console checkout in a third terminal.

```sh
make dev-seed
```

The seed command uses a temporary loopback backend with the same default
`bin/dev-catalog.git`. It adds **Local demo model** on `site-paris-1` and
**Local demo subscription** for the fake tenant `acme-robotics`. It prints both
IDs and preserves edits when rerun. The sample remains in the local catalog
across restarts. Allow the plugin's backend to refresh its catalog snapshot or
use the page's Refresh control. The temporary fake hub and Keycloak listen on
`19091` and `19093`; use `DEV_SEED_HUB_PORT` and `DEV_SEED_KEYCLOAK_PORT`
if those ports are occupied.

1. Open `http://localhost:5173/` as a Cloud Provider Admin. Open AI grid >
   Grid clusters, Models, and Subscriptions and check that the samples appear
   on the corresponding pages. Edit the sample subscription's priority and
   verify the change persists after refresh.
2. Sign in with the tenant-only account in a separate browser profile. AI grid
   should be absent from navigation, and opening
   `http://localhost:5173/extensions/ai-grid/models` should be denied.
3. If AI grid is missing for the provider admin, check that
   `http://localhost:5173/api/plugins` lists `ai-grid-provider-console` and that
   `http://localhost:9000/osac-plugin.json` and
   `http://localhost:9000/mf-manifest.json` load. For a sign-in or startup
   failure, use the host logs to check the Keycloak callback, issuer, and
   Fulfillment reflection credentials.

### Connect to a deployed AI Grid backend

Keep the local OSAC host from the quick start and stop the fake AI Grid stack.
In a separate terminal, select the ACM hub kubeconfig or context, verify it
with `oc whoami --show-server`, and confirm you have permission to port-forward
to the deployed AI Grid console pod. Set `OIDC_ISSUER_URL` in that terminal to
the issuer used by the local OSAC host.

```sh
# From ai-grid-provider-console/, with the ACM hub selected
OIDC_CLIENT_ID=osac-ui BFF_PORT=8082 make dev-cluster NAMESPACE="$AI_GRID_NAMESPACE"
```

Set `AI_GRID_NAMESPACE` to the release namespace, or omit `NAMESPACE` to let
the target locate the console Deployment. The port-forward uses your
OpenShift login. Backend operations use the deployed backend's service
account, and the plugin receives the user identity from the OSAC session.
Changes can reach the real hub and Git catalog. Use a dev hub and check its
write permissions before exercising those flows. The
[real hub setup](#run-against-a-real-hub) also covers the backend port-forward
permissions and optional Perses configuration.

### Run the AI Grid backend from source against a real hub

Stop the fake AI Grid stack or the existing port-forward first to free the backend
and BFF ports. Keep the OSAC host running as in the quick start. Clone the provider backend next to the other checkouts and check out the
console's backend pin, or the branch you need to test.

```sh
# From the directory containing ai-grid-provider-console/
git clone https://github.com/ai-grid-cloud/ai-grid-provider-backend.git
git -C ai-grid-provider-backend checkout --detach "$(cat ai-grid-provider-console/.backend-api-version)"

# Terminal 1, from ai-grid-provider-backend/, with the ACM hub selected
make run-hub

# Terminal 2, from ai-grid-provider-console/, with the OSAC issuer configured
OIDC_CLIENT_ID=osac-ui BFF_PORT=8082 make dev
```

The local backend uses the hub credentials from your kubeconfig. `make run-hub`
can read the deployed console's catalog and leaves its Git write token on
the cluster. Use `make run-hub CATALOG=local` to exercise Models and
Subscriptions writes in a local catalog while reading real clusters.
Cluster membership changes still act on the hub. If you need organization
lookups for Subscriptions, see the [`KEYCLOAK=hub` setup](#run-against-a-real-hub).
When testing a changed
contract, regenerate the frontend bindings from the backend revision you
intend to integrate. See [the Connect API setup](connect.md).

### Opt in to draft Fulfillment Models

This walkthrough exercises the current integration snapshot at the revision in
`.fulfillment-models-api-version`. As Ganesh's API evolves, keep the same local
processes and supply the endpoint and credentials for the Fulfillment build
you are testing. Review the changed contract and permissions before updating
the plugin integration.

Start with the seeded quick start so you can still exercise the plugin's
other pages. Ask for a reachable development Fulfillment instance that
serves `osac.public.v1.Models` with MaaS enabled and trusts the host's
Keycloak issuer. The OSAC browser account needs the
`cloud-provider-admin` **realm role** for this API. Ask the environment owner
to provide an unplaced model in its catalog so you can check Get as well as
List.

To build your own draft instance, use the pinned
[Fulfillment setup guide](https://github.com/ganeshmurthy/osac/blob/06065e01df3e975bfde14e6aa829826e3ad3d11e/docs/guides/developer/ai-grid-models-local-setup.md).
Its CLI smoke test shows the minimal unplaced model. A live deployment to a
workload cluster is unnecessary for List and Get. Use the installer and chart
from the Fulfillment revision you build. The draft branch has already moved the
Git token mount out of the gRPC server Deployment while retaining the controller
mount. The local plugin still connects through the OSAC proxy.
[Changes since the pinned revision](https://github.com/ganeshmurthy/osac/compare/06065e01df3e975bfde14e6aa829826e3ad3d11e...44a1fd97bc263006fe1ddc8b49d3dd4b7dbf06dd).

1. Restart the local OSAC host with `FULFILLMENT_API_URL` pointing to the draft
   instance and its reflection credentials loaded. Reflection discovers the
   draft Models methods when the proxy starts.
2. Restart the plugin with the same settings as the quick start and the
   opt-in flag.

   ```sh
   VITE_AI_GRID_FULFILLMENT_MODELS=1 OIDC_CLIENT_ID=osac-ui BFF_PORT=8082 make dev-fake
   ```

3. Open AI grid > Models as a Cloud Provider Admin and open the unplaced model.
   In the browser Network panel, check for successful
   `/api/fulfillment/osac.public.v1.Models/List` and
   `/api/fulfillment/osac.public.v1.Models/Get` calls on the OSAC origin.
   The page is read-only. Repeat the direct page check with the tenant-only
   account. An authenticated tenant request reaching Fulfillment should
   return permission denied for both methods.

Remove the flag and restore the original Fulfillment URL to return to the
quick start. When the updated API is ready, update
`.fulfillment-models-api-version`, run `make generate-fulfillment-models-api`,
and adapt the plugin's requests, response handling, and tests to the new
contract. Recheck access as both roles.

## Ports

Every dev target takes the same variables, on the command line or in the environment, when
another process holds a default port:

| Variable | Default | What listens there |
|---|---|---|
| `FRONTEND_PORT` | `9000` | the Vite dev server in standalone or OIDC plugin mode |
| `BFF_PORT` | `8080` | the BFF; standalone Vite proxies to it, or the OSAC UI BFF forwards plugin requests to it |
| `BACKEND_ADDRESS` | `127.0.0.1:9090` | the backend's gRPC and Connect: forwarded from the hub, yours, or on its fakes |
| `FAKE_HUB_ADDRESS` | `127.0.0.1:9091` | the backend's fake hub, which answers the access review (`make dev-fake`) |
| `PERSES_ADDRESS` | `127.0.0.1:9445` | the hub's Perses, forwarded (`make dev-cluster`) |

`make dev-fake` hands `BACKEND_ADDRESS` and `FAKE_HUB_ADDRESS` to the backend's own `make
dev-fake` as `DEV_GRPC_PORT` and `DEV_HUB_PORT`, and its other ports, `DEV_HTTP_PORT` (9092),
`DEV_KEYCLOAK_PORT` (9093) and `DEV_DRAFT_PORT` (9094), when you set them. For example:

```sh
make dev-fake FRONTEND_PORT=19000 BFF_PORT=18080 BACKEND_ADDRESS=127.0.0.1:19090 \
  FAKE_HUB_ADDRESS=127.0.0.1:19091 DEV_HTTP_PORT=19092 DEV_KEYCLOAK_PORT=19093 DEV_DRAFT_PORT=19094
```

## Run the pieces separately

Each dev target starts its processes in one terminal. To restart one without the others, or to
read one's log alone, run its pieces in terminals of their own, with the same variables. They
are not in `make help`:

| Target | Its pieces, one per terminal |
|---|---|
| `make dev-cluster` | `make dev-forward-backend`, `make dev-bff`, `make dev-frontend`; for Monitoring also `make dev-forward-perses`, and the BFF started with `PERSES_PROJECT`, `PERSES_URL=https://127.0.0.1:9445`, `PERSES_SERVER_NAME=perses.openshift-cluster-observability-operator.svc` and `PERSES_CA_FILE=$(hack/service-ca.sh)` |
| `make dev` | your backend, `make dev-bff`, `make dev-frontend` |
| `make dev-fake` | `make dev-fake-backend`, `make dev-bff-fake`, `make dev-frontend-fake` |

`make dev-frontend` sends your `oc whoami -t`; `make dev-frontend-fake` sends `dev-token` as
`dev-user` (`AUTH_TOKEN`, `AUTH_USER`). `make dev-bff` asks the hub of your `oc login`;
`make dev-bff-fake` asks the backend's fake hub and runs with `FAKE_BACKEND=true`.

## BFF settings

Environment variables the BFF reads: `HUB_API_URL` (required in standalone mode outside a pod; in a
pod it defaults to the in-cluster API server), `HUB_CA_FILE`, `BIND_ADDRESS` (default
`127.0.0.1`; plugin mode in the chart binds to `0.0.0.0` for the in-cluster Service), `PORT`,
`BACKEND_ADDRESS`,
`BACKEND_CA_FILE`, `BACKEND_SERVER_NAME`, `BACKEND_INSECURE`, `BACKEND_TIMEOUT` (10s, at most 50s),
`BACKEND_WRITE_TIMEOUT` (30s, at most 50s: a write procedure on the Connect relay, `docs/bff.md`),
`PERSES_URL`, `PERSES_CA_FILE`, `PERSES_SERVER_NAME`, `PERSES_INSECURE`, `PERSES_TIMEOUT`,
`PERSES_PROJECT` (the Perses relay, `docs/bff.md`),
`OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CA_FILE` and `OIDC_TLS_INSECURE` (set the first two to
select OSAC plugin mode on the same listener, `docs/bff.md`; the insecure flag skips certificate
verification for local development only),
`AUTH_TOKEN_HEADER`, `AUTH_USER_HEADER`, `AUTH_EMAIL_HEADER`, `AUTH_GROUPS_HEADER`,
`GRID_CONSUMER_URL`, `MAP_TILE_URL`, `MAP_TILE_ATTRIBUTION`, `BILLING_URL`, `LOG_LEVEL`, `AUTH_TOKEN_PREFIX`,
`FAKE_BACKEND` (the backend runs on
fake infrastructure: the UI shows a banner, and no login proxy runs), `CERT_FILE`, `KEY_FILE`, `STATIC_ASSETS_DIR`. Run `go run ./cmd --help`
in `bff/` for the flags.

## Checks

```sh
make lint    # go vet, golangci-lint; ESLint, Prettier check, tsc (fix formatting with: cd frontend && pnpm format); make check-generated-api
make test    # go test -race (in-memory gRPC backend and stub hub), vitest
make build   # BFF binary and standalone frontend bundle (default)
make build FRONTEND_BUILD=plugin  # BFF binary and OSAC plugin bundle
make e2e     # Playwright on the production bundle (vite build, then vite preview with the dev proxy) against the backend at .backend-api-version on its fakes, PoC fixtures, and a BFF of its own (frontend/playwright.config.ts)
```

CI runs the same plus `make check-generated-api` (a fresh generation in a temporary directory
must match `frontend/src/gen`, below), the browser tests, `kustomize build`, `make chart-check`,
`make chart-test` and, after a merge, the container image build. Its last job, `CI passed`,
fails unless every job a pull request runs succeeded; that is the check the `main` ruleset
should require, since GitHub counts a skipped job as passing.

After a change to the BFF's own JSON (`/api/v1/user`, `/api/v1/config` or its errors),
`make -C bff golden` rewrites the golden responses in `mock/examples/`, which the frontend's
tests and `hack/check-chart.sh` read; `go test` fails while they differ. The BFF compiles against
no proto of its own: its one gRPC call, the readiness probe, uses the health client grpc-go
ships.

## The backend's API in the frontend

The frontend calls the backend's own RPCs over Connect with TypeScript
generated from the backend's proto: `proto/` of ai-grid-cloud/ai-grid-provider-backend, package
`ai_grid.v1` (not its draft, `ai_grid/draft`), at the full commit SHA in `.backend-api-version`,
into `frontend/src/gen`, which is committed and never edited by hand. The chart, `manifests/base`
and the kind test deploy the build of that commit (`sha-<sha>`, by digest). To move the console to
a newer backend:

```sh
git ls-remote https://github.com/ai-grid-cloud/ai-grid-provider-backend.git refs/heads/main  # the SHA
make backend-pin SHA=<sha> # .backend-api-version, make generate-api, and the backend image of the chart,
                           # manifests/base and hack/test-chart-kind.sh (fails if CI hasn't published sha-<sha> yet)
make check-generated-api   # what CI runs: a fresh generation in a temporary directory must match src/gen,
                           # and every backend image must be the build of .backend-api-version
```

`frontend/buf.gen.yaml` runs `@bufbuild/protoc-gen-es`, the devDependency pinned in
`package.json` at the version of `@bufbuild/protobuf` (the runtime the generated code imports),
with `target=ts` and the imported files too (`google/api`, `buf/validate`, the OpenAPI options),
and `@connectrpc/protoc-gen-connect-query`, pinned the same way, for the Connect Query descriptors
(`*_connectquery.ts`, one export per RPC).
`make generate-api` also generates `google/rpc/error_details.proto` from googleapis at the commit
the backend's `buf.lock` pins, for the `BadRequest` field violations in the backend's errors.
`frontend/src/api/connect` has the transport, the clients, the error mapping, `BackendProvider`
(which `App` wraps around every page) and a fake for tests; `docs/connect.md` is the how-to.

## Deploy to a cluster

One pod with three containers: kube-auth-proxy (`quay.io/opendatahub/odh-kube-auth-proxy`,
OpenShift OAuth, the proxy RHOAI uses), the console image (BFF plus frontend) and
`ai-grid-backend`. The BFF and the backend (its gRPC port and its REST gateway) bind to
loopback, so nothing on the pod network can reach either of them without going through the
proxy. The kubelet probes the
BFF's `/readyz` through the proxy, which passes that one path without login; it asks the
backend's gRPC health service, so it is the readiness signal for all three containers. The proxy
passes the caller's token and name to the BFF as request headers and puts neither in its responses
(`--set-xauthrequest=false`), so no script in the page can read the token.

CI publishes the console to `ghcr.io/ai-grid-cloud/ai-grid-provider-console`: every merge to
`main` as `sha-<full commit>` and `latest`, each `v*` tag by version, and each open pull request
as `pr-<number>` (deleted when it closes). Deploy a published image with
`IMAGE=ghcr.io/ai-grid-cloud/ai-grid-provider-console TAG=sha-<full commit>`, or build your own.
A new ghcr package starts private: when CI first publishes a new image, an organization owner
sets the package's visibility to Public, or clusters need a pull secret.

`make deploy` needs `TAG`: `:dev` is never published, and the Recreate rollout stops the running
pod before the new one pulls, so a tag the registry lacks takes the console down. `make image`
builds for `PLATFORM`, `linux/amd64` by default, so a build on an arm64 Mac runs on the hub.
Without `BACKEND_IMAGE`, the backend is the chart's: the build of `.backend-api-version`, the
backend this console was generated against. Set it only for a backend you built yourself.

```sh
make image IMAGE=quay.io/<you>/ai-grid-provider-console TAG=dev
# Build a plugin-mode image instead; deploy it with console.plugin.enabled=true.
make image IMAGE=quay.io/<you>/ai-grid-provider-console TAG=dev FRONTEND_BUILD=plugin
make push  IMAGE=quay.io/<you>/ai-grid-provider-console TAG=dev
# build the backend image from its repository: podman build -f Containerfile -t quay.io/<you>/ai-grid-provider-backend:dev . && podman push ...
KEYCLOAK_URL=https://<keycloak-route-host> KEYCLOAK_ADMIN_USERNAME=... KEYCLOAK_ADMIN_PASSWORD=... \
  make deploy IMAGE=quay.io/<you>/ai-grid-provider-console TAG=dev BACKEND_IMAGE=quay.io/<you>/ai-grid-provider-backend:dev
```

`hack/deploy.sh` installs the Helm chart `charts/ai-grid-provider-console` as release
`ai-grid-provider-console` in namespace `ai-grid` (ServiceAccount, a `system:auth-delegator`
binding for token validation, the backend's ManagedCluster ClusterRole, Deployment, Service with
an OpenShift serving certificate, reencrypt Route), waits for the Route host, then creates the
cluster-scoped `OAuthClient` and the secret the proxy reads. `HELM_ARGS` passes more chart values,
for example `HELM_ARGS="--set backend.clusterWrites=true"`, but not the names the script relies on
(the release's objects, the two Secrets, the Route). A console deployed before the chart, from
`manifests/base`, is taken over in place (`hack/chart-takeover.sh`). `KEYCLOAK_URL`, `KEYCLOAK_ADMIN_USERNAME` and `KEYCLOAK_ADMIN_PASSWORD` are
required, with `KEYCLOAK_REALM` (default `ai-grid`) and `KEYCLOAK_ADMIN_REALM` (default
`master`) optional: all five become the secret the backend container mounts, so the
manifests carry no environment's values and the pod does not start without the secret,
which keeps the backend off its built-in default credentials. Use an `https://` URL where
the cluster offers one, since the admin password travels with every call; on the dev hub
that is the Keycloak Route in `grid-sso`, as its Service is plain HTTP. Creating the
`OAuthClient` needs cluster-admin.
`make undeploy` removes everything but the namespace. The chart also creates ClusterRole
`ai-grid-provider-admin`, which decides who may use the console, and binds it to nobody:
cluster-admins may use the console, everyone else needs a binding (the chart's README,
"Provider admins").

To call the deployed API from a script, send your token as a bearer token; the proxy
validates it with a TokenReview and forwards it:

```sh
curl -H "Authorization: Bearer $(oc whoami -t)" https://<route-host>/api/v1/user
```

### The Helm chart

`charts/ai-grid-provider-console` is the console's install: one release per ACM hub, the
standalone deployment the architecture expects for the provider console in 3.6 (there is no
operator for it on the hub). Its values (`values.yaml`) choose the three images (tag, digest or
both), the Route, its host and the CA it trusts for the proxy, the serving certificate
(OpenShift's service CA, or a Secret you provide), the names of the Secrets, the console's `/api/v1/config` settings, resources, and
`backend.clusterWrites`: `patch` on ManagedClusters for Add to AI grid, Edit and Remove, together with a
`ValidatingAdmissionPolicy` (from ai-grid-env-setup) that limits the backend to the `ai-grid/*`
and `location` labels and `ai-grid/*` annotations. Argo CD applies the policy before the grant
(sync wave -1); `helm` applies it last, so turning `clusterWrites` on with `helm` leaves the backend
unrestricted until the policy loads, a few seconds.

`backend.git` sets up the backend's git mode (ai-grid-provider-backend#29): Models and
Subscriptions are commits to a Git repository, which Argo CD delivers to the spokes. `url` is the
repository (`https://`, without credentials; the schema refuses anything else), `branch` defaults to
`main`, and `tokenSecretName` (default `ai-grid-backend-git`) is a Secret whose key `token` holds a
fine-grained token with `contents: write` on that repository only; the chart mounts it as a file.
`gridNamespace` is the spokes' grid namespace each model's NetworkPolicy admits (empty: the
backend's default). `modelsNamespace` is the spokes' namespace each model is deployed to (empty: the
backend's default); the reference environment and our clusters use `ai-grid-internal-models`.
It must match the environment's model namespace. The environment delivers models to that
namespace, creates it enabled for the grid, and reads model status from it, so setting only
`modelsNamespace` commits models that are never delivered, routed or reported. Changing it on a
live install moves each model to the new namespace on its next write, and Argo CD prunes the old
copy. Models nobody edits stay in the old namespace, so the spokes serve from both until each
model is written again. With `url` set, the chart also grants `get` and `list` on Argo CD
Applications in `openshift-gitops` (a Role and RoleBinding there): the backend reads the spokes'
status of models and subscriptions from the health the catalog's Applications
(`acm-models-catalog-{models,ingress,subscriptions}-<cluster>`) record. Without it every model
stays Saved to Git and no subscription has a phase. `list` can't be limited by name, so keep
secrets out of the Application specs in that namespace. Backend images with git mode don't start
without `url`; leave it empty for older ones. `hack/deploy.sh` sets it from `GIT_URL`, `GIT_BRANCH`, `GIT_TOKEN`,
`GIT_GRID_NAMESPACE` (`grid` on the dev hub) and `GIT_MODELS_NAMESPACE`, creating the Secret.

`backend.trustedCABundle` makes the backend trust a Git server or Keycloak whose certificate comes
from a private CA: the chart adds CAs to the backend image's own, either the cluster's trusted CA
bundle, which OpenShift injects (`inject: true`), or a ConfigMap of yours (`configMapName`). Off by
default. The chart's README explains both ("Trusted CAs").

The chart doesn't create the `OAuthClient`, the proxy's Secret, the backend's Keycloak Secret or its Git token Secret:
`hack/deploy.sh` does, or ai-grid-env-setup's `bootstrap/60-console.sh`. Generated secrets would
need Helm's `lookup`, which returns nothing under `helm template` and Argo CD, so every render
would make new ones.

`values.schema.json` lists every value: an unknown or misspelled key (`--set
backend.clusterwrites=true`) fails the install instead of being ignored, so a new value goes in the
schema too. `helm install` and `helm upgrade` print what the chart expects to exist
(`templates/NOTES.txt`).

The chart is the install path: ai-grid-env-setup deploys it (`apps/console`) and `hack/deploy.sh`
installs it. `manifests/base` is not one any more; it is kept for `hack/undeploy.sh`'s fallback,
which removes a console deployed before the chart, and for `make chart-test`'s takeover test.
`make chart-check` (in CI) lints the chart and fails when its defaults render anything but
`manifests/base`, Helm's own labels aside. The chart keeps the Deployment's selector of
`manifests/base`, so a hub moves in place.

`make chart-test` (in CI too) checks the chart on a throwaway kind cluster, without OpenShift: it
installs the Route and ManagedCluster CRDs, a self-signed certificate and placeholder Secrets, then
checks that `manifests/base` moves to the chart in place (applied over it as Argo CD would, and
taken over by a Helm release as `hack/deploy.sh` does), that the pod becomes ready, that the
proxy refuses a caller without a token and accepts a ServiceAccount token, that `isProviderAdmin`
and the cluster list work, that only the proxy listens off loopback, that the admission policy
allows the backend's `ai-grid/*` labels and refuses its other changes, and that uninstalling
leaves no cluster-scoped objects. OpenShift's browser login, the service CA and the router are
not covered. On an arm64 machine the amd64-only backend and proxy images run emulated. kind
switches kubectl's current context; the script puts it back.
