import { createRouterTransport, type Interceptor, type ServiceImpl, type Transport } from '@connectrpc/connect';
import { AiGrid, Clusters, createConsoleClients, Tenants, Models, Subscriptions, type ConsoleClients } from './clients';
import { Subscriptions as FulfillmentSubscriptions } from '../../gen-fulfillment/osac/public/v1/subscriptions_service_pb';
import { Models as FulfillmentModels } from '../../gen-fulfillment/osac/public/v1/models_service_pb';

/**
 * The methods a test implements, per service. A method left out answers Unimplemented, as an RPC
 * the backend doesn't have yet does: a page shows it as not available.
 */
export type FakeBackend = {
  aiGrid?: Partial<ServiceImpl<typeof AiGrid>>;
  clusters?: Partial<ServiceImpl<typeof Clusters>>;
  tenants?: Partial<ServiceImpl<typeof Tenants>>;
  models?: Partial<ServiceImpl<typeof Models>>;
  subscriptions?: Partial<ServiceImpl<typeof Subscriptions>>;
  /** OSAC Fulfillment Models (`osac.public.v1`); used by the plugin Models cutover. */
  fulfillmentModels?: Partial<ServiceImpl<typeof FulfillmentModels>>;
  /** OSAC Fulfillment Subscriptions (`osac.public.v1`). */
  fulfillmentSubscriptions?: Partial<ServiceImpl<typeof FulfillmentSubscriptions>>;
};

/**
 * Typed clients over an in-memory backend (createRouterTransport): requests and answers go through
 * the same serialization as over the wire, with no server and no fetch. `interceptors` runs on the
 * client side, so a test can check the console's own (sessionCheck) against a fake's errors.
 */
export const fakeClients = (
  backend: FakeBackend,
  { interceptors = [] }: { interceptors?: Interceptor[] } = {},
): { transport: Transport; clients: ConsoleClients } => {
  const transport = createRouterTransport(
    ({ service }) => {
      service(AiGrid, backend.aiGrid ?? {});
      service(Clusters, backend.clusters ?? {});
      service(Tenants, backend.tenants ?? {});
      service(Models, backend.models ?? {});
      service(Subscriptions, backend.subscriptions ?? {});
      service(FulfillmentModels, backend.fulfillmentModels ?? {});
      service(FulfillmentSubscriptions, backend.fulfillmentSubscriptions ?? {});
    },
    // JSON, as the console's own transport sends; createRouterTransport defaults to binary.
    { transport: { interceptors, useBinaryFormat: false } },
  );
  return { transport, clients: createConsoleClients(transport) };
};
