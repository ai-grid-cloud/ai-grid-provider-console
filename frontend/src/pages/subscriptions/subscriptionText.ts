// How the subscription pages word Fulfillment Subscriptions and Tenants messages.
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import type { Metadata } from '../../gen-fulfillment/osac/public/v1/metadata_type_pb';
import type {
  ModelRegistration,
  Subscription,
  SubscriptionCondition,
  SubscriptionModelRef,
  TokenRateLimit,
} from '../../gen-fulfillment/osac/public/v1/subscription_type_pb';
import type { SubscriptionsGetResponse } from '../../gen-fulfillment/osac/public/v1/subscriptions_service_pb';
import type { Tenant } from '../../gen-fulfillment/osac/public/v1/tenant_type_pb';
import { MODEL_NOT_FOUND_STATUS_MESSAGE, normalizePhase, PhaseStatus } from '../../utilities/phaseLabelUtils';
import type { TokenLimit } from '../../utilities/rateLimits';
import { DESCRIPTION, type ModelView } from '../models/modelView';

/** The backend's Ready condition reason for a status git mode doesn't read from the clusters. */
const REASON_SAVED_TO_GIT = 'SavedToGit';

/** An object's description annotation; empty without one. */
export const descriptionOf = (object: { metadata?: Metadata }): string =>
  object.metadata?.annotations[DESCRIPTION]?.trim() ?? '';

/** A timestamp as an ISO string for RelativeTime; undefined when the backend sent none. */
export const isoTime = (time: Timestamp | undefined): string | undefined =>
  time ? timestampDate(time).toISOString() : undefined;

/** Whether the backend reports the object as being deleted (metadata.deletion_timestamp). */
export const isDeleting = (object: { metadata?: Metadata }): boolean => !!object.metadata?.deletionTimestamp;

/** The organization the subscription belongs to: spec.organization.id, empty without one. */
export const organizationIdOf = (subscription: Subscription): string => subscription.spec?.organization?.id ?? '';

/** The organization's name (metadata.name), else its id. */
export const tenantNameOf = (tenant: Tenant): string => tenant.metadata?.name || tenant.id;

/**
 * Whether no organization has the id, decided only from a known list (useOrganizations' `known`).
 */
export const isOrganizationMissing = (id: string, organizations: Tenant[], known: boolean): boolean =>
  known && id !== '' && !organizations.some((o) => o.id === id);

export type OrganizationRef = { id: string; name: string; missing: boolean };

export const organizationRefOf = (
  subscription: Subscription,
  organizations: Tenant[],
  known: boolean,
): OrganizationRef => {
  const id = organizationIdOf(subscription);
  const tenant = organizations.find((o) => o.id === id);
  return { id, name: tenant ? tenantNameOf(tenant) : id, missing: isOrganizationMissing(id, organizations, known) };
};

export const MISSING_ORGANIZATION = 'Organization not found';

export const organizationLabelOf = (organization: OrganizationRef): string =>
  organization.missing ? MISSING_ORGANIZATION : organization.name;

export const missingOrganizationReason = (id: string): string =>
  `No organization has the ID ${id}. It was deleted, or created again with a new ID. The organization of a subscription can’t be changed, so delete this subscription and create it again for the organization.`;

export const groupsOf = (subscription: Subscription): string[] => subscription.spec?.owner?.groups ?? [];

export const modelRefsOf = (subscription: Subscription): SubscriptionModelRef[] => subscription.spec?.modelRefs ?? [];

export const modelIdsOf = (subscriptions: Subscription[]): string[] => [
  ...new Set(subscriptions.flatMap((s) => modelRefsOf(s).flatMap((ref) => (ref.modelId ? [ref.modelId] : [])))),
];

export type ConditionText = { reason?: string; statusMessage?: string };

export const readyConditionOf = (conditions: SubscriptionCondition[] | undefined): ConditionText => {
  const ready = conditions?.find((c) => c.type === 'Ready');
  return ready ? { reason: ready.reason, statusMessage: ready.message } : {};
};

export const modelForRef = (models: ModelView[], ref: SubscriptionModelRef): ModelView | undefined =>
  ref.modelId ? models.find((m) => m.id === ref.modelId) : undefined;

export const refTitleOf = (ref: SubscriptionModelRef, model?: ModelView): string =>
  ref.displayName || model?.displayName || ref.name;

export const refKey = (ref: { name: string; namespace: string }): string => `${ref.namespace}/${ref.name}`;

export type RegistrationStatus = { status: string; reason?: string };

export const registrationStatusOf = (
  registrations: ModelRegistration[],
  ref: SubscriptionModelRef,
): RegistrationStatus => {
  const registration = registrations.find((r) => r.name === ref.name && r.namespace === ref.namespace);
  if (!registration) {
    return { status: 'Not found', reason: MODEL_NOT_FOUND_STATUS_MESSAGE };
  }
  const ready = registration.conditions.find((c) => c.type === 'Ready');
  if (!registration.phase && ready?.reason === REASON_SAVED_TO_GIT) {
    return { status: 'Saved to Git', reason: ready.message };
  }
  return { status: normalizePhase(registration.phase), reason: ready?.message };
};

export const toTokenLimits = (limits: TokenRateLimit[]): TokenLimit[] =>
  limits.map(({ limit, window }) => ({ limit: Number(limit), window }));

export const isUnsettledSubscription = (subscription: Subscription): boolean =>
  normalizePhase(subscription.status?.phase) !== PhaseStatus.ACTIVE;

const unsettledRegistrations: ReadonlySet<string> = new Set([PhaseStatus.PENDING, PhaseStatus.UNKNOWN, 'Saved to Git']);

export const isUnsettledSubscriptionInfo = (info: SubscriptionsGetResponse): boolean =>
  !!info.object &&
  (isUnsettledSubscription(info.object) ||
    modelRefsOf(info.object).some((ref) =>
      unsettledRegistrations.has(registrationStatusOf(info.modelRegistrations, ref).status),
    ));

export const changingSubscriptionOf = (subscription: Subscription): string | undefined =>
  isUnsettledSubscription(subscription)
    ? `${subscription.id} ${normalizePhase(subscription.status?.phase)}`
    : undefined;

export const changingSubscriptionInfoOf = (info: SubscriptionsGetResponse): string | undefined =>
  info.object && isUnsettledSubscriptionInfo(info)
    ? [
        info.object.id,
        normalizePhase(info.object.status?.phase),
        ...modelRefsOf(info.object).map(
          (ref) => `${refKey(ref)}=${registrationStatusOf(info.modelRegistrations, ref).status}`,
        ),
      ].join(' ')
    : undefined;
