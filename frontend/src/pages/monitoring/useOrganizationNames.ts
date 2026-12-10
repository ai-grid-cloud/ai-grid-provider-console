import { useQuery as useConnectQuery } from '@connectrpc/connect-query';
import type { TenantsListResponse } from '../../gen-fulfillment/osac/public/v1/tenants_service_pb';
import { list } from '../../gen-fulfillment/osac/public/v1/tenants_service-Tenants_connectquery';
import { useFulfillmentTransport } from '../../plugin/fulfillmentTransport';
import { useLoaded, useLoadOptions, type Loaded } from '../clusters/useClusters';
import { toOrganizationViewFromFulfillment } from '../organizations/fulfillmentOrganizationView';
import type { OrganizationName } from './organizationVariable';

const namesOf = (answer: TenantsListResponse | undefined): OrganizationName[] =>
  answer?.items.map(toOrganizationViewFromFulfillment).map(({ id, name }) => ({ id, name })) ?? [];

/**
 * Fulfillment Tenants/List, the same query the Organizations pages read, while `enabled`: for a
 * dashboard that filters by organization ID. Called outside Perses's own query client, so the
 * answer is the console's cached one.
 */
export const useOrganizationNames = (enabled: boolean): Loaded<OrganizationName[]> => {
  const transport = useFulfillmentTransport();
  return useLoaded(useConnectQuery(list, {}, { ...useLoadOptions(), enabled, transport }), namesOf);
};
