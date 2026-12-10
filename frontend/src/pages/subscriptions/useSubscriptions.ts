// Subscriptions, models, and organizations call OSAC Fulfillment (`osac.public.v1`) over
// `/api/fulfillment`.
import { useMemo } from 'react';
import { create as createMessage, toJsonString, type MessageInitShape } from '@bufbuild/protobuf';
import { callUnaryMethod, useQuery } from '@connectrpc/connect-query';
import { useBackgroundWrites } from '../../notifications/useBackgroundWrites';
import { sentSubscriptionFields } from '../../notifications/writeFields';
import type { Subscription } from '../../gen-fulfillment/osac/public/v1/subscription_type_pb';
import {
  SubscriptionsCreateRequestSchema,
  type SubscriptionsGetResponse,
  type SubscriptionsListResponse,
  type SubscriptionsUpdateRequestSchema,
} from '../../gen-fulfillment/osac/public/v1/subscriptions_service_pb';
import {
  create,
  delete$ as remove,
  get,
  list,
  update,
} from '../../gen-fulfillment/osac/public/v1/subscriptions_service-Subscriptions_connectquery';
import type { Tenant } from '../../gen-fulfillment/osac/public/v1/tenant_type_pb';
import type { TenantsListResponse } from '../../gen-fulfillment/osac/public/v1/tenants_service_pb';
import { list as listTenants } from '../../gen-fulfillment/osac/public/v1/tenants_service-Tenants_connectquery';
import { useFulfillmentTransport } from '../../plugin/fulfillmentTransport';
import {
  useFulfillmentModelViews,
  useFulfillmentModelsByIds,
} from '../../plugin/fulfillment-models/useFulfillmentModels';
import { useLoadOptions, useLoaded, type Loaded } from '../clusters/useClusters';
import { displayNameOf, type ModelView } from '../models/modelView';
import { changingSubscriptionInfoOf, changingSubscriptionOf } from './subscriptionText';

const subscriptionItems = (answer: SubscriptionsListResponse | undefined) => answer?.items ?? [];
const subscriptionInfo = (answer: SubscriptionsGetResponse | undefined) => (answer?.object ? answer : undefined);
const tenantItems = (answer: TenantsListResponse | undefined) => answer?.items ?? [];

/** The subscriptions in the answer still changing (changingSubscriptionOf); undefined when none is. */
const anyUnsettled = (answer: SubscriptionsListResponse) =>
  answer.items.map(changingSubscriptionOf).filter(Boolean).join('\n') || undefined;

/** Every subscription, from Fulfillment Subscriptions/List. */
export const useSubscriptionList = (): Loaded<Subscription[]> => {
  const transport = useFulfillmentTransport();
  return useLoaded(
    useQuery(list, {}, { ...useLoadOptions(anyUnsettled), transport }),
    subscriptionItems,
  );
};

/** Every Fulfillment model as ModelView (subscription create form / picker). */
export const useModelListForSubscriptions = (): Loaded<ModelView[]> => useFulfillmentModelViews();

/**
 * The models with these ids from Fulfillment Models/List (client-filtered). No ids → empty list.
 */
export const useModelsByIds = (ids: string[]): Loaded<ModelView[]> => useFulfillmentModelsByIds(ids);

/** Every organization, from Fulfillment Tenants/List. */
export const useTenantList = (): Loaded<Tenant[]> => {
  const transport = useFulfillmentTransport();
  return useLoaded(useQuery(listTenants, {}, { ...useLoadOptions(), transport }), tenantItems);
};

/**
 * The organizations, and whether they are `known`: listed without an error since the page mounted
 * (Loaded's `fresh`).
 */
export const useOrganizations = (): Loaded<Tenant[]> & { known: boolean } => {
  const organizations = useTenantList();
  return { ...organizations, known: organizations.fresh && !organizations.error };
};

/**
 * One subscription with its auth policies and model registrations, from Fulfillment Subscriptions/Get.
 */
export const useSubscription = (
  id: string,
  { poll = false }: { poll?: boolean } = {},
): Loaded<SubscriptionsGetResponse | undefined> => {
  const transport = useFulfillmentTransport();
  const options = useLoadOptions(changingSubscriptionInfoOf, false);
  return useLoaded(
    useQuery(get, { id }, { ...(poll ? options : { retry: false, refetchInterval: false }), transport }),
    subscriptionInfo,
  );
};

/**
 * Subscriptions/Create, Update and Delete via Fulfillment, sent from the app root
 * (useBackgroundWrites).
 */
export const useSubscriptionWrites = () => {
  const transport = useFulfillmentTransport();
  const { submitWrite } = useBackgroundWrites();
  return useMemo(
    () => ({
      createSubscription: (
        request: MessageInitShape<typeof SubscriptionsCreateRequestSchema>,
        name: string,
        draft?: unknown,
        organization?: string,
      ) => {
        const sent = createMessage(SubscriptionsCreateRequestSchema, request);
        return submitWrite(
          {
            subject: 'subscription',
            op: 'create',
            id: request.object?.id ?? '',
            name,
            expected: sentSubscriptionFields(request.object),
            ...(organization ? { organization } : {}),
            draft,
            resend: toJsonString(SubscriptionsCreateRequestSchema, sent),
          },
          () => callUnaryMethod(transport, create, sent),
          (response) => response.object?.id,
        );
      },
      updateSubscription: (request: MessageInitShape<typeof SubscriptionsUpdateRequestSchema>, name: string) =>
        submitWrite(
          {
            subject: 'subscription',
            op: 'update',
            id: request.object?.id ?? '',
            name,
            version: request.object?.metadata?.version ?? 0,
            expected: sentSubscriptionFields(request.object, request.updateMask?.paths),
          },
          () => callUnaryMethod(transport, update, request),
        ),
      deleteSubscription: (subscription: Subscription) =>
        submitWrite(
          { subject: 'subscription', op: 'delete', id: subscription.id, name: displayNameOf(subscription) },
          () =>
            callUnaryMethod(transport, remove, {
              id: subscription.id,
              resourceVersion: subscription.metadata?.version ?? 0,
            }),
        ),
      reload: async (id: string) => (await callUnaryMethod(transport, get, { id })).object,
    }),
    [transport, submitWrite],
  );
};
