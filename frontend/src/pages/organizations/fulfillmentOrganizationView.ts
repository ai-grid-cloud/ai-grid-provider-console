// Map OSAC Fulfillment tenants into the Organizations pages' OrganizationView shape.
import { timestampDate } from '@bufbuild/protobuf/wkt';
import type { Tenant } from '../../gen-fulfillment/osac/public/v1/tenant_type_pb';
import type { OrganizationView } from './organizationView';

/** A Fulfillment Tenant as the Organizations pages show it (no Keycloak IdP fields). */
export const toOrganizationViewFromFulfillment = (tenant: Tenant): OrganizationView => {
  const created = tenant.metadata?.creationTimestamp;
  return {
    id: tenant.id,
    name: tenant.metadata?.name || tenant.id,
    domains: [...(tenant.spec?.domains ?? [])],
    version: tenant.metadata?.version ?? 0,
    ...(created ? { creationTimestamp: timestampDate(created).toISOString() } : {}),
  };
};
