// Organizations list/get read OSAC Fulfillment tenants (`osac.public.v1.Tenants` via
// `/api/fulfillment`). Create/Update/Delete stay on the AI Grid BFF until the Organizations
// wizard is rewritten for Fulfillment tenant fields.
import { useMemo } from 'react';
import { create } from '@bufbuild/protobuf';
import {
  callUnaryMethod,
  createConnectQueryKey,
  createQueryOptions,
  useQuery,
  useTransport,
} from '@connectrpc/connect-query';
import { skipToken, useQueryClient } from '@tanstack/react-query';
import {
  Tenants,
  TenantsGetResponseSchema,
} from '../../gen/ai_grid/v1/tenants_service_pb';
import {
  create as createTenant,
  delete$ as remove,
  get as getAiGridTenant,
  update,
} from '../../gen/ai_grid/v1/tenants_service-Tenants_connectquery';
import { Tenants as FulfillmentTenants } from '../../gen-fulfillment/osac/public/v1/tenants_service_pb';
import type { TenantsListResponse as FulfillmentTenantsListResponse } from '../../gen-fulfillment/osac/public/v1/tenants_service_pb';
import type { TenantsGetResponse as FulfillmentTenantsGetResponse } from '../../gen-fulfillment/osac/public/v1/tenants_service_pb';
import {
  get as getFulfillmentTenant,
  list as listFulfillmentTenants,
} from '../../gen-fulfillment/osac/public/v1/tenants_service-Tenants_connectquery';
import { useFulfillmentTransport } from '../../plugin/fulfillmentTransport';
import { useLoadOptions, useLoaded, type Loaded } from '../clusters/useClusters';
import { toOrganizationViewFromFulfillment } from './fulfillmentOrganizationView';
import {
  tenantOf,
  tenantSpecOf,
  toOrganizationView,
  type OrganizationInput,
  type OrganizationView,
} from './organizationView';

const organizationViews = (answer: FulfillmentTenantsListResponse | undefined) =>
  answer?.items.map(toOrganizationViewFromFulfillment) ?? [];
const organizationView = (answer: FulfillmentTenantsGetResponse | undefined) =>
  answer?.object && toOrganizationViewFromFulfillment(answer.object);

/** Every organization from Fulfillment Tenants/List, polling as the other lists do. */
export const useOrganizationList = (): Loaded<OrganizationView[]> => {
  const transport = useFulfillmentTransport();
  return useLoaded(useQuery(listFulfillmentTenants, {}, { ...useLoadOptions(), transport }), organizationViews);
};

/** One organization from Fulfillment Tenants/Get, loaded once, not polled; none without an id. */
export const useOrganization = (id: string | undefined): Loaded<OrganizationView | undefined> => {
  const transport = useFulfillmentTransport();
  return useLoaded(
    useQuery(
      getFulfillmentTenant,
      id === undefined ? skipToken : { id },
      { retry: false, refetchInterval: false, transport },
    ),
    organizationView,
  );
};

/**
 * The organization a write answered with; the backend always answers one, so none is a failure
 * the user can only resolve by reloading.
 */
const answered = (object: Parameters<typeof toOrganizationView>[0] | undefined): OrganizationView => {
  if (!object) throw new Error('The AI grid backend did not return the organization. Refresh the page and try again.');
  return toOrganizationView(object);
};

/**
 * Tenants/Create, Update and Delete, and Get for a dialog that loads one again. A write that lands
 * drops the Organizations answers no page shows and marks the others stale, so a page opened next
 * loads the organizations as they are now rather than showing what was read before the write; an
 * update also keeps its answer as the organization's Get, which the page it returns to shows. A
 * page on screen reloads itself (`refresh`), so a deleted organization's page isn't asked for it
 * again before it leaves. A failure is the ConnectError (describeError says what to show).
 */
export const useOrganizationWrites = () => {
  const transport = useTransport();
  const fulfillmentTransport = useFulfillmentTransport();
  const queryClient = useQueryClient();
  return useMemo(() => {
    const landed = () => {
      const legacyKey = createConnectQueryKey({ schema: Tenants, cardinality: undefined });
      const fulfillmentKey = createConnectQueryKey({ schema: FulfillmentTenants, cardinality: undefined });
      for (const queryKey of [legacyKey, fulfillmentKey]) {
        queryClient.removeQueries({ queryKey, type: 'inactive' });
        void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
      }
    };
    return {
      /** The name, the domains and the identity provider, when the form has one. */
      createOrganization: async (input: OrganizationInput): Promise<OrganizationView> => {
        const { object } = await callUnaryMethod(transport, createTenant, { object: tenantOf(input) });
        landed();
        return answered(object);
      },
      /**
       * What changed, at the version the form read: the domains (mask `spec.domains`) and the
       * identity provider to add or change (`spec.identity_provider`), each only when given, so
       * what isn't sent stays as stored. The name is fixed once created, so it is never sent.
       */
      updateOrganization: async (
        organization: OrganizationView,
        change: Partial<Omit<OrganizationInput, 'name'>>,
      ): Promise<OrganizationView> => {
        const { object } = await callUnaryMethod(transport, update, {
          object: { id: organization.id, metadata: { version: organization.version }, spec: tenantSpecOf(change) },
          updateMask: {
            paths: [
              ...(change.domains ? ['spec.domains'] : []),
              ...(change.identityProvider ? ['spec.identity_provider'] : []),
            ],
          },
          lock: true,
        });
        const saved = answered(object);
        landed();
        queryClient.setQueryData(
          createQueryOptions(getAiGridTenant, { id: organization.id }, { transport }).queryKey,
          create(TenantsGetResponseSchema, { object }),
        );
        return saved;
      },
      /** At the version the dialog read: one someone else changed since is Aborted. */
      deleteOrganization: async (organization: OrganizationView): Promise<void> => {
        await callUnaryMethod(transport, remove, { id: organization.id, version: organization.version });
        landed();
      },
      /** The organization as Fulfillment has it now. */
      loadOrganization: async (id: string): Promise<OrganizationView> => {
        const { object } = await callUnaryMethod(fulfillmentTransport, getFulfillmentTenant, { id });
        if (!object) {
          throw new Error('The Fulfillment API did not return the organization. Refresh the page and try again.');
        }
        return toOrganizationViewFromFulfillment(object);
      },
    };
  }, [transport, fulfillmentTransport, queryClient]);
};
