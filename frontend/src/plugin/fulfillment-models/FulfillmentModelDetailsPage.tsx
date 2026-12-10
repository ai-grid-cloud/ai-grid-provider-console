import { Breadcrumb, BreadcrumbItem, Button, Label } from '@patternfly/react-core';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DetailsList } from '../../components/DetailsList';
import { DetailsSection } from '../../components/DetailsSection';
import { RelativeTime } from '../../components/RelativeTime';
import { PageStateSection } from '../../components/states/PageStateSection';
import { useCatalogPages } from '../../pages/catalogPages';
import { displayNameOf } from '../../pages/models/modelView';
import { modelNotFound, modelPath } from '../../pages/models/modelUtils';
import {
  creationTime,
  phaseLabel,
  placementClusterNames,
  useFulfillmentModel,
} from './useFulfillmentModels';

export const FulfillmentModelDetailsPage = () => {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { modelsPath } = useCatalogPages();
  const { data: model, loaded, error, refresh } = useFulfillmentModel(id);
  const title = model ? displayNameOf(model) : id;
  const created = model && creationTime(model);
  const spec = model?.spec;

  return (
    <PageStateSection
      title={title}
      description="Model from the OSAC Fulfillment catalog."
      status={model && <Label>{phaseLabel(model)}</Label>}
      breadcrumb={
        <Breadcrumb>
          <BreadcrumbItem>
            <Link to={modelsPath}>Models</Link>
          </BreadcrumbItem>
          <BreadcrumbItem isActive>{title}</BreadcrumbItem>
        </Breadcrumb>
      }
      headerAction={
        model && (
          <Button variant="secondary" onClick={() => navigate(`${modelPath(model, modelsPath)}/edit`)}>
            Edit
          </Button>
        )
      }
      loaded={loaded}
      error={error}
      onRetry={() => void refresh()}
      subject="Models"
      object="model"
      loadingLabel="Loading model"
      notFound={modelNotFound(id, modelsPath)}
    >
      {model && (
        <DetailsSection title="Deployment">
          <DetailsList
            items={[
              { term: 'Resource name', value: model.id },
              { term: 'Model URI', value: spec?.model?.uri },
              {
                term: 'Base refs',
                value: (spec?.baseRefs ?? []).join(', ') || '—',
              },
              { term: 'Runtime image', value: spec?.main?.image || spec?.runtime || '—' },
              { term: 'Replicas', value: spec?.scaling ? 'Autoscaled' : spec?.replicas },
              {
                term: 'CPU / memory',
                value: [spec?.main?.requests?.cpu, spec?.main?.requests?.memory]
                  .filter(Boolean)
                  .join(' / ') || '—',
              },
              {
                term: 'Clusters',
                value: placementClusterNames(model).join(', ') || 'Unplaced',
              },
              { term: 'Status details', value: model.status?.message || model.status?.reason },
              { term: 'Created', value: created && <RelativeTime time={created} /> },
            ]}
          />
        </DetailsSection>
      )}
    </PageStateSection>
  );
};
