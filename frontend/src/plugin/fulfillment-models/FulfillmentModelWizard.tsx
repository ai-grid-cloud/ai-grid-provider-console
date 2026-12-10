import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ActionGroup,
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Checkbox,
  Form,
  FormGroup,
  FormHelperText,
  HelperText,
  HelperTextItem,
  NumberInput,
  TextInput,
} from '@patternfly/react-core';
import { describeError } from '../../api/connect/errors';
import { PageStateSection } from '../../components/states/PageStateSection';
import { useCatalogPages } from '../../pages/catalogPages';
import { modelNotFound, modelPath } from '../../pages/models/modelUtils';
import { displayNameOf } from '../../pages/models/modelView';
import {
  creationTime,
  namedPlacement,
  placementClusterNames,
  useFulfillmentModel,
  useFulfillmentModelWrites,
  useFulfillmentPlacementClusters,
  type FulfillmentModelInput,
} from './useFulfillmentModels';

type Props = { mode: 'create' | 'edit' };

export const FulfillmentModelWizard = ({ mode }: Props) => {
  const { id: routeId = '' } = useParams();
  const navigate = useNavigate();
  const { modelsPath } = useCatalogPages();
  const editing = mode === 'edit';
  const { data: existing, loaded, error, refresh } = useFulfillmentModel(editing ? routeId : '');
  const clusters = useFulfillmentPlacementClusters();
  const writes = useFulfillmentModelWrites();

  const [id, setId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [sourceUri, setSourceUri] = useState('');
  const [baseRefsText, setBaseRefsText] = useState('');
  const [runtimeImage, setRuntimeImage] = useState('');
  const [replicas, setReplicas] = useState(1);
  const [cpu, setCpu] = useState('2');
  const [memory, setMemory] = useState('8Gi');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [seeded, setSeeded] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (editing && existing && !seeded) {
    setSeeded(true);
    setId(existing.id);
    setDisplayName(displayNameOf(existing) === existing.id ? '' : displayNameOf(existing));
    setDescription(existing.metadata?.annotations?.['openshift.io/description'] ?? '');
    setSourceUri(existing.spec?.model?.uri ?? '');
    setBaseRefsText((existing.spec?.baseRefs ?? []).join(', '));
    setRuntimeImage(existing.spec?.main?.image ?? '');
    setReplicas(existing.spec?.replicas ?? 1);
    setCpu(existing.spec?.main?.requests?.cpu ?? '');
    setMemory(existing.spec?.main?.requests?.memory ?? '');
    setSelected(new Set(placementClusterNames(existing)));
  }

  const clusterNames = useMemo(() => clusters.data.filter(Boolean), [clusters.data]);

  const toggleCluster = (name: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });

  const baseRefs = () =>
    baseRefsText
      .split(/[,\s]+/)
      .map((v) => v.trim())
      .filter(Boolean);

  const input = (): FulfillmentModelInput => ({
    id: (editing ? routeId : id).trim(),
    displayName: displayName.trim() || undefined,
    description: description.trim() || undefined,
    sourceUri: sourceUri.trim(),
    baseRefs: baseRefs(),
    runtimeImage: runtimeImage.trim() || undefined,
    replicas,
    cpu: cpu.trim() || undefined,
    memory: memory.trim() || undefined,
    clusters: [...selected],
  });

  const canSubmit =
    !!input().id &&
    !!input().sourceUri &&
    input().clusters.length > 0 &&
    /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(input().id);

  const onSubmit = async () => {
    setSubmitError(null);
    setSaving(true);
    try {
      const values = input();
      if (editing && existing) {
        const requests: Record<string, string> = {
          ...(existing.spec?.main?.requests ?? {}),
        };
        if (values.cpu) requests.cpu = values.cpu;
        else delete requests.cpu;
        if (values.memory) requests.memory = values.memory;
        else delete requests.memory;
        await writes.updateModel({
          object: {
            id: existing.id,
            metadata: {
              name: existing.id,
              version: existing.metadata?.version ?? 0,
              annotations: {
                ...(values.displayName ? { 'openshift.io/display-name': values.displayName } : {}),
                ...(values.description ? { 'openshift.io/description': values.description } : {}),
              },
            },
            spec: {
              model: existing.spec?.model ?? { uri: values.sourceUri },
              replicas: values.replicas,
              baseRefs: values.baseRefs,
              main: {
                image: values.runtimeImage ?? existing.spec?.main?.image ?? '',
                requests,
                env: existing.spec?.main?.env ?? [],
              },
              router: existing.spec?.router,
              placement: namedPlacement(values.clusters),
            },
          },
          updateMask: {
            paths: [
              'metadata.annotations',
              'spec.replicas',
              'spec.base_refs',
              'spec.main',
              'spec.placement',
            ],
          },
          lock: true,
        });
        navigate(modelPath({ id: existing.id }, modelsPath));
      } else {
        await writes.createModel(values);
        navigate(modelPath({ id: values.id }, modelsPath));
      }
    } catch (err) {
      setSubmitError(describeError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const title = editing ? `Edit ${routeId}` : 'Deploy model';
  const pageLoaded = !editing || loaded;
  const pageError = editing ? error : clusters.error;

  return (
    <PageStateSection
      title={title}
      description={
        editing
          ? 'Update placement and resources. Model URI is immutable.'
          : 'Create a model in the OSAC Fulfillment catalog (Ganesh Models API).'
      }
      breadcrumb={
        <Breadcrumb>
          <BreadcrumbItem>
            <Link to={modelsPath}>Models</Link>
          </BreadcrumbItem>
          {editing && (
            <BreadcrumbItem>
              <Link to={modelPath({ id: routeId }, modelsPath)}>{routeId}</Link>
            </BreadcrumbItem>
          )}
          <BreadcrumbItem isActive>{editing ? 'Edit' : 'Deploy'}</BreadcrumbItem>
        </Breadcrumb>
      }
      loaded={pageLoaded}
      error={pageError}
      onRetry={() => void refresh()}
      subject="Models"
      object="model"
      loadingLabel="Loading model"
      notFound={editing ? modelNotFound(routeId, modelsPath) : undefined}
    >
      <Form>
        {submitError && (
          <Alert variant="danger" title="Could not save model" isInline>
            {submitError}
          </Alert>
        )}
        {!editing && (
          <FormGroup label="Resource name" isRequired fieldId="model-id">
            <TextInput
              id="model-id"
              value={id}
              onChange={(_e, v) => setId(v)}
              placeholder="my-model"
            />
            <FormHelperText>
              <HelperText>
                <HelperTextItem>DNS label; becomes the model id.</HelperTextItem>
              </HelperText>
            </FormHelperText>
          </FormGroup>
        )}
        <FormGroup label="Display name" fieldId="display-name">
          <TextInput id="display-name" value={displayName} onChange={(_e, v) => setDisplayName(v)} />
        </FormGroup>
        <FormGroup label="Description" fieldId="description">
          <TextInput id="description" value={description} onChange={(_e, v) => setDescription(v)} />
        </FormGroup>
        <FormGroup label="Model URI" isRequired fieldId="source-uri">
          <TextInput
            id="source-uri"
            value={sourceUri}
            isDisabled={editing}
            onChange={(_e, v) => setSourceUri(v)}
            placeholder="hf://org/model"
          />
          <FormHelperText>
            <HelperText>
              <HelperTextItem>hf://, oci://, s3://, pvc://, http://, or https://</HelperTextItem>
            </HelperText>
          </FormHelperText>
        </FormGroup>
        <FormGroup label="Base refs" fieldId="base-refs">
          <TextInput
            id="base-refs"
            value={baseRefsText}
            onChange={(_e, v) => setBaseRefsText(v)}
            placeholder="optional preset names, comma-separated"
          />
          <FormHelperText>
            <HelperText>
              <HelperTextItem>
                Optional LLMInferenceServiceConfig preset names (spec.base_refs). Leave empty for the
                cluster default image.
              </HelperTextItem>
            </HelperText>
          </FormHelperText>
        </FormGroup>
        <FormGroup label="Runtime image" fieldId="runtime-image">
          <TextInput
            id="runtime-image"
            value={runtimeImage}
            onChange={(_e, v) => setRuntimeImage(v)}
            placeholder="optional image override"
          />
        </FormGroup>
        <FormGroup label="Replicas" fieldId="replicas">
          <NumberInput
            value={replicas}
            min={0}
            max={99}
            onMinus={() => setReplicas((n) => Math.max(0, n - 1))}
            onPlus={() => setReplicas((n) => Math.min(99, n + 1))}
            onChange={(e) => {
              const n = Number((e.target as HTMLInputElement).value);
              if (!Number.isNaN(n)) setReplicas(Math.min(99, Math.max(0, n)));
            }}
          />
        </FormGroup>
        <FormGroup label="CPU request" fieldId="cpu">
          <TextInput id="cpu" value={cpu} onChange={(_e, v) => setCpu(v)} placeholder="2" />
        </FormGroup>
        <FormGroup label="Memory request" fieldId="memory">
          <TextInput id="memory" value={memory} onChange={(_e, v) => setMemory(v)} placeholder="8Gi" />
        </FormGroup>
        <FormGroup label="Placement clusters" isRequired fieldId="clusters">
          {clusterNames.length === 0 ? (
            <HelperText>
              <HelperTextItem>
                {clusters.loaded
                  ? 'No eligible inference clusters. Git-mode fulfillment requires at least one.'
                  : 'Loading clusters…'}
              </HelperTextItem>
            </HelperText>
          ) : (
            clusterNames.map((name) => (
              <Checkbox
                key={name}
                id={`cluster-${name}`}
                label={name}
                isChecked={selected.has(name)}
                onChange={(_e, checked) => toggleCluster(name, checked)}
              />
            ))
          )}
        </FormGroup>
        {editing && existing && creationTime(existing) && (
          <HelperText>
            <HelperTextItem>Created {creationTime(existing)}</HelperTextItem>
          </HelperText>
        )}
        <ActionGroup>
          <Button variant="primary" onClick={() => void onSubmit()} isDisabled={!canSubmit || saving} isLoading={saving}>
            {editing ? 'Save' : 'Deploy'}
          </Button>
          <Button variant="link" onClick={() => navigate(modelsPath)}>
            Cancel
          </Button>
        </ActionGroup>
      </Form>
    </PageStateSection>
  );
};

export const FulfillmentModelCreatePage = () => <FulfillmentModelWizard mode="create" />;
export const FulfillmentModelEditPage = () => <FulfillmentModelWizard mode="edit" />;
