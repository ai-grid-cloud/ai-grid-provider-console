import { useMemo } from 'react';
import { create as createMessage, type MessageInitShape } from '@bufbuild/protobuf';
import { callUnaryMethod, useQuery } from '@connectrpc/connect-query';
import { skipToken } from '@tanstack/react-query';
import { timestampDate } from '@bufbuild/protobuf/wkt';
import {
  create,
  delete$ as remove,
  get,
  list,
  listPlacementClusters,
  update,
} from '../../gen-fulfillment/osac/public/v1/models_service-Models_connectquery';
import {
  ModelsCreateRequestSchema,
  ModelsUpdateRequestSchema,
  type ModelsCreateRequestSchema as CreateSchema,
  type ModelsUpdateRequestSchema as UpdateSchema,
} from '../../gen-fulfillment/osac/public/v1/models_service_pb';
import { ModelPhase, type Model } from '../../gen-fulfillment/osac/public/v1/model_type_pb';
import { useLoaded, useLoadOptions } from '../../pages/clusters/useClusters';
import { displayNameOf } from '../../pages/models/modelView';
import { useFulfillmentTransport } from '../fulfillmentTransport';
import { toModelViewFromFulfillment } from './fulfillmentModelView';

export { toModelViewFromFulfillment };

export const useFulfillmentModels = () => {
  const transport = useFulfillmentTransport();
  return useLoaded(
    useQuery(list, {}, { ...useLoadOptions(), transport }),
    (answer) => answer?.items ?? [],
  );
};

export const useFulfillmentModelViews = () => {
  const models = useFulfillmentModels();
  return {
    ...models,
    data: models.data.map(toModelViewFromFulfillment),
  };
};

export const useFulfillmentModel = (id: string) => {
  const transport = useFulfillmentTransport();
  return useLoaded(
    useQuery(get, id ? { id } : skipToken, { ...useLoadOptions(), transport, enabled: !!id }),
    (answer) => answer?.object,
  );
};

export const useFulfillmentPlacementClusters = () => {
  const transport = useFulfillmentTransport();
  return useLoaded(
    useQuery(listPlacementClusters, {}, { ...useLoadOptions(), transport }),
    (answer) => answer?.clusters ?? [],
  );
};

export const useFulfillmentModelsByIds = (ids: string[]) => {
  const all = useFulfillmentModelViews();
  const wanted = new Set(ids);
  return {
    ...all,
    data: ids.length ? all.data.filter((m) => wanted.has(m.id)) : [],
    loaded: ids.length === 0 ? true : all.loaded,
  };
};

const phaseLabels: Record<ModelPhase, string> = {
  [ModelPhase.UNSPECIFIED]: 'Unknown',
  [ModelPhase.PENDING]: 'Pending',
  [ModelPhase.READY]: 'Ready',
  [ModelPhase.FAILED]: 'Failed',
  [ModelPhase.PARTIALLY_AVAILABLE]: 'Partially ready',
};

export const phaseLabel = (model: Model) =>
  phaseLabels[model.status?.phase ?? ModelPhase.UNSPECIFIED] ?? 'Unknown';

export const creationTime = (model: Model) =>
  model.metadata?.creationTimestamp && timestampDate(model.metadata.creationTimestamp).toISOString();

/** Placement shape git-mode fulfillment accepts: `name In [...]`. */
export const namedPlacement = (clusters: string[]) => ({
  labelSelector: {
    matchExpressions: [{ key: 'name', operator: 'In', values: [...clusters] }],
  },
});

/** Cluster names from a ModelSpec.placement (git-mode name In / matchLabels). */
export const placementClusterNames = (model: Model | undefined): string[] => {
  const selector = model?.spec?.placement?.labelSelector;
  if (!selector) return [];
  const fromLabels = selector.matchLabels?.name ? [selector.matchLabels.name] : [];
  const fromExpressions =
    selector.matchExpressions
      ?.filter((expr) => expr.key === 'name' && expr.operator === 'In')
      .flatMap((expr) => expr.values) ?? [];
  return [...new Set([...fromLabels, ...fromExpressions].filter(Boolean))];
};

export type FulfillmentModelInput = {
  id: string;
  displayName?: string;
  description?: string;
  sourceUri: string;
  /** Preset names (spec.base_refs). Empty uses the cluster default image. */
  baseRefs: string[];
  replicas: number;
  /** Optional main container image override. */
  runtimeImage?: string;
  cpu?: string;
  memory?: string;
  clusters: string[];
};

export const createRequestOf = (input: FulfillmentModelInput): MessageInitShape<typeof CreateSchema> => {
  const annotations: Record<string, string> = {};
  if (input.displayName?.trim()) annotations['openshift.io/display-name'] = input.displayName.trim();
  if (input.description?.trim()) annotations['openshift.io/description'] = input.description.trim();
  const requests: Record<string, string> = {};
  if (input.cpu?.trim()) requests.cpu = input.cpu.trim();
  if (input.memory?.trim()) requests.memory = input.memory.trim();
  const image = input.runtimeImage?.trim() ?? '';
  return {
    object: {
      id: input.id,
      metadata: { name: input.id, annotations },
      spec: {
        model: { uri: input.sourceUri.trim() },
        replicas: input.replicas,
        baseRefs: [...input.baseRefs],
        main: {
          image,
          requests,
        },
        router: { scheduler: true, managedRoute: true },
        placement: namedPlacement(input.clusters),
      },
    },
  };
};

export const useFulfillmentModelWrites = () => {
  const transport = useFulfillmentTransport();
  return useMemo(
    () => ({
      createModel: (input: FulfillmentModelInput) =>
        callUnaryMethod(transport, create, createMessage(ModelsCreateRequestSchema, createRequestOf(input))),
      updateModel: (request: MessageInitShape<typeof UpdateSchema>) =>
        callUnaryMethod(transport, update, createMessage(ModelsUpdateRequestSchema, request)),
      deleteModel: (model: Model) => callUnaryMethod(transport, remove, { id: model.id }),
      displayName: (model: Model) => displayNameOf(model),
    }),
    [transport],
  );
};
