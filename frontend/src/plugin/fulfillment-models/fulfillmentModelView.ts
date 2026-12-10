import { timestampDate } from '@bufbuild/protobuf/wkt';
import type { Model } from '../../gen-fulfillment/osac/public/v1/model_type_pb';
import { ModelPhase } from '../../gen-fulfillment/osac/public/v1/model_type_pb';
import {
  DESCRIPTION,
  DISPLAY_NAME,
  type ModelPhaseWord,
  type ModelView,
  type StateWord,
} from '../../pages/models/modelView';
import { placementClusterNames } from './useFulfillmentModels';

const phaseWords: Record<ModelPhase, ModelPhaseWord> = {
  [ModelPhase.UNSPECIFIED]: 'Unknown',
  [ModelPhase.PENDING]: 'Pending',
  [ModelPhase.READY]: 'Ready',
  [ModelPhase.FAILED]: 'Failed',
  [ModelPhase.PARTIALLY_AVAILABLE]: 'Partially ready',
};

const stateFromPhase = (phase: ModelPhaseWord): StateWord => {
  switch (phase) {
    case 'Ready':
      return 'Ready';
    case 'Partially ready':
      return 'Partially ready';
    case 'Failed':
      return 'Failed';
    case 'Pending':
      return 'Starting';
    default:
      return 'Unknown';
  }
};

/** Map a Fulfillment Model into the subscription/list ModelView shape. */
export const toModelViewFromFulfillment = (model: Model): ModelView => {
  const annotations = model.metadata?.annotations ?? {};
  const phase = phaseWords[model.status?.phase ?? ModelPhase.UNSPECIFIED] ?? 'Unknown';
  const requests = model.spec?.main?.requests ?? {};
  const clusters = placementClusterNames(model);
  return {
    id: model.id,
    displayName: annotations[DISPLAY_NAME] || undefined,
    description: annotations[DESCRIPTION] || undefined,
    modelName: model.id,
    modelUri: model.spec?.model?.uri,
    runtimeImage: model.spec?.main?.image || model.spec?.runtime || undefined,
    baseRefs: [...(model.spec?.baseRefs ?? [])],
    replicas: model.spec?.replicas,
    autoscaled: !!model.spec?.scaling,
    cpu: requests.cpu,
    memory: requests.memory,
    acceleratorRequests: Object.entries(requests)
      .filter(([key]) => key.includes('/'))
      .map(([resource, count]) => ({ resource, count })),
    requests: { ...requests },
    env: (model.spec?.main?.env ?? []).map(({ name, value }) => ({ name, value })) as ModelView['env'],
    annotations: { ...annotations },
    phase,
    reason: model.status?.reason || undefined,
    statusMessage: model.status?.message || undefined,
    creationTimestamp: model.metadata?.creationTimestamp
      ? timestampDate(model.metadata.creationTimestamp).toISOString()
      : undefined,
    version: model.metadata?.version ?? 0,
    selectedClusters: clusters,
    clusters: clusters.map((cluster) => ({
      cluster,
      phase,
      reason: model.status?.reason || 'NoReport',
      deployment: 'Unknown' as const,
    })),
    maasFailed: phase === 'Failed',
    state: stateFromPhase(phase),
    ingress: [],
    placed: clusters.length > 0,
  };
};
